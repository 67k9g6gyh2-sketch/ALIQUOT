import SwiftUI
import Charts

/// What the pour chart draws, in seconds from first water (port of app.js pourChartOpts).
struct PourChartModel {
    struct Band: Identifiable { let id: Int; let from: Double; let to: Double; let color: Color; let label: String }
    var water: [(Double, Double)] = []
    var rate: [(Double, Double)] = []
    var plan: [(Double, Double)] = []
    var bands: [Band] = []
    var bars: [(Double, Double)] = []
    var xMax = 30.0, yMax = 50.0, rMax = 6.0

    init(session s: Session, an: PourAnalysis.Result, live: Bool, now: Double = nowMs()) {
        let st0 = s.stages.first
        let perc = s.stages.count == 1 && st0?.kind == "percolation"
        let zeroAt = s.brewStartAt ?? an.pours.first?.startAt ?? an.live?.at ?? now
        let baseline = an.pouredAt(zeroAt - 500)
        let rateG = ExtractionModel.pourRateGPerS
        var planEnd = 0.0
        if perc, let st = st0, let pulses = st.pulses {
            let off = ((st.events.pourStartAt ?? zeroAt) - zeroAt) / 1000
            var prev = 0.0
            plan.append((off, 0))
            for pu in pulses { let x0 = off + pu.atSec; plan.append((x0, prev)); plan.append((x0 + (pu.toGrams - prev) / rateG, pu.toGrams)); prev = pu.toGrams }
            planEnd = (plan.last?.0 ?? 0) + 20
        } else {
            var cum = 0.0
            plan.append((0, 0))
            for st in s.stages {
                guard let a = st.events.pourStartAt ?? st.events.pourEndAt else { break }
                let x0 = (a - zeroAt) / 1000
                plan.append((x0, cum)); plan.append((x0 + st.waterTarget / rateG, cum + st.waterTarget))
                cum += st.waterTarget; planEnd = x0 + st.waterTarget / rateG + 20
            }
        }
        let lastEv = s.stages.compactMap { st in [st.events.flowStopAt, st.events.valveOpenAt, st.events.pourEndAt].compactMap { $0 }.max() }.max()
        let lastPour = an.pours.last?.endAt ?? zeroAt
        let endAt = live ? max(now + 10000, zeroAt + planEnd * 1000) : max(lastEv ?? lastPour + 15000, lastPour + 5000) + 5000
        if let lastPlan = plan.last { plan.append(((endAt - zeroAt) / 1000, lastPlan.1)) }
        if perc, let st = st0, let start = st.events.pourStartAt {
            let fr = st.fractionIds
            let stop = st.events.flowStopAt ?? (live ? now : endAt)
            let edges = [start] + Array(st.vesselSwitches.prefix(max(0, fr.count - 1))) + [stop]
            for i in 0..<(edges.count - 1) where i < fr.count {
                bands.append(Band(id: i, from: (edges[i] - zeroAt) / 1000, to: (edges[i + 1] - zeroAt) / 1000, color: fractionColor(s, fr[i]), label: fr[i]))
            }
        } else {
            for (i, st) in s.stages.enumerated() {
                guard let a = st.events.pourStartAt ?? st.events.pourEndAt, let f = st.fractionIds.first else { continue }
                let b = st.events.flowStopAt ?? (live ? now : endAt)
                bands.append(Band(id: i, from: (a - zeroAt) / 1000, to: (b - zeroAt) / 1000, color: fractionColor(s, f), label: st.id))
            }
        }
        let pts = an.series.filter { $0.at >= zeroAt - 1000 && $0.at <= endAt }
        water = pts.map { (($0.at - zeroAt) / 1000, $0.waterIn - baseline) }
        rate = pts.map { (($0.at - zeroAt) / 1000, max(0, $0.rate)) }
        bars = an.pours.filter { $0.endAt >= zeroAt - 1000 && $0.startAt <= endAt }.map { (($0.startAt - zeroAt) / 1000, ($0.endAt - zeroAt) / 1000) }
        let x0 = max(30, (endAt - zeroAt) / 1000)
        let xStep = x0 > 240 ? 60.0 : x0 > 90 ? 30 : 15
        xMax = (x0 / xStep).rounded(.up) * xStep
        let yTop = max(20, water.map { $0.1 }.max() ?? 0, plan.map { $0.1 }.max() ?? 0)
        let yStep = yTop > 160 ? 50.0 : yTop > 60 ? 25 : 10
        yMax = (yTop * 1.04 / yStep).rounded(.up) * yStep
        rMax = max(6, ((rate.map { $0.1 }.max() ?? 0) / 2).rounded(.up) * 2)
    }
}

func clockText(_ sec: Double) -> String { let r = Int(max(0, sec).rounded()); return "\(r / 60):" + String(format: "%02d", r % 60) }

struct PourChartView: View {
    let model: PourChartModel
    var body: some View {
        let m = model
        let xStep = m.xMax > 240 ? 60.0 : m.xMax > 90 ? 30 : 15
        VStack(spacing: 2) {
            Chart {
                ForEach(m.bands) { b in
                    RectangleMark(xStart: .value("from", b.from), xEnd: .value("to", b.to), yStart: .value("lo", 0.0), yEnd: .value("hi", m.yMax))
                        .foregroundStyle(b.color.opacity(0.15))
                        .annotation(position: .overlay, alignment: .topLeading) { Text(b.label).font(.caption2.weight(.bold)).padding(3) }
                }
                ForEach(Array(m.plan.enumerated()), id: \.offset) { _, p in
                    LineMark(x: .value("Time", p.0), y: .value("Grams", p.1), series: .value("Line", "Recipe schedule"))
                        .foregroundStyle(Theme.muted).lineStyle(StrokeStyle(lineWidth: 1.2, dash: [4, 3]))
                }
                ForEach(Array(m.water.enumerated()), id: \.offset) { _, p in
                    LineMark(x: .value("Time", p.0), y: .value("Grams", p.1), series: .value("Line", "Water in"))
                        .foregroundStyle(Theme.text).lineStyle(StrokeStyle(lineWidth: 2))
                }
            }
            .chartXScale(domain: 0...m.xMax)
            .chartYScale(domain: 0...m.yMax)
            .chartXAxis { AxisMarks(values: .stride(by: xStep)) { _ in AxisGridLine() } }
            .chartYAxisLabel("water in (g)")
            .chartLegend(.hidden)
            .frame(height: 170)
            Chart {
                ForEach(Array(m.rate.enumerated()), id: \.offset) { _, p in
                    AreaMark(x: .value("Time", p.0), y: .value("g/s", p.1)).foregroundStyle(Theme.m.opacity(0.4))
                }
                ForEach(Array(m.bars.enumerated()), id: \.offset) { _, b in
                    RectangleMark(xStart: .value("from", b.0), xEnd: .value("to", b.1), yStart: .value("lo", 0.0), yEnd: .value("hi", m.rMax * 0.06))
                        .foregroundStyle(Theme.text)
                }
            }
            .chartXScale(domain: 0...m.xMax)
            .chartYScale(domain: 0...m.rMax)
            .chartXAxis { AxisMarks(values: .stride(by: xStep)) { v in AxisGridLine(); AxisValueLabel { if let s = v.as(Double.self) { Text(clockText(s)) } } } }
            .chartYAxisLabel("g/s")
            .frame(height: 64)
            Text("— water in, from the scale   ┄ recipe schedule   ▬ pour detected").font(.caption2).foregroundStyle(Theme.muted)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Water poured and flow rate against time from first water")
    }
}

/// Water in, pouring or not, and grams to the current target — on the brew card while a scale is live.
struct PourLiveRow: View {
    @EnvironmentObject var model: AppModel
    let session: Session
    let stage: Stage
    var body: some View {
        if let an = model.pour, an.ok, let lv = an.live, let w = model.liveStageWater(stage) {
            let target: String = {
                if stage.kind == "percolation", let start = stage.events.pourStartAt, let pulses = stage.pulses, !pulses.isEmpty {
                    let due = pulses.filter { $0.atSec <= (nowMs() - start) / 1000 + 1e-9 }.count
                    let goal = pulses[max(0, due - 1)].toGrams
                    return w < goal - 0.5 ? "\(fmt1(goal - w)) g to \(Int(goal)) g" : "at \(Int(goal)) g"
                }
                return "\(fmt1(w)) of \(Int(stage.waterTarget)) g"
            }()
            VStack(spacing: 8) {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(fmt1(w)).font(.system(.title, design: .serif).weight(.semibold)).monospacedDigit() + Text(" g in").font(.subheadline)
                    Text(lv.settling ? "Scale settling" : lv.pouring ? "Pouring \(fmt1(max(0, lv.rate))) g/s" : "Not pouring")
                        .font(.subheadline.weight(lv.pouring ? .semibold : .regular)).foregroundStyle(lv.pouring ? Theme.text : Theme.muted)
                    Spacer()
                    Text(target).font(.subheadline).foregroundStyle(Theme.muted).monospacedDigit()
                }
                PourChartView(model: PourChartModel(session: session, an: an, live: true))
            }
            .padding(12)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        }
    }
}

/// "How you poured": the brew's pours against the recipe, after the brew (Mix and Journal).
struct PourCardView: View {
    let session: Session
    var body: some View {
        if let tr = session.scaleTrace {
            let an = PourAnalysis.analyze(tr)
            Card {
                Text("How you poured").font(.system(.title3, design: .serif).weight(.semibold))
                if an.ok, !an.pours.isEmpty, let sm = an.summary {
                    PourChartView(model: PourChartModel(session: session, an: an, live: false))
                    ForEach(Array(rows(an).enumerated()), id: \.offset) { _, r in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(r.0).font(.body)
                            Text(r.1).font(.subheadline).foregroundStyle(Theme.muted).monospacedDigit()
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        Divider()
                    }
                    Text(facts(an, sm)).font(.footnote)
                    Text("Read from the weight under the dripper: a fall, or a rise faster than about 30 g/s, is a tare or a vessel being moved and is left out. A pour is a climb of 1 g/s or more; these thresholds are first settings. In Park et al. (Physics of Fluids, 2025) higher, smooth pours and slower flow gave stronger brews.")
                        .font(.caption).foregroundStyle(Theme.muted)
                } else {
                    Text("The scale was connected, but no pour shows in its readings.").font(.footnote).foregroundStyle(Theme.muted)
                }
            }
        }
    }

    private func rows(_ an: PourAnalysis.Result) -> [(String, String)] {
        let s = session
        if s.stages.count == 1, let st = s.stages.first, st.kind == "percolation", let vs = PourAnalysis.vsPulses(an, startAt: st.events.pourStartAt, pulses: st.pulses) {
            var out: [(String, String)] = vs.rows.map { r in
                let plan = "\(clockText(r.plannedAtSec))  \(r.label ?? (r.index == 0 ? "Bloom" : "Pour")) to \(Int(r.plannedToGrams)) g"
                guard r.matched, let late = r.lateSec, let got = r.actualToGrams, let rate = r.meanRate else { return (plan, "no matching pour") }
                let when = abs(late) >= 2 ? "\(Int(abs(late).rounded())) s \(late > 0 ? "late" : "early")" : "on time"
                let off = got - r.plannedToGrams
                return (plan, "reached \(fmt1(got)) g at \(fmt1(rate)) g/s · \(when)" + (abs(off) >= 3 ? " · \(fmt1(abs(off))) g \(off > 0 ? "over" : "short")" : ""))
            }
            if vs.unmatchedPours > 0 { out.append(("Extra", "\(vs.unmatchedPours) pour\(vs.unmatchedPours == 1 ? "" : "s") outside the schedule")) }
            return out
        }
        return PourAnalysis.byStage(an, stages: s.stages).map { x in
            guard x.pours > 0, let a = x.startAt, let b = x.endAt, let rate = x.meanRate else { return ("\(x.stageId)  \(x.label)", "no pour found") }
            return ("\(x.stageId)  \(x.label)", "\(fmt1(x.grams)) g of \(Int(x.targetGrams)) g in \(clockText((b - a) / 1000)) at \(fmt1(rate)) g/s" + (x.pours > 1 ? ", \(x.pours) pours" : ""))
        }
    }

    private func facts(_ an: PourAnalysis.Result, _ sm: PourAnalysis.Summary) -> String {
        var f = ["\(sm.pours) pour\(sm.pours == 1 ? "" : "s"), \(fmt1(sm.pouredGrams)) g in all"]
        if let m = sm.meanRate, let p = sm.peakRate { f.append("\(fmt1(m)) g/s on average while pouring, fastest \(fmt1(p)) g/s") }
        let steady = an.pours.compactMap { $0.steadinessPercent }
        if let worst = steady.max() { f.append("flow stayed within ±\(max(1, Int(worst.rounded()))) % inside each pour") }
        if !sm.pausesSec.isEmpty { f.append("pauses of " + sm.pausesSec.map { "\(Int($0.rounded())) s" }.joined(separator: ", ")) }
        return f.joined(separator: " · ") + "."
    }
}
