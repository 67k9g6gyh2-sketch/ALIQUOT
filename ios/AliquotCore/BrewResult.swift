import Foundation

/// Where a finished cup sits on the brewing chart — port of core.js `brewResult` (fixtures/result.json checks parity).
public enum BrewResult {
    public static let r2AccuracyPercent = 0.03

    /// The classic Coffee Brewing Control Chart as printed (core.js CLASSIC_CHART): 14–26 % × 0.80–1.60 %, ratio lines
    /// in g of coffee per litre of brew water with the beverage at water − 2 × coffee.
    public enum Classic {
        public static let extractionPercent = 14.0...26.0
        public static let tdsPercent = 0.8...1.6
        public static let retainedWaterPerGram = 2.0
        public static let ratioLinesGPerL: [Double] = [40, 45, 50, 55, 60, 65, 70]
        public static func slope(_ gPerL: Double) -> Double { gPerL / (1000 - retainedWaterPerGram * gPerL) }
        public static func ratio(ofSlope s: Double) -> Double { 1000 * s / (1 + retainedWaterPerGram * s) }
        public static func zone(tds: Double, ey: Double) -> (row: Int, col: Int, name: String) {
            let row = tds > ReferenceRegion.tdsPercent.upperBound ? 0 : tds < ReferenceRegion.tdsPercent.lowerBound ? 2 : 1
            let col = ey < ReferenceRegion.extractionPercent.lowerBound ? 0 : ey > ReferenceRegion.extractionPercent.upperBound ? 2 : 1
            if row == 1 && col == 1 { return (row, col, "IDEAL OPTIMUM BALANCE") }
            let name = [["STRONG", "", "WEAK"][row], ["UNDER-DEVELOPED", "", "BITTER"][col]].filter { !$0.isEmpty }.joined(separator: " ")
            return (row, col, name)
        }
    }

    public struct Point: Equatable {
        public let source: String             // cup | fractions | model
        public let tds: Double, ey: Double
        public let uTds: Double?, uEy: Double?
        public let readings: Int?
    }
    public struct Zone: Equatable { public let value: Double, lo: Double, hi: Double; public let where_: String; public let by: Double; public let nearEdge: Bool }
    public struct Line: Equatable {
        public let slope: Double, doseGrams: Double, cupGrams: Double, solidsGrams: Double
        public let eyForClassicStrength: [Double]
        public let classicGramsPerLiter: Double
        public let reachesClassicRegion: Bool
        public let classicExtractionOnLine: [Double]?
    }
    public struct Model: Equatable {
        public let tds: Double, ey: Double, tdsRange: [Double], eyRange: [Double], mode: String
        public let residual: Double?, inside: Bool?
    }
    public struct Held: Equatable { public let id: String, grams: Double; public let share: Double?, concentration: Double?; public let basis: String? }
    public struct Lever: Equatable {
        public let id: String, label: String, deltaGrams: Double, tds: Double, ey: Double, dTds: Double, dEy: Double, basis: String
        public let fractionId: String?
    }
    public struct Past: Equatable { public let sessionId: String, cupId: String, at: Double, tds: Double, ey: Double, source: String }
    public struct HistorySummary: Equatable {
        public let n: Int, meanTds: Double, sdTds: Double?, meanEy: Double, sdEy: Double?
        public let vsLast: (dTds: Double, dEy: Double)?
        public static func == (a: Self, b: Self) -> Bool { a.n == b.n && a.meanTds == b.meanTds && a.meanEy == b.meanEy }
    }
    public struct Result {
        public var ok = false
        public var reason: String? = nil
        public var point: Point? = nil
        public var model: Model? = nil
        public var tdsZone: Zone? = nil, eyZone: Zone? = nil
        public var classicZone: (row: Int, col: Int, name: String)? = nil
        public var line: Line? = nil
        public var levers: [Lever] = []
        public var held: [Held] = []
        public var grounds: (percent: Double, basis: String)? = nil
        public var history: [Past] = []
        public var historySummary: HistorySummary? = nil
    }

    /// Stated accuracy combined with the spread of repeats (same rule as core.js refractometerSummary).
    static func uncertainty(_ v: [Double]) -> Double {
        let n = Double(v.count)
        guard v.count > 1 else { return r2AccuracyPercent }
        let mean = v.reduce(0, +) / n
        let sd = (v.map { ($0 - mean) * ($0 - mean) }.reduce(0, +) / (n - 1)).squareRoot()
        return (r2AccuracyPercent * r2AccuracyPercent + (sd / n.squareRoot()) * (sd / n.squareRoot())).squareRoot()
    }

    static func measured(_ cup: Cup, _ ev: CupEvaluation, _ d: Double, _ m: Double) -> Point? {
        if let mc = ev.measuredCup {
            let r = cup.measuredCupTds?.reading
            let u = r.map { uncertainty($0.tdsPercent) } ?? r2AccuracyPercent
            return Point(source: "cup", tds: mc.cupTdsPercent, ey: mc.servedYieldPercent, uTds: u, uEy: u * m / d, readings: r?.tdsPercent.count ?? 1)
        }
        if ev.mode == .measured, let st = ev.strength {
            let u = r2AccuracyPercent
            return Point(source: "fractions", tds: st.cupTdsPercent, ey: st.servedYieldPercent, uTds: u, uEy: u * m / d, readings: nil)
        }
        return nil
    }

    /// Measured positions of every blended cup in a session.
    public static func positions(_ s: Session) -> [Past] {
        s.cups.compactMap { cup in
            guard let at = cup.blendedAt, let inp = cupInput(from: s, cupId: cup.id) else { return nil }
            let ev = evaluateCup(inp)
            let d = s.dose.valueGrams, m = ev.masses.finalMass
            guard d > 0, m > 0, ev.masses.finalMassStatus != "discrepancy", let p = measured(cup, ev, d, m) else { return nil }
            return Past(sessionId: s.id, cupId: cup.id, at: at, tds: p.tds, ey: p.ey, source: p.source)
        }
    }

    public static func evaluate(_ s: Session, cupId: String, history: [Session] = []) -> Result {
        var out = Result()
        guard let cup = s.cups.first(where: { $0.id == cupId }), let input = cupInput(from: s, cupId: cupId) else { out.reason = "No such cup"; return out }
        let ev = evaluateCup(input)
        let d = s.dose.valueGrams, m = ev.masses.finalMass
        if ev.masses.finalMassStatus == "discrepancy" { out.reason = "The weighed cup and the logged pours disagree — say why first"; return out }
        guard d > 0, m > 0 else { out.reason = "Dose and cup mass are needed"; return out }
        let est = ExtractionModel.estimate(session: s, cupInput: input)
        let p: Point
        if let mp = measured(cup, ev, d, m) { p = mp }
        else if est.ok, let c = est.central { p = Point(source: "model", tds: c.cupTdsPercent, ey: c.servedYieldPercent, uTds: nil, uEy: nil, readings: nil) }
        else { out.reason = est.reasons.isEmpty ? "Not enough logged data" : est.reasons.joined(separator: "; "); return out }
        out.point = p
        if est.ok, let c = est.central, let tr = est.cupTds, let er = est.servedYield {
            let measuredPoint = p.source != "model"
            out.model = Model(tds: c.cupTdsPercent, ey: c.servedYieldPercent, tdsRange: [tr.lowerBound, tr.upperBound], eyRange: [er.lowerBound, er.upperBound],
                              mode: est.mode, residual: measuredPoint ? p.tds - c.cupTdsPercent : nil,
                              inside: measuredPoint ? (p.tds >= tr.lowerBound - 1e-9 && p.tds <= tr.upperBound + 1e-9) : nil)
        }
        func zone(_ v: Double, _ r: ClosedRange<Double>, _ u: Double?) -> Zone {
            let lo = r.lowerBound, hi = r.upperBound
            return Zone(value: v, lo: lo, hi: hi, where_: v < lo ? "below" : v > hi ? "above" : "inside", by: v < lo ? lo - v : v > hi ? v - hi : 0,
                        nearEdge: u.map { abs(v - lo) <= $0 || abs(v - hi) <= $0 } ?? false)
        }
        out.tdsZone = zone(p.tds, ReferenceRegion.tdsPercent, p.uTds)
        out.eyZone = zone(p.ey, ReferenceRegion.extractionPercent, p.uEy)
        let slope = d / m, solids = p.tds / 100 * m
        let eyFor = [ReferenceRegion.tdsPercent.lowerBound / slope, ReferenceRegion.tdsPercent.upperBound / slope]
        let lo = max(eyFor[0], ReferenceRegion.extractionPercent.lowerBound), hi = min(eyFor[1], ReferenceRegion.extractionPercent.upperBound)
        out.classicZone = Classic.zone(tds: p.tds, ey: p.ey)
        out.line = Line(slope: slope, doseGrams: d, cupGrams: m, solidsGrams: solids, eyForClassicStrength: eyFor, classicGramsPerLiter: Classic.ratio(ofSlope: slope),
                        reachesClassicRegion: lo <= hi, classicExtractionOnLine: lo <= hi ? [lo, hi] : nil)
        // held-back fractions
        let k: Double = (p.source != "model" && est.ok && (est.central?.cupTdsPercent ?? 0) > 0) ? p.tds / est.central!.cupTdsPercent : 1
        for r in ev.masses.perFraction {
            guard let reserved = r.reserved, reserved > 0.5 else { continue }
            let f = s.fractions.first { $0.id == r.id }
            var c: Double? = nil, basis: String? = nil
            if let f, f.concentration.provenance == Prov.measuredTDS, let v = f.concentration.value { c = v; basis = "measured" }
            else if est.ok, let mc = est.central?.concentrations[r.id] { c = mc * k; basis = p.source == "model" ? "model" : "model scaled to your reading" }
            out.held.append(Held(id: r.id, grams: reserved, share: (r.available ?? 0) > 0 ? reserved / r.available! : nil, concentration: c, basis: basis))
        }
        func at(_ id: String, _ label: String, _ dm: Double, _ ds: Double, _ basis: String, fractionId: String? = nil) {
            let mm = m + dm, sv = solids + ds
            guard mm > 0 else { return }
            out.levers.append(Lever(id: id, label: label, deltaGrams: dm, tds: 100 * sv / mm, ey: 100 * sv / d, dTds: 100 * sv / mm - p.tds, dEy: 100 * sv / d - p.ey,
                                    basis: basis, fractionId: fractionId))
        }
        for h in out.held { if let c = h.concentration { at("return-\(h.id)", "Return the rest of \(h.id)", h.grams, h.grams * c, h.basis ?? "model", fractionId: h.id) } }
        let bypass = ev.masses.bypassGrams
        if bypass > 0.5 { at("no-bypass", "Leave out the bypass water", -bypass, 0, "mass balance") }
        at("more-bypass", "Add 15 g more water", 15, 0, "mass balance")
        let target = 1.25, need = 100 * solids / target - m
        if abs(p.tds - target) >= r2AccuracyPercent && abs(need) >= 2 && need >= -bypass - 1e-9 {
            at("to-classic-strength", need >= 0 ? "Add \(Int(need.rounded())) g water" : "Use \(Int((-need).rounded())) g less bypass", need, 0, "mass balance")
        }
        let known = out.held.filter { $0.concentration != nil }
        if known.count == out.held.count {
            out.grounds = (p.ey + 100 * known.reduce(0.0) { $0 + $1.grams * $1.concentration! } / d,
                           out.held.isEmpty ? "everything is in the cup" : out.held.compactMap { $0.basis }.joined(separator: ", "))
        }
        let recipeId = s.recipe.id
        out.history = Array(history.filter { $0.id != s.id && $0.recipe.id == recipeId }.flatMap(positions).sorted { $0.at < $1.at }.suffix(10))
        if !out.history.isEmpty, let last = out.history.last {
            let t = out.history.map { $0.tds }, e = out.history.map { $0.ey }
            func mean(_ a: [Double]) -> Double { a.reduce(0, +) / Double(a.count) }
            func sd(_ a: [Double]) -> Double? { a.count > 1 ? (a.map { ($0 - mean(a)) * ($0 - mean(a)) }.reduce(0, +) / Double(a.count - 1)).squareRoot() : nil }
            out.historySummary = HistorySummary(n: out.history.count, meanTds: mean(t), sdTds: sd(t), meanEy: mean(e), sdEy: sd(e),
                                                vsLast: p.source != "model" ? (p.tds - last.tds, p.ey - last.ey) : nil)
        }
        out.ok = true
        return out
    }
}
