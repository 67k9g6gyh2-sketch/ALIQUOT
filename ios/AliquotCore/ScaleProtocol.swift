import Foundation

// Pure (no CoreBluetooth) scale protocol logic so it can be tested on any Mac.
//
// TIMEMORE open-scale-protocol v1.0.3 (official repository, DOT TES017):
//   service 0xFFF0 · notify 0xFFF1 · write-without-response 0xFFF2
//   frame: A5 5A | opcode(1) | cmd(1) | length(2, big-endian, payload only) | payload | CRC-16(2)
//   CRC: poly 0x8005, init 0xFFFF — reflection and CRC byte order are NOT stated, so all four
//   plausible variants are accepted and the matching one is recorded.
//   weight notify: opcode 0x01, cmd 0x01, payload 9 bytes: Int32 BE weight, Int16 BE flow,
//   UInt16 BE timer (s), UInt8 overload. Weight scale factor/unit NOT stated → raw counts until
//   the user confirms a calibration against the scale's own display.
//
// Nothing here may be used to WRITE to a scale in v1.0 (tare/timer stay disabled).

public enum CRC16 {
    /// Reflected 0x8005 (0xA001), init 0xFFFF — "CRC-16/MODBUS". Check("123456789") = 0x4B37.
    public static func modbus(_ bytes: [UInt8]) -> UInt16 {
        var crc: UInt16 = 0xFFFF
        for b in bytes {
            crc ^= UInt16(b)
            for _ in 0..<8 { crc = (crc & 1) != 0 ? (crc >> 1) ^ 0xA001 : crc >> 1 }
        }
        return crc
    }
    /// Non-reflected 0x8005, init 0xFFFF — "CRC-16/CMS". Check("123456789") = 0xAEE7.
    public static func cms(_ bytes: [UInt8]) -> UInt16 {
        var crc: UInt16 = 0xFFFF
        for b in bytes {
            crc ^= UInt16(b) << 8
            for _ in 0..<8 { crc = (crc & 0x8000) != 0 ? (crc << 1) ^ 0x8005 : crc << 1 }
        }
        return crc
    }
}

public enum CRCVariant: String, Codable, CaseIterable {
    case modbusBE = "modbus-be", modbusLE = "modbus-le", cmsBE = "cms-be", cmsLE = "cms-le"

    func matches(body: [UInt8], hi: UInt8, lo: UInt8) -> Bool {
        let crc: UInt16
        switch self {
        case .modbusBE, .modbusLE: crc = CRC16.modbus(body)
        case .cmsBE, .cmsLE: crc = CRC16.cms(body)
        }
        let first = UInt8(crc >> 8), second = UInt8(crc & 0xFF)
        switch self {
        case .modbusBE, .cmsBE: return hi == first && lo == second
        case .modbusLE, .cmsLE: return hi == second && lo == first
        }
    }
}

public struct TimemoreFrame: Equatable {
    public let opcode: UInt8
    public let cmd: UInt8
    public let payload: [UInt8]
    public let crcVariant: CRCVariant
}

public struct TimemoreWeightPacket: Equatable {
    public let weightRaw: Int32
    public let flowRaw: Int16
    public let timerSec: UInt16
    public let overload: Bool
}

/// Streaming frame parser: handles fragmented notifications, resynchronises after garbage, counts CRC failures.
public struct TimemoreFrameParser {
    public private(set) var buffer: [UInt8] = []
    public private(set) var checksumFailures = 0
    public private(set) var discardedBytes = 0
    public var lockedVariant: CRCVariant? = nil
    public static let maxPayload = 64

    public init() {}

    public mutating func feed(_ bytes: [UInt8]) -> [TimemoreFrame] {
        buffer.append(contentsOf: bytes)
        var frames: [TimemoreFrame] = []
        while true {
            // find header A5 5A
            guard let start = headerIndex() else {
                let keep = buffer.last == 0xA5 ? 1 : 0
                discardedBytes += buffer.count - keep
                buffer = keep == 1 ? [0xA5] : []
                break
            }
            if start > 0 { discardedBytes += start; buffer.removeFirst(start) }
            guard buffer.count >= 6 else { break }
            let len = Int(buffer[4]) << 8 | Int(buffer[5])
            if len > Self.maxPayload { buffer.removeFirst(1); discardedBytes += 1; continue }
            let total = 6 + len + 2
            guard buffer.count >= total else { break }
            let body = Array(buffer[0..<(6 + len)])
            let hi = buffer[6 + len], lo = buffer[7 + len]
            let candidates = lockedVariant.map { [$0] } ?? CRCVariant.allCases
            if let v = candidates.first(where: { $0.matches(body: body, hi: hi, lo: lo) }) {
                frames.append(TimemoreFrame(opcode: body[2], cmd: body[3], payload: Array(body[6...].prefix(len)), crcVariant: v))
                buffer.removeFirst(total)
            } else {
                checksumFailures += 1
                buffer.removeFirst(1); discardedBytes += 1
            }
        }
        return frames
    }

    private func headerIndex() -> Int? {
        guard buffer.count >= 2 else { return nil }
        for i in 0..<(buffer.count - 1) where buffer[i] == 0xA5 && buffer[i + 1] == 0x5A { return i }
        return nil
    }

    public static func decodeWeight(_ f: TimemoreFrame) -> TimemoreWeightPacket? {
        guard f.opcode == 0x01, f.cmd == 0x01, f.payload.count == 9 else { return nil }
        let p = f.payload
        let w = UInt32(p[0]) << 24 | UInt32(p[1]) << 16 | UInt32(p[2]) << 8 | UInt32(p[3])
        let fl = UInt16(p[4]) << 8 | UInt16(p[5])
        let t = UInt16(p[6]) << 8 | UInt16(p[7])
        return TimemoreWeightPacket(weightRaw: Int32(bitPattern: w), flowRaw: Int16(bitPattern: fl), timerSec: t, overload: p[8] != 0)
    }

    /// Command frame builder — for tests and future, hardware-verified use only. Not called by the app in v1.0.
    public static func commandFrame(cmd: UInt8, payload: [UInt8], variant: CRCVariant) -> [UInt8] {
        let body: [UInt8] = [0xA5, 0x5A, 0x03, cmd, UInt8(payload.count >> 8), UInt8(payload.count & 0xFF)] + payload
        let crc: UInt16 = (variant == .modbusBE || variant == .modbusLE) ? CRC16.modbus(body) : CRC16.cms(body)
        let be = variant == .modbusBE || variant == .cmsBE
        return body + (be ? [UInt8(crc >> 8), UInt8(crc & 0xFF)] : [UInt8(crc & 0xFF), UInt8(crc >> 8)])
    }
}

/// Raw counts → grams. The divisor is unknown until the user confirms it against the scale display.
public enum ScaleCalibration {
    public static let candidateDivisors: [Double] = [1, 10, 100, 1000]

    /// Picks the divisor whose conversion matches what the user reads on the display (within tolerance).
    public static func inferDivisor(raw: Int32, displayedGrams: Double, toleranceGrams: Double = 0.15) -> Double? {
        guard displayedGrams.isFinite, abs(displayedGrams) >= 1 else { return nil }
        let matches = candidateDivisors.filter { abs(Double(raw) / $0 - displayedGrams) <= toleranceGrams }
        return matches.count == 1 ? matches[0] : nil
    }
}

/// Stable-weight detection. Window, tolerance and staleness are PROVISIONAL defaults — to be tuned from
/// recorded traces of the actual scale, not claimed optimal.
public struct StableWeightDetector {
    public struct Sample: Equatable { public let t: Double; public let grams: Double }
    public var windowSec: Double
    public var toleranceGrams: Double
    public var minSamples: Int
    public var staleAfterSec: Double
    public private(set) var samples: [Sample] = []

    public init(windowSec: Double = 1.0, toleranceGrams: Double = 0.2, minSamples: Int = 5, staleAfterSec: Double = 2.0) {
        self.windowSec = windowSec; self.toleranceGrams = toleranceGrams; self.minSamples = minSamples; self.staleAfterSec = staleAfterSec
    }

    public mutating func add(t: Double, grams: Double) {
        guard grams.isFinite, t.isFinite else { return }
        if let last = samples.last, t < last.t { samples.removeAll() }    // clock went backwards → restart
        samples.append(Sample(t: t, grams: grams))
        samples.removeAll { $0.t < t - windowSec * 3 }
    }

    public mutating func reset() { samples.removeAll() }

    public enum State: Equatable { case none, stale(last: Double), moving(last: Double), stable(grams: Double) }

    public func state(now: Double) -> State {
        guard let last = samples.last else { return .none }
        if now - last.t > staleAfterSec { return .stale(last: last.grams) }
        let window = samples.filter { $0.t >= last.t - windowSec }
        guard window.count >= minSamples,
              let lo = window.map({ $0.grams }).min(), let hi = window.map({ $0.grams }).max(),
              (window.last!.t - window.first!.t) >= windowSec * 0.8 else { return .moving(last: last.grams) }
        if hi - lo <= toleranceGrams {
            let mean = window.map { $0.grams }.reduce(0.0, +) / Double(window.count)
            return .stable(grams: mean)
        }
        return .moving(last: last.grams)
    }
}
