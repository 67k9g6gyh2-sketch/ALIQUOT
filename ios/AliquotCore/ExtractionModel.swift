import Foundation

/// Theoretical stagewise immersion model — port of core.js MODEL / simulateStages / modelCupEstimate.
///
/// Physics: Liang, Chan & Ristenpart 2021 (equilibrium desorption, K·Emax = 0.215, Emax ≈ 0.30) and
/// Liang 2023 (C(t) = C0 + (Ceq − C0)(1 − e^(−kt)); 94 °C, 972 µm: k = 0.129 min⁻¹, C0/Ceq ≈ 0.51–0.63).
/// Extension to sequential stages with perfect mixing at each drain is a HYPOTHESIS. Outputs are
/// provenance "model" — never "measured". The 27-run spread is a parameter range, not a confidence interval.
public enum ExtractionModel {
    public static let emax = 0.30
    public static let assumedDrainSec = 30.0
    public static let label = "THEORETICAL ESTIMATE — not measured"
    public static let provenance = "model"

    public struct Params: Equatable {
        public let eEq: Double
        public let rinse: Double
        public let kPerMin: Double
        public init(eEq: Double, rinse: Double, kPerMin: Double) { self.eEq = eEq; self.rinse = rinse; self.kPerMin = kPerMin }
    }
    public static let central = Params(eEq: 0.215, rinse: 0.511, kPerMin: 0.129)
    public static let eEqValues = [0.195, 0.215, 0.24]
    public static let rinseValues = [0.40, 0.511, 0.70]
    public static let kValues = [0.07, 0.129, 0.5]
    public static var grid: [Params] {
        var out: [Params] = []
        for e in eEqValues { for r in rinseValues { for k in kValues { out.append(Params(eEq: e, rinse: r, kPerMin: k)) } } }
        return out
    }
    public static let basis = [
        "Liang, Chan & Ristenpart 2021 (Sci Rep 11:6904): equilibrium desorption, K·Emax = 0.215, Emax ≈ 0.30",
        "Liang 2023 (UC Davis dissertation): C(t) = C0 + (Ceq − C0)(1 − e^(−kt)); 94 °C medium roast, 972 µm: k = 0.129 min⁻¹, C0/Ceq = 0.511–0.632",
        "Liang 2023 ch. 4: k ∝ 1/r²; agitation ≈ 3× quiescent k; finer grind raises C0/Ceq and Ceq",
        "Perfect mixing of bed liquid at each drain — hypothesis, not measured"
    ]
    public static let validity = "Parameters come from beaker immersion brews (360–1319 µm, 80–99 °C, brew ratio 2–25). A Switch/UFO bed, paper filter, cooling slurry and your grinder are not part of that data. Treat the position as a physically reasoned guess until a refractometer reading checks it."

    public struct StageInput {
        public let id: String
        public let label: String
        public let waterGrams: Double
        public let pourEndAt: Double
        public let valveOpenAt: Double
        public let flowStopAt: Double
        public let fractions: [(id: String, collected: Double)]
    }
    public struct Input { public let doseGrams: Double; public let stages: [StageInput] }

    /// Requires closed (immersion) stages with logged times and saved weights.
    public static func input(from s: Session) -> (input: Input?, reasons: [String], assumptions: [String]) {
        var reasons: [String] = []
        var assumptions: [String] = []
        let d = s.dose.valueGrams
        if !(d.isFinite && d > 0) { reasons.append("Dose missing") }
        var stages: [StageInput] = []
        for st in s.stages {
            let fr = s.fractions.filter { $0.stageId == st.id }
            if st.kind != "closed" { reasons.append("\(st.label): open-valve (percolation) stages are outside this immersion model"); continue }
            if fr.isEmpty { reasons.append("\(st.label): stage collects no fraction"); continue }
            guard let pourEnd = st.events.pourEndAt, let open = st.events.valveOpenAt else {
                reasons.append("\(st.label): pour-end and valve-open times are needed"); continue
            }
            if fr.contains(where: { $0.collected == nil }) { reasons.append("\(st.label): fraction weight not saved"); continue }
            let water: Double
            if let w = st.water?.valueGrams, w.isFinite { water = w } else {
                water = st.waterTarget
                assumptions.append("\(st.label): water taken as the \(CanonicalJSONNumber(st.waterTarget)) g target (actual not entered)")
            }
            var stop = st.events.flowStopAt ?? .nan
            if !stop.isFinite {
                stop = open + assumedDrainSec * 1000
                assumptions.append("\(st.label): drain end not logged — assumed \(Int(assumedDrainSec)) s")
            }
            stages.append(StageInput(id: st.id, label: st.label, waterGrams: water, pourEndAt: pourEnd, valveOpenAt: open, flowStopAt: stop,
                                     fractions: fr.map { (id: $0.id, collected: $0.collected!.valueGrams) }))
        }
        if s.dose.provenance != Prov.observedManual && s.dose.provenance != Prov.observedBLE {
            assumptions.append("Dose is the recipe target (not marked as weighed)")
        }
        let ok = reasons.isEmpty && !stages.isEmpty
        return (ok ? Input(doseGrams: d, stages: stages) : nil, reasons, assumptions)
    }

    public struct Simulation {
        public let ok: Bool
        public let concentrations: [String: Double]
        public let drainedSolids: Double
        public let residualDissolved: Double
        public let extractedFromGrounds: Double
        public let remainingExtractable: Double
        public let error: String?
    }

    public static func simulate(_ input: Input, _ p: Params) -> Simulation {
        let k = p.eEq / emax
        let kPerMs = p.kPerMin / 60000
        var total = emax * input.doseGrams
        var dissolved = 0.0
        var water = 0.0
        var t: Double? = nil
        var wetted = false
        var drained = 0.0
        var conc: [String: Double] = [:]
        func relax(_ until: Double) {
            if let t0 = t, until > t0 {
                let target = k * total
                dissolved = target - (target - dissolved) * exp(-kPerMs * (until - t0))
            }
            t = until
        }
        for st in input.stages {
            relax(st.pourEndAt)
            water += st.waterGrams
            if !wetted { dissolved = max(dissolved, p.rinse * k * total); wetted = true }
            let mid = (st.valveOpenAt + st.flowStopAt) / 2
            relax(max(mid, st.pourEndAt))
            let liquid = water + dissolved
            let c = liquid > 0 ? dissolved / liquid : 0
            let m = st.fractions.reduce(0.0) { $0 + $1.collected }
            if m > liquid + CoreInfo.eps {
                return Simulation(ok: false, concentrations: [:], drainedSolids: 0, residualDissolved: 0, extractedFromGrounds: 0, remainingExtractable: 0,
                                  error: "\(st.label): collected \(m) g exceeds the \(String(format: "%.1f", liquid)) g of liquid the model holds — check water and weights")
            }
            let out = c * m
            dissolved -= out; water -= (m - out); total -= out; drained += out
            for f in st.fractions { conc[f.id] = c }
            relax(max(st.flowStopAt, t ?? st.flowStopAt))
        }
        return Simulation(ok: true, concentrations: conc, drainedSolids: drained, residualDissolved: dissolved,
                          extractedFromGrounds: drained + dissolved, remainingExtractable: total, error: nil)
    }

    public struct Run: Equatable {
        public let concentrations: [String: Double]
        public let cupTdsPercent: Double
        public let servedYieldPercent: Double
        public let solidsInCup: Double
        public let wholeBrewTdsPercent: Double?
        public let recoveredYieldPercent: Double
        public let groundsExtractionPercent: Double
    }

    public struct Estimate {
        public var ok = false
        public var reasons: [String] = []
        public var assumptions: [String] = []
        public var central: Run? = nil
        public var cupTds: ClosedRange<Double>? = nil
        public var servedYield: ClosedRange<Double>? = nil
        public var wholeBrewTds: ClosedRange<Double>? = nil
        public var recoveredYield: ClosedRange<Double>? = nil
        public var groundsExtraction: ClosedRange<Double>? = nil
        public var fractionRange: [String: ClosedRange<Double>] = [:]
        public var runs = 0
        public var allRuns: [Run] = []
        public var cupMass: Double? = nil
        public var ratioSlope: Double? = nil
    }

    /// Theoretical position of a cup; every run lies on the cup's exact ratio line TDS = EY × dose / cupMass.
    public static func estimate(session: Session, cupInput: CupInput) -> Estimate {
        let mi = input(from: session)
        var est = Estimate()
        est.reasons = mi.reasons
        est.assumptions = mi.assumptions
        guard let inp = mi.input else { return est }
        var baseIn = cupInput
        baseIn.measuredCupTds = nil
        baseIn.scenario = nil
        baseIn.fractions = cupInput.fractions.map { var f = $0; f.concentration = nil; f.concentrationProvenance = Prov.missing; return f }
        let base = evaluateCup(baseIn)
        if base.issues.contains(where: { $0.severity == .error }) { est.reasons = base.issues.map { $0.message }; return est }
        let m = base.masses.finalMass
        guard m > 0 else { est.reasons = ["Cup has no mass yet"]; return est }
        let d = inp.doseGrams
        let factor = (base.masses.finalMassStatus == "reconciled:cup-loss" && base.masses.modelMass > 0) ? m / base.masses.modelMass : 1
        let otherSolids = cupInput.otherSolids.reduce(0.0, +)

        func run(_ p: Params) -> Run? {
            let sim = simulate(inp, p)
            guard sim.ok else { return nil }
            var sCup = 0.0, sAll = 0.0, mAll = 0.0
            for f in cupInput.fractions {
                guard let c = sim.concentrations[f.id] else { continue }
                sCup += (cupInput.selected[f.id] ?? 0) * c
                if let col = f.collected { sAll += col * c; mAll += col }
            }
            sCup = sCup * factor + otherSolids
            return Run(concentrations: sim.concentrations, cupTdsPercent: 100 * sCup / m, servedYieldPercent: 100 * sCup / d, solidsInCup: sCup,
                       wholeBrewTdsPercent: mAll > 0 ? 100 * sAll / mAll : nil, recoveredYieldPercent: 100 * sAll / d,
                       groundsExtractionPercent: 100 * sim.extractedFromGrounds / d)
        }
        guard let c = run(central) else {
            est.reasons = [simulate(inp, central).error ?? "Model not evaluable"]
            return est
        }
        let runs = grid.compactMap { run($0) }
        func span(_ v: [Double]) -> ClosedRange<Double>? { v.isEmpty ? nil : (v.min()!...v.max()!) }
        est.ok = true
        est.central = c
        est.cupTds = span(runs.map { $0.cupTdsPercent })
        est.servedYield = span(runs.map { $0.servedYieldPercent })
        est.wholeBrewTds = span(runs.compactMap { $0.wholeBrewTdsPercent })
        est.recoveredYield = span(runs.map { $0.recoveredYieldPercent })
        est.groundsExtraction = span(runs.map { $0.groundsExtractionPercent })
        for f in cupInput.fractions {
            if let r = span(runs.compactMap { $0.concentrations[f.id] }) { est.fractionRange[f.id] = r }
        }
        est.runs = runs.count
        est.allRuns = runs
        est.cupMass = m
        est.ratioSlope = d / m
        return est
    }
}

/// Number text like JS String(n) for messages (so assumption strings match the web edition).
func CanonicalJSONNumber(_ v: Double) -> String { (try? CanonicalJSON.number(v)) ?? "\(v)" }
