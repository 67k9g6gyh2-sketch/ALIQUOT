import Foundation

// Export / import / merge / CSV — byte-compatible with the web edition's journal files.

public enum Journal {
    public static let format = "aliquot-journal"

    public static let dictionary: JSONValue = .object([
        "units": .object([
            "mass": .string("g"), "temperature": .string("°C"),
            "time": .string("ms since Unix epoch (timestamps) / s (durations)"),
            "concentration": .string("decimal mass fraction (0.015 = 1.5 % TDS)")
        ]),
        "provenance": .object([
            "observed_ble": .string("Weight decoded from a verified Bluetooth scale stream"),
            "observed_manual": .string("Weight read from the scale display and entered by the user"),
            "sensor_time": .string("Timestamp captured by the app when the user tapped"),
            "measured_tds": .string("Coffee-specific TDS measured with an instrument"),
            "nominal": .string("Recipe target or device setting, not a measurement"),
            "assumed": .string("User-declared assumption"),
            "derived": .string("Computed only from measured inputs"),
            "scenario": .string("Computed from at least one assumption — NOT MEASURED"),
            "missing": .string("Not recorded")
        ]),
        "modes": .object([
            "observed-mass-only": .string("No coffee TDS known; masses only"),
            "scenario": .string("Hypothetical solids allocation"),
            "measured": .string("Every collected fraction has measured TDS")
        ])
    ])

    public static func buildExport(sessions: [Session], legacy: [JSONValue], waters: JSONValue?, appVersion: String,
                                   exportedAt: Date = Date()) throws -> JSONValue {
        var payload: [String: JSONValue] = [
            "sessions": .array(try sessions.map { try JSONValue.from($0) }),
            "legacy": .array(legacy)
        ]
        if let w = waters { payload["waters"] = w }
        let p = JSONValue.object(payload)
        let sum = CanonicalJSON.sha256Hex(try CanonicalJSON.string(p))
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return .object([
            "format": .string(format),
            "schemaVersion": .number(Double(CoreInfo.schemaVersion)),
            "coreVersion": .string(CoreInfo.coreVersion),
            "edition": .string("ios"),
            "appVersion": .string(appVersion),
            "exportedAt": .string(iso.string(from: exportedAt)),
            "dictionary": dictionary,
            "checksum": .object(["algorithm": .string("SHA-256"), "over": .string("canonicalJSON(payload)"), "value": .string(sum)]),
            "payload": p
        ])
    }

    public static func encodeFile(_ v: JSONValue) throws -> Data {
        let enc = JSONEncoder()
        enc.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        return try enc.encode(v)
    }

    public struct ImportCheck {
        public let ok: Bool
        public let legacy: Bool
        public let problems: [String]
        public let sessions: [JSONValue]
        public let legacyRecords: [JSONValue]
    }

    /// Dry-run validation. Never mutates anything.
    public static func validateImport(_ v: JSONValue) -> ImportCheck {
        var problems: [String] = []
        guard case .object = v else { return ImportCheck(ok: false, legacy: false, problems: ["Not a JSON object"], sessions: [], legacyRecords: []) }
        guard v["format"]?.stringValue == format else {
            return ImportCheck(ok: false, legacy: true, problems: ["Not an ALIQUOT export. It can be archived verbatim as a legacy record."], sessions: [], legacyRecords: [])
        }
        if let sv = v["schemaVersion"]?.doubleValue {
            if sv > Double(CoreInfo.schemaVersion) { problems.append("Export uses schema \(Int(sv)); this app understands up to \(CoreInfo.schemaVersion). Update the app first.") }
        } else { problems.append("Missing schemaVersion") }
        let sessions = v["payload"]?["sessions"]?.arrayValue
        if sessions == nil { problems.append("payload.sessions missing") }
        if v["checksum"]?["algorithm"]?.stringValue != "SHA-256" {
            problems.append("Checksum missing")
        } else if let p = v["payload"] {
            if let text = try? CanonicalJSON.string(p) {
                if CanonicalJSON.sha256Hex(text) != v["checksum"]?["value"]?.stringValue { problems.append("Checksum mismatch — file was altered or damaged") }
            } else { problems.append("Payload contains invalid numbers") }
        }
        var ids = Set<String>()
        for s in sessions ?? [] {
            guard let id = s["id"]?.stringValue else { problems.append("A session has no id"); continue }
            if ids.contains(id) { problems.append("Duplicate session id \(id)") }
            ids.insert(id)
            if let sv = s["schemaVersion"]?.doubleValue, sv > Double(CoreInfo.schemaVersion) { problems.append("Session \(id) uses newer schema \(Int(sv))") }
        }
        return ImportCheck(ok: problems.isEmpty, legacy: false, problems: problems, sessions: sessions ?? [],
                           legacyRecords: v["payload"]?["legacy"]?.arrayValue ?? [])
    }

    public struct MergePlan {
        public var add: [Session] = []
        public var skip: [String] = []
        public var conflicts: [Session] = []
        public var undecodable: [String] = []
    }

    /// New ids are added; identical content skipped; different content kept as a separate conflict copy.
    public static func planMerge(existing: [Session], incoming: [JSONValue]) -> MergePlan {
        var plan = MergePlan()
        var byId: [String: String] = [:]
        for s in existing {
            if let j = try? JSONValue.from(s), let c = try? CanonicalJSON.string(j.strippingNulls()) { byId[s.id] = c }
        }
        for raw in incoming {
            let id = raw["id"]?.stringValue ?? "?"
            guard let s = try? raw.decode(Session.self) else { plan.undecodable.append(id); continue }
            let c = (try? CanonicalJSON.string(raw.strippingNulls())) ?? ""
            if let cur = byId[s.id] {
                if cur == c { plan.skip.append(s.id) } else { plan.conflicts.append(s) }
            } else { plan.add.append(s) }
        }
        return plan
    }

    // MARK: CSV (same columns as the web edition)

    public static let csvColumns: [(String, String)] = [
        ("session_id", "Session identifier"), ("created_at", "ISO time the brew started"), ("recipe", "Recipe name and version"),
        ("bean", "Bean"), ("dose_g", "Dry coffee dose (g)"), ("dose_provenance", "Provenance of dose"),
        ("fraction", "Fraction id (E/M/L…)"), ("collected_g", "Collected mass (g)"), ("collected_provenance", "Provenance of collected mass"),
        ("sampled_g", "Tasting samples removed (g)"), ("lost_g", "Transfer/spill loss (g)"), ("selected_g", "Grams of this fraction in cup 1"),
        ("actual_hold_s", "Measured hold, pour end → valve open (s)"), ("drawdown_s", "Valve open → flow stop (s)"),
        ("fraction_tds_percent", "Fraction TDS (%) — measured or scenario"), ("fraction_tds_provenance", "measured_tds / scenario / missing"),
        ("bypass_g", "Bypass water in cup 1 (g)"), ("cup_model_mass_g", "Cup 1 mass from logged streams (g)"),
        ("cup_measured_mass_g", "Cup 1 weighed mass (g)"), ("cup_mass_status", "Final mass reconciliation status"),
        ("cup_tds_percent", "Cup 1 TDS (%) — blank unless measured or scenario"), ("served_yield_percent", "Delivered solids ÷ dose (%)"),
        ("strength_provenance", "derived (from measured) / scenario / blank"), ("liking_best", "Highest overall liking (1–9) recorded for cup 1"),
        ("fraction_tds_instrument", "Instrument for the fraction TDS"), ("fraction_tds_readings", "Number of readings averaged for the fraction TDS"),
        ("fraction_tds_sd", "Standard deviation of those readings (% TDS)"), ("fraction_sample_temp_c", "Sample temperature reported or entered (°C)"),
        ("cup_measured_tds_percent", "Cup 1 TDS read directly from the cup (%)"), ("cup_tds_instrument", "Instrument for the cup reading"),
        ("cup_tds_readings", "Number of readings averaged for the cup"), ("cup_tds_sd", "Standard deviation of the cup readings (% TDS)"),
        ("cup_vs_fractions_pp", "Cup reading minus the TDS its measured fractions predict (percentage points)")
    ]

    static func cell(_ v: Any?) -> String {
        var s = ""
        if let d = v as? Double { s = (try? CanonicalJSON.number(d)) ?? "" }
        else if let t = v as? String { s = t }
        else if let i = v as? Int { s = String(i) }
        if s.contains(",") || s.contains("\"") || s.contains("\n") || s.contains("\r") {
            return "\"" + s.replacingOccurrences(of: "\"", with: "\"\"") + "\""
        }
        return s
    }

    public static func csv(_ sessions: [Session]) -> String {
        var lines = [csvColumns.map { $0.0 }.joined(separator: ",")]
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        for s in sessions {
            let cup = s.cups.first
            let ev = cup.flatMap { evaluate(s, cupId: $0.id) }
            let inv = inventory(s)
            let likings = s.tastings.filter { cup == nil || $0.cupId == cup!.id }.compactMap { $0.liking }
            for f in s.fractions {
                let st = s.stages.first { $0.id == f.stageId }
                let tm = st.map { stageTiming($0, nowMs: nowMs(), brewStartAt: s.brewStartAt) }
                let evF = ev?.solids?.perFraction.first { $0.id == f.id }
                var fTds: Double? = nil
                var fProv = "missing"
                if f.concentration.provenance == Prov.measuredTDS, let v = f.concentration.value { fTds = v * 100; fProv = "measured_tds" }
                else if ev?.mode == .scenario, let c = evF?.concentration { fTds = c * 100; fProv = "scenario" }
                let selected = cup?.allocations.filter { $0.fractionId == f.id }.reduce(0.0) { $0 + $1.grams }
                let row: [Any?] = [
                    s.id, iso.string(from: Date(timeIntervalSince1970: s.createdAt / 1000)), s.recipe.name, s.bean.name,
                    s.dose.valueGrams, s.dose.provenance, f.id, f.collected?.valueGrams, f.collected?.provenance,
                    inv[f.id]?.sampled, inv[f.id]?.lost, selected, tm?.actualHoldSec, tm?.drawdownSec, fTds, fProv,
                    ev?.masses.bypassGrams, ev?.masses.modelMass, ev?.masses.measuredFinalMass, ev?.masses.finalMassStatus,
                    ev?.strength?.cupTdsPercent, ev?.strength?.servedYieldPercent, ev?.strength?.provenance, likings.max()
                ]
                let fc: Concentration? = f.concentration.provenance == Prov.measuredTDS ? f.concentration : nil
                let fr = fc?.reading
                let cr = cup?.measuredCupTds?.reading
                let more: [Any?] = [
                    fc.map { $0.instrument ?? "" } ?? "", fr.map { $0.tdsPercent.count }, fr?.sd, fr?.sampleTempC,
                    cup?.measuredCupTds.map { $0.value * 100 }, cup?.measuredCupTds.map { $0.instrument ?? "" } ?? "", cr.map { $0.tdsPercent.count }, cr?.sd,
                    ev?.measuredCup?.residualPercentPoints
                ]
                lines.append((row + more).map { cell($0) }.joined(separator: ","))
            }
        }
        return lines.joined(separator: "\r\n") + "\r\n"
    }

    public static func csvDictionary() -> String {
        (["column,description"] + csvColumns.map { "\($0.0),\(cell($0.1))" }).joined(separator: "\r\n") + "\r\n"
    }
}
