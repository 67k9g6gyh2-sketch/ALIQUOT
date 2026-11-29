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
                Text("\(r.name) · \(fmt1(parseNumber(doseText) ?? su.dose)) g · \(r.stages.map { "\(Int($0.waterGrams)) g" }.joined(separator: " / "))\(r.bypass.isEmpty ? "" : " · bypass " + r.bypass.map { "\(Int($0.grams)) g" }.joined(separator: " + "))")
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
