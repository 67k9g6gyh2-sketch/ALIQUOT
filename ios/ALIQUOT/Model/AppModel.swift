import SwiftUI
import UIKit
import UserNotifications

/// One planned or completed step of the scale-guided blend.
struct MixPlanStep: Identifiable {
    let id: Int
    let kind: String            // "fraction" | "bypass"
    let ref: String
    let label: String
    let target: Double?
    let available: Double?
    let spec: SelectionSpec?
    let nominalTempC: Double?
    let logged: MixStep?
    let cumulative: Double
    var done: Bool { logged != nil }
}

enum RecordResult: Equatable { case ok, error(String), overpour(available: Double, previous: Double, reading: Double) }

struct ImportPreview {
    var ok: Bool
    var problems: [String]
    var plan: Journal.MergePlan
    var legacy: [JSONValue]
    var waters: [WaterProfile]
    var legacyOnly: Bool
}

@MainActor
final class AppModel: ObservableObject {
    static let appVersion = "1.10.0"
    enum Tab: Hashable { case brew, mix, taste, journal }

    @Published var sessions: [Session] = []
    @Published var legacy: [JSONValue] = []
    @Published var activeId: String?
    @Published var cupId: String = "cup1"
    @Published var tab: Tab = .brew
    @Published var saveError: String?
    @Published var unreadableFiles: [String] = []
    @Published var settings = AppSettings()
    @Published var toast: String?

    private var undoStack: [Session] = []
    private let store = SessionStore()

    init() {
        let loaded = store.loadSessions()
        sessions = loaded.sessions
        unreadableFiles = loaded.unreadable
        settings = store.loadSettings()
        legacy = store.loadLegacy()
        if let b = sessions.filter({ $0.status == "brewing" }).max(by: { $0.updatedAt < $1.updatedAt }) {
            activeId = b.id; cupId = b.cups.first?.id ?? "cup1"
        } else if let m = sessions.filter({ $0.status == "mixing" || $0.status == "tasting" }).max(by: { $0.updatedAt < $1.updatedAt }),
                  nowMs() - m.updatedAt < 6 * 3_600_000 {
            activeId = m.id; cupId = m.cups.first?.id ?? "cup1"; tab = m.status == "mixing" ? .mix : .taste
        }
    }

    // MARK: basics
    var active: Session? { sessions.first { $0.id == activeId } }
    func session(_ id: String?) -> Session? { sessions.first { $0.id == id } }

    func mutate(_ id: String, undoable: Bool = true, _ change: (inout Session) -> Void) {
        guard let i = sessions.firstIndex(where: { $0.id == id }) else { return }
        if undoable { undoStack.append(sessions[i]); if undoStack.count > 40 { undoStack.removeFirst() } }
        var s = sessions[i]
        change(&s)
        s.updatedAt = nowMs()
        sessions[i] = s
        persist(s)
    }

    func persist(_ s: Session) {
        do { try store.save(s); saveError = nil } catch { saveError = error.localizedDescription }
    }

    func saveSettings() {
        do { try store.saveSettings(settings) } catch { saveError = error.localizedDescription }
    }

    func log(_ s: inout Session, _ type: String, _ detail: JSONValue? = nil) {
        s.log.append(LogEntry(at: nowMs(), type: type, detail: detail))
    }

    func flash(_ message: String) {
        toast = message
        Task { try? await Task.sleep(nanoseconds: 2_500_000_000); if toast == message { toast = nil } }
    }

    // MARK: brew
    func defaultSetup(_ recipeId: String) -> Recipes.Setup {
        let r = Recipes.template(recipeId) ?? Recipes.all[0]
        var setup = Recipes.Setup(recipe: r)
        if let last = sessions.filter({ $0.recipe.id == r.id }).max(by: { $0.createdAt < $1.createdAt }) {
            setup.bean = last.bean.name
            setup.grinder = last.equipment.grinder.name ?? setup.grinder
            setup.setting = last.equipment.grinder.setting ?? setup.setting
            setup.dripper = last.equipment.dripper ?? setup.dripper
            setup.filter = last.equipment.filter ?? setup.filter
            setup.kettleC = last.equipment.kettleTempC.value ?? setup.kettleC
            setup.water = last.equipment.water ?? ""
        } else if let b = settings.beans.first { setup.bean = b }
        return setup
    }

    func start(_ setup: Recipes.Setup) {
        guard let r = Recipes.template(setup.recipeId) else { return }
        var s = Recipes.newSession(r, setup: setup, appVersion: Self.appVersion)
        log(&s, "start", .string(r.id))
        sessions.insert(s, at: 0)
        activeId = s.id; cupId = "cup1"; undoStack.removeAll()
        if !setup.bean.isEmpty && !settings.beans.contains(setup.bean) {
            settings.beans.insert(setup.bean, at: 0); settings.beans = Array(settings.beans.prefix(12)); saveSettings()
        }
        persist(s)
        UIApplication.shared.isIdleTimerDisabled = true
        if settings.holdAlerts {
            UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
        }
    }

    func currentStage(_ s: Session) -> Stage? { s.stageIndex < s.stages.count ? s.stages[s.stageIndex] : nil }

    private func stageComplete(_ s: Session, _ st: Stage) -> Bool {
        guard st.events.pourEndAt != nil else { return false }
        if st.kind == "closed" && st.events.valveOpenAt == nil { return false }
        if st.fractionIds.isEmpty { return true }
        return st.fractionIds.allSatisfy { fid in s.fractions.first { $0.id == fid }?.collected != nil }
    }

    private func advance(_ s: inout Session) {
        while s.stageIndex < s.stages.count && stageComplete(s, s.stages[s.stageIndex]) { s.stageIndex += 1 }
        if s.stageIndex >= s.stages.count && s.status == "brewing" {
            s.status = "mixing"
            log(&s, "brew-complete")
            UIApplication.shared.isIdleTimerDisabled = false
        }
    }

    func pourStart() {
        guard let id = activeId else { return }
        mutate(id) { s in
            let i = s.stageIndex; let t = nowMs()
            s.stages[i].events.pourStartAt = t
            if s.brewStartAt == nil { s.brewStartAt = t }
            log(&s, "pour-start", .string(s.stages[i].id))
        }
    }

    /// Ends the current pour — at a tap (now) or where the scale saw the flow stop (`at`, `auto`).
    func pourDone(at: Double? = nil, water: Double? = nil, auto: Bool = false) {
        guard let id = activeId else { return }
        var scheduled: (String, Double)? = nil
        var w = water
        if w == nil, scaleVerified, let an = pour, let cur = active, cur.stageIndex < cur.stages.count,
           let from = cur.stages[cur.stageIndex].events.pourStartAt ?? armed?.at {
            let v = PourAnalysis.stageWater(an, from: from, to: nowMs()); if v > 0 { w = v }
        }
        let device = scaleDevice
        mutate(id) { s in
            let i = s.stageIndex; let t = at ?? nowMs()
            s.stages[i].events.pourEndAt = t
            if s.brewStartAt == nil { s.brewStartAt = s.stages[i].events.pourStartAt ?? t }
            if s.stages[i].kind == "open" { s.stages[i].events.valveOpenAt = t }
            if let w, w > 0, s.stages[i].water?.provenance != Prov.observedManual {
                s.stages[i].water = WeightRecord(valueGrams: (w * 10).rounded() / 10, provenance: Prov.observedBLE, recordedAt: nowMs(), origin: "ble",
                                                 deviceIdentifier: device, sensorChannel: "pour-trace", stabilityQuality: "sum of detected pours",
                                                 confirmationStatus: "auto-detected")
            }
            log(&s, "pour-end", .string(s.stages[i].id))
            if auto { log(&s, "scale-auto", .string("pour-end")) }
            let tm = stageTiming(s.stages[i], nowMs: t, brewStartAt: s.brewStartAt)
            if tm.phase == .hold, let rem = tm.holdRemainingSec { scheduled = ("\(s.id)-\(s.stages[i].id)", rem) }
            advance(&s)
        }
        UIImpactFeedbackGenerator(style: .medium).impactOccurred()
        if let sch = scheduled, settings.holdAlerts { HoldNotifier.schedule(id: sch.0, after: sch.1) }
        if auto { flash("Pour end detected: \(fmt1(w)) g. Tap Undo if you were still pouring.") }
    }

    // MARK: scale trace and pour detection (same rules as the web edition)
    private var traceRec: (sessionId: String, startedAt: Double, samples: [[Double]])? = nil
    private var traceFlushedAt = 0.0
    private var analysisAt = 0.0
    private var armed: (key: String, at: Double)? = nil
    @Published private(set) var pour: PourAnalysis.Result? = nil
    private(set) var scaleDevice = "Scale"
    private var scaleDivisor: Double? = nil
    private(set) var scaleVerified = false

    func scaleSample(tMs: Double, grams: Double, device: String, divisor: Double, verified: Bool) {
        scaleDevice = device; scaleDivisor = divisor; scaleVerified = verified
        guard let s = active, s.status == "brewing" else { finishTrace(); return }
        if traceRec?.sessionId != s.id { startTrace(s) }
        guard let startedAt = traceRec?.startedAt else { return }
        let t = (tMs - startedAt).rounded()
        if let last = traceRec?.samples.last, t <= last[0] { return }
        if (traceRec?.samples.count ?? 0) >= 12000 { return }        // ≈ 20 min at 10 Hz
        traceRec?.samples.append([t, (grams * 100).rounded() / 100])
        if tMs - traceFlushedAt >= 3000 { flushTrace() }
        if tMs - analysisAt >= 250, let r = traceRec {
            analysisAt = tMs
            let an = PourAnalysis.analyze(ScaleTrace(startedAt: r.startedAt, samples: r.samples))
            pour = an
            if an.ok { autoDetect(s, an, now: tMs) }
        }
    }

    /// Water in the current stage so far (pours since the stage's first water), for the live row.
    func liveStageWater(_ st: Stage) -> Double? {
        guard let an = pour, an.ok, let from = st.events.pourStartAt ?? armed?.at else { return nil }
        return PourAnalysis.stageWater(an, from: from, to: nowMs())
    }

    private func startTrace(_ s: Session) {
        traceRec = (s.id, s.scaleTrace?.startedAt ?? nowMs().rounded(), s.scaleTrace?.samples ?? [])
        pour = nil; armed = nil
    }

    private func flushTrace() {
        guard let r = traceRec, !r.samples.isEmpty else { return }
        traceFlushedAt = nowMs()
        let tr = ScaleTrace(startedAt: r.startedAt, device: scaleDevice, divisor: scaleDivisor, verified: scaleVerified, samples: r.samples)
        mutate(r.sessionId, undoable: false) { $0.scaleTrace = tr }
    }

    private func finishTrace() {
        guard traceRec != nil else { return }
        flushTrace(); traceRec = nil; armed = nil; pour = nil
    }

    private func autoDetect(_ s: Session, _ an: PourAnalysis.Result, now t: Double) {
        guard s.stageIndex < s.stages.count else { return }
        let st = s.stages[s.stageIndex]
        let key = "\(s.id):\(st.id)"
        if armed?.key != key { armed = (key, t - 1500) }
        guard settings.scaleAuto, scaleVerified, let armedAt = armed?.at else { return }
        guard stageTiming(st, nowMs: t, brewStartAt: s.brewStartAt).phase == .pour else { return }
        guard let first = an.pours.first(where: { $0.startAt >= armedAt }) else { return }
        guard let start = st.events.pourStartAt else {
            mutate(s.id) { x in
                let i = x.stageIndex
                x.stages[i].events.pourStartAt = first.startAt
                if x.brewStartAt == nil { x.brewStartAt = first.startAt }
                log(&x, "pour-start", .string(x.stages[i].id)); log(&x, "scale-auto", .string("pour-start"))
            }
            flash(st.kind == "percolation" ? "Pour detected — clock started" : "Pour start detected by the scale")
            return
        }
        guard let last = an.pours.last, !last.ongoing, last.endAt >= start, t - last.endAt >= 2000 else { return }
        if st.kind == "percolation", let lastPulse = st.pulses?.last, (t - start) / 1000 < lastPulse.atSec { return }
        let water = PourAnalysis.stageWater(an, from: start, to: last.endAt)
        guard water >= 0.9 * st.waterTarget else { return }
        pourDone(at: last.endAt, water: water, auto: true)
    }

    func valveOpen() {
        guard let id = activeId else { return }
        mutate(id) { s in
            let i = s.stageIndex
            s.stages[i].events.valveOpenAt = nowMs()
            HoldNotifier.cancel(id: "\(s.id)-\(s.stages[i].id)")
            log(&s, "valve-open", .string(s.stages[i].id))
            advance(&s)
        }
    }

    func vesselSwitch() {
        guard let id = activeId else { return }
        mutate(id) { s in s.stages[s.stageIndex].vesselSwitches.append(nowMs()); log(&s, "vessel-switch") }
    }

    func flowStop() {
        guard let id = activeId else { return }
        mutate(id) { s in s.stages[s.stageIndex].events.flowStopAt = nowMs(); log(&s, "flow-stop", .string(s.stages[s.stageIndex].id)) }
    }

    func setWater(stageId: String, grams: Double?) {
        guard let id = activeId else { return }
        mutate(id) { s in
            guard let i = s.stages.firstIndex(where: { $0.id == stageId }) else { return }
            s.stages[i].water = grams.map { WeightRecord(valueGrams: $0, provenance: Prov.observedManual, recordedAt: nowMs(), origin: "manual",
                                                         sensorChannel: "unknown", confirmationStatus: "confirmed") }
        }
    }

    /// Saves a fraction weight. `record` carries BLE provenance only when the user accepted an unedited scale reading.
    func saveFraction(sessionId: String, fractionId: String, record: WeightRecord) {
        mutate(sessionId) { s in
            guard let i = s.fractions.firstIndex(where: { $0.id == fractionId }) else { return }
            var r = record
            if let prev = s.fractions[i].collected { r.correctedFrom = CorrectedFrom(valueGrams: prev.valueGrams, recordedAt: prev.recordedAt) }
            s.fractions[i].collected = r
            log(&s, r.correctedFrom == nil ? "fraction-saved" : "fraction-corrected",
                .object(["id": .string(fractionId), "grams": .number(r.valueGrams), "provenance": .string(r.provenance)]))
            if s.status == "brewing" { advance(&s) }
        }
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        if session(sessionId)?.status == "mixing" && tab == .brew { tab = .mix }
    }

    func undo() {
        guard let id = activeId, let k = undoStack.lastIndex(where: { $0.id == id }) else { flash("Nothing to undo"); return }
        var snap = undoStack.remove(at: k)
        log(&snap, "undo")
        if let i = sessions.firstIndex(where: { $0.id == id }) { sessions[i] = snap; persist(snap) }
        flash("Undone")
    }

    func discard() {
        guard let id = activeId else { return }
        try? store.delete(id)
        sessions.removeAll { $0.id == id }
        activeId = nil
        UIApplication.shared.isIdleTimerDisabled = false
    }

    func leave() { activeId = nil; UIApplication.shared.isIdleTimerDisabled = false; flash("Saved as a draft — resume from Journal") }

    // MARK: mix
    func cup(_ s: Session) -> Cup { s.cups.first { $0.id == cupId } ?? s.cups[0] }

    func availableForCup(_ s: Session, _ cup: Cup, _ fid: String) -> Double? {
        guard let inv = inventory(s)[fid], let after = inv.availableAfterLosses else { return nil }
        let mine = cup.allocations.filter { $0.fractionId == fid }.reduce(0.0) { $0 + $1.grams }
        return max(0, after - (inv.allocated - mine))
    }

    func mixSteps(_ s: Session, _ cup: Cup) -> [MixPlanStep] {
        var raw: [(kind: String, ref: String, label: String, target: Double?, avail: Double?, spec: SelectionSpec?, temp: Double?)] = []
        for fid in cup.order {
            guard let f = s.fractions.first(where: { $0.id == fid }), let spec = cup.plan[fid] else { continue }
            let avail = availableForCup(s, cup, fid)
            var target: Double? = nil
            if let fixed = cup.fixedTargets?[fid] { target = min(fixed, avail ?? 0) }
            else if let a = avail { target = resolveSelection(spec, available: a).grams }
            raw.append((kind: "fraction", ref: fid, label: f.label, target: target, avail: avail, spec: spec, temp: nil))
        }
        for b in cup.bypassPlan { raw.append((kind: "bypass", ref: b.id, label: b.label, target: b.grams, avail: nil, spec: nil, temp: b.nominalTempC)) }
        var cum = 0.0
        var out: [MixPlanStep] = []
        for (i, r) in raw.enumerated() {
            let logged = i < cup.steps.count ? cup.steps[i] : nil
            cum += logged?.actualGrams ?? (r.target ?? 0)
            out.append(MixPlanStep(id: i, kind: r.kind, ref: r.ref, label: r.label, target: r.target, available: r.avail, spec: r.spec,
                                   nominalTempC: r.temp, logged: logged, cumulative: cum))
        }
        return out
    }

    func setPlan(fractionId: String, spec: SelectionSpec) {
        guard let s = active else { return }
        let c = cup(s); guard c.steps.isEmpty else { return }
        mutate(s.id, undoable: false) { s in
            if let k = s.cups.firstIndex(where: { $0.id == c.id }) { s.cups[k].plan[fractionId] = spec }
        }
    }

    func setBypassPlan(id bid: String, grams: Double) {
        guard let s = active else { return }
        let c = cup(s); guard c.steps.isEmpty, grams >= 0 else { return }
        mutate(s.id, undoable: false) { s in
            if let k = s.cups.firstIndex(where: { $0.id == c.id }), let j = s.cups[k].bypassPlan.firstIndex(where: { $0.id == bid }) {
                s.cups[k].bypassPlan[j].grams = grams
            }
        }
    }

    func record(step i: Int, reading: Double) -> RecordResult {
        guard let s = active else { return .error("No active brew") }
        let c = cup(s)
        let steps = mixSteps(s, c)
        guard i < steps.count, reading.isFinite, reading >= 0 else { return .error("Enter the scale reading in grams") }
        let prev = (i > 0 && i - 1 < c.steps.count) ? c.steps[i - 1].reading : 0
        let actual = reading - prev
        if actual < -1e-9 { return .error("Reading is below the previous \(fmt1(prev)) g — check the scale") }
        if steps[i].kind == "fraction", let a = steps[i].available, actual > a + 1e-9 {
            return .overpour(available: a, previous: prev, reading: reading)
        }
        logMixStep(s.id, cupId: c.id, step: steps[i], index: i, reading: reading, actual: actual, discrepancy: nil)
        return .ok
    }

    func recordAll(step i: Int, available: Double, previous: Double, reading: Double) {
        guard let s = active else { return }
        let c = cup(s)
        let steps = mixSteps(s, c)
        logMixStep(s.id, cupId: c.id, step: steps[i], index: i, reading: previous + available, actual: available,
                   discrepancy: reading - (previous + available))
    }

    private func logMixStep(_ sid: String, cupId cid: String, step st: MixPlanStep, index i: Int, reading: Double, actual: Double, discrepancy: Double?) {
        mutate(sid) { s in
            guard let k = s.cups.firstIndex(where: { $0.id == cid }) else { return }
            let at = nowMs()
            let entry = MixStep(kind: st.kind, ref: st.ref, targetGrams: st.target, reading: reading, actualGrams: actual, at: at,
                                provenance: Prov.observedManual, readingDiscrepancyGrams: discrepancy)
            if i < s.cups[k].steps.count { s.cups[k].steps[i] = entry } else { s.cups[k].steps.append(entry) }
            if st.kind == "fraction" {
                s.cups[k].allocations.removeAll { $0.fractionId == st.ref }
                s.cups[k].allocations.append(Allocation(fractionId: st.ref, grams: actual, spec: st.spec, at: at))
            } else {
                s.cups[k].bypass.removeAll { $0.id == st.ref }
                s.cups[k].bypass.append(BypassStream(id: st.ref, label: st.label, grams: actual, tempC: nil, nominalTempC: st.nominalTempC,
                                                     tempProvenance: Prov.missing, at: at))
            }
            if s.cups[k].steps.count >= mixSteps(s, s.cups[k]).count {
                s.cups[k].blendedAt = at
                log(&s, "blended", .string(cid))
                if s.cups.allSatisfy({ $0.blendedAt != nil }) && s.status == "mixing" { s.status = "tasting" }
            }
        }
    }

    func restartMix() {
        guard let s = active else { return }
        let cid = cup(s).id
        mutate(s.id) { s in
            guard let k = s.cups.firstIndex(where: { $0.id == cid }) else { return }
            s.cups[k].steps = []; s.cups[k].allocations = []; s.cups[k].bypass = []; s.cups[k].blendedAt = nil
            s.cups[k].measuredFinalMass = nil; s.cups[k].reconciliation = nil
            if s.status == "tasting" { s.status = "mixing" }
            log(&s, "mix-restart", .string(cid))
        }
    }

    func setFinalMass(_ g: Double?) {
        guard let s = active else { return }
        let cid = cup(s).id
        mutate(s.id) { s in
            guard let k = s.cups.firstIndex(where: { $0.id == cid }) else { return }
            s.cups[k].measuredFinalMass = g.map { WeightRecord(valueGrams: $0, provenance: Prov.observedManual, recordedAt: nowMs(), origin: "manual") }
            s.cups[k].reconciliation = nil
        }
    }

    func reconcile(_ type: String?) {
        guard let s = active else { return }
        let cid = cup(s).id
        mutate(s.id) { s in
            guard let k = s.cups.firstIndex(where: { $0.id == cid }) else { return }
            s.cups[k].reconciliation = type.map { Reconciliation(type: $0, at: nowMs()) }
            log(&s, "reconcile", .string(type ?? "cleared"))
        }
    }

    func setBypassTemp(id bid: String, tempC: Double?) {
        guard let s = active else { return }
        let cid = cup(s).id
        mutate(s.id, undoable: false) { s in
            guard let k = s.cups.firstIndex(where: { $0.id == cid }), let j = s.cups[k].bypass.firstIndex(where: { $0.id == bid }) else { return }
            s.cups[k].bypass[j].tempC = tempC
            s.cups[k].bypass[j].tempProvenance = tempC == nil ? Prov.missing : Prov.observedManual
        }
    }

    /// Sample (tasting) or loss (spill) transaction. Refuses more than the unallocated remainder.
    func transaction(sessionId: String, fractionId: String, type: String, grams: Double) -> String? {
        guard let s = session(sessionId), let inv = inventory(s)[fractionId] else { return "Unknown fraction" }
        guard grams.isFinite, grams > 0 else { return "Enter grams removed" }
        if let rem = inv.remaining, grams > rem + 1e-9 { return "Only \(fmt1(rem)) g of \(fractionId) is unallocated" }
        mutate(sessionId) { s in
            guard let i = s.fractions.firstIndex(where: { $0.id == fractionId }) else { return }
            s.fractions[i].transactions.append(LedgerTransaction(id: UUID().uuidString.lowercased(), type: type, grams: grams, at: nowMs(),
                                                                 note: type == "sample" ? "tasting sample" : "spill / transfer loss"))
            log(&s, type, .object(["id": .string(fractionId), "grams": .number(grams)]))
        }
        return nil
    }

    // MARK: taste
    func saveTasting(sessionId: String, cupId cid: String?, fractionId: String?, round: Double?, measuredTempC: Double?,
                     intensity: [String: Double], liking: Double?, descriptors: [String], note: String) {
        mutate(sessionId) { s in
            let cup = s.cups.first { $0.id == cid }
            s.tastings.append(Tasting(id: UUID().uuidString.lowercased(), cupId: cid, fractionId: fractionId, at: nowMs(), round: round,
                                      nominalTempC: round, measuredTempC: measuredTempC,
                                      minutesSinceBlend: cup?.blendedAt.map { (nowMs() - $0) / 60000 }, blindCode: cup?.code,
                                      intensity: intensity, liking: liking, descriptors: descriptors, note: note))
            log(&s, "tasting")
        }
    }

    func prefer(sessionId: String, round: Double, cupId cid: String?) {
        mutate(sessionId) { s in
            s.preferences.append(Preference(id: UUID().uuidString.lowercased(), at: nowMs(), round: round, preferredCupId: cid,
                                            codes: s.cups.map { PreferenceCode(cupId: $0.id, code: $0.code) }))
        }
    }

    func finish(sessionId: String) {
        mutate(sessionId) { s in s.status = "complete"; log(&s, "complete") }
        if activeId == sessionId { activeId = nil }
        tab = .journal
    }

    // MARK: explore
    /// Typed refractometer readings (one or several). Several readings, or an R2 named as the instrument,
    /// keep the individual values as a RefractometerReading; the stored value is their mean.
    func readingRecord(_ values: [Double], instrument: String) -> (value: Double, reading: RefractometerReading?) {
        let mean = values.reduce(0, +) / Double(values.count)
        let isR2 = instrument.localizedCaseInsensitiveContains("R2")
        guard values.count > 1 || isR2 else { return (mean / 100, nil) }
        return (mean / 100, RefractometerReading(device: isR2 ? "DiFluid R2 Extract" : (instrument.isEmpty ? "Refractometer" : instrument),
                                                 origin: "manual", mode: "single", tdsPercent: values))
    }

    func setFractionTDS(sessionId: String, fractionId: String, readings: [Double], instrument: String) {
        mutate(sessionId) { s in
            guard let i = s.fractions.firstIndex(where: { $0.id == fractionId }) else { return }
            if readings.isEmpty { s.fractions[i].concentration = .missing; return }
            let r = self.readingRecord(readings, instrument: instrument)
            s.fractions[i].concentration = Concentration(value: r.value, provenance: Prov.measuredTDS, instrument: r.reading?.device ?? instrument, recordedAt: nowMs(), reading: r.reading)
        }
    }

    func setCupTDS(sessionId: String, cupId cid: String, readings: [Double], instrument: String) {
        mutate(sessionId) { s in
            guard let k = s.cups.firstIndex(where: { $0.id == cid }) else { return }
            if readings.isEmpty { s.cups[k].measuredCupTds = nil; return }
            let r = self.readingRecord(readings, instrument: instrument)
            s.cups[k].measuredCupTds = MeasuredTDS(value: r.value, provenance: Prov.measuredTDS, instrument: r.reading?.device ?? instrument, recordedAt: nowMs(), reading: r.reading)
        }
    }

    func updateScenario(sessionId: String, _ change: @escaping (inout ScenarioSettings) -> Void) {
        mutate(sessionId, undoable: false) { s in change(&s.scenario) }
    }

    func setTemp(sessionId: String, key: String, value: Double?) {
        mutate(sessionId, undoable: false) { s in s.temps[key] = .some(value) }
    }

    /// Two equal-mass blind cups that differ only in one fraction's return.
    func planAB(sessionId: String, fractionId: String, percentA: Double, percentB: Double) -> String? {
        guard let s = session(sessionId), let r = Recipes.template(s.recipe.id) else { return "Unknown recipe" }
        if s.cups.contains(where: { !$0.steps.isEmpty }) { return "A cup is already mixed — plan A/B before mixing" }
        guard (0...100).contains(percentA), (0...100).contains(percentB) else { return "Percentages must be 0–100" }
        let inv = inventory(s)
        var available: [String: Double] = [:]
        for f in s.fractions { if let a = inv[f.id]?.availableAfterLosses { available[f.id] = a } }
        let bypassTotal = r.bypass.reduce(0.0) { $0 + $1.grams }
        let plan = planEqualMassCups(available: available, returnPercent: [[fractionId: percentA], [fractionId: percentB]],
                                     labels: ["A", "B"], bypassTotal: bypassTotal)
        var rng = SystemRandomNumberGenerator()
        let codes = blindCodes(2, using: &rng)
        let order = [0, 1].shuffled(using: &rng)
        mutate(sessionId) { s in
            s.cups = plan.enumerated().map { pair -> Cup in
                let i = pair.offset
                let p = pair.element
                var c = Recipes.newCup(id: "cup\(p.label)", label: "Cup \(p.label)", recipe: r, code: codes[i])
                c.fixedTargets = p.grams
                var specs: [String: SelectionSpec] = [:]
                for (k, g) in p.grams { specs[k] = SelectionSpec(mode: "grams", value: g) }
                c.plan = specs
                c.order = r.blendOrder.filter { p.grams[$0] != nil }
                c.bypassPlan = r.bypass.map { (b: BypassPlanItem) -> BypassPlanItem in
                    var x = b; x.grams = bypassTotal > 0 ? p.bypassPerCup * b.grams / bypassTotal : 0; return x
                }
                if p.compensationWater > 1e-9 {
                    c.bypassPlan.append(BypassPlanItem(id: "comp", label: "Compensation water (replaces withheld fraction)", grams: p.compensationWater, nominalTempC: nil))
                }
                c.compensation = Compensation(grams: p.compensationWater, note: "Withheld fraction mass is replaced by clean water so cups are compared at equal mass.")
                c.condition = "\(fractionId) \(fmtPct(i == 0 ? percentA : percentB)) %"
                return c
            }
            s.experiment = .object([
                "type": .string("paired-preference"), "variable": .string("\(fractionId) return"),
                "conditions": .array(s.cups.map { .object(["cupId": .string($0.id), "code": .string($0.code ?? ""), "condition": .string($0.condition ?? "")]) }),
                "tastingOrder": .array(order.map { .string(s.cups[$0].id) }),
                "primaryMetric": .string("overall preference"), "createdAt": .number(nowMs())
            ])
            log(&s, "ab-planned")
        }
        cupId = "cupA"
        return nil
    }

    // MARK: journal
    func toggleStar(_ id: String) { mutate(id, undoable: false) { $0.starred.toggle() } }
    func setNotes(_ id: String, _ text: String) { mutate(id, undoable: false) { $0.notes = text } }

    func delete(_ id: String) {
        try? store.delete(id)
        sessions.removeAll { $0.id == id }
        if activeId == id { activeId = nil }
    }

    func resume(_ id: String) {
        guard let s = session(id) else { return }
        activeId = id; cupId = s.cups.first?.id ?? "cup1"
        tab = s.status == "brewing" ? .brew : s.status == "mixing" ? .mix : .taste
        if s.status == "brewing" { UIApplication.shared.isIdleTimerDisabled = true }
    }

    func exportFile() throws -> URL {
        var waters: JSONValue? = nil
        if !settings.waters.isEmpty { waters = try JSONValue.from(settings.waters) }
        let v = try Journal.buildExport(sessions: sessions, legacy: legacy, waters: waters, appVersion: Self.appVersion)
        let stamp = ISO8601DateFormatter().string(from: Date()).prefix(16).replacingOccurrences(of: ":", with: "-")
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("aliquot-backup-\(stamp).json")
        try Journal.encodeFile(v).write(to: url, options: [.atomic])
        settings.lastBackupAt = nowMs(); saveSettings()
        return url
    }

    func csvFiles() throws -> [URL] {
        let dir = FileManager.default.temporaryDirectory
        let a = dir.appendingPathComponent("aliquot-brews.csv"), b = dir.appendingPathComponent("aliquot-csv-dictionary.csv")
        try Journal.csv(sessions).write(to: a, atomically: true, encoding: .utf8)
        try Journal.csvDictionary().write(to: b, atomically: true, encoding: .utf8)
        return [a, b]
    }

    func previewImport(_ data: Data, fileName: String) -> ImportPreview {
        guard let v = try? JSONValue.parse(data) else {
            return ImportPreview(ok: false, problems: ["Not valid JSON"], plan: .init(), legacy: [], waters: [], legacyOnly: false)
        }
        let check = Journal.validateImport(v)
        if check.legacy {
            let rec: JSONValue = .object(["id": .string(UUID().uuidString.lowercased()), "importedAt": .number(nowMs()), "fileName": .string(fileName),
                                          "note": .string("Archived verbatim; not converted."), "raw": v])
            return ImportPreview(ok: true, problems: [], plan: .init(), legacy: [rec], waters: [], legacyOnly: true)
        }
        guard check.ok else { return ImportPreview(ok: false, problems: check.problems, plan: .init(), legacy: [], waters: [], legacyOnly: false) }
        let plan = Journal.planMerge(existing: sessions, incoming: check.sessions)
        let known = Set(legacy.compactMap { $0["id"]?.stringValue })
        let newLegacy = check.legacyRecords.filter { !known.contains($0["id"]?.stringValue ?? "") }
        let waters = (try? (v["payload"]?["waters"] ?? .array([])).decode([WaterProfile].self)) ?? []
        var problems: [String] = []
        if !plan.undecodable.isEmpty { problems.append("\(plan.undecodable.count) brew(s) could not be read and will be skipped") }
        return ImportPreview(ok: true, problems: problems, plan: plan, legacy: newLegacy, waters: waters, legacyOnly: false)
    }

    func applyImport(_ p: ImportPreview) {
        for s in p.plan.add { sessions.append(s); persist(s) }
        for var s in p.plan.conflicts {
            let old = s.id
            s.id = UUID().uuidString.lowercased(); s.notes = "[Imported conflict copy of \(old)] " + s.notes
            sessions.append(s); persist(s)
        }
        if !p.legacy.isEmpty { legacy.append(contentsOf: p.legacy); try? store.saveLegacy(legacy) }
        for w in p.waters where !settings.waters.contains(where: { $0.id == w.id }) { settings.waters.append(w) }
        saveSettings()
        sessions.sort { $0.createdAt > $1.createdAt }
        flash("Imported \(p.plan.add.count + p.plan.conflicts.count) brew(s)")
    }
}

// MARK: - formatting helpers
func fmt1(_ x: Double?) -> String { x.map { String(format: "%.1f", $0) } ?? "—" }
func fmt2(_ x: Double?) -> String { x.map { String(format: "%.2f", $0) } ?? "—" }
func fmtPct(_ x: Double) -> String { x == x.rounded() ? String(Int(x)) : String(format: "%.1f", x) }
/// "1.42 1.43 1.41" → [1.42, 1.43, 1.41]; a decimal comma is accepted for a single value ("1,42").
func parseReadings(_ text: String) -> [Double] {
    let parts = text.split(whereSeparator: { $0 == " " || $0 == ";" || $0 == "\n" }).map(String.init)
    if parts.count == 1, let v = parseNumber(parts[0]) { return [v] }
    return parts.flatMap { $0.split(separator: ",").map(String.init) }.compactMap { parseNumber($0) }
}
func parseNumber(_ text: String) -> Double? {
    let t = text.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: ",", with: ".")
    guard !t.isEmpty, let v = Double(t), v.isFinite else { return nil }
    return v
}
func mmss(_ sec: Double?) -> String {
    guard let s = sec, s.isFinite else { return "--:--" }
    let v = max(0, Int(s.rounded()))
    return String(format: "%02d:%02d", v / 60, v % 60)
}

enum HoldNotifier {
    static func schedule(id: String, after seconds: Double) {
        guard seconds > 0.5 else { return }
        let content = UNMutableNotificationContent()
        content.title = "Hold complete"
        content.body = "Open the valve."
        content.sound = .default
        let trigger = UNTimeIntervalNotificationTrigger(timeInterval: seconds, repeats: false)
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: id, content: content, trigger: trigger))
    }
    static func cancel(id: String) {
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: [id])
    }
}
