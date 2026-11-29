import SwiftUI
import Charts

/// Optional science: never needed to brew.
struct ExploreView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) var dismiss
    @State var traditional = false
    @State var tutorial = false
    @State var tds: [String: String] = [:]
    @State var cupTds = ""
    @State var instrument = ""
    @State var yieldText = ""
    @State var weightText: [String: String] = [:]
    @State var abFraction = "E"
    @State var abA = "65"
    @State var abB = "100"
    @State var coffeeTemp = ""

    private var session: Session? {
        model.active ?? model.sessions.max { $0.createdAt < $1.createdAt }
    }

    var body: some View {
        NavigationStack {
            Group {
                if let s = session { content(s) } else { Text("No brews yet.").padding() }
            }
            .navigationTitle("Explore")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
    }

    /// Before anything is poured, preview the PLANNED blend so the chart has something honest to show.
    private func input(_ s: Session, _ cup: Cup) -> (CupInput, Bool)? {
        guard var inp = cupInput(from: s, cupId: cup.id) else { return nil }
        let planned = cup.steps.isEmpty && s.status != "brewing"
        if planned {
            let steps = model.mixSteps(s, cup)
            var sel: [String: Double] = [:]
            for x in steps where x.kind == "fraction" { if let t = x.target { sel[x.ref] = t } }
            inp.selected = sel
            inp.bypassGrams = steps.filter { $0.kind == "bypass" }.map { $0.target ?? 0 }
            inp.fractions = inp.fractions.map { var f = $0; f.allocatedElsewhere = 0; return f }
            inp.measuredFinalMass = nil; inp.measuredCupTds = nil
        }
        return (inp, planned)
    }

    @ViewBuilder
    private func content(_ s: Session) -> some View {
        let cup = model.cup(s)
        if let res = input(s, cup) {
            let inp = res.0
            let planned = res.1
            let ev = evaluateCup(inp)
            let point = chartPoint(ev)
            let grid = tutorial ? sensitivityGrid(inp) : []
            let collected = s.fractions.filter { $0.collected != nil }
            List {
                Section {
                    Text("\(s.bean.name.isEmpty ? "Unnamed bean" : s.bean.name) · \(cup.label). Nothing here is needed to brew.").font(.footnote).foregroundStyle(Theme.muted)
                    if planned { Text("Showing the **planned** blend — nothing has been poured into the cup yet.").font(.footnote) }
                }
                Section("Where this brew sits") {
                    BrewPositionView(session: s, input: inp, cupId: cup.id)
                }
                Section("Strength & Brewing Control Chart") {
                    Picker("Mode", selection: $traditional) { Text("Fraction-aware").tag(false); Text("Traditional").tag(true) }.pickerStyle(.segmented)
                    if point.kind == .none && grid.isEmpty {
                        Text("Cup TDS unknown; chart point not identified. Enter measured TDS below, or opt in to a labelled scenario.").font(.footnote)
                    }
                    if ev.mode == .scenario {
                        HStack(alignment: .top) { ProvTag(provenance: Prov.scenario); Text("Both axes are derived from the same assumed solids inventory; the plotted location is a conditional accounting result, not empirical evidence.").font(.footnote) }
                    }
                    if !grid.isEmpty {
                        Text("Tutorial: nine deliberately different hypotheses (3 recovered yields × 3 E:M:L profiles). Their spread is not a confidence interval.").font(.footnote).foregroundStyle(Theme.scenario)
                    }
                    chart(ev, point, grid, dose: s.dose.valueGrams)
                        .frame(height: 260)
                        .accessibilityLabel(point.kind == .none ? "Chart with no point: strength unknown" : "Chart point at \(fmt2(point.y)) percent TDS")
                    Text("Box: historical SCA/Lockhart region (context for conventional filter coffee, not your target). Line: 0–90 g bypass (pure dilution). Filled dot = measured; open dashed dot = scenario. x = \(traditional ? "apparent extraction of the served cup" : "delivered solids ÷ dose").")
                        .font(.caption).foregroundStyle(Theme.muted)
                    if let st = ev.strength {
                        HStack { Text("Cup TDS"); Spacer(); Text(String(format: "%.4f %%", st.cupTdsPercent)).font(Theme.mono); ProvTag(provenance: st.provenance) }
                        LabeledContent("Delivered solids ÷ dose", value: String(format: "%.3f %%", st.servedYieldPercent))
                        LabeledContent("All recovered fractions ÷ dose", value: String(format: "%.3f %%", st.recoveredYieldPercent))
                    }
                    if let m = ev.measuredCup {
                        LabeledContent("Measured cup TDS", value: String(format: "%.3f %%", m.cupTdsPercent))
                        if let r = m.residualPercentPoints { LabeledContent("Measured − mass-weighted prediction", value: String(format: "%.3f pp", r)) }
                    }
                    ForEach(Array((ev.issues + ev.warnings).enumerated()), id: \.offset) { _, i in
                        Text("\(i.severity.rawValue.uppercased()): \(i.message)").font(.caption).foregroundStyle(i.severity == .error ? Theme.danger : Theme.warn)
                    }
                    Toggle("Show tutorial hypothesis grid", isOn: $tutorial)
                    Text("Yields count solids that reached your vessels or cup — not total extraction from the grounds.").font(.caption).foregroundStyle(Theme.muted)
                }
                Section("Measured TDS (refractometer)") {
                    Text("Coffee-specific TDS from an instrument only. Water ppm is not coffee TDS and is never subtracted automatically.").font(.caption).foregroundStyle(Theme.muted)
                    TextField("Instrument (e.g. DiFluid R2 Extract)", text: $instrument)
                    Text("Type one reading or several separated by spaces (1.42 1.43 1.41); several are kept and averaged.").font(.caption).foregroundStyle(Theme.muted)
                    ForEach(collected, id: \.id) { f in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("\(fracName(f.label)) TDS %")
                                if let r = f.concentration.reading { Text(readingSummary(r)).font(.caption).foregroundStyle(Theme.muted) }
                            }
                            TextField(f.concentration.value.map { String(format: "%.3f", $0 * 100) } ?? "—", text: Binding(get: { tds[f.id] ?? "" }, set: { tds[f.id] = $0 }))
                                .keyboardType(.decimalPad).multilineTextAlignment(.trailing)
                            Button("Save") { model.setFractionTDS(sessionId: s.id, fractionId: f.id, readings: parseReadings(tds[f.id] ?? ""), instrument: instrument); tds[f.id] = nil }
                        }
                    }
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text("\(cup.label) final TDS %")
                            if let r = cup.measuredCupTds?.reading { Text(readingSummary(r)).font(.caption).foregroundStyle(Theme.muted) }
                        }
                        TextField(cup.measuredCupTds.map { String(format: "%.3f", $0.value * 100) } ?? "—", text: $cupTds).keyboardType(.decimalPad).multilineTextAlignment(.trailing)
                        Button("Save") { model.setCupTDS(sessionId: s.id, cupId: cup.id, readings: parseReadings(cupTds), instrument: instrument); cupTds = "" }
                    }
                }
                Section("What-if scenario (opt-in)") {
                    Text("Without a refractometer, strength is unknown. A scenario asks: if the fractions held this much dissolved coffee, split in this ratio, what would the cup be? Accounting, not evidence.").font(.footnote)
                    Toggle("Scenario on", isOn: Binding(get: { s.scenario.enabled }, set: { v in model.updateScenario(sessionId: s.id) { $0.enabled = v } }))
                    if s.scenario.enabled {
                        HStack {
                            Text("Assumed recovered solids (% of dose)")
                            TextField(s.scenario.yieldPercent.map { fmtPct($0) } ?? "choose", text: $yieldText).keyboardType(.decimalPad).multilineTextAlignment(.trailing)
                        }
                        ForEach(collected, id: \.id) { f in
                            HStack {
                                Text("Relative weight \(f.id)")
                                TextField((s.scenario.weights[f.id] ?? nil).map { fmtPct($0) } ?? "—", text: Binding(get: { weightText[f.id] ?? "" }, set: { weightText[f.id] = $0 }))
                                    .keyboardType(.decimalPad).multilineTextAlignment(.trailing)
                            }
                        }
                        Button("Apply assumptions") {
                            let y = parseNumber(yieldText)
                            let w = weightText.compactMapValues { parseNumber($0) }
                            model.updateScenario(sessionId: s.id) { sc in
                                if let y = y { sc.yieldPercent = y }
                                for (k, v) in w { sc.weights[k] = .some(v) }
                                sc.label = "custom"
                            }
                            yieldText = ""; weightText = [:]
                        }
                        ForEach(tutorialProfiles, id: \.id) { p in
                            Button(p.label) {
                                model.updateScenario(sessionId: s.id) { sc in
                                    for f in collected { sc.weights[f.id] = .some(p.weights[f.id] ?? 1) }
                                    if sc.yieldPercent == nil { sc.yieldPercent = 15 }
                                    sc.label = p.label
                                }
                            }
                        }
                        Text("Presets are illustrative mechanisms — not fitted values, not sweetness, not published V4.2 coefficients.").font(.caption).foregroundStyle(Theme.muted)
                    }
                }
                Section("Why mass alone cannot tell you TDS") { nonIdentifiability(inp) }
                Section("Mass balance") {
                    let mb = massBalance(doseGrams: s.dose.valueGrams, contactWater: s.stages.map { $0.water?.valueGrams ?? $0.waterTarget },
                                         collected: collected.compactMap { $0.collected?.valueGrams })
                    LabeledContent("Contact water\(s.stages.contains { $0.water == nil } ? " (some nominal)" : "")", value: "\(fmt1(mb.contactWaterGrams)) g")
                    LabeledContent("Collected", value: "\(fmt1(mb.collectedGrams)) g")
                    LabeledContent("Apparent unrecovered", value: "\(fmt1(mb.apparentUnrecoveredGrams)) g")
                    Text(MassBalance.note).font(.caption).foregroundStyle(Theme.muted)
                    ForEach(Array(mb.warnings.enumerated()), id: \.offset) { _, w in Text(w.message).font(.caption).foregroundStyle(Theme.warn) }
                }
                Section("Cup temperature estimate") {
                    HStack { Text("Combined fractions °C"); TextField(s.temps["coffee"].flatMap { $0 }.map { fmt1($0) } ?? "—", text: $coffeeTemp).keyboardType(.decimalPad).multilineTextAlignment(.trailing)
                        Button("Save") { model.setTemp(sessionId: s.id, key: "coffee", value: parseNumber(coffeeTemp)); coffeeTemp = "" } }
                    let streams = [ThermalStream(grams: ev.masses.selectedGrams, tempC: s.temps["coffee"].flatMap { $0 }, label: "combined fractions")]
                        + cup.bypass.map { ThermalStream(grams: $0.grams, tempC: $0.tempC, label: $0.label) }
                    let t = mixTemperature(streams)
                    if let v = t.tempC {
                        HStack { Text(String(format: "%.1f °C", v)).font(Theme.mono); ProvTag(provenance: Prov.scenario) }
                        ForEach(t.assumptions, id: \.self) { Text($0).font(.caption).foregroundStyle(Theme.muted) }
                    } else {
                        Text("Not computable — missing: \(t.missing.joined(separator: ", ")). Bypass temperatures are entered on Mix → Pour log.").font(.footnote)
                    }
                }
                Section("A/B blind test from this brew") {
                    Text("Two equal-mass cups that differ only in how much of one fraction returns; withheld coffee is replaced by water.").font(.footnote)
                    Picker("Fraction", selection: $abFraction) { ForEach(collected, id: \.id) { Text($0.id).tag($0.id) } }
                    HStack { Text("Cup A %"); TextField("65", text: $abA).keyboardType(.decimalPad); Text("Cup B %"); TextField("100", text: $abB).keyboardType(.decimalPad) }
                    Button("Plan two blind cups") {
                        if let e = model.planAB(sessionId: s.id, fractionId: abFraction, percentA: parseNumber(abA) ?? -1, percentB: parseNumber(abB) ?? -1) { model.flash(e) }
                        else { model.flash("A/B cups planned — Mix guides each cup"); dismiss() }
                    }.disabled(collected.isEmpty)
                    let trials = model.sessions.flatMap { x in x.preferences.map { p -> String in
                        guard let id = p.preferredCupId, let c = x.cups.first(where: { $0.id == id }) else { return "none" }
                        return c.label.replacingOccurrences(of: "Cup ", with: "")
                    } }
                    let ps = preferenceSummary(trials)
                    Text("Across all brews: \(ps.sentence)\(ps.twoSidedSignTestP.map { String(format: " Sign-test p = %.2f.", $0) } ?? "")").font(.footnote)
                    Text("Exploratory. Small numbers of trials cannot separate a real preference from day-to-day variation.").font(.caption).foregroundStyle(Theme.muted)
                }
                Section("Research library") {
                    Text("Summaries, DOIs and what each study does NOT establish for V4.2 are in bibliography.json and docs/EVIDENCE.md in the repository. Equations here are mass-balance derivations; no published coefficient is used as a default.")
                        .font(.footnote)
                }
                Section("Diagnostics") {
                    LabeledContent("App / core / schema", value: "\(AppModel.appVersion) / \(CoreInfo.coreVersion) / \(CoreInfo.schemaVersion)")
                    LabeledContent("Brews stored", value: "\(model.sessions.count)")
                    Toggle("Hold-end notifications", isOn: Binding(get: { model.settings.holdAlerts }, set: { model.settings.holdAlerts = $0; model.saveSettings() }))
                }
            }
        }
    }

    @ChartContentBuilder
    private func pathMarks(_ name: String, _ pts: [XY]) -> some ChartContent {
        ForEach(Array(pts.enumerated()), id: \.offset) { _, p in
            LineMark(x: .value("x", p.x), y: .value("y", p.y), series: .value("path", name))
        }
    }

    private func chart(_ ev: CupEvaluation, _ point: ChartPoint, _ grid: [GridPoint], dose: Double) -> some View {
        let bypass: [XY] = ev.solids.map { bypassPath(solidsDelivered: $0.solidsDelivered, doseGrams: dose, baseMassWithoutBypass: ev.masses.selectedGrams + ev.masses.otherGrams, from: 0, to: 90) } ?? []
        let gridPts = grid.compactMap { g -> XY? in
            guard let x = g.servedYieldPercent, let y = g.tdsPercent else { return nil }
            return XY(x: x, y: y)
        }
        let ys = gridPts.map { $0.y } + bypass.map { $0.y } + [point.y ?? 0]
        let xs = gridPts.map { $0.x } + bypass.map { $0.x } + [point.x ?? 0]
        let yMax = max(1.6, ((ys.max() ?? 0) * 1.1 * 4).rounded(.up) / 4)
        let xMax = max(25, ((xs.max() ?? 0) / 5).rounded(.up) * 5 + 5)
        return Chart {
            RectangleMark(xStart: .value("x0", ReferenceRegion.extractionPercent.lowerBound), xEnd: .value("x1", ReferenceRegion.extractionPercent.upperBound),
                          yStart: .value("y0", ReferenceRegion.tdsPercent.lowerBound), yEnd: .value("y1", ReferenceRegion.tdsPercent.upperBound))
                .foregroundStyle(Theme.mineral.opacity(0.18))
            pathMarks("bypass", bypass).foregroundStyle(Theme.accent)
            ForEach(Array(gridPts.enumerated()), id: \.offset) { _, p in
                PointMark(x: .value("x", p.x), y: .value("y", p.y))
                    .symbol { Circle().strokeBorder(Theme.scenario, style: StrokeStyle(lineWidth: 1.5, dash: [2, 2])).frame(width: 8, height: 8) }
            }
            if let x = point.x, let y = point.y {
                if point.kind == .scenario {
                    PointMark(x: .value("x", x), y: .value("y", y))
                        .symbol { Circle().strokeBorder(Theme.scenario, style: StrokeStyle(lineWidth: 2, dash: [3, 2])).frame(width: 14, height: 14) }
                } else {
                    PointMark(x: .value("x", x), y: .value("y", y)).symbolSize(120).foregroundStyle(Theme.text)
                }
                if !traditional, let sx = point.secondaryX {
                    PointMark(x: .value("x", sx), y: .value("y", y)).symbolSize(30).foregroundStyle(point.kind == .scenario ? Theme.scenario : Theme.text)
                }
            }
        }
        .chartXScale(domain: 0...xMax)
        .chartYScale(domain: 0...yMax)
        .chartXAxisLabel(traditional ? "apparent extraction of served cup (%)" : "delivered solids ÷ dose (%)")
        .chartYAxisLabel("cup TDS (%)")
    }

    @ViewBuilder
    private func nonIdentifiability(_ inp: CupInput) -> some View {
        let profiles: [(String, [String: Double])] = [("E:M:L = 1.5 : 1.0 : 0.5 % TDS", ["E": 0.015, "M": 0.010, "L": 0.005]),
                                                      ("E:M:L = 3.0 : 2.0 : 1.0 % TDS", ["E": 0.030, "M": 0.020, "L": 0.010])]
        if inp.fractions.contains(where: { $0.id == "E" }) && inp.fractions.allSatisfy({ $0.collected != nil }) {
            Text("Your exact masses fit both invented profiles equally well, yet they put the cup in very different places:").font(.footnote)
            ForEach(profiles, id: \.0) { p in
                let r = evaluateCup(CupInput(doseGrams: inp.doseGrams, fractions: inp.fractions.map { var f = $0; f.concentration = p.1[f.id] ?? 0.01; f.concentrationProvenance = Prov.measuredTDS; return f },
                                             selected: inp.selected, bypassGrams: inp.bypassGrams, otherGrams: inp.otherGrams, otherSolids: inp.otherSolids))
                LabeledContent(p.0, value: r.strength.map { String(format: "%.2f %% TDS · %.1f %%", $0.cupTdsPercent, $0.servedYieldPercent) } ?? "—")
            }
            Text("Recipe time, grind and dose are logged as covariates, not formula inputs.").font(.caption).foregroundStyle(Theme.muted)
        } else {
            Text("Available after an E/M/L brew is collected.").font(.footnote)
        }
    }
}
