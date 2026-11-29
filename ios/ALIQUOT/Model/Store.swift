import Foundation

/// Durable on-device storage: one JSON file per session, written atomically.
/// Nothing is uploaded anywhere.
struct SessionStore {
    let root: URL

    init() {
        let base = (try? FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true))
            ?? FileManager.default.temporaryDirectory
        root = base.appendingPathComponent("ALIQUOT", isDirectory: true)
        try? FileManager.default.createDirectory(at: sessionsDir, withIntermediateDirectories: true)
    }

    var sessionsDir: URL { root.appendingPathComponent("sessions", isDirectory: true) }
    var settingsURL: URL { root.appendingPathComponent("settings.json") }
    var legacyURL: URL { root.appendingPathComponent("legacy.json") }

    private var encoder: JSONEncoder {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys]
        return e
    }

    func loadSessions() -> (sessions: [Session], unreadable: [String]) {
        var out: [Session] = []
        var bad: [String] = []
        let files = (try? FileManager.default.contentsOfDirectory(at: sessionsDir, includingPropertiesForKeys: nil)) ?? []
        for url in files where url.pathExtension == "json" {
            do {
                let data = try Data(contentsOf: url)
                out.append(try JSONDecoder().decode(Session.self, from: data))
            } catch {
                bad.append(url.lastPathComponent)   // left on disk untouched for recovery
            }
        }
        return (out.sorted { $0.createdAt > $1.createdAt }, bad)
    }

    func save(_ s: Session) throws {
        let data = try encoder.encode(s)
        try data.write(to: sessionsDir.appendingPathComponent("\(s.id).json"), options: [.atomic])
    }

    func delete(_ id: String) throws {
        let url = sessionsDir.appendingPathComponent("\(id).json")
        if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
    }

    func loadSettings() -> AppSettings {
        guard let data = try? Data(contentsOf: settingsURL), let s = try? JSONDecoder().decode(AppSettings.self, from: data) else { return AppSettings() }
        return s
    }

    func saveSettings(_ s: AppSettings) throws {
        try encoder.encode(s).write(to: settingsURL, options: [.atomic])
    }

    func loadLegacy() -> [JSONValue] {
        guard let data = try? Data(contentsOf: legacyURL), let v = try? JSONValue.parse(data), let a = v.arrayValue else { return [] }
        return a
    }

    func saveLegacy(_ items: [JSONValue]) throws {
        try Journal.encodeFile(.array(items)).write(to: legacyURL, options: [.atomic])
    }
}

struct WaterProfile: Codable, Equatable, Identifiable {
    var id: String
    var name: String
    var conductivityPpm: Double?
    var gh: String
    var kh: String
    var recipe: String
}

struct ScaleCalibrationRecord: Codable, Equatable {
    var divisor: Double
    var confirmations: [Double]      // displayed grams the user confirmed
    var firstConfirmedAt: Double
    var verified: Bool { Set(confirmations.map { Int($0) }).count >= 2 && (confirmations.max() ?? 0) - (confirmations.min() ?? 0) >= 10 }
}

struct AppSettings: Codable, Equatable {
    var seenWalkthrough = false
    var beans: [String] = []
    var waters: [WaterProfile] = []
    var lastBackupAt: Double? = nil
    var holdAlerts = true
    var bleRawLogging = false
    var scaleAuto = true           // start the clock and end pours from the scale

    init() {}

    enum CodingKeys: String, CodingKey { case seenWalkthrough, beans, waters, lastBackupAt, holdAlerts, bleRawLogging, scaleAuto }

    /// Missing keys (older settings files) fall back to defaults instead of discarding everything.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        seenWalkthrough = try c.decodeIfPresent(Bool.self, forKey: .seenWalkthrough) ?? false
        beans = try c.decodeIfPresent([String].self, forKey: .beans) ?? []
        waters = try c.decodeIfPresent([WaterProfile].self, forKey: .waters) ?? []
        lastBackupAt = try c.decodeIfPresent(Double.self, forKey: .lastBackupAt)
        holdAlerts = try c.decodeIfPresent(Bool.self, forKey: .holdAlerts) ?? true
        bleRawLogging = try c.decodeIfPresent(Bool.self, forKey: .bleRawLogging) ?? false
        scaleAuto = try c.decodeIfPresent(Bool.self, forKey: .scaleAuto) ?? true
    }
}
