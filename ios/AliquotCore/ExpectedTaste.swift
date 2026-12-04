import Foundation

/// Expected taste from a position on the brewing chart — port of core.js SENSORY / expectedTaste.
/// Directional only: published sensory maps of drip coffee (Batali 2020; Frost 2020; Guinard 2023),
/// centred on a classic 1.25 % TDS / 20 % extraction cup. Not a prediction of liking.
public enum ExpectedTaste {
    public static let centreTds = 1.25, centrePe = 20.0
    public static let halfTds = 0.25, halfPe = 4.0
    public static let peWeight = 0.5
    public static let studiedTds = 1.0...1.5, studiedPe = 16.0...24.0

    public struct Attribute {
        public let id: String, label: String, short: String
        public let tasteKey: String?
        public let inverseTaste: Bool
        public let tds: Double
        public let pe: Double
        public let pePeak: Double?
        public let evidence: String
        public let sources: [String]
    }

    public static let attributes: [Attribute] = [
        Attribute(id: "sweet", label: "Sweet impression", short: "sweetness", tasteKey: "sweetness", inverseTaste: false, tds: -1, pe: 0, pePeak: 18,
                  evidence: "Sweeter at lower TDS (Frost 2020); \"sweet\" sits at low TDS and ~18 % extraction on the Sensory BCC (Guinard 2023).", sources: ["R05", "R02"]),
        Attribute(id: "sour", label: "Sourness / acidity", short: "acidity", tasteKey: "juiciness", inverseTaste: false, tds: 1, pe: -1, pePeak: nil,
                  evidence: "Sour rises with TDS and falls with extraction — the largest effect measured (Batali 2020); high TDS / low extraction corner (Guinard 2023).", sources: ["R11", "R02", "R05"]),
        Attribute(id: "citrus", label: "Citrus / berry fruit", short: "citrus/berry fruit", tasteKey: "fruit", inverseTaste: false, tds: 1, pe: -1, pePeak: nil,
                  evidence: "Citrus and berry rise with TDS and fall with extraction (Batali 2020; Guinard 2023).", sources: ["R11", "R02"]),
        Attribute(id: "teaFloral", label: "Tea-like / floral", short: "tea/floral notes", tasteKey: nil, inverseTaste: false, tds: -1, pe: 1, pePeak: nil,
                  evidence: "Black tea rises with extraction and falls with TDS (Batali 2020); floral and fruity lean to lower TDS (Batali 2020, drip fractions).", sources: ["R11", "R01"]),
        Attribute(id: "body", label: "Body / viscosity", short: "body", tasteKey: "body", inverseTaste: false, tds: 1, pe: 0.5, pePeak: nil,
                  evidence: "Viscous rises with TDS (Batali 2020) and with extraction in later work.", sources: ["R11", "R02"]),
        Attribute(id: "bitter", label: "Bitterness", short: "bitterness", tasteKey: nil, inverseTaste: false, tds: 1, pe: 1, pePeak: nil,
                  evidence: "Bitter rises with TDS (Batali 2020; Frost 2020); bitter corner is high TDS and high extraction (Guinard 2023).", sources: ["R11", "R05", "R02"]),
        Attribute(id: "astringent", label: "Astringency (dry finish)", short: "astringency", tasteKey: "finish", inverseTaste: true, tds: 1, pe: 1, pePeak: nil,
                  evidence: "Astringent rises with TDS (Batali 2020); astringent corner is high TDS and high extraction (Guinard 2023).", sources: ["R11", "R02"]),
        Attribute(id: "roast", label: "Roasted / ashy", short: "roast/ash", tasteKey: nil, inverseTaste: false, tds: 1, pe: 1, pePeak: nil,
                  evidence: "Brown roast and ashy peak at high TDS and high extraction (Batali 2020; Guinard 2023).", sources: ["R11", "R02"]),
    ]
    public static let notPredicted = ["Clarity / separation — no published link to TDS or extraction; only your tasting can tell."]
    public static let basis = "Published sensory maps of drip coffee tasted at ~65 °C by trained panels (Batali 2020; Frost 2020; Guinard 2023). They describe tendencies, not your preferences; your blind tastings decide what you like."

    public static func index(_ a: Attribute, tds: Double, pe: Double) -> Double {
        let t = (tds - centreTds) / halfTds
        if let peak = a.pePeak { return a.tds * t - peWeight * abs(pe - peak) / halfPe }
        return a.tds * t + peWeight * a.pe * (pe - centrePe) / halfPe
    }

    public static func tendency(_ i: Double) -> (dir: Int, word: String) {
        if i >= 1 { return (2, "noticeably more") }
        if i >= 0.35 { return (1, "more") }
        if i > -0.35 { return (0, "about typical") }
        if i > -1 { return (-1, "less") }
        return (-2, "noticeably less")
    }

    public struct Item: Identifiable {
        public let id: String, label: String, short: String
        public let tasteKey: String?
        public let inverseTaste: Bool
        public let index: Double
        public let dir: Int
        public let word: String
        public let agree: Int?
        public let total: Int
        public let confidence: String   // likely | leaning | uncertain
        public var consistent: Bool { confidence != "uncertain" }
        public let evidence: String
        public let sources: [String]
    }

    public struct Result {
        public let tds: Double, pe: Double
        public let items: [Item]
        public let headline: String
        public let agreement: String?
        public let flags: [String]
        public let design: String?
    }

    public struct Reserved { public let fractionId: String; public let share: Double; public let concentration: Double?; public var measured = false }

    static func fixed(_ v: Double, _ d: Int) -> String { String(format: "%.\(d)f", v) }
    static func join(_ l: [String]) -> String { l.count <= 1 ? l.joined() : l.dropLast().joined(separator: ", ") + " and " + l.last! }
    static func sign(_ v: Int) -> Int { v > 0 ? 1 : v < 0 ? -1 : 0 }

    static func countPhrase(_ lo: Int, _ hi: Int, _ n: Int) -> String { lo != hi ? "\(lo)–\(hi) of \(n)" : lo == n ? "All \(n)" : "\(lo) of \(n)" }

    public static func evaluate(tds: Double, pe: Double, runs: [(tds: Double, pe: Double)] = [], reserved: Reserved? = nil,
                                lead: String = "Central estimate", runsNoun: String = "plausible model variants") -> Result? {
        guard tds.isFinite, pe.isFinite else { return nil }
        let runs = runs.filter { $0.tds.isFinite && $0.pe.isFinite }
        var flags: [String] = []
        if !studiedTds.contains(tds) { flags.append("Cup strength \(fixed(tds, 2)) % is outside the studied 1.0–1.5 % TDS window — directions are extrapolated.") }
        if !studiedPe.contains(pe) { flags.append("Extraction \(fixed(pe, 1)) % is outside the studied 16–24 % window — the extraction part is extrapolated.") }
        let items: [Item] = attributes.map { a in
            let i = index(a, tds: tds, pe: pe)
            let t = tendency(i)
            var agree: Int? = nil
            var total = 0
            if !runs.isEmpty {
                total = runs.count
                agree = runs.filter { sign(tendency(index(a, tds: $0.tds, pe: $0.pe)).dir) == sign(t.dir) }.count
            }
            let share = total > 0 ? Double(agree!) / Double(total) : 1
            let conf = share >= 0.8 ? "likely" : share >= 0.55 ? "leaning" : "uncertain"
            return Item(id: a.id, label: a.label, short: a.short, tasteKey: a.tasteKey, inverseTaste: a.inverseTaste, index: i, dir: t.dir, word: t.word,
                        agree: agree, total: total, confidence: conf, evidence: a.evidence, sources: a.sources)
        }
        let order = ["noticeably more", "more", "noticeably less", "less", "about typical"]
        let phrases: [String] = order.compactMap { w in
            let g = items.filter { $0.word == w }
            guard !g.isEmpty else { return nil }
            return w == "about typical" ? "\(join(g.map { $0.short })) about typical" : "\(w) \(join(g.map { $0.short }))"
        }
        let headline = "\(lead), compared with a classic 1.25 % / 20 % drip cup: \(phrases.joined(separator: "; "))."
        let firm = items.filter { $0.dir != 0 }
        var agreement: String? = nil
        if !runs.isEmpty, !firm.isEmpty {
            let a = firm.compactMap { $0.agree }
            agreement = "\(countPhrase(a.min()!, a.max()!, runs.count)) \(runsNoun) agree with the \(firm.count > 1 ? "more/less calls" : "call")."
        }
        var design: String? = nil
        if let r = reserved, r.share > 0.02 {
            let conc = r.concentration.map { " (\(r.measured ? "measured" : "model ≈") \(fixed(100 * $0, r.measured ? 2 : 1)) % TDS, your most concentrated fraction)" } ?? ""
            design = "You held back \(Int((r.share * 100).rounded())) % of \(r.fractionId)\(conc). In time-fractionated drip brews the first fractions were the most sour, bitter and smoky, later ones sweeter, fruitier and more floral (Batali 2020) — so holding early liquid back should, if anything, push this cup further toward sweet and tea/floral and away from sour and bitter than its strength alone suggests. Direction only: drip fractions are not V4.2 stages."
        }
        return Result(tds: tds, pe: pe, items: items, headline: headline, agreement: agreement, flags: flags, design: design)
    }

    /// The reserved fraction that matters most: held back by more than 2 % and the most concentrated.
    static func reservedShare(_ cupInput: CupInput, _ concOf: (FractionInput) -> Double?) -> Reserved? {
        var reserved: Reserved? = nil
        for f in cupInput.fractions {
            guard let col = f.collected, col > 0 else { continue }
            let avail = max(0, col - f.sampled - f.lost - f.allocatedElsewhere)
            let sel = cupInput.selected[f.id] ?? 0
            let share = avail > 0 ? (avail - sel) / avail : 0
            let conc = concOf(f)
            if share > 0.02, reserved == nil || (conc != nil && conc! > (reserved!.concentration ?? 0)) {
                reserved = Reserved(fractionId: f.id, share: share, concentration: conc)
            }
        }
        return reserved
    }

    /// From a model estimate: central cup TDS × whole-brew (recovered) extraction, all runs, and the most concentrated reserved fraction.
    public static func forEstimate(_ est: ExtractionModel.Estimate, cupInput: CupInput) -> Result? {
        guard est.ok, let c = est.central else { return nil }
        return evaluate(tds: c.cupTdsPercent, pe: c.recoveredYieldPercent,
                        runs: est.allRuns.map { ($0.cupTdsPercent, $0.recoveredYieldPercent) },
                        reserved: reservedShare(cupInput) { c.concentrations[$0.id] })
    }

    /// Readings first: every fraction measured → readings (agreement over the ±0.03 % accuracy corners);
    /// only the cup → its TDS with extraction scaled from the model; nothing → the model. Mirrors core.js.
    public static func forSession(_ s: Session, cupId: String) -> (result: Result, source: String)? {
        guard let input = cupInput(from: s, cupId: cupId) else { return nil }
        let est = ExtractionModel.estimate(session: s, cupInput: input)
        let ev = evaluateCup(input)
        let acc = 0.03
        if ev.mode == .measured, let st = ev.strength, let d = input.doseGrams, d > 0 {
            let tds = ev.measuredCup?.cupTdsPercent ?? st.cupTdsPercent
            // Whole-brew extraction on the same footing as the strength: with a cup reading, the cup's own
            // extraction plus what the fraction readings say was held back. Mirrors core.js 1.6.2.
            let pe = ev.measuredCup.map { $0.servedYieldPercent + (st.recoveredYieldPercent - st.servedYieldPercent) } ?? st.recoveredYieldPercent
            let collected = input.fractions.compactMap { $0.collected }.reduce(0, +)
            let dPe = acc * collected / d
            let runs = [(-1.0, -1.0), (-1.0, 1.0), (1.0, -1.0), (1.0, 1.0)].map { (tds: tds + $0.0 * acc, pe: pe + $0.1 * dPe) }
            var res = reservedShare(input) { $0.concentration }
            res?.measured = true
            guard let r = evaluate(tds: tds, pe: pe, runs: runs, reserved: res,
                                   lead: "From your refractometer readings", runsNoun: "corners of the ±0.03 % reading accuracy") else { return nil }
            return (r, "measured")
        }
        if let mc = ev.measuredCup, est.ok, let c = est.central {
            let tds = mc.cupTdsPercent
            let pe = c.recoveredYieldPercent * tds / c.cupTdsPercent
            let runs = est.allRuns.map { (tds: tds, pe: $0.recoveredYieldPercent * tds / $0.cupTdsPercent) }
            guard let r = evaluate(tds: tds, pe: pe, runs: runs, reserved: reservedShare(input) { c.concentrations[$0.id] },
                                   lead: "From your cup reading", runsNoun: "model splits of that measured strength") else { return nil }
            return (r, "measured-cup")
        }
        return forEstimate(est, cupInput: input).map { ($0, "model") }
    }

    public struct Change { public let id: String, label: String, short: String; public let delta: Double; public let word: String }
    public struct VersusPrevious { public let dTds: Double, dPe: Double; public let items: [Change]; public let sentence: String; public let note: String }

    /// Model-to-model comparison: errors shared by both brews largely cancel.
    public static func compare(_ cur: Result, previous prev: Result) -> VersusPrevious {
        func z(_ x: Double, _ d: Int) -> Double { abs(x) < 0.5 * pow(10, Double(-d)) ? 0 : x }
        let dT = z(cur.tds - prev.tds, 2), dP = z(cur.pe - prev.pe, 1)
        let items: [Change] = cur.items.map { it in
            let before = prev.items.first { $0.id == it.id }
            let d = it.index - (before?.index ?? it.index)
            let w = d >= 0.6 ? "more" : d >= 0.2 ? "slightly more" : d <= -0.6 ? "less" : d <= -0.2 ? "slightly less" : "about the same"
            return Change(id: it.id, label: it.label, short: it.short, delta: d, word: w)
        }
        let changed = items.filter { $0.word != "about the same" }
        let pos = "\(dT >= 0 ? "+" : "")\(fixed(dT, 2)) % TDS, \(dP >= 0 ? "+" : "")\(fixed(dP, 1)) % extraction"
        let sentence = changed.isEmpty ? "Versus your previous brew: essentially the same position (\(pos))."
            : "Versus your previous brew (\(pos)): " + changed.map { "\($0.word) \($0.short)" }.joined(separator: ", ") + "."
        return VersusPrevious(dTds: dT, dPe: dP, items: items, sentence: sentence,
                              note: "Model-to-model difference: errors common to both brews largely cancel. Most reliable when recipe, grind and filter are unchanged.")
    }

    public struct Check: Identifiable {
        public let id: String, label: String, tasteKey: String
        public let rating: Double, baseline: Double
        public let baselineKind: String
        public let tasted: Int, expected: Int
        public let verdict: String   // as expected | opposite to expected | in between | not a firm expectation
    }

    /// Tasted vs expected. Baseline = your own mean for that attribute over other brews when ≥ 3 exist, else the scale midpoint 2.5.
    public static func compare(_ ex: Result, tasting: Tasting, history: [Tasting]) -> [Check] {
        var out: [Check] = []
        for it in ex.items {
            guard let key = it.tasteKey, let r = tasting.intensity[key], r.isFinite else { continue }
            let prev = history.compactMap { $0.intensity[key] }.filter { $0.isFinite }
            let baseline = prev.count >= 3 ? prev.reduce(0, +) / Double(prev.count) : 2.5
            let d = r - baseline
            let tasted = d >= 0.75 ? 1 : d <= -0.75 ? -1 : 0
            let expDir = sign(it.dir) * (it.inverseTaste ? -1 : 1)
            let verdict = !it.consistent || expDir == 0 ? "not a firm expectation" : tasted == 0 ? "in between" : tasted == expDir ? "as expected" : "opposite to expected"
            out.append(Check(id: it.id, label: it.label, tasteKey: key, rating: r, baseline: baseline,
                             baselineKind: prev.count >= 3 ? "your mean of \(prev.count)" : "scale midpoint", tasted: tasted, expected: expDir, verdict: verdict))
        }
        return out
    }
}
