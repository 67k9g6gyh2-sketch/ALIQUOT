import Foundation
import CoreBluetooth

/// Read-only Bluetooth scale access.
///
/// What this does: scan, show advertisements, connect, inspect the GATT tree, read Device
/// Information, subscribe to notifying characteristics, log raw packets (opt-in), and decode
/// frames ONLY for the published TIMEMORE open protocol (FFF0/FFF1). Grams are shown only after
/// the user confirms the decoded value against the scale's own display.
///
/// What it never does in v1.0: write to the scale (no tare, no timer, no settings).
/// Legacy Black Mirror 2 (TES008) on the candidate 49535343-… service: diagnostics only.
final class ScaleConnection: NSObject, ObservableObject {
    enum Status: String { case manual = "Manual", unauthorized = "Bluetooth not allowed", poweredOff = "Bluetooth off",
                          looking = "Looking", connecting = "Connecting", connected = "Connected", reconnecting = "Reconnecting" }
    enum Family: String { case timemoreOpen = "TIMEMORE open protocol (FFF0 / FFF1)",
                          legacyCandidate = "Legacy candidate service 49535343-FE7D-… (diagnostics only)",
                          unknown = "Unrecognised services (diagnostics only)" }

    struct Discovered: Identifiable, Equatable {
        let id: UUID
        var name: String
        var rssi: Int
        var services: [String]
        var manufacturerHex: String
        var likelyScale: Bool
    }
    struct RawPacket: Identifiable { let id = UUID(); let at: Date; let characteristic: String; let hex: String }

    static let openService = CBUUID(string: "FFF0")
    static let openNotify = CBUUID(string: "FFF1")
    static let legacyService = CBUUID(string: "49535343-FE7D-4AE5-8FA9-9FAFD205E455")
    static let disModel = CBUUID(string: "2A24"), disFirmware = CBUUID(string: "2A26"), disMaker = CBUUID(string: "2A29")

    @Published private(set) var status: Status = .manual
    @Published private(set) var discovered: [Discovered] = []
    @Published private(set) var connectedId: UUID?
    @Published private(set) var connectedName: String?
    @Published private(set) var deviceInfo: [String: String] = [:]
    @Published private(set) var gatt: [String] = []
    @Published private(set) var family: Family = .unknown
    @Published private(set) var rawLog: [RawPacket] = []
    @Published private(set) var lastRaw: Int32?
    @Published private(set) var lastPacketAt: Date?
    @Published private(set) var frames = 0
    @Published private(set) var crcFailures = 0
    @Published private(set) var crcVariant: String?
    @Published private(set) var calibration: ScaleCalibrationRecord?
    @Published var rawLogging = false
    /// Every decoded reading once a calibration exists: (time ms, grams, device name, divisor, verified). Main thread.
    var onWeight: ((Double, Double, String, Double, Bool) -> Void)?
    @Published var message: String?

    private var central: CBCentralManager?
    private var peripheral: CBPeripheral?
    private var wantScan = false
    private var userDisconnected = false
    private var parser = TimemoreFrameParser()
    private var detector = StableWeightDetector()
    private var sequence = 0
    private let defaultsKey = "aliquot.scale.calibrations"

    var isConnected: Bool { status == .connected }
    var verified: Bool { (calibration?.verified ?? false) && family == .timemoreOpen }

    /// Pill text: Connected / Looking / Manual (dossier §02).
    var pillText: String {
        switch status {
        case .connected: return verified ? "Connected" : "Connected · experimental"
        case .looking, .connecting: return "Looking"
        case .reconnecting: return "Reconnecting"
        default: return "Manual"
        }
    }

    // MARK: user actions
    func startScan() {
        wantScan = true
        if central == nil { central = CBCentralManager(delegate: self, queue: nil) } else { beginScan() }
    }

    func stopScan() {
        wantScan = false
        central?.stopScan()
        if status == .looking { status = .manual }
    }

    func connect(_ id: UUID) {
        guard let c = central, let p = c.retrievePeripherals(withIdentifiers: [id]).first else { return }
        stopScan()
        peripheral = p
        p.delegate = self
        userDisconnected = false
        status = .connecting
        connectedId = id
        connectedName = p.name
        gatt = []; deviceInfo = [:]; family = .unknown; parser = TimemoreFrameParser(); detector.reset(); lastRaw = nil
        calibration = loadCalibrations()[id.uuidString]
        c.connect(p, options: nil)
    }

    func disconnect() {
        userDisconnected = true
        if let p = peripheral { central?.cancelPeripheralConnection(p) }
        peripheral = nil; connectedId = nil; status = .manual
    }

    func clearLog() { rawLog.removeAll() }

    var rawLogText: String {
        let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let head = ["ALIQUOT BLE diagnostic log", "device: \(connectedName ?? "?") \(connectedId?.uuidString ?? "")",
                    "family: \(family.rawValue)", "info: \(deviceInfo)", "gatt:"] + gatt.map { "  " + $0 }
        return (head + rawLog.map { "\(f.string(from: $0.at)) \($0.characteristic) \($0.hex)" }).joined(separator: "\n")
    }

    // MARK: weights
    func grams(fromRaw raw: Int32) -> Double? { calibration.map { Double(raw) / $0.divisor } }

    var currentGrams: Double? { lastRaw.flatMap { grams(fromRaw: $0) } }

    /// A capture candidate exists only for a user-verified driver with a fresh, stable reading.
    func stableCapture(now: Date = Date()) -> (grams: Double, deviceId: String, sequence: Int)? {
        guard verified, let id = connectedId else { return nil }
        if case .stable(let g) = detector.state(now: now.timeIntervalSince1970) { return (g, id.uuidString, sequence) }
        return nil
    }

    func stabilityText(now: Date = Date()) -> String {
        switch detector.state(now: now.timeIntervalSince1970) {
        case .none: return "no readings"
        case .stale: return "stale — no fresh packets"
        case .moving: return "settling"
        case .stable: return "stable"
        }
    }

    /// The user reads the scale display and confirms; two confirmations ≥ 10 g apart mark the driver verified.
    @discardableResult
    func confirmCalibration(displayedGrams: Double) -> String? {
        guard let raw = lastRaw, let id = connectedId else { return "No decoded reading yet" }
        guard let divisor = ScaleCalibration.inferDivisor(raw: raw, displayedGrams: displayedGrams) else {
            return "Decoded value \(raw) does not match \(displayedGrams) g at any known scale factor. Nothing saved."
        }
        var all = loadCalibrations()
        var rec = all[id.uuidString] ?? ScaleCalibrationRecord(divisor: divisor, confirmations: [], firstConfirmedAt: nowMs())
        if rec.divisor != divisor { rec = ScaleCalibrationRecord(divisor: divisor, confirmations: [], firstConfirmedAt: nowMs()) }
        rec.confirmations.append(displayedGrams)
        all[id.uuidString] = rec
        if let data = try? JSONEncoder().encode(all) { UserDefaults.standard.set(data, forKey: defaultsKey) }
        calibration = rec
        return nil
    }

    private func loadCalibrations() -> [String: ScaleCalibrationRecord] {
        guard let d = UserDefaults.standard.data(forKey: defaultsKey),
              let v = try? JSONDecoder().decode([String: ScaleCalibrationRecord].self, from: d) else { return [:] }
        return v
    }

    private func beginScan() {
        guard let c = central, c.state == .poweredOn, wantScan else { return }
        discovered = []
        status = .looking
        c.scanForPeripherals(withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
        DispatchQueue.main.asyncAfter(deadline: .now() + 20) { [weak self] in
            guard let self = self, self.status == .looking else { return }
            self.stopScan()
            if self.discovered.isEmpty { self.message = "No Bluetooth devices answered. Is the scale on and not connected to another app?" }
        }
    }
}

extension ScaleConnection: CBCentralManagerDelegate {
    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        switch central.state {
        case .poweredOn:
            if status == .poweredOff || status == .unauthorized { status = .manual }
            beginScan()
        case .unauthorized: status = .unauthorized
        case .poweredOff: status = .poweredOff
        default: break
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover p: CBPeripheral, advertisementData: [String: Any], rssi RSSI: NSNumber) {
        let name = (advertisementData[CBAdvertisementDataLocalNameKey] as? String) ?? p.name ?? ""
        guard !name.isEmpty else { return }
        let services = ((advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID]) ?? []).map { $0.uuidString }
        let mfr = (advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data).map { $0.map { String(format: "%02x", $0) }.joined() } ?? ""
        let lower = name.lowercased()
        let likely = lower.contains("timemore") || lower.contains("mirror") || lower.contains("scale") || services.contains("FFF0")
        let d = Discovered(id: p.identifier, name: name, rssi: RSSI.intValue, services: services, manufacturerHex: mfr, likelyScale: likely)
        if let i = discovered.firstIndex(where: { $0.id == d.id }) { discovered[i] = d } else { discovered.append(d) }
        discovered.sort { ($0.likelyScale ? 1 : 0, $0.rssi) > ($1.likelyScale ? 1 : 0, $1.rssi) }
    }

    func centralManager(_ central: CBCentralManager, didConnect p: CBPeripheral) {
        status = .connected
        message = nil
        p.discoverServices(nil)
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect p: CBPeripheral, error: Error?) {
        status = .manual
        message = "Could not connect: \(error?.localizedDescription ?? "unknown error"). Manual weighing still works."
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral p: CBPeripheral, error: Error?) {
        detector.reset()
        if userDisconnected { status = .manual; return }
        status = .reconnecting
        message = "Scale disconnected — reconnecting. Keep weighing manually; nothing is captured from a stale stream."
        central.connect(p, options: nil)   // pending connect does not time out; it completes when the scale returns
    }
}

extension ScaleConnection: CBPeripheralDelegate {
    func peripheral(_ p: CBPeripheral, didDiscoverServices error: Error?) {
        let services = p.services ?? []
        if services.contains(where: { $0.uuid == Self.openService }) { family = .timemoreOpen }
        else if services.contains(where: { $0.uuid == Self.legacyService }) { family = .legacyCandidate }
        else { family = .unknown }
        for s in services { p.discoverCharacteristics(nil, for: s) }
    }

    func peripheral(_ p: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        for c in service.characteristics ?? [] {
            var props: [String] = []
            if c.properties.contains(.read) { props.append("read") }
            if c.properties.contains(.notify) { props.append("notify") }
            if c.properties.contains(.indicate) { props.append("indicate") }
            if c.properties.contains(.write) { props.append("write") }
            if c.properties.contains(.writeWithoutResponse) { props.append("writeNoResp") }
            gatt.append("\(service.uuid.uuidString) / \(c.uuid.uuidString) [\(props.joined(separator: ","))]")
            if [Self.disModel, Self.disFirmware, Self.disMaker].contains(c.uuid), c.properties.contains(.read) { p.readValue(for: c) }
            // Read-only subscription. No characteristic is ever written.
            if c.properties.contains(.notify) || c.properties.contains(.indicate) { p.setNotifyValue(true, for: c) }
        }
    }

    func peripheral(_ p: CBPeripheral, didUpdateValueFor c: CBCharacteristic, error: Error?) {
        guard let data = c.value else { return }
        let bytes = [UInt8](data)
        if c.uuid == Self.disModel { deviceInfo["model"] = String(decoding: bytes, as: UTF8.self); return }
        if c.uuid == Self.disFirmware { deviceInfo["firmware"] = String(decoding: bytes, as: UTF8.self); return }
        if c.uuid == Self.disMaker { deviceInfo["manufacturer"] = String(decoding: bytes, as: UTF8.self); return }
        if rawLogging {
            rawLog.append(RawPacket(at: Date(), characteristic: c.uuid.uuidString, hex: bytes.map { String(format: "%02x", $0) }.joined()))
            if rawLog.count > 2000 { rawLog.removeFirst(rawLog.count - 2000) }
        }
        guard family == .timemoreOpen, c.uuid == Self.openNotify else { return }
        for f in parser.feed(bytes) {
            frames += 1
            crcVariant = f.crcVariant.rawValue
            if parser.lockedVariant == nil && frames >= 5 { parser.lockedVariant = f.crcVariant }
            guard let w = TimemoreFrameParser.decodeWeight(f) else { continue }
            sequence += 1
            lastRaw = w.weightRaw
            lastPacketAt = Date()
            if let g = grams(fromRaw: w.weightRaw), let cal = calibration {
                detector.add(t: Date().timeIntervalSince1970, grams: g)
                onWeight?(nowMs(), g, connectedName ?? "Scale", cal.divisor, verified)
            }
        }
        crcFailures = parser.checksumFailures
    }
}
