import Foundation

// Port of core.js: timing, temperature, mass balance, chart helpers, experiment planning and stats.

// MARK: - Stage timing (holds start at the END of the pour)

public enum StagePhase: String, Equatable { case pour, hold, openNow = "open-now", readyToOpen = "ready-to-open", draining, drained }

public struct StageTiming: Equatable {
    public var phase: StagePhase
    public var holdElapsedSec: Double? = nil
    public var holdRemainingSec: Double? = nil
    public var overrunSec: Double? = nil
    public var actualHoldSec: Double? = nil
    public var drainElapsedSec: Double? = nil
    public var drawdownSec: Double? = nil
    public var started: Bool? = nil        // percolation: first water poured
    public var elapsedSec: Double? = nil   // percolation: brew clock
    public var brewSec: Double? = nil      // percolation: first water → flow stopped
}

public func stageTiming(_ stage: Stage, nowMs: Double, brewStartAt: Double?) -> StageTiming {
    let e = stage.events
    if stage.kind == "percolation" {
        // Water and drip overlap: no hold, no valve. Clock runs from the first water.
        guard let start = e.pourStartAt else { return StageTiming(phase: .pour, started: false) }
        let elapsed = max(0, (nowMs - start) / 1000)
        guard let end = e.pourEndAt else { return StageTiming(phase: .pour, started: true, elapsedSec: elapsed) }
        guard let stop = e.flowStopAt else { return StageTiming(phase: .draining, drainElapsedSec: max(0, (nowMs - end) / 1000), elapsedSec: elapsed) }
        return StageTiming(phase: .drained, drawdownSec: (stop - end) / 1000, brewSec: (stop - start) / 1000)
    }
    var hold = stage.holdSec
    guard let pourEnd = e.pourEndAt else { return StageTiming(phase: .pour) }
    if hold == nil, let until = stage.holdUntilBrewClockSec, let start = brewStartAt {
        hold = max(0, until - (pourEnd - start) / 1000)
    }
    guard let open = e.valveOpenAt else {
        let elapsed = max(0, (nowMs - pourEnd) / 1000)
        guard let h = hold else { return StageTiming(phase: .readyToOpen, holdElapsedSec: elapsed) }
        let remaining = h - elapsed
        if remaining > 0 { return StageTiming(phase: .hold, holdElapsedSec: elapsed, holdRemainingSec: remaining) }
        return StageTiming(phase: .openNow, holdElapsedSec: elapsed, holdRemainingSec: 0, overrunSec: -remaining)
    }
    let actualHold = (open - pourEnd) / 1000
    guard let stop = e.flowStopAt else {
        return StageTiming(phase: .draining, actualHoldSec: actualHold, drainElapsedSec: max(0, (nowMs - open) / 1000))
    }
    return StageTiming(phase: .drained, actualHoldSec: actualHold, drawdownSec: (stop - open) / 1000)
}

// MARK: - Temperature (adiabatic estimate; refuses to guess)

public struct ThermalStream { public var grams: Double; public var tempC: Double?; public var label: String
    public init(grams: Double, tempC: Double?, label: String) { self.grams = grams; self.tempC = tempC; self.label = label } }

public struct ThermalResult: Equatable {
    public let tempC: Double?
    public let missing: [String]
    public let assumptions: [String]
}

public func mixTemperature(_ streams: [ThermalStream], vesselHeatCapacityJPerK: Double? = nil, vesselTempC: Double? = nil,
                           cpJPerGK: Double = Defaults.waterCpJPerGK) -> ThermalResult {
    var missing: [String] = []
    var num = 0.0, den = 0.0
    for s in streams where s.grams.isFinite && s.grams > 0 {
        guard let t = s.tempC, t.isFinite else { missing.append(s.label); continue }
        num += s.grams * cpJPerGK * t; den += s.grams * cpJPerGK
    }
    if let cv = vesselHeatCapacityJPerK, cv.isFinite, cv >= 0 {
        if let tv = vesselTempC, tv.isFinite { num += cv * tv; den += cv } else { missing.append("vessel") }
    }
    if !missing.isEmpty || !(den > 0) { return ThermalResult(tempC: nil, missing: missing, assumptions: []) }
    return ThermalResult(tempC: num / den, missing: [], assumptions: [
        "Specific heat \(cpJPerGK) J/(g·K) used for coffee and water alike",
        vesselHeatCapacityJPerK == nil ? "Vessel heat capacity ignored (cup/carafe absorbs heat in reality)" : "Vessel heat capacity as entered",
        "No heat loss to air during pouring — real cups end cooler"])
}

// MARK: - Mass balance

public struct MassBalance: Equatable {
    public let contactWaterGrams: Double
    public let collectedGrams: Double
    public let apparentUnrecoveredGrams: Double
    public let warnings: [Issue]
    public static let note = "Session accounting indicator — not a retention coefficient and not a property of the brewer."
}

public func massBalance(doseGrams: Double, contactWater: [Double], collected: [Double], loggedWaterLoss: Double = 0,
                        declaredMaxSolubleFraction: Double = Defaults.declaredMaxSolubleFractionOfDose) -> MassBalance {
    var w = IssueList()
    let water = contactWater.filter { $0.isFinite && $0 >= 0 }.reduce(0.0, +)
    let got = collected.filter { $0.isFinite && $0 >= 0 }.reduce(0.0, +)
    let unrec = water - got - loggedWaterLoss
    if unrec < 0 { w.add(.warning, "negative-unrecovered", "More liquid collected than water added — check tare, samples, extra streams and units") }
    let ceiling = water + doseGrams * declaredMaxSolubleFraction
    if got > ceiling + CoreInfo.eps {
        w.add(.warning, "collected-exceeds-input", "Collected \(got) g exceeds water in plus the declared maximum dissolved solids (\(ceiling) g) — possible tare or label error. Measurements were not altered.")
    }
    return MassBalance(contactWaterGrams: water, collectedGrams: got, apparentUnrecoveredGrams: unrec, warnings: w.items)
}

// MARK: - Chart helpers

public enum PointKind: String { case measured, scenario, none }

public struct ChartPoint: Equatable {
    public let kind: PointKind
    public let x: Double?
    public let y: Double?
    public let secondaryX: Double?
}

/// Unknown strength → no point. Both modes use delivered solids ÷ dose on x (labelled differently).
public func chartPoint(_ ev: CupEvaluation) -> ChartPoint {
    if let st = ev.strength {
        return ChartPoint(kind: ev.mode == .scenario ? .scenario : .measured, x: st.servedYieldPercent, y: st.cupTdsPercent,
                          secondaryX: st.recoveredYieldPercent)
    }
    if let m = ev.measuredCup { return ChartPoint(kind: .measured, x: m.servedYieldPercent, y: m.cupTdsPercent, secondaryX: nil) }
    return ChartPoint(kind: .none, x: nil, y: nil, secondaryX: nil)
}

public struct XY: Equatable { public let x: Double; public let y: Double }

public func bypassPath(solidsDelivered: Double, doseGrams: Double, baseMassWithoutBypass: Double,
                       from: Double, to: Double, steps: Int = 10) -> [XY] {
    (0...steps).compactMap { (i: Int) -> XY? in
        let b = from + (to - from) * Double(i) / Double(steps)
        let m = baseMassWithoutBypass + b
        return (m > 0 && doseGrams > 0) ? XY(x: 100 * solidsDelivered / doseGrams, y: 100 * solidsDelivered / m) : nil
    }
}

public func earlyReturnPath(doseGrams: Double, availableE: Double, cE: Double, otherSolids: Double, otherMass: Double,
                            replaceWithWater: Bool = false, steps: Int = 10) -> [XY] {
    (0...steps).compactMap { (i: Int) -> XY? in
        let e = availableE * Double(i) / Double(steps)
        let solids = otherSolids + e * cE
        let m = otherMass + e + (replaceWithWater ? (availableE - e) : 0)
        return (m > 0 && doseGrams > 0) ? XY(x: 100 * solids / doseGrams, y: 100 * solids / m) : nil
    }
}

public struct TutorialProfile { public let id: String; public let label: String; public let weights: [String: Double] }
public let tutorialProfiles: [TutorialProfile] = [
    TutorialProfile(id: "front-heavy", label: "Front-heavy 1.7 : 1.0 : 0.55", weights: ["E": 1.7, "M": 1.0, "L": 0.55]),
    TutorialProfile(id: "equal", label: "Equal 1 : 1 : 1", weights: ["E": 1, "M": 1, "L": 1]),
    TutorialProfile(id: "late-heavy", label: "Late-heavy 0.8 : 1.0 : 1.2", weights: ["E": 0.8, "M": 1.0, "L": 1.2])
]
public let tutorialYields: [Double] = [11, 15, 21]

public struct GridPoint: Equatable {
    public let yieldPercent: Double
    public let profile: String
    public let tdsPercent: Double?
    public let servedYieldPercent: Double?
}

/// Two-axis hypothesis grid — deliberately different mechanisms, not probabilities.
public func sensitivityGrid(_ base: CupInput, yields: [Double] = tutorialYields, profiles: [TutorialProfile] = tutorialProfiles) -> [GridPoint] {
    var out: [GridPoint] = []
    for y in yields {
        for p in profiles {
            var inp = base
            inp.fractions = base.fractions.map { var f = $0; f.concentration = nil; f.concentrationProvenance = Prov.missing; return f }
            inp.measuredCupTds = nil
            var w: [String: Double?] = [:]
            for (k, v) in p.weights { w[k] = v }
            inp.scenario = ScenarioSpec(yieldPercent: y, weights: w)
            let r = evaluateCup(inp)
            out.append(GridPoint(yieldPercent: y, profile: p.id, tdsPercent: r.strength?.cupTdsPercent,
                                 servedYieldPercent: r.strength?.servedYieldPercent))
        }
    }
    return out
}

// MARK: - Experiment planning

public struct ReservationRow: Equatable { public let id: String; public let requested: Double; public let available: Double; public let shortfall: Double }

public func checkReservations(available: [String: Double], requests: [[String: Double]]) -> (feasible: Bool, rows: [ReservationRow]) {
    var totals: [String: Double] = [:]
    for r in requests { for (k, g) in r { totals[k, default: 0] += g } }
    let ids = Set(available.keys).union(totals.keys).sorted()
    let rows = ids.map { id -> ReservationRow in
        let a = available[id] ?? 0, t = totals[id] ?? 0
        return ReservationRow(id: id, requested: t, available: a, shortfall: max(0, t - a))
    }
    return (rows.allSatisfy { $0.shortfall <= CoreInfo.eps }, rows)
}

public struct PlannedCup: Equatable {
    public let label: String
    public let grams: [String: Double]
    public let fractionMass: Double
    public let compensationWater: Double
    public let bypassPerCup: Double
    public let finalMass: Double
}

/// Equal-final-mass cups from one brew; withheld fraction mass is replaced by clean water.
public func planEqualMassCups(available: [String: Double], returnPercent: [[String: Double]], labels: [String],
                              bypassTotal: Double) -> [PlannedCup] {
    let n = Double(returnPercent.count)
    guard n > 0 else { return [] }
    let share = available.mapValues { $0 / n }
    let reference = share.values.reduce(0.0, +)
    let bypassPerCup = bypassTotal / n
    return zip(labels, returnPercent).map { pair -> PlannedCup in
        let (label, pct) = pair
        var g: [String: Double] = [:]
        for (id, s) in share { g[id] = s * min(100, max(0, pct[id] ?? 100)) / 100 }
        let fm = g.values.reduce(0.0, +)
        let comp = reference - fm
        return PlannedCup(label: label, grams: g, fractionMass: fm, compensationWater: comp, bypassPerCup: bypassPerCup,
                          finalMass: fm + comp + bypassPerCup)
    }
}

// MARK: - Stats

func choose(_ n: Int, _ k: Int) -> Double {
    var r = 1.0
    if k == 0 { return 1 }
    for i in 1...k { r = r * Double(n - k + i) / Double(i) }
    return r
}

public func binomialTailAtLeast(_ k: Int, _ n: Int, _ p: Double) -> Double {
    if k <= 0 { return 1 }
    if k > n { return 0 }
    var total = 0.0
    for i in k...n { total += choose(n, i) * pow(p, Double(i)) * pow(1 - p, Double(n - i)) }
    return min(1, total)
}

public struct PreferenceSummary: Equatable {
    public let decided: Int
    public let a: Int
    public let b: Int
    public let sentence: String
    public let twoSidedSignTestP: Double?
}

public func preferenceSummary(_ trials: [String]) -> PreferenceSummary {
    let decided = trials.filter { $0 == "A" || $0 == "B" }
    let a = decided.filter { $0 == "A" }.count
    let b = decided.count - a
    let n = decided.count
    let k = max(a, b)
    let none = trials.count - n
    let leader: String? = a == b ? nil : (a > b ? "A" : "B")
    let sentence: String
    if n == 0 { sentence = "No decided trials yet." }
    else if let l = leader { sentence = "\(l) preferred in \(k) of \(n) decided trial\(n == 1 ? "" : "s")\(none > 0 ? " (\(none) no preference)" : "")." }
    else { sentence = "Tied: \(a) vs \(b)." }
    return PreferenceSummary(decided: n, a: a, b: b, sentence: sentence,
                             twoSidedSignTestP: n == 0 ? nil : min(1, 2 * binomialTailAtLeast(k, n, 0.5)))
}

/// Deterministic PRNG identical to core.js mulberry32 (for reproducible tests).
public struct Mulberry32 {
    var a: UInt32
    public init(seed: UInt32) { a = seed }
    public mutating func next() -> Double {
        a = a &+ 0x6D2B79F5
        var t = a
        t = (t ^ (t >> 15)) &* (t | 1)
        t ^= t &+ ((t ^ (t >> 7)) &* (t | 61))
        return Double(t ^ (t >> 14)) / 4294967296.0
    }
}

public func blindCodes(_ n: Int, using rng: inout SystemRandomNumberGenerator) -> [String] {
    var set: [String] = []
    while set.count < n {
        let c = String(Int.random(in: 100...999, using: &rng))
        if !set.contains(c) { set.append(c) }
    }
    return set
}
