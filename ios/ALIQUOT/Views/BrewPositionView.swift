import SwiftUI
import Charts

/// "Where this brew sits": theoretical model position on the brewing chart, the cup's exact ratio line,
/// the whole-brew point, and any measured value. Never presented as measured.
struct BrewPositionView: View {
    let session: Session
    let input: CupInput
    var cupId: String? = nil
    @State var showHow = false

    var body: some View {
        let est = ExtractionModel.estimate(session: session, cupInput: input)
        let ev = evaluateCup(input)
        let measured: (x: Double, y: Double)? = ev.mode == .measured ? ev.strength.map { (x: $0.servedYieldPercent, y: $0.cupTdsPercent) }
            : ev.measuredCup.map { (x: $0.servedYieldPercent, y: $0.cupTdsPercent) }
        let slope: Double? = ev.masses.finalMass > 0 && ev.masses.finalMassStatus != "discrepancy" ? session.dose.valueGrams / ev.masses.finalMass : nil
        VStack(alignment: .leading, spacing: 10) {
            HStack { Text("Where this brew sits").font(.headline); if est.ok { ProvTag(provenance: ExtractionModel.provenance) } }
            chart(est, measured: measured, slope: slope).frame(height: 240)
                .accessibilityLabel(est.central.map { "Theoretical estimate: \(fmt2($0.cupTdsPercent)) percent TDS at \(fmt1($0.servedYieldPercent)) percent extraction" } ?? "No theoretical estimate")
            Text("◇ cup (model)   ▬ range   ◆ whole brew   — mass line   ⬚ SCA box")
                .font(.caption2).foregroundStyle(Theme.muted)
            if let c = est.central {
                LazyVGrid(columns: [GridItem(.flexible()), GridItem(.flexible())], spacing: 8) {
                    tile("Cup strength", "≈ \(fmt2(c.cupTdsPercent)) %", est.cupTds.map { "TDS · range \(fmt2($0.lowerBound))–\(fmt2($0.upperBound))" } ?? "")
                    tile("Delivered yield", "≈ \(fmt1(c.servedYieldPercent)) %", est.servedYield.map { "range \(fmt1($0.lowerBound))–\(fmt1($0.upperBound))" } ?? "")
                    tile("Model: all fractions combined, no bypass", "≈ \(fmt2(c.wholeBrewTdsPercent)) %", "TDS at \(fmt1(c.recoveredYieldPercent)) % extraction")
                    tile("Model: total extraction from the grounds, incl. bed liquid", "≈ \(fmt1(c.groundsExtractionPercent)) %", est.groundsExtraction.map { "range \(fmt1($0.lowerBound))–\(fmt1($0.upperBound))" } ?? "")
                }
            } else {
                Text("Theoretical position unavailable: \(est.reasons.joined(separator: "; "))").font(.footnote)
            }
            if let k = slope {
                Text("Exact from your scale: this cup lies on the line **TDS = extraction × \(String(format: "%.4f", k))** (\(fmt1(session.dose.valueGrams)) g dose ÷ \(fmt1(ev.masses.finalMass)) g cup). Only the position along it is estimated.")
                    .font(.footnote)
            }
            if let m = measured, let c = est.central, let r = est.cupTds {
                Text("Measured \(fmt2(m.y)) % vs model \(fmt2(c.cupTdsPercent)) % — \(r.contains(m.y) ? "inside" : "outside") the model range. Measured readings are what count.")
                    .font(.footnote)
            }
            if est.ok { ExpectedTasteView(session: session, input: input, estimate: est, cupId: cupId) }
            if est.ok {
                DisclosureGroup("How this is estimated", isExpanded: $showHow) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(est.mode == "percolation"
                             ? "Your logged times, water and fraction weights run through a percolation version of the same model: grounds wet as the bed takes up its water, about half of the equilibrium amount dissolves on wetting, the rest approaches equilibrium, and the effluent leaves at the bed liquid's concentration. How much water the bed kept and when each fraction ran come from your weights and taps. Bypass water adds no coffee."
                             : "Your logged times, water and fraction weights run through a published full-immersion extraction model: about half of the equilibrium amount dissolves at first wetting, the rest approaches equilibrium exponentially, each drain removes liquid at the bed's concentration, and the liquid left in the bed carries into the next stage. Bypass water adds no coffee.")
                        if let c = est.central {
                            Text("Model fraction strengths: " + c.concentrations.keys.sorted().map { id in
                                "\(id) \(fmt2(100 * c.concentrations[id]!)) %" + (est.fractionRange[id].map { " (\(fmt2(100 * $0.lowerBound))–\(fmt2(100 * $0.upperBound)))" } ?? "")
                            }.joined(separator: " · "))
                        }
                        ForEach(est.mode == "percolation" ? ExtractionModel.percBasis : ExtractionModel.basis, id: \.self) { Text("• " + $0) }
                        Text("Range = 27 combinations of plausible physics, not a confidence interval.")
                        if !est.assumptions.isEmpty { Text("Assumed for this brew: " + est.assumptions.joined(separator: "; ")) }
                        Text(ExtractionModel.validity).foregroundStyle(Theme.muted)
                    }.font(.caption)
                }
            }
        }
    }

    private func tile(_ label: String, _ value: String, _ sub: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label).font(.caption2).foregroundStyle(Theme.muted)
            Text(value).font(.system(.title3, design: .serif).weight(.medium).monospacedDigit()).foregroundStyle(Theme.text)
            Text(sub).font(.caption2).foregroundStyle(Theme.muted)
        }
        .padding(8).frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.bg, in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.line))
    }

    private func chart(_ est: ExtractionModel.Estimate, measured: (x: Double, y: Double)?, slope: Double?) -> some View {
        let c = est.central
        let xs: [Double] = [22, est.servedYield?.upperBound ?? 0, c?.recoveredYieldPercent ?? 0, measured?.x ?? 0]
        let ys: [Double] = [1.35, est.cupTds?.upperBound ?? 0, c?.wholeBrewTdsPercent ?? 0, measured?.y ?? 0]
        let xMax = max(25, ((xs.max() ?? 0) / 5).rounded(.up) * 5)
        let yMax = max(1.6, ((ys.max() ?? 0) * 1.08 * 4).rounded(.up) / 4)
        let xEnd = slope.map { min(xMax, yMax / $0) } ?? 0
        return Chart {
            RectangleMark(xStart: .value("x0", ReferenceRegion.extractionPercent.lowerBound), xEnd: .value("x1", ReferenceRegion.extractionPercent.upperBound),
                          yStart: .value("y0", ReferenceRegion.tdsPercent.lowerBound), yEnd: .value("y1", ReferenceRegion.tdsPercent.upperBound))
                .foregroundStyle(Theme.mineral.opacity(0.15))
            if let k = slope {
                LineMark(x: .value("x", 0.0), y: .value("y", 0.0), series: .value("s", "ratio")).foregroundStyle(Theme.muted)
                LineMark(x: .value("x", xEnd), y: .value("y", xEnd * k), series: .value("s", "ratio")).foregroundStyle(Theme.muted)
            }
            if let sy = est.servedYield, let ct = est.cupTds {
                LineMark(x: .value("x", sy.lowerBound), y: .value("y", ct.lowerBound), series: .value("s", "band"))
                    .foregroundStyle(Theme.model.opacity(0.35)).lineStyle(StrokeStyle(lineWidth: 10, lineCap: .round))
                LineMark(x: .value("x", sy.upperBound), y: .value("y", ct.upperBound), series: .value("s", "band"))
                    .foregroundStyle(Theme.model.opacity(0.35)).lineStyle(StrokeStyle(lineWidth: 10, lineCap: .round))
            }
            if let c = c, let wb = c.wholeBrewTdsPercent {
                LineMark(x: .value("x", c.recoveredYieldPercent), y: .value("y", wb), series: .value("s", "arrow"))
                    .foregroundStyle(Theme.model).lineStyle(StrokeStyle(lineWidth: 1.2, dash: [3, 3]))
                LineMark(x: .value("x", c.servedYieldPercent), y: .value("y", c.cupTdsPercent), series: .value("s", "arrow"))
                    .foregroundStyle(Theme.model).lineStyle(StrokeStyle(lineWidth: 1.2, dash: [3, 3]))
                PointMark(x: .value("x", c.recoveredYieldPercent), y: .value("y", wb)).symbol(.diamond).symbolSize(50).foregroundStyle(Theme.model.opacity(0.7))
                PointMark(x: .value("x", c.servedYieldPercent), y: .value("y", c.cupTdsPercent))
                    .symbol { Rectangle().strokeBorder(Theme.model, lineWidth: 2.4).frame(width: 11, height: 11).rotationEffect(.degrees(45)) }
            }
            if let m = measured {
                PointMark(x: .value("x", m.x), y: .value("y", m.y)).symbolSize(110).foregroundStyle(Theme.text)
            }
        }
        .chartXScale(domain: 0...xMax)
        .chartYScale(domain: 0...yMax)
        .chartXAxisLabel("extraction yield (%) = coffee solids ÷ dose")
        .chartYAxisLabel("TDS (%)")
    }
}
