import SwiftUI
import UniformTypeIdentifiers

struct JournalView: View {
    @EnvironmentObject var model: AppModel
    @State var share: [URL] = []
    @State var showShare = false
    @State var showImporter = false
    @State var preview: ImportPreview? = nil
    @State var compare = false

    var body: some View {
        List {
            if let e = model.saveError { Text("Saving failed: \(e). Export a backup now.").foregroundStyle(Theme.danger) }
            if !model.unreadableFiles.isEmpty { Text("\(model.unreadableFiles.count) saved file(s) could not be read and were left untouched on disk.").foregroundStyle(Theme.warn) }
            if needsBackup { Text("Backup reminder: your journal lives only on this phone.").foregroundStyle(Theme.warn) }
            Section {
                HStack {
                    Button("Export JSON") { export() }
                    Button("CSV") { csv() }
                    Button("Import") { showImporter = true }
                    if model.sessions.count >= 2 { Button("Compare") { compare = true } }
                }.buttonStyle(.bordered).font(.caption)
            }
            Section("Brews") {
                if model.sessions.isEmpty { Text("No brews yet.").foregroundStyle(Theme.muted) }
                ForEach(model.sessions) { s in
                    NavigationLink { SessionDetailView(sessionId: s.id) } label: {
                        VStack(alignment: .leading, spacing: 2) {
                            HStack { Text("\(s.starred ? "★ " : "")\(s.bean.name.isEmpty ? "Unnamed bean" : s.bean.name)").bold(); Spacer(); Text(bestLiking(s).map { "♥ " + fmtPct($0) } ?? "").font(Theme.mono) }
                            Text("\(Date(timeIntervalSince1970: s.createdAt / 1000).formatted(date: .abbreviated, time: .shortened)) · \(s.recipe.name.split(separator: " ").first.map(String.init) ?? s.recipe.name)\(modelPosition(s).map { " · ≈\($0) (model)" } ?? "") · \(s.status)\(s.experiment != nil ? " · A/B" : "")")
                                .font(.caption).foregroundStyle(Theme.muted)
                        }
                    }
                }
            }
            if !model.legacy.isEmpty {
                Section("Archived legacy records") {
                    Text("\(model.legacy.count) record(s) imported verbatim from a non-ALIQUOT file (e.g. FRACT Lab). Nothing was converted or dropped; they are included in every backup.")
                        .font(.footnote)
                }
            }
        }
        .navigationTitle("Journal")
        .sheet(isPresented: $showShare) { ShareSheet(items: share) }
        .sheet(isPresented: $compare) { NavigationStack { CompareView() } }
        .fileImporter(isPresented: $showImporter, allowedContentTypes: [.json]) { result in
            guard case .success(let url) = result else { return }
            let scoped = url.startAccessingSecurityScopedResource()
            defer { if scoped { url.stopAccessingSecurityScopedResource() } }
            if let data = try? Data(contentsOf: url) { preview = model.previewImport(data, fileName: url.lastPathComponent) }
            else { model.flash("Could not read the file") }
        }
        .sheet(isPresented: Binding(get: { preview != nil }, set: { if !$0 { preview = nil } })) {
            if let p = preview { ImportPreviewView(preview: p) { model.applyImport(p); preview = nil } cancel: { preview = nil } }
        }
    }

    private var needsBackup: Bool {
        guard !model.sessions.isEmpty else { return false }
        guard let last = model.settings.lastBackupAt else { return true }
        return nowMs() - last > 7 * 86_400_000 && model.sessions.contains { $0.updatedAt > last }
    }

    private func export() {
        do { share = [try model.exportFile()]; showShare = true } catch { model.flash("Export failed: \(error.localizedDescription)") }
    }

    private func csv() {
        do { share = try model.csvFiles(); showShare = true } catch { model.flash("CSV failed: \(error.localizedDescription)") }
    }
}

func bestLiking(_ s: Session) -> Double? { s.tastings.compactMap { $0.liking }.max() }
/// Theoretical TDS / extraction of the first mixed cup, for list rows (labelled as model).
func modelPosition(_ s: Session) -> String? {
    guard let cup = s.cups.first(where: { $0.blendedAt != nil }), let inp = cupInput(from: s, cupId: cup.id),
          let c = ExtractionModel.estimate(session: s, cupInput: inp).central else { return nil }
    return "\(fmt2(c.cupTdsPercent)) % / \(fmt1(c.servedYieldPercent)) %"
}

struct ImportPreviewView: View {
    let preview: ImportPreview
    let apply: () -> Void
    let cancel: () -> Void
    var body: some View {
        NavigationStack {
            List {
                if !preview.ok {
                    Section("Nothing was imported") { ForEach(preview.problems, id: \.self) { Text($0).foregroundStyle(Theme.danger) } }
                } else {
                    Section("Dry run") {
                        if preview.legacyOnly { Text("This file is not an ALIQUOT export. It will be stored verbatim as an archived legacy record so nothing is lost.") }
                        LabeledContent("New brews", value: "\(preview.plan.add.count)")
                        LabeledContent("Already here (identical)", value: "\(preview.plan.skip.count)")
                        LabeledContent("Same id, different content", value: "\(preview.plan.conflicts.count)")
                        LabeledContent("Legacy records to archive", value: "\(preview.legacy.count)")
                        ForEach(preview.problems, id: \.self) { Text($0).foregroundStyle(Theme.warn) }
                        if !preview.plan.conflicts.isEmpty { Text("Conflicts are imported as separate copies; nothing existing is overwritten.").font(.footnote) }
                    }
                    Button("Import") { apply() }.buttonStyle(.borderedProminent)
                }
            }
            .navigationTitle("Import")
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: cancel) } }
        }
    }
}

struct SessionDetailView: View {
    @EnvironmentObject var model: AppModel
    let sessionId: String
    @State var notes = ""
    @State var confirmDelete = false

    var body: some View {
        if let s = model.session(sessionId) {
            let inv = inventory(s)
            List {
                Section {
                    Text("\(Date(timeIntervalSince1970: s.createdAt / 1000).formatted(date: .abbreviated, time: .shortened)) · \(s.recipe.name) · \(s.status)")
                        .font(.footnote).foregroundStyle(Theme.muted)
                    HStack {
                        Button(s.starred ? "Unstar" : "Star recipe") { model.toggleStar(s.id) }
                        if s.status != "complete" { Button("Resume") { model.resume(s.id) } }
                        Spacer()
                        Button("Delete", role: .destructive) { confirmDelete = true }
                    }.buttonStyle(.bordered)
                }
                Section("Setup") {
                    HStack { Text("Dose"); Spacer(); Text("\(fmt2(s.dose.valueGrams)) g").font(Theme.mono); ProvTag(provenance: s.dose.provenance) }
                    LabeledContent("Grinder", value: "\(s.equipment.grinder.name ?? "") \(s.equipment.grinder.setting ?? "")")
                    LabeledContent("Dripper / filter", value: "\(s.equipment.dripper ?? "") / \(s.equipment.filter ?? "")")
                    LabeledContent("Kettle (nominal)", value: s.equipment.kettleTempC.value.map { "\(fmtPct($0)) °C" } ?? "—")
                    LabeledContent("Water", value: s.equipment.water ?? "—")
                }
                Section("Stages") {
                    ForEach(s.stages, id: \.id) { st in
                        let t = stageTiming(st, nowMs: nowMs(), brewStartAt: s.brewStartAt)
                        LabeledContent(st.label, value: "\(fmt1(st.water?.valueGrams ?? st.waterTarget))\(st.water == nil ? "*" : "") g · hold \(t.actualHoldSec.map { "\(Int($0.rounded())) s" } ?? "—") · drain \(t.drawdownSec.map { "\(Int($0.rounded())) s" } ?? "—")")
                    }
                    Text("* recipe target (nominal) — actual water not entered.").font(.caption).foregroundStyle(Theme.muted)
                }
                Section("Fractions") {
                    ForEach(s.fractions, id: \.id) { f in
                        let v = inv[f.id]
                        HStack {
                            Text(f.label)
                            Spacer()
                            Text("\(fmt1(v?.collected)) g · used \(fmt1(v?.allocated)) · left \(fmt1(v?.remaining))").font(.caption.monospaced())
                            if let c = f.collected { ProvTag(provenance: c.provenance) }
                        }
                    }
                }
                ForEach(s.cups, id: \.id) { c in
                    if let ev = evaluate(s, cupId: c.id) {
                        Section(c.label + (c.code.map { " · code \($0)" } ?? "") + (c.condition.map { " · \($0)" } ?? "")) {
                            LabeledContent("Cup mass (logged)", value: "\(fmt1(ev.masses.modelMass)) g")
                            if let m = ev.masses.measuredFinalMass { LabeledContent("Weighed", value: "\(fmt1(m)) g · \(ev.masses.finalMassStatus)") }
                            HStack { Text("Strength"); Spacer()
                                if let mc = ev.measuredCup { Text(String(format: "%.2f %%", mc.cupTdsPercent)).font(Theme.mono); ProvTag(provenance: Prov.measuredTDS) }
                                else if let st = ev.strength { Text(String(format: "%.3f %%", st.cupTdsPercent)).font(Theme.mono); ProvTag(provenance: st.provenance) } else { Text("unknown").foregroundStyle(Theme.muted) }
                            }
                            if let r = c.measuredCupTds?.reading { Text("Cup reading: " + readingSummary(r)).font(.caption).foregroundStyle(Theme.muted) }
                            ForEach(s.fractions.filter { $0.concentration.provenance == Prov.measuredTDS }, id: \.id) { f in
                                Text("\(f.id): \(String(format: "%.2f %%", (f.concentration.value ?? 0) * 100))" + (f.concentration.reading.map { ", " + readingSummary($0) } ?? ""))
                                    .font(.caption).foregroundStyle(Theme.muted)
                            }
                            if let r = ev.measuredCup?.residualPercentPoints {
                                Text(abs(r) <= 0.03 * 2.0.squareRoot() + 1e-9 ? "Cup reading agrees with its fractions within the refractometer's accuracy."
                                     : String(format: "Cup reads %.2f %% %@ than its fractions predict.", abs(r), r > 0 ? "higher" : "lower")).font(.caption)
                            }
                        }
                    }
                }
                ForEach(s.cups.filter { $0.blendedAt != nil }, id: \.id) { c in Section { ResultCardView(session: s, cup: c) } }
                if s.scaleTrace != nil { Section { PourCardView(session: s) } }
                ForEach(s.cups.filter { $0.blendedAt != nil }, id: \.id) { c in
                    if let inp = cupInput(from: s, cupId: c.id) {
                        Section(c.label + " — position") { BrewPositionView(session: s, input: inp, cupId: c.id) }
                    }
                }
                Section("Tasting") {
                    if s.tastings.isEmpty { Text("None recorded.").foregroundStyle(Theme.muted) }
                    ForEach(s.tastings, id: \.id) { t in
                        Text("\(t.fractionId.map { "Fraction \($0)" } ?? (s.cups.first { $0.id == t.cupId }?.label ?? ""))\(t.round.map { " · ~\(fmtPct($0)) °C" } ?? "") · liking \(t.liking.map { fmtPct($0) } ?? "–")\(t.descriptors.isEmpty ? "" : " · " + t.descriptors.joined(separator: ", "))")
                            .font(.footnote)
                    }
                }
                Section("Notes") {
                    TextEditor(text: $notes).frame(minHeight: 90)
                    Button("Save notes") { model.setNotes(s.id, notes) }
                }
            }
            .navigationTitle(s.bean.name.isEmpty ? "Brew" : s.bean.name)
            .onAppear { notes = s.notes }
            .confirmationDialog("Delete this brew permanently?", isPresented: $confirmDelete, titleVisibility: .visible) {
                Button("Delete", role: .destructive) { model.delete(s.id) }
            } message: { Text("Export a backup first if unsure.") }
        } else {
            Text("This brew was deleted.")
        }
    }
}

struct CompareView: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) var dismiss
    var body: some View {
        let two = Array(model.sessions.sorted { $0.createdAt > $1.createdAt }.prefix(2))
        List {
            if two.count == 2 {
                let a = two[0], b = two[1]
                row("Date", day(a), day(b))
                row("Bean", a.bean.name, b.bean.name)
                row("Recipe", a.recipe.id, b.recipe.id)
                row("Dose", fmt2(a.dose.valueGrams), fmt2(b.dose.valueGrams))
                row("Grind", a.equipment.grinder.setting ?? "", b.equipment.grinder.setting ?? "")
                ForEach(Array(Set(a.fractions.map { $0.id } + b.fractions.map { $0.id })).sorted(), id: \.self) { id in
                    row("\(id) collected", fmt1(inventory(a)[id]?.collected), fmt1(inventory(b)[id]?.collected))
                }
                row("Cup mass", fmt1(evaluate(a, cupId: a.cups[0].id)?.masses.modelMass), fmt1(evaluate(b, cupId: b.cups[0].id)?.masses.modelMass))
                row("Best liking", bestLiking(a).map { fmtPct($0) } ?? "—", bestLiking(b).map { fmtPct($0) } ?? "—")
            }
        }
        .navigationTitle("Last two brews")
        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
    }
    private func day(_ s: Session) -> String { Date(timeIntervalSince1970: s.createdAt / 1000).formatted(date: .abbreviated, time: .shortened) }
    private func row(_ k: String, _ a: String, _ b: String) -> some View {
        HStack { Text(k).foregroundStyle(Theme.muted).frame(width: 110, alignment: .leading); Text(a).font(.caption.monospaced()); Spacer(); Text(b).font(.caption.monospaced()) }
    }
}
