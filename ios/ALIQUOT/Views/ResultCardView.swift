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
                    number(String(format: "%.1f", p.ey), "delivered yield" + (p.uEy.map { String(format: " ± %.1f", $0) } ?? ""))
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
                Text("Classic Coffee Brewing Control Chart").font(.subheadline.weight(.bold)).padding(.top, 6)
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
                Text("The chart and its cell names are the classic one from the 1950s; its ratio lines assume the grounds keep 2 g of water per gram, so your fractionated cup is drawn on its own dashed line. UC Davis's 2023 update found drinkers split into groups that like different parts of the chart: the centre is a landmark, not a target.")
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
        var out: [String] = []
        if let cz = r.classicZone { out.append("Classic chart cell: " + cz.name + ". A reference drawn for drip brews, not a verdict on how your cup tastes: your blind scores are.") }
        out.append(zoneText(tz, "Strength", 2)); out.append(zoneText(ez, "Delivered yield", 1))
        let held: [BrewResult.Held] = r.held.filter { ($0.share ?? 0) > 0.02 }
        if !held.isEmpty, let g = r.grounds {
            let parts: [String] = held.map { h in String(Int(((h.share ?? 0) * 100).rounded())) + " % of " + h.id }
            var t: String = "You held back " + parts.joined(separator: " and ")
            // delivered = your cup; recovered = every fraction collected. Measured only when every held-back fraction was read.
            let measured: Bool = held.allSatisfy { $0.basis == "measured" }
            t += ", so delivered yield counts only what you serve. Recovered yield, adding it back: " + (measured ? "" : "about ") + String(format: "%.1f %%", g.percent)
            t += measured ? " (measured)." : " (model: the held-back strength wasn't read)."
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

/// The classic Coffee Brewing Control Chart as printed (14–26 %, 0.80–1.60 %, nine named cells, 40–70 g/L ratio
/// lines), widened only to keep the cup on it, with the cup, its line, the model, earlier cups and the levers.
struct ResultChart: View {
    let r: BrewResult.Result

    struct Cell: Identifiable { let id: Int; let x: Double; let y: Double; let text: String; let ideal: Bool; let here: Bool }
    struct Seg: Identifiable { let id: String; let x0: Double; let y0: Double; let x1: Double; let y1: Double; let label: String }

    static func segment(_ slope: Double, _ id: String, _ label: String, x: ClosedRange<Double>, y: ClosedRange<Double>) -> Seg? {
        let a = max(x.lowerBound, y.lowerBound / slope), b = min(x.upperBound, y.upperBound / slope)
        guard b > a else { return nil }
        return Seg(id: id, x0: a, y0: a * slope, x1: b, y1: b * slope, label: label)
    }

    var body: some View {
        if let p = r.point, let line = r.line {
            let C = BrewResult.Classic.self
            let xr: ClosedRange<Double> = max(8, min(C.extractionPercent.lowerBound, (p.ey - 0.8).rounded(.down)))...min(30, max(C.extractionPercent.upperBound, (p.ey + 0.8).rounded(.up)))
            let yr: ClosedRange<Double> = max(0.5, min(C.tdsPercent.lowerBound, ((p.tds - 0.05) * 10).rounded(.down) / 10))...min(2.0, max(C.tdsPercent.upperBound, ((p.tds + 0.05) * 10).rounded(.up) / 10))
            let ex = ReferenceRegion.extractionPercent, tx = ReferenceRegion.tdsPercent
            let ratios: [Seg] = C.ratioLinesGPerL.compactMap { g in Self.segment(C.slope(g), "r\(Int(g))", "\(Int(g))g", x: xr, y: yr) }
            let own: Seg? = Self.segment(line.slope, "own", "", x: xr, y: yr)
            let cells: [Cell] = Self.cells(xr, yr, r.classicZone?.row, r.classicZone?.col)
            let clampX = { (v: Double) in min(max(v, xr.lowerBound + 0.2), xr.upperBound - 0.2) }
            let clampY = { (v: Double) in min(max(v, yr.lowerBound + 0.02), yr.upperBound - 0.02) }
            let shape: BasicChartSymbolShape = p.source == "model" ? .diamond : .circle
            Chart {
                RectangleMark(xStart: .value("a", ex.lowerBound), xEnd: .value("b", ex.upperBound), yStart: .value("c", yr.lowerBound), yEnd: .value("d", yr.upperBound)).foregroundStyle(Theme.bccExt)
                RectangleMark(xStart: .value("a", xr.lowerBound), xEnd: .value("b", xr.upperBound), yStart: .value("c", tx.lowerBound), yEnd: .value("d", tx.upperBound)).foregroundStyle(Theme.bccStr)
                RectangleMark(xStart: .value("a", ex.lowerBound), xEnd: .value("b", ex.upperBound), yStart: .value("c", tx.lowerBound), yEnd: .value("d", tx.upperBound)).foregroundStyle(Theme.bccMid)
                ForEach(cells) { c in
                    PointMark(x: .value("EY", c.x), y: .value("TDS", c.y)).opacity(0)
                        .annotation(position: .overlay) {
                            Text(c.text).font(.system(size: 8.5, weight: c.ideal || c.here ? .bold : .regular)).multilineTextAlignment(.center)
                                .foregroundStyle(c.here ? Theme.text : Theme.bccCell.opacity(0.8))
                        }
                }
                ForEach(ratios) { sg in
                    LineMark(x: .value("EY", sg.x0), y: .value("TDS", sg.y0), series: .value("s", sg.id)).foregroundStyle(Theme.bccRatio).lineStyle(StrokeStyle(lineWidth: 1.2))
                    LineMark(x: .value("EY", sg.x1), y: .value("TDS", sg.y1), series: .value("s", sg.id)).foregroundStyle(Theme.bccRatio).lineStyle(StrokeStyle(lineWidth: 1.2))
                        .annotation(position: .topTrailing, spacing: 1) { Text(sg.label).font(.system(size: 8)).foregroundStyle(Theme.muted) }
                }
                if let o = own {
                    LineMark(x: .value("EY", o.x0), y: .value("TDS", o.y0), series: .value("s", "own")).foregroundStyle(Theme.text.opacity(0.8)).lineStyle(StrokeStyle(lineWidth: 1.6, dash: [6, 4]))
                    LineMark(x: .value("EY", o.x1), y: .value("TDS", o.y1), series: .value("s", "own")).foregroundStyle(Theme.text.opacity(0.8)).lineStyle(StrokeStyle(lineWidth: 1.6, dash: [6, 4]))
                }
                if let m = r.model, p.source != "model" {
                    PointMark(x: .value("EY", clampX(m.ey)), y: .value("TDS", clampY(m.tds))).symbol(.diamond).foregroundStyle(Theme.m)
                }
                ForEach(Array(r.history.enumerated()), id: \.offset) { _, h in
                    PointMark(x: .value("EY", clampX(h.ey)), y: .value("TDS", clampY(h.tds))).symbolSize(25).foregroundStyle(Theme.muted)
                }
                ForEach(Array(r.levers.enumerated()), id: \.offset) { i, l in
                    PointMark(x: .value("EY", clampX(l.ey)), y: .value("TDS", clampY(l.tds))).symbol(.circle).symbolSize(160).foregroundStyle(Theme.card)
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
            .chartXScale(domain: xr)
            .chartYScale(domain: yr)
            .chartXAxis { AxisMarks(values: .stride(by: 1)) { v in AxisGridLine(); AxisValueLabel { if let x = v.as(Double.self) { Text("\(Int(x))%").font(.system(size: 8)) } } } }
            .chartYAxis { AxisMarks(position: .leading, values: .stride(by: 0.1)) { v in AxisGridLine(); AxisValueLabel { if let y = v.as(Double.self) { Text(String(format: "%.2f%%", y)).font(.system(size: 8)) } } } }
            .chartXAxisLabel("EXTRACTION: Solubles Yield", alignment: .center)
            .chartYAxisLabel("STRENGTH: Solubles Concentration")
            .chartPlotStyle { $0.background(Theme.bccPaper) }
            .frame(height: 400)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(String(format: "Classic coffee brewing control chart with your cup at %.2f percent TDS and %.1f percent extraction", p.tds, p.ey)
                                + (r.classicZone.map { ", in the \($0.name.lowercased()) cell" } ?? ""))
        }
    }

    static func cells(_ xr: ClosedRange<Double>, _ yr: ClosedRange<Double>, _ hereRow: Int?, _ hereCol: Int?) -> [Cell] {
        let ex = ReferenceRegion.extractionPercent, tx = ReferenceRegion.tdsPercent
        let colX: [Double] = [(xr.lowerBound + ex.lowerBound) / 2, (ex.lowerBound + ex.upperBound) / 2, (ex.upperBound + xr.upperBound) / 2]
        let rowY: [Double] = [(tx.upperBound + yr.upperBound) / 2, (tx.lowerBound + tx.upperBound) / 2, (yr.lowerBound + tx.lowerBound) / 2]
        let words: [[String]] = [["STRONG\nUNDER-\nDEVELOPED", "STRONG", "STRONG\nBITTER"],
                                 ["UNDER-\nDEVELOPED", "IDEAL\nOPTIMUM\nBALANCE", "BITTER"],
                                 ["WEAK\nUNDER-\nDEVELOPED", "WEAK", "WEAK\nBITTER"]]
        var out: [Cell] = []
        for i in 0..<3 { for j in 0..<3 {
            out.append(Cell(id: i * 3 + j, x: colX[j], y: rowY[i], text: words[i][j], ideal: i == 1 && j == 1, here: hereRow == i && hereCol == j))
        } }
        return out
    }
}
