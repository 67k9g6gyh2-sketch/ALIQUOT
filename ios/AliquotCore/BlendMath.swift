import Foundation

// Port of core.js: fraction ledger, selection, scenario allocation and cup evaluation.
// Every concentration is a DECIMAL mass fraction. Nothing is rounded. Invalid inputs yield nil + an issue.

public enum Severity: String, Equatable { case error, warning }

public struct Issue: Equatable {
    public let severity: Severity
    public let code: String
    public let message: String
    public let field: String?
}

public enum EvalMode: String, Equatable {
    case massOnly = "observed-mass-only"
    case scenario = "scenario"
    case measured = "measured"
}

public enum Defaults {
    public static let finalMassToleranceGrams = 0.5
    public static let finalMassTolerancePercent = 0.3
    public static let implausibleFractionTdsPercent = 6.0
    public static let declaredMaxSolubleFractionOfDose = 0.30
    public static let waterCpJPerGK = 4.18
}

public enum ReferenceRegion {
    public static let tdsPercent: ClosedRange<Double> = 1.15...1.35
    public static let extractionPercent: ClosedRange<Double> = 18...22
    public static let label = "Historical SCA/Lockhart filter-coffee region (context only, conventional brewing)"
}

struct IssueList {
    var items: [Issue] = []
    mutating func add(_ s: Severity, _ code: String, _ message: String, _ field: String? = nil) {
        items.append(Issue(severity: s, code: code, message: message, field: field))
    }
    var hasErrors: Bool { items.contains { $0.severity == .error } }

    /// Validate a mass; nil + issue when missing, non-finite or negative.
    mutating func mass(_ v: Double?, _ field: String, allowNil: Bool = false) -> Double? {
        guard let v = v else {
            if !allowNil { add(.error, "missing-mass", "\(field) is missing", field) }
            return nil
        }
        if !v.isFinite { add(.error, "invalid-number", "\(field) is not a finite number", field); return nil }
        if v < 0 { add(.error, "negative-mass", "\(field) is negative (\(v) g)", field); return nil }
        return v
    }
}

// MARK: - Inventory

public struct FractionInventory: Equatable {
    public let id: String
    public let collected: Double?
    public let sampled: Double
    public let lost: Double
    public let allocated: Double
    public let availableAfterLosses: Double?
    public let remaining: Double?
    public let issues: [Issue]
}

public func fractionInventory(_ f: Fraction, cups: [Cup]) -> FractionInventory {
    var iss = IssueList()
    let collected = iss.mass(f.collected?.valueGrams, "\(f.id).collected", allowNil: true)
    var sampled = 0.0, lost = 0.0
    for t in f.transactions {
        guard let g = iss.mass(t.grams, "\(f.id).\(t.type)") else { continue }
        if t.type == "sample" { sampled += g }
        else if t.type == "loss" { lost += g }
        else { iss.add(.error, "unknown-transaction", "\(f.id): unknown transaction type \"\(t.type)\"", f.id) }
    }
    var allocated = 0.0
    for cup in cups {
        for a in cup.allocations where a.fractionId == f.id {
            if let g = iss.mass(a.grams, "\(cup.id).\(f.id)") { allocated += g }
        }
    }
    guard let c = collected else {
        if sampled > 0 || lost > 0 || allocated > 0 {
            iss.add(.error, "uncollected-use", "\(f.id) has samples or allocations but no collected mass", f.id)
        }
        return FractionInventory(id: f.id, collected: nil, sampled: sampled, lost: lost, allocated: allocated,
                                 availableAfterLosses: nil, remaining: nil, issues: iss.items)
    }
    let afterRaw = c - sampled - lost
    if afterRaw < -CoreInfo.eps {
        iss.add(.error, "sample-exceeds-collected", "\(f.id): samples + losses (\(sampled + lost) g) exceed the collected \(c) g", f.id)
    }
    let after = max(0, afterRaw)
    let remRaw = after - allocated
    if remRaw < -CoreInfo.eps {
        iss.add(.error, "overbooked", "\(f.id): cups use \(allocated) g but only \(after) g is available (short \(-remRaw) g)", f.id)
    }
    return FractionInventory(id: f.id, collected: c, sampled: sampled, lost: lost, allocated: allocated,
                             availableAfterLosses: after, remaining: max(0, remRaw), issues: iss.items)
}

public func inventory(_ s: Session) -> [String: FractionInventory] {
    var out: [String: FractionInventory] = [:]
    for f in s.fractions { out[f.id] = fractionInventory(f, cups: s.cups) }
    return out
}

/// Percent is of the mass available AFTER logged samples and losses.
public func resolveSelection(_ spec: SelectionSpec?, available: Double?) -> (grams: Double?, issues: [Issue]) {
    var iss = IssueList()
    guard let spec = spec else { return (0, []) }
    guard let avail = available, avail.isFinite, avail >= 0 else {
        iss.add(.error, "no-available-mass", "Available mass is unknown")
        return (nil, iss.items)
    }
    switch spec.mode {
    case "percent":
        guard spec.value.isFinite, spec.value >= 0, spec.value <= 100 else {
            iss.add(.error, "invalid-percent", "Return percent must be 0–100 (got \(spec.value))")
            return (nil, iss.items)
        }
        return (avail * spec.value / 100, [])
    case "grams":
        guard let g = iss.mass(spec.value, "selection") else { return (nil, iss.items) }
        if g > avail + CoreInfo.eps {
            iss.add(.error, "selection-exceeds-available", "Requested \(g) g but only \(avail) g is available")
            return (nil, iss.items)
        }
        return (g, [])
    default:
        iss.add(.error, "invalid-selection", "Unknown selection mode \"\(spec.mode)\"")
        return (nil, iss.items)
    }
}

// MARK: - Scenario allocation

public struct ScenarioResult {
    public let ok: Bool
    public let totalSolidsGrams: Double?
    public let concentrations: [String: Double]?
    public let issues: [Issue]
}

/// S_total = D·Y/100; c_j = S_total·q_j / Σ(m_j·q_j), using ORIGINAL collected masses.
public func scenarioConcentrations(doseGrams: Double?, yieldPercent: Double?, weights: [String: Double?],
                                   collected: [(id: String, grams: Double)]) -> ScenarioResult {
    var iss = IssueList()
    let d = iss.mass(doseGrams, "dose")
    if let d = d, d <= 0 { iss.add(.error, "zero-dose", "Dose must be greater than 0 g", "dose") }
    let y = yieldPercent ?? .nan
    if !(y.isFinite && y >= 0 && y <= 100) {
        iss.add(.error, "invalid-yield", "Assumed recovered yield must be 0–100 %", "yieldPercent")
    }
    for c in collected {
        let q = weights[c.id] ?? nil
        if q == nil || !(q!.isFinite) || q! <= 0 {
            iss.add(.error, "invalid-weight", "Relative weight for \(c.id) must be > 0", c.id)
        }
        _ = iss.mass(c.grams, "\(c.id).collected")
    }
    if iss.hasErrors { return ScenarioResult(ok: false, totalSolidsGrams: nil, concentrations: nil, issues: iss.items) }
    let total = d! * y / 100
    var z = 0.0
    for c in collected { z += c.grams * (weights[c.id]!)! }
    if !(z > 0) {
        iss.add(.error, "scenario-not-evaluable", "Σ(m·q) is 0 — no collected mass to allocate")
        return ScenarioResult(ok: false, totalSolidsGrams: nil, concentrations: nil, issues: iss.items)
    }
    var conc: [String: Double] = [:]
    for c in collected { conc[c.id] = total * (weights[c.id]!)! / z }
    return ScenarioResult(ok: true, totalSolidsGrams: total, concentrations: conc, issues: iss.items)
}

// MARK: - Cup evaluation

public struct FractionInput: Equatable {
    public var id: String
    public var collected: Double?
    public var sampled: Double
    public var lost: Double
    public var allocatedElsewhere: Double
    public var concentration: Double?
    public var concentrationProvenance: String
    public init(id: String, collected: Double?, sampled: Double = 0, lost: Double = 0, allocatedElsewhere: Double = 0,
                concentration: Double? = nil, concentrationProvenance: String = Prov.missing) {
        self.id = id; self.collected = collected; self.sampled = sampled; self.lost = lost
        self.allocatedElsewhere = allocatedElsewhere; self.concentration = concentration
        self.concentrationProvenance = concentrationProvenance
    }
}

public struct ScenarioSpec: Equatable {
    public var yieldPercent: Double?
    public var weights: [String: Double?]
    public init(yieldPercent: Double?, weights: [String: Double?]) { self.yieldPercent = yieldPercent; self.weights = weights }
}

public struct CupInput: Equatable {
    public var doseGrams: Double?
    public var fractions: [FractionInput]
    public var selected: [String: Double]
    public var bypassGrams: [Double]
    public var otherGrams: [Double]
    public var otherSolids: [Double]
    public var measuredFinalMass: Double?
    public var reconciliation: String?
    public var measuredCupTds: Double?
    public var scenario: ScenarioSpec?
    public init(doseGrams: Double?, fractions: [FractionInput], selected: [String: Double], bypassGrams: [Double] = [],
                otherGrams: [Double] = [], otherSolids: [Double] = [], measuredFinalMass: Double? = nil,
                reconciliation: String? = nil, measuredCupTds: Double? = nil, scenario: ScenarioSpec? = nil) {
        self.doseGrams = doseGrams; self.fractions = fractions; self.selected = selected; self.bypassGrams = bypassGrams
        self.otherGrams = otherGrams; self.otherSolids = otherSolids; self.measuredFinalMass = measuredFinalMass
        self.reconciliation = reconciliation; self.measuredCupTds = measuredCupTds; self.scenario = scenario
    }
}

public struct FractionMasses: Equatable {
    public let id: String
    public let collected: Double?
    public let available: Double?
    public let selected: Double
    public let reserved: Double?
}

public struct Masses: Equatable {
    public let selectedGrams: Double
    public let bypassGrams: Double
    public let otherGrams: Double
    public let modelMass: Double
    public let measuredFinalMass: Double?
    public let finalMass: Double
    public let finalMassStatus: String
    public let discrepancyGrams: Double?
    public let perFraction: [FractionMasses]
}

public struct FractionSolids: Equatable {
    public let id: String
    public let concentration: Double?
    public let solidsCollected: Double?
    public let solidsSelected: Double
    public let solidsReserved: Double?
}

public struct Solids: Equatable {
    public let provenance: String
    public let solidsCollected: Double
    public let solidsAvailable: Double
    public let solidsSelected: Double
    public let solidsDelivered: Double
    public let perFraction: [FractionSolids]
    public let solidsFactor: Double
}

public struct Strength: Equatable {
    public let provenance: String
    public let cupTdsPercent: Double
    public let servedYieldPercent: Double
    public let recoveredYieldPercent: Double
}

public struct MeasuredCup: Equatable {
    public let cupTdsPercent: Double
    public let solidsGrams: Double
    public let servedYieldPercent: Double
    public let predictedTdsPercent: Double?
    public let residualPercentPoints: Double?
}

public struct CupEvaluation: Equatable {
    public let mode: EvalMode
    public let masses: Masses
    public let solids: Solids?
    public let strength: Strength?
    public let measuredCup: MeasuredCup?
    public let issues: [Issue]
    public let warnings: [Issue]
    public let notes: [String]
}

public let scenarioNote = "SCENARIO / NOT MEASURED. Both axes are derived from the same assumed solids inventory; the plotted location is a conditional accounting result, not empirical evidence."

public func evaluateCup(_ input: CupInput) -> CupEvaluation {
    var iss = IssueList()
    var warn = IssueList()
    let d = iss.mass(input.doseGrams, "dose")
    let doseOk = (d ?? 0) > 0
    if let d = d, d <= 0 { iss.add(.error, "zero-dose", "Dose must be greater than 0 g", "dose") }

    struct Row { let id: String; let collected: Double?; let available: Double?; let selected: Double; let elsewhere: Double; let c: Double?; let prov: String }
    var rows: [Row] = []
    for f in input.fractions {
        let collected = iss.mass(f.collected, "\(f.id).collected", allowNil: true)
        let sampled = iss.mass(f.sampled, "\(f.id).sampled") ?? 0
        let lost = iss.mass(f.lost, "\(f.id).lost") ?? 0
        let elsewhere = iss.mass(f.allocatedElsewhere, "\(f.id).allocatedElsewhere") ?? 0
        let sel = iss.mass(input.selected[f.id] ?? 0, "\(f.id).selected") ?? 0
        var available: Double? = nil
        if let c = collected {
            let raw = c - sampled - lost
            if raw < -CoreInfo.eps { iss.add(.error, "sample-exceeds-collected", "\(f.id): samples + losses exceed collected mass", f.id) }
            available = max(0, raw)
            if sel > available! - elsewhere + CoreInfo.eps {
                iss.add(.error, "selection-exceeds-available", "\(f.id): \(sel) g selected but only \(max(0, available! - elsewhere)) g remains", f.id)
            }
        } else if sel > 0 {
            iss.add(.error, "uncollected-use", "\(f.id) selected but never collected", f.id)
        }
        rows.append(Row(id: f.id, collected: collected, available: available, selected: sel, elsewhere: elsewhere,
                        c: f.concentration, prov: f.concentrationProvenance))
    }
    var bypass = 0.0
    for (i, b) in input.bypassGrams.enumerated() { bypass += iss.mass(b, "bypass[\(i)]") ?? 0 }
    var other = 0.0
    for (i, o) in input.otherGrams.enumerated() { other += iss.mass(o, "other[\(i)]") ?? 0 }
    var otherSolids = 0.0
    for (i, o) in input.otherSolids.enumerated() { otherSolids += iss.mass(o, "other[\(i)].solids") ?? 0 }
    let selectedGrams = rows.reduce(0.0) { $0 + $1.selected }
    let modelMass = selectedGrams + bypass + other

    // Final mass reconciliation — never silent.
    var finalMass = modelMass
    var solidsFactor = 1.0
    var status = "model-only"
    var discrepancy: Double? = nil
    let measured: Double? = input.measuredFinalMass == nil ? nil : iss.mass(input.measuredFinalMass, "measuredFinalMass")
    if let m = measured {
        let diff = m - modelMass
        discrepancy = diff
        let tol = max(Defaults.finalMassToleranceGrams, modelMass * Defaults.finalMassTolerancePercent / 100)
        if abs(diff) <= tol {
            // Within scale tolerance: keep the weighed cup (one direct measurement); the gap stays visible.
            finalMass = m; status = "consistent"
        } else if let rec = input.reconciliation {
            if rec == "unlogged-water" && diff > 0 { finalMass = m; status = "reconciled:unlogged-water" }
            else if rec == "cup-loss" && diff < 0 { finalMass = m; solidsFactor = modelMass > 0 ? m / modelMass : 0; status = "reconciled:cup-loss" }
            else if rec == "evaporation" && diff < 0 { finalMass = m; status = "reconciled:evaporation" }
            else if rec == "scale-error" { finalMass = modelMass; status = "reconciled:scale-error" }
            else {
                status = "discrepancy"
                iss.add(.error, "reconciliation-mismatch", "Reconciliation \"\(rec)\" does not fit a \(diff > 0 ? "heavier" : "lighter") cup", "reconciliation")
            }
        } else {
            status = "discrepancy"
            iss.add(.error, "final-mass-discrepancy", "Weighed cup \(m) g differs from logged streams \(modelMass) g by \(diff) g. Reconcile before deriving strength.", "measuredFinalMass")
        }
    }

    func isMeasured(_ r: Row) -> Bool { r.prov == Prov.measuredTDS && (r.c?.isFinite ?? false) }
    for r in rows where isMeasured(r) && (r.c! < 0 || r.c! > 1) {
        iss.add(.error, "invalid-concentration", "\(r.id): concentration must be a decimal 0–1", r.id)
    }
    let relevantCollected = rows.filter { ($0.collected ?? 0) > 0 }
    let relevantSelected = rows.filter { $0.selected > 0 }
    var mode = EvalMode.massOnly
    var conc: [String: Double] = [:]
    var concProv = ""
    let allMeasured = !relevantCollected.isEmpty && relevantCollected.allSatisfy(isMeasured)
    if allMeasured {
        mode = .measured; concProv = Prov.derived
        for r in rows where isMeasured(r) { conc[r.id] = r.c! }
    } else if let sc = input.scenario {
        let res = scenarioConcentrations(doseGrams: d, yieldPercent: sc.yieldPercent, weights: sc.weights,
                                         collected: relevantCollected.map { (id: $0.id, grams: $0.collected!) })
        iss.items.append(contentsOf: res.issues)
        if res.ok, let c = res.concentrations { mode = .scenario; concProv = Prov.scenario; conc = c }
    } else if rows.contains(where: isMeasured) {
        let missing = relevantCollected.filter { !isMeasured($0) }.map { $0.id }
        warn.add(.warning, "partial-measurement", "Measured TDS missing for \(missing.joined(separator: ", ")) — cup strength stays unknown")
    }

    let perFractionMasses = rows.map { r in
        FractionMasses(id: r.id, collected: r.collected, available: r.available, selected: r.selected,
                       reserved: r.available.map { max(0, $0 - r.elsewhere - r.selected) })
    }
    let masses = Masses(selectedGrams: selectedGrams, bypassGrams: bypass, otherGrams: other, modelMass: modelMass,
                        measuredFinalMass: measured, finalMass: finalMass, finalMassStatus: status,
                        discrepancyGrams: discrepancy, perFraction: perFractionMasses)

    var solids: Solids? = nil
    var strength: Strength? = nil
    var notes: [String] = []
    if mode != .massOnly && !iss.hasErrors {
        func c(_ id: String) -> Double { conc[id] ?? 0 }
        let sCollected = relevantCollected.reduce(0.0) { $0 + $1.collected! * c($1.id) }
        let sAvailable = relevantCollected.reduce(0.0) { $0 + ($1.available ?? 0) * c($1.id) }
        let sSelected = relevantSelected.reduce(0.0) { $0 + $1.selected * c($1.id) }
        let sDelivered = sSelected * solidsFactor + otherSolids
        let per = rows.map { r -> FractionSolids in
            let has = (r.collected ?? 0) > 0
            return FractionSolids(id: r.id, concentration: has ? conc[r.id] : nil,
                                  solidsCollected: r.collected.map { $0 * c(r.id) },
                                  solidsSelected: r.selected * c(r.id),
                                  solidsReserved: r.available.map { max(0, $0 - r.elsewhere - r.selected) * c(r.id) })
        }
        for r in relevantCollected where c(r.id) * 100 > Defaults.implausibleFractionTdsPercent {
            warn.add(.warning, "implausible-concentration", "\(r.id) works out to \(c(r.id) * 100) % TDS — unusually concentrated for a filter-coffee fraction (heuristic flag, not capped)", r.id)
        }
        solids = Solids(provenance: concProv, solidsCollected: sCollected, solidsAvailable: sAvailable, solidsSelected: sSelected,
                        solidsDelivered: sDelivered, perFraction: per, solidsFactor: solidsFactor)
        if finalMass > 0 && doseOk {
            strength = Strength(provenance: concProv, cupTdsPercent: 100 * sDelivered / finalMass,
                                servedYieldPercent: 100 * sDelivered / d!, recoveredYieldPercent: 100 * sCollected / d!)
        } else if !(finalMass > 0) {
            iss.add(.error, "empty-cup", "Cup mass is 0 g — strength undefined")
        }
        if mode == .scenario { notes.append(scenarioNote) }
    }

    var measuredCup: MeasuredCup? = nil
    if let t = input.measuredCupTds {
        if !t.isFinite || t < 0 || t > 1 {
            iss.add(.error, "invalid-concentration", "Measured cup TDS must be a decimal 0–1", "measuredCupTds")
        } else if status != "discrepancy" && doseOk && finalMass > 0 {
            let s = t * finalMass
            let predicted = (mode == .measured) ? strength?.cupTdsPercent : nil
            measuredCup = MeasuredCup(cupTdsPercent: 100 * t, solidsGrams: s, servedYieldPercent: 100 * s / d!,
                                      predictedTdsPercent: predicted, residualPercentPoints: predicted.map { 100 * t - $0 })
        }
    }
    return CupEvaluation(mode: mode, masses: masses, solids: solids, strength: strength, measuredCup: measuredCup,
                         issues: iss.items, warnings: warn.items, notes: notes)
}

// MARK: - Session adapter (mirrors core.js cupInputFromSession)

public func cupInput(from s: Session, cupId: String) -> CupInput? {
    guard let cup = s.cups.first(where: { $0.id == cupId }) else { return nil }
    let inv = inventory(s)
    var selected: [String: Double] = [:]
    for a in cup.allocations { selected[a.fractionId, default: 0] += a.grams }
    let fr = s.fractions.map { f -> FractionInput in
        let i = inv[f.id]!
        let here = cup.allocations.filter { $0.fractionId == f.id }.reduce(0.0) { $0 + $1.grams }
        return FractionInput(id: f.id, collected: i.collected, sampled: i.sampled, lost: i.lost,
                             allocatedElsewhere: i.allocated - here, concentration: f.concentration.value,
                             concentrationProvenance: f.concentration.provenance)
    }
    return CupInput(doseGrams: s.dose.valueGrams, fractions: fr, selected: selected,
                    bypassGrams: cup.bypass.map { $0.grams }, otherGrams: cup.other.map { $0.grams },
                    otherSolids: cup.other.map { $0.solidsGrams ?? 0 },
                    measuredFinalMass: cup.measuredFinalMass?.valueGrams, reconciliation: cup.reconciliation?.type,
                    measuredCupTds: cup.measuredCupTds?.value,
                    scenario: s.scenario.enabled ? ScenarioSpec(yieldPercent: s.scenario.yieldPercent, weights: s.scenario.weights) : nil)
}

public func evaluate(_ s: Session, cupId: String) -> CupEvaluation? {
    guard let input = cupInput(from: s, cupId: cupId) else { return nil }
    return evaluateCup(input)
}
