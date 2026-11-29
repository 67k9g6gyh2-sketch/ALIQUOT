import Foundation

// Recipe templates. Must equal fixtures/recipes.json (generated from core.js) — enforced by RecipeTests.

public struct RecipeFraction: Codable, Equatable { public let id: String; public let label: String }

public struct RecipeStage: Codable, Equatable {
    public let id: String
    public let label: String
    public let kind: String
    public let waterGrams: Double
    public let holdSec: Double?
    public let holdUntilBrewClockSec: Double?
    public let stir: String
    public let fractions: [RecipeFraction]
    public let pulses: [Pulse]?
    public let switchAtSec: [Double]?
    init(_ id: String, _ label: String, _ kind: String, _ water: Double, hold: Double?, until: Double? = nil, stir: String = "none",
         pulses: [Pulse]? = nil, switchAtSec: [Double]? = nil, _ fractions: [RecipeFraction]) {
        self.id = id; self.label = label; self.kind = kind; self.waterGrams = water; self.holdSec = hold
        self.holdUntilBrewClockSec = until; self.stir = stir; self.fractions = fractions; self.pulses = pulses; self.switchAtSec = switchAtSec
    }
}

public struct RecipeGrinder: Codable, Equatable { public let name: String; public let setting: String }

public struct RecipeTemplate: Codable, Equatable, Identifiable {
    public let id: String
    public let name: String
    public let version: String
    public let primary: Bool?
    public let doseGrams: Double
    public let grinder: RecipeGrinder
    public let dripper: String
    public let filter: String
    public let kettleTempC: Double
    public let stages: [RecipeStage]
    public let blend: [String: SelectionSpec]
    public let blendOrder: [String]
    public let bypass: [BypassPlanItem]
    public let tasteAtC: [Double]
    public let note: String
}

private func f(_ id: String, _ label: String) -> RecipeFraction { RecipeFraction(id: id, label: label) }
private func pct(_ v: Double) -> SelectionSpec { SelectionSpec(mode: "percent", value: v) }
private func grams(_ v: Double) -> SelectionSpec { SelectionSpec(mode: "grams", value: v) }
private let room15 = BypassPlanItem(id: "room", label: "Room-temperature water", grams: 15, nominalTempC: nil)
private let hot30 = BypassPlanItem(id: "hot", label: "Hot water (~90 °C)", grams: 30, nominalTempC: 90)
private let zp6 = "1Zpresso ZP6 Special"

public enum Recipes {
    public static let all: [RecipeTemplate] = [
        RecipeTemplate(id: "v4.2", name: "V4.2 three-stage fractionation", version: "4.2", primary: true, doseGrams: 15,
                       grinder: RecipeGrinder(name: zp6, setting: "4.2"), dripper: "UFO V3 01 on Hario Switch base", filter: "UFO Type A",
                       kettleTempC: 94,
                       stages: [RecipeStage("E", "Early", "closed", 60, hold: 30, [f("E", "E — Early")]),
                                RecipeStage("M", "Middle", "closed", 80, hold: 120, stir: "standardized gentle stir", [f("M", "M — Middle")]),
                                RecipeStage("L", "Late", "closed", 40, hold: 30, [f("L", "L — Late")])],
                       blend: ["E": pct(65), "M": pct(100), "L": pct(100)], blendOrder: ["M", "L", "E"],
                       bypass: [room15, hot30], tasteAtC: [60, 45], note: "E 65 % is a trial setting, not a published optimum."),
        RecipeTemplate(id: "hytrac-p1", name: "HyTrac P1 percolation fractionation", version: "1", primary: nil, doseGrams: 15,
                       grinder: RecipeGrinder(name: zp6, setting: ""), dripper: "MAVO HyTrac (no-bypass cone)", filter: "V01 conical paper", kettleTempC: 94,
                       stages: [RecipeStage("P", "Percolation", "percolation", 210, hold: nil,
                                            pulses: [Pulse(atSec: 0, toGrams: 45, label: "Bloom"), Pulse(atSec: 35, toGrams: 130, label: "Second pour"),
                                                     Pulse(atSec: 65, toGrams: 210, label: "Last pour", tare: true)],
                                            switchAtSec: [55, 105],
                                            [f("E", "E — Early drips"), f("M", "M — Middle"), f("L", "L — Late drawdown")])],
                       blend: ["E": pct(65), "M": pct(100), "L": pct(100)], blendOrder: ["M", "L", "E"],
                       bypass: [room15], tasteAtC: [60, 45],
                       note: "Pure percolation with the V4.2 idea: collect E, M and L by time, hold back 35 % of E, return M and L whole, add 15 g bypass. Designed with the percolation model (a hypothesis): E ≈ 3 %, M ≈ 0.7 %, L ≈ 1.0 % TDS; cup ≈ 176 g at ≈ 1.17 % TDS. Start at your usual pour-over grind and adjust so the flow stops near 2:35. A trial setting, not a tested optimum."),
        RecipeTemplate(id: "v3.2", name: "V3.2 late-wash hybrid", version: "3.2", primary: nil, doseGrams: 15,
                       grinder: RecipeGrinder(name: zp6, setting: ""), dripper: "Hario Switch", filter: "", kettleTempC: 94,
                       stages: [RecipeStage("S1", "Closed immersion", "closed", 135, hold: nil, until: 120,
                                            [f("E", "Early (first ~20 g)"), f("N", "Next (~55 g)"), f("R", "Rest of drain")]),
                                RecipeStage("W", "Late wash (valve OPEN)", "open", 45, hold: nil, [f("W", "Late wash")])],
                       blend: ["E": grams(15), "N": pct(100), "R": pct(100), "W": pct(100)], blendOrder: ["N", "R", "W", "E"],
                       bypass: [room15, hot30], tasteAtC: [60],
                       note: "Single observational trial (Victrola Colombia Nohora Nelly): red apple / Italian plum. One brew, not causal proof. Which collected parts were returned besides 15 g early is not recorded in the dossier — edit before use."),
        RecipeTemplate(id: "v2.2", name: "V2.2 heavy-bypass", version: "2.2", primary: nil, doseGrams: 15,
                       grinder: RecipeGrinder(name: zp6, setting: ""), dripper: "", filter: "", kettleTempC: 94,
                       stages: [RecipeStage("S1", "Contact water", "closed", 135, hold: nil, [f("E", "Early (~20 g)"), f("R", "Rest")])],
                       blend: ["E": grams(15), "R": pct(100)], blendOrder: ["R", "E"],
                       bypass: [BypassPlanItem(id: "room", label: "Room-temperature water", grams: 30, nominalTempC: nil),
                                BypassPlanItem(id: "hot", label: "Hot water (~90 °C)", grams: 60, nominalTempC: 90)],
                       tasteAtC: [60], note: "Brew method differs from V4.2; hold time not recorded in the dossier — set yours."),
        RecipeTemplate(id: "two-pour", name: "Two-pour 60/40", version: "1", primary: nil, doseGrams: 15,
                       grinder: RecipeGrinder(name: zp6, setting: ""), dripper: "Hario Switch", filter: "", kettleTempC: 93,
                       stages: [RecipeStage("B", "Bloom (closed)", "closed", 30, hold: nil, []),
                                RecipeStage("P1", "Pour 1", "open", 117, hold: nil, []),
                                RecipeStage("P2", "Pour 2", "open", 78, hold: nil, [f("C", "Whole brew")])],
                       blend: ["C": pct(100)], blendOrder: ["C"], bypass: [], tasteAtC: [60],
                       note: "Bloom time not recorded in the dossier — the app waits for you rather than timing a guess."),
        RecipeTemplate(id: "fast", name: "Fast brew 12 g / 180 g", version: "1", primary: nil, doseGrams: 12,
                       grinder: RecipeGrinder(name: zp6, setting: ""), dripper: "", filter: "", kettleTempC: 93,
                       stages: [RecipeStage("P", "Pour", "open", 180, hold: nil, [f("C", "Whole brew")])],
                       blend: ["C": pct(100)], blendOrder: ["C"], bypass: [], tasteAtC: [60],
                       note: "Do not generalise to other beans. Some trials use a cooler final pour.")
    ]

    public static func template(_ id: String) -> RecipeTemplate? { all.first { $0.id == id } }

    public static func newCup(id: String, label: String, recipe r: RecipeTemplate, code: String? = nil) -> Cup {
        Cup(id: id, label: label, code: code, plan: r.blend, order: r.blendOrder, bypassPlan: r.bypass, steps: [], allocations: [],
            bypass: [], other: [], measuredFinalMass: nil, reconciliation: nil, measuredCupTds: nil, blendedAt: nil,
            fixedTargets: nil, compensation: nil, condition: nil)
    }

    public struct Setup: Equatable {
        public var recipeId: String
        public var bean: String
        public var dose: Double
        public var doseWeighed: Bool
        public var grinder: String
        public var setting: String
        public var dripper: String
        public var filter: String
        public var kettleC: Double?
        public var water: String
        public init(recipe r: RecipeTemplate) {
            recipeId = r.id; bean = ""; dose = r.doseGrams; doseWeighed = false; grinder = r.grinder.name
            setting = r.grinder.setting; dripper = r.dripper; filter = r.filter; kettleC = r.kettleTempC; water = ""
        }
    }

    /// Mirrors app.js sessionFromRecipe.
    public static func newSession(_ r: RecipeTemplate, setup: Setup, appVersion: String, id: String = UUID().uuidString.lowercased(), now t: Double = nowMs()) -> Session {
        let stages = r.stages.map { s in
            Stage(id: s.id, label: s.label, kind: s.kind, waterTarget: s.waterGrams, holdSec: s.holdSec,
                  holdUntilBrewClockSec: s.holdUntilBrewClockSec, stir: s.stir, water: nil, events: StageEvents(),
                  vesselSwitches: [], fractionIds: s.fractions.map { $0.id }, pulses: s.pulses, switchAtSec: s.pulses == nil ? nil : (s.switchAtSec ?? []))
        }
        var fractions: [Fraction] = []
        for s in r.stages {
            for fr in s.fractions {
                fractions.append(Fraction(id: fr.id, label: fr.label, stageId: s.id, collected: nil, transactions: [], concentration: .missing))
            }
        }
        return Session(id: id, schemaVersion: CoreInfo.schemaVersion, edition: "ios", appVersion: appVersion, coreVersion: CoreInfo.coreVersion,
                       createdAt: t, updatedAt: t, status: "brewing", starred: false,
                       recipe: RecipeRef(id: r.id, name: r.name, version: r.version, note: r.note), bean: Bean(name: setup.bean),
                       dose: WeightRecord(valueGrams: setup.dose, provenance: setup.doseWeighed ? Prov.observedManual : Prov.nominal, recordedAt: t),
                       equipment: Equipment(grinder: Grinder(name: setup.grinder, setting: setup.setting), dripper: setup.dripper,
                                            filter: setup.filter, kettleTempC: TempSetting(value: setup.kettleC, provenance: Prov.nominal), water: setup.water),
                       brewStartAt: nil, stages: stages, stageIndex: 0, fractions: fractions,
                       cups: [newCup(id: "cup1", label: "Cup", recipe: r)],
                       scenario: ScenarioSettings(enabled: false, yieldPercent: nil, weights: [:], label: ""),
                       tastings: [], preferences: [], temps: [:], log: [], notes: "", experiment: nil)
    }
}
