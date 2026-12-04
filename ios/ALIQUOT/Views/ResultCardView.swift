import SwiftUI
import Charts

/// End of the brew: where the cup sits on the brewing chart (same content as the web edition's result card).
struct ResultCardView: View {
    @EnvironmentObject var model: AppModel
    let session: Session
    let cup: Cup
    @State private var tdsText = ""

    private static let keys = ["A", "B", "C", "D", "E"]

    var body: some View {
        let r = BrewResult.evaluate(session, cupId: cup.id, history: model.sessions)
        Card {
            if r.ok, let p = r.point, let line = r.line {
                let measured = p.source != "model"
                Text(measured ? "Your cup on the brewing chart" : "Where your cup should land").font(.system(.title2, design: .serif).weight(.semibold))
                HStack(alignment: .top) {
                    number(String(format: "%.2f", p.tds), "strength, TDS" + (p.uTds.map { String(format: " ± %.2f", $0) } ?? ""))
                    number(String(format: "%.1f", p.ey), "extraction in the cup" + (p.uEy.map { String(format: " ± %.1f", $0) } ?? ""))
                }
                Text(sourceText(p) + " · \(fmt1(line.doseGrams)) g dose · \(fmt1(line.cupGrams)) g cup").font(.footnote).foregroundStyle(Theme.muted)
                if !measured {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("**Measure the cup** to put the real point here. Cool a spoonful to 20–40 °C (the R2's sample range), zero with distilled water, read three times.").font(.subheadline)
                        HStack {
                            TextField("e.g. 1.25 1.27 1.26", text: $tdsText).keyboardType(.numbersAndPunctuation).textFieldStyle(.roundedBorder)
                            Button("Save") {
                                let v = tdsText.split(whereSeparator: { $0 == " " || $0 == ";" }).compactMap { parseNumber(String($0)) }
                                if !v.isEmpty { model.setCupTDS(sessionId: session.id, cupId: cup.id, readings: v, instrument: "DiFluid R2 Extract"); tdsText = "" }
                            }.buttonStyle(.borderedProminent).tint(Theme.accent).foregroundStyle(Theme.accentInk)
                        }
                    }
                    .padding(12).background(Theme.bg, in: RoundedRectangle(cornerRadius: 14))
                }
                ResultChart(r: r)
                ForEach(Array(verdict(r).enumerated()), id: \.offset) { _, t in
                    Text(t).font(.subheadline).frame(maxWidth: .infinity, alignment: .leading)
                    Divider()
                }
                if !r.levers.isEmpty {
                    Text("To move it next time").font(.headline).padding(.top, 4)
                    ForEach(Array(r.levers.enumerated()), id: \.offset) { i, l in
                        HStack(alignment: .firstTextBaseline, spacing: 10) {
                            Text(Self.keys[min(i, 4)]).font(.system(.caption, design: .serif).weight(.bold))
                                .frame(width: 22, height: 22).overlay(Circle().stroke(Theme.text, lineWidth: 1.2))
                            VStack(alignment: .leading, spacing: 2) {
                                Text(leverLabel(l))
                                Text(leverText(l))
                                    .font(.subheadline).foregroundStyle(Theme.muted).monospacedDigit()
                            }
                        }
                    }
                    Text("Grind finer, brew hotter or hold longer and the cup moves up along the dashed line: more extraction and more strength together.").font(.footnote)
                }
                Text("The classic region (1.15–1.35 % TDS, 18–22 % extraction) dates from the 1950s. UC Davis's 2023 update found drinkers split into groups that like different parts of the chart: a landmark, not a target.")
                    .font(.caption).foregroundStyle(Theme.muted)
            } else {
                Text("Where your cup sits").font(.headline)
                Text("Not yet: \(r.reason ?? "not enough data").").font(.footnote)
            }
        }
    }

    private func sourceText(_ p: BrewResult.Point) -> String {
        switch p.source {
        case "cup": return "R2 reading of the cup" + ((p.readings ?? 1) > 1 ? ", mean of \(p.readings ?? 1)" : "")
        case "fractions": return "From your fraction readings, blended by mass"
        default: return "Model estimate, not measured"
        }
    }

    private func leverLabel(_ l: BrewResult.Lever) -> String {
        var t: String = l.label
        if l.fractionId != nil { t += " (" + fmt1(l.deltaGrams) + " g)" }
        if l.basis == "measured" { t += " · measured E" } else if l.basis != "mass balance" { t += " · " + l.basis }
        return t
    }

    private func leverText(_ l: BrewResult.Lever) -> String {
        var t = String(format: "%.2f %% at %.1f %%  (%+.2f", l.tds, l.ey, l.dTds)
        if abs(l.dEy) > 0.05 { t += String(format: ", %+.1f pts", l.dEy) }
        return t + ")"
    }

    private func number(_ v: String, _ label: String) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            (Text(v).font(.system(size: 40, weight: .semibold, design: .serif)) + Text(" %").font(.title3)).monospacedDigit()
            Text(label).font(.footnote).foregroundStyle(Theme.muted)
        }.frame(maxWidth: .infinity, alignment: .leading)
    }

    private func zoneText(_ z: BrewResult.Zone, _ what: String, _ digits: Int) -> String {
        let range: String = fmtPct(z.lo) + "–" + fmtPct(z.hi) + " %"
        if z.where_ == "inside" { return what + " inside the classic " + range + "." }
        var t: String = what + " " + String(format: "%.\(digits)f", z.by)
        if digits == 1 { t += " points" }
        t += " " + z.where_ + " the classic " + range + "."
        return t
    }

    private func verdict(_ r: BrewResult.Result) -> [String] {
        guard let p = r.point, let tz = r.tdsZone, let ez = r.eyZone, let line = r.line else { return [] }
        var out: [String] = [zoneText(tz, "Strength", 2), zoneText(ez, "Extraction", 1)]
        let held: [BrewResult.Held] = r.held.filter { ($0.share ?? 0) > 0.02 }
        if !held.isEmpty, let g = r.grounds {
            let parts: [String] = held.map { h in String(Int(((h.share ?? 0) * 100).rounded())) + " % of " + h.id }
            var t: String = "You held back " + parts.joined(separator: " and ")
            t += ", so this counts only what is in the cup. With it, the brew yielded " + String(format: "%.1f %%", g.percent) + "."
            out.append(t)
        }
        if line.reachesClassicRegion, let on = line.classicExtractionOnLine {
            out.append("Your cup size crosses the classic region between " + String(format: "%.1f and %.1f %%", on[0], on[1]) + " extraction.")
        } else {
            let a: String = String(format: "%.1f–%.1f %%", line.eyForClassicStrength[0], line.eyForClassicStrength[1])
            out.append("At this cup size the classic strengths come at " + a + " extraction, so grind and time alone can't reach the classic region.")
        }
        if p.source != "model", let m = r.model, let res = m.residual {
            let t: String = String(format: "The model predicted %.2f %% (range %.2f–%.2f): you measured %+.2f points, ", m.tds, m.tdsRange[0], m.tdsRange[1], res)
            out.append(t + ((m.inside ?? false) ? "inside its range." : "outside its range."))
        }
        if let h = r.historySummary {
            let trail: [String] = r.history.map { x in String(format: "%.2f", x.tds) }
            var t: String = "Your earlier cups: " + trail.joined(separator: " → ") + " %"
            if let v = h.vsLast { t += String(format: "; this one is %+.2f vs the last", v.dTds) }
            out.append(t + ".")
        }
        return out
    }
}

/// Zoomed brewing chart around the cup.
struct ResultChart: View {
    let r: BrewResult.Result
    static func values(_ v: Double, _ range: ClosedRange<Double>, _ a: [Double], _ b: [Double], _ m: Double?) -> [Double] {
        var out = [v, range.lowerBound, range.upperBound]
        out.append(contentsOf: a); out.append(contentsOf: b)
        if let m { out.append(m) }
        return out
    }
    var body: some View {
        if let p = r.point, let line = r.line {
            let tdsR = ReferenceRegion.tdsPercent, eyR = ReferenceRegion.extractionPercent
            let xs: [Double] = Self.values(p.ey, eyR, r.levers.map { $0.ey }, r.history.map { $0.ey }, r.model?.ey)
            let ys: [Double] = Self.values(p.tds, tdsR, r.levers.map { $0.tds }, r.history.map { $0.tds }, r.model?.tds)
            let shape: BasicChartSymbolShape = p.source == "model" ? .diamond : .circle
            let xMin = (xs.min()! - 1.2).rounded(.down), xMax = (xs.max()! + 1.2).rounded(.up)
            let yMin = ((ys.min()! - 0.07) * 20).rounded(.down) / 20, yMax = ((ys.max()! + 0.07) * 20).rounded(.up) / 20
            let x0 = max(xMin, yMin / line.slope), x1 = min(xMax, yMax / line.slope)
            Chart {
                RectangleMark(xStart: .value("e0", eyR.lowerBound), xEnd: .value("e1", eyR.upperBound), yStart: .value("t0", tdsR.lowerBound), yEnd: .value("t1", tdsR.upperBound))
                    .foregroundStyle(Theme.muted.opacity(0.12))
                    .annotation(position: .overlay, alignment: .topLeading) { Text("classic region").font(.caption2.italic()).foregroundStyle(Theme.muted).padding(3) }
                if x1 > x0 {
                    LineMark(x: .value("EY", x0), y: .value("TDS", x0 * line.slope), series: .value("s", "line"))
                        .foregroundStyle(Theme.text.opacity(0.6)).lineStyle(StrokeStyle(lineWidth: 1.2, dash: [6, 4]))
                    LineMark(x: .value("EY", x1), y: .value("TDS", x1 * line.slope), series: .value("s", "line"))
                        .foregroundStyle(Theme.text.opacity(0.6)).lineStyle(StrokeStyle(lineWidth: 1.2, dash: [6, 4]))
                }
                if let m = r.model {
                    LineMark(x: .value("EY", m.eyRange[0]), y: .value("TDS", m.tdsRange[0]), series: .value("s", "range")).foregroundStyle(Theme.m.opacity(0.3)).lineStyle(StrokeStyle(lineWidth: 9, lineCap: .round))
                    LineMark(x: .value("EY", m.eyRange[1]), y: .value("TDS", m.tdsRange[1]), series: .value("s", "range")).foregroundStyle(Theme.m.opacity(0.3)).lineStyle(StrokeStyle(lineWidth: 9, lineCap: .round))
                    if p.source != "model" { PointMark(x: .value("EY", m.ey), y: .value("TDS", m.tds)).symbol(.diamond).foregroundStyle(Theme.m) }
                }
                ForEach(Array(r.history.enumerated()), id: \.offset) { _, h in
                    PointMark(x: .value("EY", h.ey), y: .value("TDS", h.tds)).symbolSize(25).foregroundStyle(Theme.muted)
                }
                ForEach(Array(r.levers.enumerated()), id: \.offset) { i, l in
                    PointMark(x: .value("EY", l.ey), y: .value("TDS", l.tds)).symbol(.circle).symbolSize(160).foregroundStyle(Theme.card)
                        .annotation(position: .overlay) { Text(["A", "B", "C", "D", "E"][min(i, 4)]).font(.system(size: 10, weight: .bold, design: .serif)) }
                }
                if let u = p.uTds, let ue = p.uEy {
                    LineMark(x: .value("EY", p.ey - ue), y: .value("TDS", p.tds - u), series: .value("s", "err")).foregroundStyle(Theme.text.opacity(0.2)).lineStyle(StrokeStyle(lineWidth: 7, lineCap: .round))
                    LineMark(x: .value("EY", p.ey + ue), y: .value("TDS", p.tds + u), series: .value("s", "err")).foregroundStyle(Theme.text.opacity(0.2)).lineStyle(StrokeStyle(lineWidth: 7, lineCap: .round))
                }
                RuleMark(x: .value("EY", p.ey)).foregroundStyle(Theme.text.opacity(0.35)).lineStyle(StrokeStyle(lineWidth: 1, dash: [1, 3]))
                RuleMark(y: .value("TDS", p.tds)).foregroundStyle(Theme.text.opacity(0.35)).lineStyle(StrokeStyle(lineWidth: 1, dash: [1, 3]))
                PointMark(x: .value("EY", p.ey), y: .value("TDS", p.tds))
                    .symbol(shape).symbolSize(p.source == "model" ? 130 : 110)
                    .foregroundStyle(p.source == "model" ? Theme.m : Theme.text)
            }
            .chartXScale(domain: xMin...xMax)
            .chartYScale(domain: yMin...yMax)
            .chartXAxisLabel("extraction (%) — coffee in the cup ÷ dose")
            .chartYAxisLabel("strength, TDS (%)")
            .frame(height: 280)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(String(format: "Brewing chart zoomed on your cup: %.2f percent TDS at %.1f percent extraction", p.tds, p.ey))
        }
    }
}
