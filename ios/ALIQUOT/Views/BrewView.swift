import SwiftUI

struct BrewView: View {
    @EnvironmentObject var model: AppModel
    var body: some View {
        if let s = model.active, s.status == "brewing", model.currentStage(s) != nil {
            StageView(sessionId: s.id)
        } else {
            BrewHomeView()
        }
    }
}

/// "60 g / 80 g / 40 g", or for a percolation schedule "pours to 45 / 130 / 210 g, no valve".
func pourSummary(_ r: RecipeTemplate) -> String {
    if let p = r.stages.first?.pulses, !p.isEmpty {
        return "pours to " + p.map { String(Int($0.toGrams)) }.joined(separator: " / ") + " g, no valve"
    }
    return r.stages.map { "\(Int($0.waterGrams)) g" }.joined(separator: " / ")
}

struct BrewHomeView: View {
    @EnvironmentObject var model: AppModel
    @State var setup: Recipes.Setup? = nil
    @State var doseText = ""
    @State var kettleText = ""

    var body: some View {
        let su = setup ?? model.defaultSetup(Recipes.all[0].id)
        let r = Recipes.template(su.recipeId) ?? Recipes.all[0]
        ScrollView {
            VStack(alignment: .leading, spacing: 14) {
                if let s = model.active, s.status != "brewing" {
                    Card {
                        Text("Brew from \(Date(timeIntervalSince1970: s.createdAt / 1000).formatted(date: .abbreviated, time: .shortened)) is at **\(s.status)**.")
                        Button("Continue") { model.tab = s.status == "mixing" ? .mix : .taste }
                    }
                }
                let drafts = model.sessions.filter { $0.status != "complete" && $0.id != model.activeId }
                if let latest = drafts.max(by: { $0.updatedAt < $1.updatedAt }) {
                    Card {
                        Text("\(drafts.count) unfinished brew\(drafts.count > 1 ? "s" : "") saved.")
                        Button("Resume latest") { model.resume(latest.id) }
                    }
                }
                Text("Brew").font(.system(.largeTitle, design: .serif).weight(.semibold))
                GiantButton(title: "Start \(r.name.components(separatedBy: " ").first ?? r.name)") { start(su) }
                Text("\(r.name) · \(fmt1(parseNumber(doseText) ?? su.dose)) g · \(pourSummary(r))\(r.bypass.isEmpty ? "" : " · bypass " + r.bypass.map { "\(Int($0.grams)) g" }.joined(separator: " + "))")
                    .font(.footnote).foregroundStyle(Theme.muted)
                TextField("Bean (e.g. Victrola Colombia Nohora Nelly)", text: binding(\.bean, su))
                    .textFieldStyle(.roundedBorder)
                DisclosureGroup("Recipe & equipment") {
                    VStack(alignment: .leading, spacing: 10) {
                        Picker("Recipe", selection: Binding(get: { su.recipeId }, set: { setup = model.defaultSetup($0); doseText = ""; kettleText = "" })) {
                            ForEach(Recipes.all) { Text($0.name).tag($0.id) }
                        }
                        Text(r.note).font(.footnote).foregroundStyle(Theme.muted)
                        HStack {
                            labeled("Dose (g)") { TextField("\(fmt1(su.dose))", text: $doseText).keyboardType(.decimalPad) }
                            labeled("Kettle setting (°C)") { TextField(su.kettleC.map { fmt1($0) } ?? "", text: $kettleText).keyboardType(.decimalPad) }
                        }
                        Toggle("I weighed this dose (store as a scale reading)", isOn: binding(\.doseWeighed, su))
                        HStack {
                            labeled("Grinder") { TextField("", text: binding(\.grinder, su)) }
                            labeled("Setting") { TextField("", text: binding(\.setting, su)) }
                        }
                        labeled("Dripper") { TextField("", text: binding(\.dripper, su)) }
                        labeled("Filter") { TextField("", text: binding(\.filter, su)) }
                        labeled("Water") { TextField("e.g. 52 ppm mineralised (drops)", text: binding(\.water, su)) }
                    }
                    .textFieldStyle(.roundedBorder)
                    .padding(.top, 8)
                }
                Text("Times start when each pour ends. Weights are what you read on the scale — the app never invents them.")
                    .font(.footnote).foregroundStyle(Theme.muted)
            }
            .padding()
        }
    }

    private func binding<T>(_ kp: WritableKeyPath<Recipes.Setup, T>, _ current: Recipes.Setup) -> Binding<T> {
        Binding(get: { (setup ?? current)[keyPath: kp] }, set: { v in var s = setup ?? current; s[keyPath: kp] = v; setup = s })
    }

    private func labeled<C: View>(_ title: String, @ViewBuilder _ c: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 4) { Text(title).font(.caption).foregroundStyle(Theme.muted); c() }
    }

    private func start(_ su: Recipes.Setup) {
        var s = su
        if let d = parseNumber(doseText) {
            guard d > 0 else { model.flash("Dose must be above 0 g"); return }
            s.dose = d
        }
        if let k = parseNumber(kettleText) { s.kettleC = k }
        model.start(s)
        setup = nil; doseText = ""; kettleText = ""
    }
}

struct StageView: View {
    @EnvironmentObject var model: AppModel
    @EnvironmentObject var scale: ScaleConnection
    let sessionId: String
    @State var weights: [String: String] = [:]
    @State var bleCandidate: [String: (grams: Double, deviceId: String, sequence: Int)] = [:]
    @State var waterText = ""
    @State var showDiscard = false

    var body: some View {
        if let s = model.session(sessionId), let st = model.currentStage(s) {
            TimelineView(.periodic(from: .now, by: 0.25)) { ctx in
                content(s, st, now: ctx.date.timeIntervalSince1970 * 1000)
            }
            .confirmationDialog("Discard this brew?", isPresented: $showDiscard, titleVisibility: .visible) {
                Button("Discard brew", role: .destructive) { model.discard() }
            }
        }
    }

    @ViewBuilder
    private func content(_ s: Session, _ st: Stage, now: Double) -> some View {
        if st.kind == "percolation" { percolationContent(s, st, now: now) } else { closedContent(s, st, now: now) }
    }

    // MARK: Percolation (HyTrac): water and drip overlap; switch vessels by time; no valve.

    private func clock(_ sec: Double) -> String { let r = Int(max(0, sec).rounded()); return "\(r / 60):" + String(format: "%02d", r % 60) }
    private func pulseText(_ p: Pulse, prev: Double) -> String {
        if p.tare == true { return "Tare, then pour \(Int(p.toGrams - prev)) g (\(Int(p.toGrams)) g in total)" }
        return p.atSec == 0 ? "\(p.label ?? "Bloom") to \(Int(p.toGrams)) g" : "Pour to \(Int(p.toGrams)) g"
    }

    @ViewBuilder
    private func percolationContent(_ s: Session, _ st: Stage, now: Double) -> some View {
        let tm = stageTiming(st, nowMs: now, brewStartAt: s.brewStartAt)
        let fracs: [Fraction] = st.fractionIds.compactMap { id in s.fractions.first { $0.id == id } }
        let k = min(st.vesselSwitches.count, max(0, fracs.count - 1))
        let col = fracs.isEmpty ? Theme.m : fractionColor(s, fracs[k].id)
        let pulses = st.pulses ?? []
        let elapsed = tm.elapsedSec ?? 0
        let due = pulses.filter { $0.atSec <= elapsed + 1e-9 }.count
        let nextPulse: Pulse? = due < pulses.count ? pulses[due] : nil
        let sw = st.switchAtSec ?? []
        let switchDue = st.vesselSwitches.count < sw.count && elapsed >= sw[st.vesselSwitches.count]
        let started = tm.started ?? (tm.phase != .pour)
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                RackView(session: s)
                HStack(alignment: .firstTextBaseline) {
                    Circle().fill(col).frame(width: 14, height: 14)
                    Text(st.label).font(.system(.largeTitle, design: .serif).weight(.semibold))
                    Spacer()
                    Text("\(s.recipe.name.components(separatedBy: " ").first ?? ""), no valve").font(.subheadline).foregroundStyle(Theme.muted)
                }
                VStack(spacing: 10) {
                    switch tm.phase {
                    case .pour:
                        if !started {
                            Text("Pour").font(.subheadline).foregroundStyle(Theme.muted)
                            Text("\(fmt1(st.waterTarget)) g").font(.system(size: 72, weight: .regular, design: .serif).monospacedDigit())
                                .minimumScaleFactor(0.6).lineLimit(1)
                            if let kc = s.equipment.kettleTempC.value {
                                HStack(spacing: 6) { Text("Kettle \(fmtPct(kc)) °C").font(.subheadline).foregroundStyle(Theme.muted); ProvTag(provenance: Prov.nominal) }
                            }
                            schedule(pulses, due: 0, started: false)
                            Text("Put vessel \(fracs.first?.id ?? "") under the dripper and tare.").frame(maxWidth: .infinity).foregroundStyle(Theme.muted)
                            GiantButton(title: "Start: first water") { model.pourStart() }
                        } else {
                            Text(mmss(elapsed)).font(Theme.bigDigits).frame(maxWidth: .infinity).minimumScaleFactor(0.6).lineLimit(1)
                            Group {
                                if let n = nextPulse { Text("Next at **\(clock(n.atSec))**: \(pulseText(n, prev: due > 0 ? pulses[due - 1].toGrams : 0))") }
                                else { Text("All water is in. Tap when the last pour ends.") }
                            }.frame(maxWidth: .infinity).foregroundStyle(Theme.muted)
                            schedule(pulses, due: due, started: true)
                            collecting(fracs, k, col)
                            switchButton(fracs, st, due: switchDue)
                            GiantButton(title: "Last pour done", primary: nextPulse == nil) { model.pourDone() }
                        }
                    case .draining:
                        Text(mmss(elapsed)).font(Theme.bigDigits).frame(maxWidth: .infinity).minimumScaleFactor(0.6).lineLimit(1)
                        let drainHint = sw.count > st.vesselSwitches.count ? "Switch at about \(clock(sw[st.vesselSwitches.count]))." : "Tap when the drip stops."
                        Text(LocalizedStringKey("Draining into **\(fracs.isEmpty ? "" : fracs[k].id)**. \(drainHint)"))
                            .frame(maxWidth: .infinity).foregroundStyle(Theme.muted)
                        collecting(fracs, k, col)
                        switchButton(fracs, st, due: switchDue)
                        GiantButton(title: "Flow stopped") { model.flowStop() }
                    default:
                        Text("The brew took \(clock(tm.brewSec ?? 0)); the drawdown after the last pour took \(Int((tm.drawdownSec ?? 0).rounded())) s.")
                            .frame(maxWidth: .infinity).foregroundStyle(Theme.muted)
                        ForEach(fracs, id: \.id) { f in weighCard(s, f) }
                    }
                }
                .padding(16)
                .background(Theme.card, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Theme.text, lineWidth: 1.5))
                if scale.isConnected && tm.phase != .drained { PourLiveRow(session: s, stage: st) }
                if !sw.isEmpty && tm.phase != .drained {
                    Text("Switch vessels by time: " + sw.enumerated().compactMap { j, t in j + 1 < fracs.count ? "\(fracs[j + 1].id) at \(clock(t))" : nil }.joined(separator: ", ") + ". The model uses the times you actually tap.")
                        .font(.footnote).foregroundStyle(Theme.muted)
                }
                DisclosureGroup("Water actually poured") {
                    HStack {
                        TextField("\(fmt1(st.waterTarget)) (nominal)", text: $waterText).keyboardType(.decimalPad).textFieldStyle(.roundedBorder)
                        Button("Save") { model.setWater(stageId: st.id, grams: parseNumber(waterText)); waterText = "" }
                    }
                    if let w = st.water { HStack { Text("\(fmt1(w.valueGrams)) g"); ProvTag(provenance: w.provenance) } }
                }
                HStack {
                    Button("Undo") { model.undo() }
                    Button("Save & leave") { model.leave() }
                    Spacer()
                    Button("Discard", role: .destructive) { showDiscard = true }
                }
                .buttonStyle(.borderless).font(.body.weight(.semibold)).tint(Theme.text)
                if !started {
                    Text("With the HyTrac you can see the drip and slide the next vessel in while it runs. Keep each vessel on the scale only while you pour; weigh each fraction at the end.")
                        .font(.caption).foregroundStyle(Theme.muted)
                }
            }
            .padding()
        }
        .onChange(of: due) { _, _ in if started { UINotificationFeedbackGenerator().notificationOccurred(.warning) } }
        .onChange(of: switchDue) { _, v in if v { UINotificationFeedbackGenerator().notificationOccurred(.warning) } }
    }

    private func schedule(_ pulses: [Pulse], due: Int, started: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(pulses.enumerated()), id: \.offset) { j, p in
                let done = started && j < due, upcoming = started && j == due
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(clock(p.atSec)).font(.system(.body, design: .serif).weight(.semibold)).monospacedDigit()
                    Text(pulseText(p, prev: j > 0 ? pulses[j - 1].toGrams : 0)).fontWeight(upcoming ? .semibold : .regular)
                }
                .foregroundStyle(done ? Theme.muted : Theme.text)
                .strikethrough(done)
                .accessibilityElement(children: .combine)
                .accessibilityLabel("\(clock(p.atSec)): \(pulseText(p, prev: j > 0 ? pulses[j - 1].toGrams : 0))\(done ? ", done" : upcoming ? ", next" : "")")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func collecting(_ fracs: [Fraction], _ k: Int, _ col: Color) -> some View {
        HStack(spacing: 8) {
            Circle().fill(col).frame(width: 10, height: 10).accessibilityHidden(true)
            Text("Collecting **\(fracs.isEmpty ? "" : fracName(fracs[k].label))**.")
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder
    private func switchButton(_ fracs: [Fraction], _ st: Stage, due: Bool) -> some View {
        if fracs.count > 1 && st.vesselSwitches.count < fracs.count - 1 {
            let title = "Switch to \(fracName(fracs[st.vesselSwitches.count + 1].label))\(due ? " now" : "")"
            if due { GiantButton(title: title) { model.vesselSwitch() } }
            else { Button(title) { model.vesselSwitch() }.buttonStyle(.bordered).frame(maxWidth: .infinity) }
        }
    }

    @ViewBuilder
    private func closedContent(_ s: Session, _ st: Stage, now: Double) -> some View {
        let tm = stageTiming(st, nowMs: now, brewStartAt: s.brewStartAt)
        let fracs = st.fractionIds.compactMap { id in s.fractions.first { $0.id == id } }
        let next = s.stageIndex + 1 < s.stages.count ? s.stages[s.stageIndex + 1] : nil
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                RackView(session: s)
                HStack(alignment: .firstTextBaseline) {
                    Circle().fill(fracs.first.map { fractionColor(s, $0.id) } ?? Theme.m).frame(width: 14, height: 14)
                    Text(st.label).font(.system(.largeTitle, design: .serif).weight(.semibold))
                    Spacer()
                    Text("Stage \(s.stageIndex + 1) of \(s.stages.count)").font(.subheadline).foregroundStyle(Theme.muted)
                }
                VStack(spacing: 10) {
                    if tm.phase == .pour {
                        Text("Pour to").font(.subheadline).foregroundStyle(Theme.muted)
                        Text("\(fmt1(st.waterTarget)) g").font(.system(size: 72, weight: .regular, design: .serif).monospacedDigit())
                            .minimumScaleFactor(0.6).lineLimit(1)
                        if let k = s.equipment.kettleTempC.value {
                            HStack(spacing: 6) { Text("Kettle \(fmtPct(k)) °C").font(.subheadline).foregroundStyle(Theme.muted); ProvTag(provenance: Prov.nominal) }
                        }
                    } else {
                        HStack(alignment: .firstTextBaseline) {
                            Text("Poured").font(.subheadline).foregroundStyle(Theme.muted)
                            Spacer()
                            Text("\(fmt1(st.waterTarget)) g").font(Theme.figure)
                        }
                    }
                    phaseView(s, st, tm, fracs)
                }
                .padding(16)
                .background(Theme.card, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).strokeBorder(Theme.text, lineWidth: 1.5))
                if scale.isConnected && tm.phase != .drained { PourLiveRow(session: s, stage: st) }
                DisclosureGroup("Water actually added") {
                    HStack {
                        TextField("\(fmt1(st.waterTarget)) (nominal)", text: $waterText).keyboardType(.decimalPad).textFieldStyle(.roundedBorder)
                        Button("Save") { model.setWater(stageId: st.id, grams: parseNumber(waterText)); waterText = "" }
                    }
                    if let w = st.water { HStack { Text("\(fmt1(w.valueGrams)) g"); ProvTag(provenance: w.provenance) } }
                }
                Text(next.map { "Next: \($0.kind == "closed" ? "close the valve, then " : "")add \(Int($0.waterTarget)) g for \($0.label)." } ?? "Next: mix the cup.")
                HStack {
                    Button("Undo") { model.undo() }
                    Button("Save & leave") { model.leave() }
                    Spacer()
                    Button("Discard", role: .destructive) { showDiscard = true }
                }
                .buttonStyle(.borderless).font(.body.weight(.semibold)).tint(Theme.text)
                if s.stageIndex == 0 && tm.phase == .pour {
                    Text("Timers run from your taps, so they survive app switching. If you allow notifications, one arrives when a hold ends while Aliquot is in the background.")
                        .font(.caption).foregroundStyle(Theme.muted)
                }
            }
            .padding()
        }
    }

    @ViewBuilder
    private func phaseView(_ s: Session, _ st: Stage, _ tm: StageTiming, _ fracs: [Fraction]) -> some View {
        switch tm.phase {
        case .pour:
            if let p = st.events.pourStartAt {
                Text(mmss((nowMs() - p) / 1000)).font(.system(size: 36, weight: .light, design: .serif).monospacedDigit()).foregroundStyle(Theme.muted)
            }
            Text("\(st.kind == "closed" ? "Valve closed." : "Valve open.") Tare, then pour \(Int(st.waterTarget)) g.")
                .frame(maxWidth: .infinity).foregroundStyle(Theme.muted)
            if st.holdUntilBrewClockSec != nil && st.events.pourStartAt == nil {
                GiantButton(title: "Start pouring") { model.pourStart() }
            } else {
                GiantButton(title: "I finished pouring") { model.pourDone() }
                if st.events.pourStartAt == nil {
                    Button("Tap when you start pouring (optional)") { model.pourStart() }.frame(maxWidth: .infinity).font(.footnote)
                }
            }
        case .hold, .openNow, .readyToOpen:
            let alert = tm.phase == .openNow
            Text(tm.phase == .hold ? mmss(tm.holdRemainingSec) : alert ? "+" + mmss(tm.overrunSec) : mmss(tm.holdElapsedSec))
                .font(Theme.bigDigits).foregroundStyle(Theme.text).frame(maxWidth: .infinity).minimumScaleFactor(0.6).lineLimit(1)
                .accessibilityLabel(tm.phase == .hold ? "Hold, \(Int(tm.holdRemainingSec ?? 0)) seconds left" : "Hold complete")
            if let h = st.holdSec, h > 0 {
                let p = tm.phase == .hold ? min(1, 1 - (tm.holdRemainingSec ?? 0) / h) : 1
                GeometryReader { g in
                    ZStack(alignment: .leading) {
                        Capsule().fill(Theme.bg)
                        Capsule().fill(fracs.first.map { fractionColor(s, $0.id) } ?? Theme.m).frame(width: g.size.width * p)
                    }
                }
                .frame(height: 8).accessibilityHidden(true)
            }
            Text(tm.phase == .hold ? "Holding \(Int(st.holdSec ?? 0)) s after the pour" : alert ? "Hold done. Open the valve now." : "No timed hold. Open the valve when ready.")
                .frame(maxWidth: .infinity).foregroundStyle(alert ? Theme.text : Theme.muted).fontWeight(alert ? .semibold : .regular)
            GiantButton(title: "Open valve", primary: tm.phase != .hold) { model.valveOpen() }
            if st.stir != "none" { Text("Stir: \(st.stir)").font(.footnote).foregroundStyle(Theme.muted) }
        case .draining:
            let k = min(st.vesselSwitches.count, max(0, fracs.count - 1))
            Text(mmss(tm.drainElapsedSec)).font(Theme.bigDigits).frame(maxWidth: .infinity)
            Text("Draining\(fracs.isEmpty ? "" : " into \(fracs[k].id)"). The hold was \(Int((tm.actualHoldSec ?? 0).rounded())) s.")
                .frame(maxWidth: .infinity).foregroundStyle(Theme.muted)
            if fracs.count > 1 && st.vesselSwitches.count < fracs.count - 1 {
                Button("Switch to the next vessel (\(fracName(fracs[st.vesselSwitches.count + 1].label)))") { model.vesselSwitch() }
                    .buttonStyle(.bordered).frame(maxWidth: .infinity)
            }
            GiantButton(title: "Flow stopped") { model.flowStop() }
        case .drained:
            Text("Drawdown took \(Int((tm.drawdownSec ?? 0).rounded())) s; the hold was \(Int((tm.actualHoldSec ?? 0).rounded())) s.")
                .frame(maxWidth: .infinity).foregroundStyle(Theme.muted)
            ForEach(fracs, id: \.id) { f in weighCard(s, f) }
        }
    }

    private func weighCard(_ s: Session, _ f: Fraction) -> some View {
        Card {
            Text("Weigh \(f.label) (tared vessel)").font(.subheadline).foregroundStyle(Theme.muted)
            GramsField(label: "\(f.label) grams", text: Binding(get: { weights[f.id] ?? "" }, set: { weights[f.id] = $0; bleCandidate[f.id] = nil }))
            if let cap = scale.stableCapture() {
                Button("Use scale reading: \(fmt1(cap.grams)) g") {
                    weights[f.id] = fmt1(cap.grams)
                    bleCandidate[f.id] = cap
                }
                .buttonStyle(.bordered)
            } else if scale.isConnected {
                Text("Scale connected — \(scale.verified ? scale.stabilityText() : "experimental driver, type the reading")").font(.caption).foregroundStyle(Theme.muted)
            }
            Button("\(f.collected == nil ? "Save" : "Update") \(f.id) weight") { save(s, f) }
                .buttonStyle(.borderedProminent).tint(Theme.accent).foregroundStyle(Theme.accentInk).frame(maxWidth: .infinity)
        }
    }

    private func save(_ s: Session, _ f: Fraction) {
        guard let g = parseNumber(weights[f.id] ?? ""), g >= 0 else { model.flash("Enter the grams shown on the scale"); return }
        var rec = WeightRecord(valueGrams: g, provenance: Prov.observedManual, recordedAt: nowMs(), origin: "manual",
                               sensorChannel: "unknown", stabilityQuality: "user-read", confirmationStatus: "confirmed")
        if let c = bleCandidate[f.id], fmt1(c.grams) == weights[f.id] {
            rec = WeightRecord(valueGrams: c.grams, provenance: Prov.observedBLE, recordedAt: nowMs(), origin: "ble", deviceIdentifier: c.deviceId,
                               sensorChannel: "unknown", streamSequence: Double(c.sequence), stabilityQuality: "stable window (provisional policy)",
                               confirmationStatus: "confirmed")
        }
        model.saveFraction(sessionId: s.id, fractionId: f.id, record: rec)
        weights[f.id] = nil; bleCandidate[f.id] = nil
    }
}
