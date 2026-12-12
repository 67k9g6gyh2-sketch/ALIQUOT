import Foundation

/// Per-field provenance codes. Must match core.js `PROV`.
public enum Prov {
    public static let observedBLE = "observed_ble"
    public static let observedManual = "observed_manual"
    public static let sensorTime = "sensor_time"
    public static let measuredTDS = "measured_tds"
    public static let nominal = "nominal"
    public static let assumed = "assumed"
    public static let derived = "derived"
    public static let scenario = "scenario"
    public static let missing = "missing"
}

public enum CoreInfo {
    public static let coreVersion = "1.7.0"
    public static let schemaVersion = 1
    public static let eps = 1e-9
}

/// Milliseconds since the Unix epoch — the timestamp unit shared with the web edition.
public func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }

// MARK: - Stored session schema (v1). Mirrors what the web edition writes.

public struct CorrectedFrom: Codable, Equatable {
    public var valueGrams: Double
    public var recordedAt: Double?
}

public struct WeightRecord: Codable, Equatable {
    public var valueGrams: Double
    public var provenance: String
    public var recordedAt: Double?
    public var origin: String?
    public var deviceIdentifier: String?
    public var sensorChannel: String?
    public var streamSequence: Double?
    public var stabilityQuality: String?
    public var confirmationStatus: String?
    public var correctedFrom: CorrectedFrom?
    /// web 1.10: a stage total built from a planned amount plus unplanned pours
    public var baseNominal: Bool? = nil
    public var note: String? = nil

    public init(valueGrams: Double, provenance: String, recordedAt: Double? = nil, origin: String? = nil,
                deviceIdentifier: String? = nil, sensorChannel: String? = nil, streamSequence: Double? = nil,
                stabilityQuality: String? = nil, confirmationStatus: String? = nil, correctedFrom: CorrectedFrom? = nil) {
        self.valueGrams = valueGrams; self.provenance = provenance; self.recordedAt = recordedAt; self.origin = origin
        self.deviceIdentifier = deviceIdentifier; self.sensorChannel = sensorChannel; self.streamSequence = streamSequence
        self.stabilityQuality = stabilityQuality; self.confirmationStatus = confirmationStatus; self.correctedFrom = correctedFrom
    }
}

public struct RecipeRef: Codable, Equatable { public var id: String; public var name: String; public var version: String; public var note: String? }
public struct Bean: Codable, Equatable {
    public var name: String
    // web 1.10: the bean record (all optional, kept as entered)
    public var origin: String? = nil
    public var species: String? = nil
    public var variety: String? = nil
    public var process: String? = nil
    public var roastLevel: String? = nil
    public var roastDate: String? = nil
    public init(name: String) { self.name = name }
}
public struct Grinder: Codable, Equatable { public var name: String?; public var setting: String? }
public struct TempSetting: Codable, Equatable { public var value: Double?; public var provenance: String }
public struct Equipment: Codable, Equatable {
    public var grinder: Grinder
    public var dripper: String?
    public var filter: String?
    public var kettleTempC: TempSetting
    public var water: String?
    /// Conductivity-meter ppm of the brew water (web 1.10). Not comparable to refractometric coffee TDS.
    public var waterTdsPpm: Double? = nil
}

public struct StageEvents: Codable, Equatable {
    public var pourStartAt: Double?
    public var pourEndAt: Double?
    public var valveOpenAt: Double?
    public var flowStopAt: Double?
    public init(pourStartAt: Double? = nil, pourEndAt: Double? = nil, valveOpenAt: Double? = nil, flowStopAt: Double? = nil) {
        self.pourStartAt = pourStartAt; self.pourEndAt = pourEndAt; self.valveOpenAt = valveOpenAt; self.flowStopAt = flowStopAt
    }
}

public struct Stage: Codable, Equatable {
    public var id: String
    public var label: String
    public var kind: String              // "closed" | "open" | "percolation"
    public var waterTarget: Double
    public var holdSec: Double?
    public var holdUntilBrewClockSec: Double?
    public var stir: String
    public var water: WeightRecord?
    public var events: StageEvents
    public var vesselSwitches: [Double]
    public var fractionIds: [String]
    public var pulses: [Pulse]? = nil          // percolation: pour schedule (cumulative grams by time)
    public var switchAtSec: [Double]? = nil    // percolation: suggested vessel-switch times
    /// web 1.10: unplanned pours and a skipped stage, kept as recorded
    public var extraPours: JSONValue? = nil
    public var skipped: Bool? = nil
    /// web 1.11: cumulative server reading after this phase, and where an edited phase came from
    public var vesselReading: JSONValue? = nil
    public var added: Bool? = nil
    public var mergedFrom: [String]? = nil
    public var splitFrom: String? = nil
}

/// One pour in a percolation schedule: by `atSec` on the brew clock, pour until `toGrams` in total.
public struct Pulse: Codable, Equatable {
    public var atSec: Double
    public var toGrams: Double
    public var label: String?
    public var tare: Bool?
    public init(atSec: Double, toGrams: Double, label: String? = nil, tare: Bool? = nil) { self.atSec = atSec; self.toGrams = toGrams; self.label = label; self.tare = tare }
}

public struct LedgerTransaction: Codable, Equatable {
    public var id: String?
    public var type: String              // "sample" | "loss"
    public var grams: Double
    public var at: Double?
    public var note: String?
    /// web 1.10: tasting | refractometer | spill | transfer | discard | other
    public var reason: String? = nil
}

/// Refractometer details behind a measured TDS (DiFluid R2 Extract). Absent fields are omitted, never null.
public struct RefractometerReading: Codable, Equatable {
    public var device: String
    public var origin: String            // "manual" | "bluetooth"
    public var mode: String              // "single" | "average"
    public var tdsPercent: [Double]      // each reading as shown (% TDS); the stored value is their mean
    public var sampleTempC: Double?
    public var prismTempC: Double?
    public var refractiveIndex: Double?
    public var sampleGrams: Double?
    public var zeroedAt: Double?
    public var serial: String?
    public var model: String?
    public var firmware: String?

    public var mean: Double { tdsPercent.isEmpty ? .nan : tdsPercent.reduce(0, +) / Double(tdsPercent.count) }
    /// Sample standard deviation, summed in the same order as the web edition.
    public var sd: Double? {
        guard tdsPercent.count > 1 else { return nil }
        let m = mean
        return (tdsPercent.map { ($0 - m) * ($0 - m) }.reduce(0, +) / Double(tdsPercent.count - 1)).squareRoot()
    }
}

public struct Concentration: Codable, Equatable {
    public var value: Double?            // decimal mass fraction
    public var provenance: String
    public var instrument: String?
    public var recordedAt: Double?
    public var reading: RefractometerReading? = nil
    public static let missing = Concentration(value: nil, provenance: Prov.missing, instrument: nil, recordedAt: nil)
}

public struct Fraction: Codable, Equatable {
    public var id: String
    public var label: String
    public var stageId: String
    public var collected: WeightRecord?
    public var transactions: [LedgerTransaction]
    public var concentration: Concentration
    /// web 1.11: one vessel filled by several phases (main + late wash), collected straight into a cup
    public var stageIds: [String]? = nil
    public var shared: Bool? = nil
    public var directToCup: String? = nil
}

public struct SelectionSpec: Codable, Equatable {
    public var mode: String              // "percent" | "grams"
    public var value: Double
    public init(mode: String, value: Double) { self.mode = mode; self.value = value }
}

public struct BypassPlanItem: Codable, Equatable {
    public var id: String
    public var label: String
    public var grams: Double
    public var nominalTempC: Double?
}

public struct MixStep: Codable, Equatable {
    public var kind: String              // "fraction" | "bypass"
    public var ref: String
    public var targetGrams: Double?
    public var reading: Double
    public var actualGrams: Double
    public var at: Double
    public var provenance: String
    public var readingDiscrepancyGrams: Double?
    /// web 1.11: logged automatically because the server is the cup
    public var direct: Bool? = nil
}

public struct Allocation: Codable, Equatable {
    public var fractionId: String
    public var grams: Double
    public var spec: SelectionSpec?
    public var at: Double?
    public var edited: Bool? = nil
    public var direct: Bool? = nil
}

public struct BypassStream: Codable, Equatable {
    public var id: String
    public var label: String
    public var grams: Double
    public var tempC: Double?
    public var nominalTempC: Double?
    public var tempProvenance: String?
    public var at: Double?
}

public struct OtherAddition: Codable, Equatable {
    public var id: String?
    public var label: String?
    public var grams: Double
    public var solidsGrams: Double?
    /// web 1.10: an aliquot taken from another cup
    public var solidsBasis: String? = nil
    public var beverageYieldPercent: Double? = nil
    public var sourceCupId: String? = nil
    public var sourceStateId: String? = nil
}

public struct Reconciliation: Codable, Equatable { public var type: String; public var at: Double? }
public struct MeasuredTDS: Codable, Equatable {
    public var value: Double
    public var provenance: String
    public var instrument: String?
    public var recordedAt: Double?
    public var reading: RefractometerReading? = nil
}
public struct Compensation: Codable, Equatable { public var grams: Double; public var note: String? }

public struct Cup: Codable, Equatable {
    public var id: String
    public var label: String
    public var code: String?
    public var plan: [String: SelectionSpec]
    public var order: [String]
    public var bypassPlan: [BypassPlanItem]
    public var steps: [MixStep]
    public var allocations: [Allocation]
    public var bypass: [BypassStream]
    public var other: [OtherAddition]
    public var measuredFinalMass: WeightRecord?
    public var reconciliation: Reconciliation?
    public var measuredCupTds: MeasuredTDS?
    public var blendedAt: Double?
    public var fixedTargets: [String: Double]?
    public var compensation: Compensation?
    public var condition: String?
    /// Blend Designer settings of a cup (web 1.9): kept as-is so records survive web → native → web.
    public var design: JSONValue? = nil
    /// Changes after mixing (web 1.10): water added, coffee returned or removed, each with its own readings.
    public var mods: JSONValue? = nil
    public var measuredTempC: Double? = nil
    /// web 1.11: fixed-output target (beverage grams) and bloom-titration settings
    public var output: JSONValue? = nil
}

public struct ScenarioSettings: Codable, Equatable {
    public var enabled: Bool
    public var yieldPercent: Double?
    public var weights: [String: Double?]
    public var label: String?
}

public struct Tasting: Codable, Equatable {
    public var id: String
    public var cupId: String?
    public var fractionId: String?
    public var at: Double
    public var round: Double?
    public var nominalTempC: Double?
    public var measuredTempC: Double?
    public var minutesSinceBlend: Double?
    public var blindCode: String?
    public var intensity: [String: Double]
    public var liking: Double?
    public var descriptors: [String]
    public var note: String?
    // web 1.10: pleasantness kept apart from intensity; the cup state tasted; "room" rounds
    public var quality: [String: Double]? = nil
    public var stateId: String? = nil
    public var roundLabel: String? = nil
    public var mode: String? = nil
}

public struct PreferenceCode: Codable, Equatable { public var cupId: String; public var code: String? }
public struct Preference: Codable, Equatable {
    public var id: String
    public var at: Double
    public var round: Double?
    public var preferredCupId: String?
    public var codes: [PreferenceCode]?
    public var roundLabel: String? = nil
}

public struct LogEntry: Codable, Equatable {
    public var at: Double
    public var type: String
    public var detail: JSONValue?
}

public struct Session: Codable, Equatable, Identifiable {
    public var id: String
    public var schemaVersion: Int
    public var edition: String?
    public var appVersion: String?
    public var coreVersion: String?
    public var createdAt: Double
    public var updatedAt: Double
    public var status: String            // brewing | mixing | tasting | complete
    public var starred: Bool
    public var recipe: RecipeRef
    public var bean: Bean
    public var dose: WeightRecord
    public var equipment: Equipment
    public var brewStartAt: Double?
    public var stages: [Stage]
    public var stageIndex: Int
    public var fractions: [Fraction]
    public var cups: [Cup]
    public var scenario: ScenarioSettings
    public var tastings: [Tasting]
    public var preferences: [Preference]
    public var temps: [String: Double?]
    public var log: [LogEntry]
    public var notes: String
    public var experiment: JSONValue?
    /// Every scale reading taken while the brew ran (Bluetooth scale), for pour detection. Absent without a scale.
    public var scaleTrace: ScaleTrace? = nil
    /// The brew this one repeats ("Repeat this brew", web 1.9).
    public var repeatOf: String? = nil
    /// web 1.10 lab notebook: edit history (each change with the value it replaced), tags, conclusion, copy origin.
    public var revisions: JSONValue? = nil
    public var tags: [String]? = nil
    public var conclusion: String? = nil
    public var duplicateOf: String? = nil

    enum CodingKeys: String, CodingKey {
        case id, schemaVersion, edition, appVersion, coreVersion, createdAt, updatedAt, status, starred, recipe, bean, dose,
             equipment, brewStartAt, stages, stageIndex, fractions, cups, scenario, tastings, preferences, temps, log, notes, experiment, scaleTrace, repeatOf,
             revisions, tags, conclusion, duplicateOf
    }

    public init(id: String, schemaVersion: Int, edition: String?, appVersion: String?, coreVersion: String?, createdAt: Double,
                updatedAt: Double, status: String, starred: Bool, recipe: RecipeRef, bean: Bean, dose: WeightRecord,
                equipment: Equipment, brewStartAt: Double?, stages: [Stage], stageIndex: Int, fractions: [Fraction], cups: [Cup],
                scenario: ScenarioSettings, tastings: [Tasting], preferences: [Preference], temps: [String: Double?],
                log: [LogEntry], notes: String, experiment: JSONValue?) {
        self.id = id; self.schemaVersion = schemaVersion; self.edition = edition; self.appVersion = appVersion
        self.coreVersion = coreVersion; self.createdAt = createdAt; self.updatedAt = updatedAt; self.status = status
        self.starred = starred; self.recipe = recipe; self.bean = bean; self.dose = dose; self.equipment = equipment
        self.brewStartAt = brewStartAt; self.stages = stages; self.stageIndex = stageIndex; self.fractions = fractions
        self.cups = cups; self.scenario = scenario; self.tastings = tastings; self.preferences = preferences
        self.temps = temps; self.log = log; self.notes = notes; self.experiment = experiment
    }

    /// Tolerant decoding: arrays and optional blocks that an older or partial export omits get defaults.
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        schemaVersion = try c.decodeIfPresent(Int.self, forKey: .schemaVersion) ?? 1
        edition = try c.decodeIfPresent(String.self, forKey: .edition)
        appVersion = try c.decodeIfPresent(String.self, forKey: .appVersion)
        coreVersion = try c.decodeIfPresent(String.self, forKey: .coreVersion)
        createdAt = try c.decode(Double.self, forKey: .createdAt)
        updatedAt = try c.decodeIfPresent(Double.self, forKey: .updatedAt) ?? createdAt
        status = try c.decodeIfPresent(String.self, forKey: .status) ?? "complete"
        starred = try c.decodeIfPresent(Bool.self, forKey: .starred) ?? false
        recipe = try c.decode(RecipeRef.self, forKey: .recipe)
        bean = try c.decodeIfPresent(Bean.self, forKey: .bean) ?? Bean(name: "")
        dose = try c.decode(WeightRecord.self, forKey: .dose)
        equipment = try c.decode(Equipment.self, forKey: .equipment)
        brewStartAt = try c.decodeIfPresent(Double.self, forKey: .brewStartAt)
        stages = try c.decodeIfPresent([Stage].self, forKey: .stages) ?? []
        stageIndex = try c.decodeIfPresent(Int.self, forKey: .stageIndex) ?? 0
        fractions = try c.decodeIfPresent([Fraction].self, forKey: .fractions) ?? []
        cups = try c.decodeIfPresent([Cup].self, forKey: .cups) ?? []
        scenario = try c.decodeIfPresent(ScenarioSettings.self, forKey: .scenario)
            ?? ScenarioSettings(enabled: false, yieldPercent: nil, weights: [:], label: nil)
        tastings = try c.decodeIfPresent([Tasting].self, forKey: .tastings) ?? []
        preferences = try c.decodeIfPresent([Preference].self, forKey: .preferences) ?? []
        temps = try c.decodeIfPresent([String: Double?].self, forKey: .temps) ?? [:]
        log = try c.decodeIfPresent([LogEntry].self, forKey: .log) ?? []
        notes = try c.decodeIfPresent(String.self, forKey: .notes) ?? ""
        experiment = try c.decodeIfPresent(JSONValue.self, forKey: .experiment)
        scaleTrace = try c.decodeIfPresent(ScaleTrace.self, forKey: .scaleTrace)
        repeatOf = try c.decodeIfPresent(String.self, forKey: .repeatOf)
        revisions = try c.decodeIfPresent(JSONValue.self, forKey: .revisions)
        tags = try c.decodeIfPresent([String].self, forKey: .tags)
        conclusion = try c.decodeIfPresent(String.self, forKey: .conclusion)
        duplicateOf = try c.decodeIfPresent(String.self, forKey: .duplicateOf)
    }
}

/// Raw weight stream of a brew: samples are [milliseconds from startedAt, grams]. Same shape as the web edition.
public struct ScaleTrace: Codable, Equatable {
    public var startedAt: Double
    public var source: String?
    public var device: String?
    public var `protocol`: String?
    public var divisor: Double?
    public var verified: Bool?
    public var samples: [[Double]]
    public init(startedAt: Double, source: String? = "ble", device: String? = nil, protocol p: String? = "timemore-open", divisor: Double? = nil,
                verified: Bool? = nil, samples: [[Double]] = []) {
        self.startedAt = startedAt; self.source = source; self.device = device; self.protocol = p; self.divisor = divisor
        self.verified = verified; self.samples = samples
    }
}
