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
    public struct Input {
        public let doseGrams: Double
        public let stages: [StageInput]
        public var percolation: Percolation? = nil
        public init(doseGrams: Double, stages: [StageInput], percolation: Percolation? = nil) { self.doseGrams = doseGrams; self.stages = stages; self.percolation = percolation }
    }

    // MARK: Percolation (port of core.js percolationInput / simulatePercolation)

    public static let pourRateGPerS = 5.0
    public static let percDtMs = 250.0
    public static let retentionPlausible = (1.4, 2.8)
    /// k calibrated on Lee & Chang 2026 (medium grind, 1.45 % TDS); ≈ 3.4 × the quiescent immersion k.
    public static let percCentral = Params(eEq: 0.215, rinse: 0.511, kPerMin: 0.44)
    public static let percKValues = [0.129, 0.44, 1.3]
    public static var percGrid: [Params] {
        var out: [Params] = []
        for e in eEqValues { for r in rinseValues { for k in percKValues { out.append(Params(eEq: e, rinse: r, kPerMin: k)) } } }
        return out
    }
    public static let percBasis = [
        "Same equilibrium (Liang 2021) and rinse fraction (Liang 2023) as the immersion model",
        "Bed treated as one well-mixed pool with throughflow; water retained by the bed and the flow between your vessel switches come from your own weights and taps",
        "Rate k = 0.44 min⁻¹ calibrated on one published percolation data set (Lee & Chang 2026, medium grind: 1.45 % TDS); with k ∝ 1/size² it predicts 1.07 % for their coarse grind (measured 1.17 %) and 1.78 % for fine (measured 1.64 %)"
    ]

    public struct Pour: Equatable { public let startAt: Double; public let endAt: Double; public let grams: Double
        public init(startAt: Double, endAt: Double, grams: Double) { self.startAt = startAt; self.endAt = endAt; self.grams = grams } }
    public struct Percolation {
        public let startAt: Double, pourEndAt: Double, flowStopAt: Double, waterGrams: Double, retentionGPerG: Double
        public let pours: [Pour]
        public let switches: [Double]
        public let fractions: [(id: String, collected: Double)]
        public init(startAt: Double, pourEndAt: Double, flowStopAt: Double, waterGrams: Double, retentionGPerG: Double, pours: [Pour], switches: [Double], fractions: [(id: String, collected: Double)]) {
            self.startAt = startAt; self.pourEndAt = pourEndAt; self.flowStopAt = flowStopAt; self.waterGrams = waterGrams
            self.retentionGPerG = retentionGPerG; self.pours = pours; self.switches = switches; self.fractions = fractions
        }
    }

    /// Pours seen by the scale during this percolation stage, scaled to the water used; nil when the trace can't say.
    static func scalePours(_ s: Session, start: Double, stop: Double, water: Double) -> [Pour]? {
        guard let tr = s.scaleTrace else { return nil }
        let an = PourAnalysis.analyze(tr)
        guard an.ok else { return nil }
        let ps = an.pours.filter { !$0.ongoing && $0.endAt >= start - 10000 && $0.startAt <= stop }
        let g = ps.reduce(0.0) { $0 + $1.grams }
        guard !ps.isEmpty, g >= 0.5 * water, g <= 1.5 * water else { return nil }
        return ps.map { Pour(startAt: $0.startAt, endAt: max($0.endAt, $0.startAt + 1), grams: $0.grams * water / g) }
    }

    static func percolationInput(_ s: Session, _ st: Stage, dose d: Double, reasons: inout [String], assumptions: inout [String]) -> Percolation? {
        let e = st.events
        let fr = s.fractions.filter { $0.stageId == st.id }
        guard let start = e.pourStartAt, let end = e.pourEndAt, let stop = e.flowStopAt else {
            reasons.append("\(st.label): start, last-pour and flow-stop times are needed"); return nil
        }
        if fr.isEmpty || fr.contains(where: { $0.collected == nil }) { reasons.append("\(st.label): fraction weights not saved"); return nil }
        let sw = Array(st.vesselSwitches.prefix(max(0, fr.count - 1)))
        if sw.count != fr.count - 1 { reasons.append("\(st.label): \(fr.count - 1) vessel switches expected, \(sw.count) logged"); return nil }
        let water: Double
        if let w = st.water?.valueGrams, w.isFinite { water = w } else {
            water = st.waterTarget
            assumptions.append("\(st.label): water taken as the \(CanonicalJSONNumber(st.waterTarget)) g target (actual not entered)")
        }
        var pours: [Pour] = []
        if let measured = scalePours(s, start: start, stop: stop, water: water) {
            pours = measured
            let secs = pours.reduce(0.0) { $0 + ($1.endAt - $1.startAt) / 1000 }
            assumptions.append("Pour timing from the scale: \(pours.count) pour\(pours.count == 1 ? "" : "s") at \(String(format: "%.1f", water / secs)) g/s on average")
        } else {
            let pulses = (st.pulses?.isEmpty == false) ? st.pulses! : [Pulse(atSec: 0, toGrams: st.waterTarget)]
            let scale = water / pulses[pulses.count - 1].toGrams
            let rate = pourRateGPerS
            var prevTo = 0.0
            for (i, pu) in pulses.enumerated() {
                let g = (pu.toGrams - prevTo) * scale; prevTo = pu.toGrams
                var startAt = start + pu.atSec * 1000
                var endAt = startAt + 1000 * g / rate
                if i == pulses.count - 1 {
                    endAt = max(end, startAt + 1)
                    startAt = max(pours.last?.endAt ?? start, endAt - 1000 * g / rate)
                }
                pours.append(Pour(startAt: startAt, endAt: max(endAt, startAt + 1), grams: g))
            }
            assumptions.append("Pours follow the recipe schedule at about \(CanonicalJSONNumber(rate)) g/s; the last one ends when you tapped")
        }
        let collected = fr.map { $0.collected!.valueGrams }
        let out = collected.reduce(0, +)
        if out > water + 1e-9 {
            reasons.append("\(st.label): \(String(format: "%.1f", out)) g collected exceeds the \(String(format: "%.1f", water)) g poured — check weights and water"); return nil
        }
        let retention = (water - out) / d
        let (lo, hi) = retentionPlausible
        if retention < lo || retention > hi {
            assumptions.append("The bed kept \(String(format: "%.2f", retention)) g of water per g of coffee — outside the \(CanonicalJSONNumber(lo))–\(CanonicalJSONNumber(hi)) g/g usually seen; check the water and fraction weights")
        }
        assumptions.append("Effluent assumed to flow evenly between your vessel switches; bed liquid treated as well mixed (stirred-tank approximation)")
        return Percolation(startAt: start, pourEndAt: end, flowStopAt: stop, waterGrams: water, retentionGPerG: retention, pours: pours, switches: sw,
                           fractions: zip(fr, collected).map { (id: $0.0.id, collected: $0.1) })
    }

    public static func simulatePercolation(_ input: Input, _ p: Params) -> Simulation {
        guard let P = input.percolation else { return Simulation(ok: false, concentrations: [:], drainedSolids: 0, residualDissolved: 0, extractedFromGrounds: 0, remainingExtractable: 0, error: "no percolation input") }
        let d = input.doseGrams
        let K = p.eEq / emax, kPerS = p.kPerMin / 60
        let ret = P.retentionGPerG * d
        func inCum(_ t: Double) -> Double {
            var a = 0.0
            for q in P.pours { if t >= q.endAt { a += q.grams } else if t > q.startAt { a += q.grams * (t - q.startAt) / (q.endAt - q.startAt) } }
            return a
        }
        var tDrip = P.startAt
        var tt = P.startAt
        while tt <= P.flowStopAt { tDrip = tt; if inCum(tt) >= min(ret, P.waterGrams) { break }; tt += percDtMs }
        if let first = P.switches.first { tDrip = min(tDrip, first - percDtMs) }
        var knots: [(Double, Double)] = [(tDrip, 0)]
        var cum = 0.0
        for (i, f) in P.fractions.enumerated() { cum += f.collected; knots.append((i < P.switches.count ? P.switches[i] : P.flowStopAt, cum)) }
        func outCum(_ t: Double) -> Double {
            if t <= knots[0].0 { return 0 }
            for i in 1..<knots.count {
                let (t0, m0) = knots[i - 1]
            let (t1, m1) = knots[i]
                if t <= t1 { return t1 > t0 ? m0 + (m1 - m0) * (t - t0) / (t1 - t0) : m1 }
            }
            return knots[knots.count - 1].1
        }
        var T = emax * d, S = 0.0, W = 0.0, wet = 0.0, inSoFar = 0.0, clamped = 0.0
        var solids = [Double](repeating: 0, count: P.fractions.count), mass = [Double](repeating: 0, count: P.fractions.count)
        var t = P.startAt
        while t < P.flowStopAt {
            let t1 = min(t + percDtMs, P.flowStopAt)
            let h = (t1 - t) / 1000
            let dIn = inCum(t1) - inCum(t)
            W += dIn; inSoFar += dIn
            let w = ret > 0 ? min(1, inSoFar / ret) : 1
            if w > wet { S += p.rinse * K * T * (w - wet); wet = w }
            let target = K * T * wet
            if target > S { S = target - (target - S) * exp(-kPerS * h) }
            var dOut = outCum(t1) - outCum(t)
            let L = W + S
            if dOut > L { clamped += dOut - L; dOut = L }
            let c = L > 0 ? S / L : 0
            let sOut = c * dOut
            S -= sOut; W -= dOut - sOut; T -= sOut
            var k = 0; let mid = (t + t1) / 2
            while k < P.switches.count && P.switches[k] <= mid { k += 1 }
            solids[k] += sOut; mass[k] += dOut
            t += percDtMs
        }
        var conc: [String: Double] = [:]
        for (i, f) in P.fractions.enumerated() { conc[f.id] = mass[i] > 0 ? solids[i] / mass[i] : 0 }
        let drained = solids.reduce(0, +)
        return Simulation(ok: true, concentrations: conc, drainedSolids: drained, residualDissolved: S, extractedFromGrounds: drained + S,
                          remainingExtractable: T, error: clamped > 0.5 ? "The logged weights imply \(String(format: "%.1f", clamped)) g leaving before it was poured — timing approximated" : nil)
    }

    /// Requires closed (immersion) stages with logged times and saved weights.
    public static func input(from s: Session) -> (input: Input?, reasons: [String], assumptions: [String]) {
        var reasons: [String] = []
        var assumptions: [String] = []
        let d = s.dose.valueGrams
        if !(d.isFinite && d > 0) { reasons.append("Dose missing") }
        let perc = s.stages.filter { $0.kind == "percolation" }
        if !perc.isEmpty {
            if perc.count != s.stages.count || perc.count > 1 { reasons.append("Only a single percolation stage can be modelled"); return (nil, reasons, assumptions) }
            let pi = percolationInput(s, perc[0], dose: d, reasons: &reasons, assumptions: &assumptions)
            if s.dose.provenance != Prov.observedManual && s.dose.provenance != Prov.observedBLE {
                assumptions.append("Dose is the recipe target (not marked as weighed)")
            }
            let ok = reasons.isEmpty && pi != nil
            return (ok ? Input(doseGrams: d, stages: [], percolation: pi) : nil, reasons, assumptions)
        }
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
        if input.percolation != nil { return simulatePercolation(input, p) }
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
        public var mode = "immersion"            // "immersion" | "percolation"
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
        let perc = inp.percolation != nil
        let centralP = perc ? percCentral : central
        guard let c = run(centralP) else {
            est.reasons = [simulate(inp, centralP).error ?? "Model not evaluable"]
            return est
        }
        let runs = (perc ? percGrid : grid).compactMap { run($0) }
        est.mode = perc ? "percolation" : "immersion"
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
