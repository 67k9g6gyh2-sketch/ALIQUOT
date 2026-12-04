import SwiftUI

struct MixView: View {
    @EnvironmentObject var model: AppModel
    @State var reading = ""
    @State var overpour: (index: Int, available: Double, previous: Double, reading: Double)? = nil
    @State var finalMassText = ""
    @State var txText: [String: String] = [:]
    @State var showRestart = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text("Mix").font(.system(.largeTitle, design: .serif).weight(.semibold))
                if let s = model.active {
                    if s.status == "brewing" {
                        RackView(session: s)
                        Text("Collect all the fractions first. You're on stage \(s.stageIndex + 1) of \(s.stages.count).").foregroundStyle(Theme.muted)
                    } else {
                        mixBody(s)
                    }
                } else {
                    Text("Nothing to mix yet. Start a brew, or resume one from the journal.").foregroundStyle(Theme.muted)
                }
            }
            .padding()
        }
        .confirmationDialog("Restart this cup's mix?", isPresented: $showRestart, titleVisibility: .visible) {
            Button("Restart mix", role: .destructive) { model.restartMix() }
        } message: { Text("Logged pours for this cup are cleared; the fractions return to inventory.") }
    }

    @ViewBuilder
    private func mixBody(_ s: Session) -> some View {
        let cup = model.cup(s)
        let steps = model.mixSteps(s, cup)
        let cur = steps.firstIndex { !$0.done }
        let ev = evaluate(s, cupId: cup.id)
        let inv = inventory(s)
        RackView(session: s, mixCup: cup, steps: steps)
        if s.cups.count > 1 {
            Picker("Cup", selection: $model.cupId) { ForEach(s.cups, id: \.id) { c in Text(c.label + (c.blendedAt != nil ? " ✓" : "")).tag(c.id) } }
                .pickerStyle(.segmented)
        }
        if let o = overpour {
            Card {
                Text("That reading means \(fmt1(o.reading - o.previous)) g poured, but only \(fmt1(o.available)) g of this fraction exists. A fraction cannot be used twice.")
                    .foregroundStyle(Theme.danger)
                HStack {
                    Button("I poured all of it — record \(fmt1(o.available)) g") {
                        model.recordAll(step: o.index, available: o.available, previous: o.previous, reading: o.reading); overpour = nil
                    }.buttonStyle(.bordered)
                    Button("Re-check") { overpour = nil }
                }
            }
        } else if let i = cur {
            let st = steps[i]
            let prev = i > 0 && i - 1 < cup.steps.count ? cup.steps[i - 1].reading : 0
            let target = prev + (st.target ?? 0)
            Card {
                HStack { Text("Step \(i + 1) of \(steps.count)").font(.subheadline).foregroundStyle(Theme.muted); Spacer(); if let c = cup.code { Text("Code \(c)").font(.subheadline).foregroundStyle(Theme.muted) } }
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Circle().fill(st.kind == "fraction" ? fractionColor(s, st.ref) : Theme.water).frame(width: 12, height: 12)
                    Text(st.kind == "fraction" ? "Pour \(fracName(st.label))" : "Add \(st.label.prefix(1).lowercased() + st.label.dropFirst())")
                        .font(.system(.title2, design: .serif).weight(.semibold))
                }
                if i == 0 { Text("Put the empty mixing carafe on the scale and tare it to 0.0 g.").font(.subheadline) }
                HStack(alignment: .firstTextBaseline) { Text("Scale should read").foregroundStyle(Theme.muted); Spacer(); Text("\(fmt1(target)) g").font(.system(size: 40, weight: .medium, design: .serif).monospacedDigit()) }
                HStack(alignment: .firstTextBaseline) { Text("This pour").font(.subheadline).foregroundStyle(Theme.muted); Spacer(); Text("\(fmt1(st.target)) g").font(Theme.figure).foregroundStyle(Theme.muted) }
                if st.kind == "fraction" && st.ref == "E" { Text("E is the most concentrated part. Pour slowly near the end.").font(.footnote).foregroundStyle(Theme.muted) }
                Text("The scale now reads").font(.caption).foregroundStyle(Theme.muted)
                GramsField(label: "Scale reading after this pour", text: $reading)
                GiantButton(title: "Record") {
                    let value = parseNumber(reading) ?? target
                    switch model.record(step: i, reading: value) {
                    case .ok: reading = ""
                    case .error(let m): model.flash(m)
                    case .overpour(let a, let p, let r): overpour = (i, a, p, r)
                    }
                }
                Text("Leave blank to record exactly the target.").font(.caption).foregroundStyle(Theme.muted)
            }
        } else if let ev = ev {
            Card {
                Text("\(cup.label) is mixed").font(.system(.title2, design: .serif).weight(.semibold))
                row("Cup mass from logged pours", "\(fmt1(ev.masses.modelMass)) g")
                ForEach(ev.masses.perFraction.filter { $0.selected > 0 }, id: \.id) { p in row("\(p.id) in cup", "\(fmt2(p.selected)) g") }
                row("Bypass water", "\(fmt1(ev.masses.bypassGrams)) g")
                ForEach(ev.masses.perFraction.filter { ($0.reserved ?? 0) > 0.05 }, id: \.id) { p in
                    HStack(spacing: 6) {
                        Circle().fill(fractionColor(s, p.id)).frame(width: 10, height: 10)
                        Text("\(p.id) reserved \(fmt2(p.reserved)) g").font(.subheadline.weight(.semibold))
                    }
                    .padding(.horizontal, 12).padding(.vertical, 6).overlay(Capsule().strokeBorder(Theme.edge))
                }
                Text("Weighed the served cup separately? (optional)").font(.caption).foregroundStyle(Theme.muted)
                HStack {
                    TextField(cup.measuredFinalMass.map { fmt1($0.valueGrams) } ?? "grams", text: $finalMassText).keyboardType(.decimalPad).textFieldStyle(.roundedBorder)
                    Button("Save") { model.setFinalMass(parseNumber(finalMassText)); finalMassText = "" }
                }
                reconcileView(ev, cup)
                if let full = cupInput(from: s, cupId: cup.id), let c = ExtractionModel.estimate(session: s, cupInput: full).central {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        ProvTag(provenance: ExtractionModel.provenance)
                        Text("≈ **\(fmt2(c.cupTdsPercent)) % TDS** at **\(fmt1(c.servedYieldPercent)) %** extraction — chart and expected taste below.").font(.subheadline)
                    }
                }
                Text(ev.mode == .measured ? "Measured strength: from your TDS readings — see Explore." : ev.mode == .scenario ? "Measured strength: scenario only — see Explore." : "Measured strength: **unknown** (no refractometer). Only a reading can measure it.")
                    .font(.footnote).foregroundStyle(Theme.muted)
                HStack {
                    Button("Taste") { model.tab = .taste }.buttonStyle(.borderedProminent).tint(Theme.accent).foregroundStyle(Theme.accentInk)
                    Button("Restart mix") { showRestart = true }.buttonStyle(.bordered)
                }
            }
        }
        if cur == nil, let full = cupInput(from: s, cupId: cup.id) {
            ResultCardView(session: s, cup: cup)
            Card { BrewPositionView(session: s, input: full, cupId: cup.id) }
            PourCardView(session: s)
        }
        Card {
            Text("Pour log").font(.headline)
            ForEach(steps) { x in
                HStack {
                    Text(x.done ? "✓" : "\(x.id + 1)").font(Theme.mono).foregroundStyle(Theme.muted).frame(width: 24)
                    Text(x.label)
                    if let d = x.logged?.readingDiscrepancyGrams, d != 0 { Text("reading off \(fmt1(d)) g").font(.caption2).foregroundStyle(Theme.warn) }
                    Spacer()
                    VStack(alignment: .trailing) {
                        Text("\(fmt1(x.logged?.actualGrams ?? x.target)) g").font(Theme.mono)
                        Text("→ \(fmt1(x.cumulative))").font(.caption).foregroundStyle(Theme.muted)
                    }
                }
                .opacity(x.done ? 0.65 : 1)
            }
        }
        if cup.steps.isEmpty { planEditor(s, cup, steps) }
        Card {
            Text("Fraction inventory").font(.headline)
            Grid(alignment: .trailing, horizontalSpacing: 10, verticalSpacing: 6) {
                GridRow { Text("").gridColumnAlignment(.leading); Text("Collected"); Text("Sample/loss"); Text("In cups"); Text("Left") }
                    .font(.caption).foregroundStyle(Theme.muted)
                ForEach(s.fractions.filter { $0.collected != nil }, id: \.id) { f in
                    let v = inv[f.id]
                    GridRow {
                        Text(f.id).gridColumnAlignment(.leading)
                        Text(fmt1(v?.collected)); Text(fmt1((v?.sampled ?? 0) + (v?.lost ?? 0))); Text(fmt1(v?.allocated)); Text(fmt1(v?.remaining)).bold()
                    }.font(Theme.mono)
                }
            }
            DisclosureGroup("Log a sample or spill") {
                ForEach(s.fractions.filter { $0.collected != nil }, id: \.id) { f in
                    HStack {
                        Text(f.id).font(Theme.mono).frame(width: 24)
                        TextField("g", text: Binding(get: { txText[f.id] ?? "" }, set: { txText[f.id] = $0 })).keyboardType(.decimalPad).textFieldStyle(.roundedBorder)
                        Button("Sample") { tx(s, f.id, "sample") }.buttonStyle(.bordered)
                        Button("Spill") { tx(s, f.id, "loss") }.buttonStyle(.bordered)
                    }
                }
            }
        }
    }

    private func tx(_ s: Session, _ fid: String, _ type: String) {
        if let err = model.transaction(sessionId: s.id, fractionId: fid, type: type, grams: parseNumber(txText[fid] ?? "") ?? 0) { model.flash(err) }
        else { txText[fid] = nil; model.flash(type == "sample" ? "Sample logged" : "Loss logged") }
    }

    @ViewBuilder
    private func planEditor(_ s: Session, _ cup: Cup, _ steps: [MixPlanStep]) -> some View {
        Card {
            DisclosureGroup("Blend plan") {
                ForEach(steps.filter { $0.kind == "fraction" }) { x in
                    if let spec = x.spec, spec.mode == "percent" {
                        VStack(alignment: .leading) {
                            HStack { Text(x.label); Spacer(); Text("\(fmtPct(spec.value)) % = \(fmt1(x.target)) g").font(Theme.mono) }
                            Slider(value: Binding(get: { spec.value }, set: { model.setPlan(fractionId: x.ref, spec: SelectionSpec(mode: "percent", value: ($0 / 5).rounded() * 5)) }), in: 0...100)
                                .accessibilityLabel("\(x.label) return percent")
                        }
                    } else {
                        HStack { Text(x.label); Spacer(); Text("\(fmt1(x.target)) g of \(fmt1(x.available)) g").font(Theme.mono) }
                    }
                }
                ForEach(cup.bypassPlan, id: \.id) { b in
                    HStack {
                        Text(b.label)
                        Spacer()
                        Stepper("\(fmt1(b.grams)) g", value: Binding(get: { b.grams }, set: { model.setBypassPlan(id: b.id, grams: $0) }), in: 0...200, step: 5)
                            .fixedSize()
                    }
                }
                Text("Percent means percent of what is left after logged samples and losses\(s.cups.count > 1 ? " and other cups" : ""). Changing pour order does not create new chemistry.")
                    .font(.caption).foregroundStyle(Theme.muted)
            }
        }
    }

    @ViewBuilder
    private func reconcileView(_ ev: CupEvaluation, _ cup: Cup) -> some View {
        if ev.masses.finalMassStatus == "consistent" {
            HStack { ProvTag(provenance: Prov.observedManual); Text("Weighed cup matches the logged streams.").font(.footnote) }
        } else if let d = ev.masses.discrepancyGrams, ev.masses.finalMassStatus != "model-only" {
            VStack(alignment: .leading, spacing: 8) {
                Text("Weighed \(fmt1(ev.masses.measuredFinalMass)) g vs logged \(fmt1(ev.masses.modelMass)) g (\(d > 0 ? "+" : "")\(fmt1(d)) g). \(ev.masses.finalMassStatus == "discrepancy" ? "Strength stays blocked until you say why." : "Reconciled as \(cup.reconciliation?.type ?? "").")")
                    .font(.footnote).foregroundStyle(ev.masses.finalMassStatus == "discrepancy" ? Theme.danger : Theme.warn)
                FlowLayout().callAsFunction {
                    if d > 0 { Chip(title: "Water I didn’t log", on: cup.reconciliation?.type == "unlogged-water") { model.reconcile("unlogged-water") } }
                    if d < 0 {
                        Chip(title: "Coffee spilled from the cup", on: cup.reconciliation?.type == "cup-loss") { model.reconcile("cup-loss") }
                        Chip(title: "Evaporation (water only)", on: cup.reconciliation?.type == "evaporation") { model.reconcile("evaporation") }
                    }
                    Chip(title: "Scale / tare error — trust the logged pours", on: cup.reconciliation?.type == "scale-error") { model.reconcile("scale-error") }
                }
            }
        }
    }

    private func row(_ k: String, _ v: String) -> some View {
        HStack { Text(k).foregroundStyle(Theme.muted); Spacer(); Text(v).font(Theme.mono) }
    }
}
