import SwiftUI

/// "M — Middle" reads as "Middle (M)"; other labels pass through.
func fracName(_ label: String) -> String {
    if let r = label.range(of: " — "), label.distance(from: label.startIndex, to: r.lowerBound) <= 3 {
        return "\(label[r.upperBound...]) (\(label[..<r.lowerBound]))"
    }
    return label
}

/// Coffee colour of a fraction by collection order: first (strongest) dark, last pale.
func fractionColor(_ s: Session, _ id: String) -> Color {
    guard let i = s.fractions.firstIndex(where: { $0.id == id }) else { return Theme.muted }
    return Theme.fraction(i, of: s.fractions.count)
}

/// Open-top beaker outline with a small lip on each side.
struct BeakerOutline: Shape {
    func path(in r: CGRect) -> Path {
        var p = Path()
        let lip = r.width * 0.09, x0 = r.minX + lip, x1 = r.maxX - lip, rad = r.width * 0.11
        p.move(to: CGPoint(x: r.minX, y: r.minY))
        p.addLine(to: CGPoint(x: x0, y: r.minY))
        p.addLine(to: CGPoint(x: x0, y: r.maxY - rad))
        p.addQuadCurve(to: CGPoint(x: x0 + rad, y: r.maxY), control: CGPoint(x: x0, y: r.maxY))
        p.addLine(to: CGPoint(x: x1 - rad, y: r.maxY))
        p.addQuadCurve(to: CGPoint(x: x1, y: r.maxY - rad), control: CGPoint(x: x1, y: r.maxY))
        p.addLine(to: CGPoint(x: x1, y: r.minY))
        p.addLine(to: CGPoint(x: r.maxX, y: r.minY))
        return p
    }
}

struct Beaker: View {
    struct Layer { let frac: Double; let color: Color }
    let layers: [Layer]
    var width: CGFloat = 50
    var height: CGFloat = 64
    var current = false
    var empty = false

    var body: some View {
        let lip = width * 0.09, innerW = width - 2 * lip, rad = width * 0.11
        ZStack {
            VStack(spacing: 0) {
                Spacer(minLength: 0)
                ForEach(Array(Array(layers.enumerated()).reversed()), id: \.offset) { _, l in
                    Rectangle().fill(l.color).frame(height: max(0, min(1, l.frac)) * height)
                }
            }
            .frame(width: innerW, height: height)
            .clipShape(UnevenRoundedRectangle(bottomLeadingRadius: rad, bottomTrailingRadius: rad))
            BeakerOutline()
                .stroke(current ? Theme.text : Theme.muted,
                        style: StrokeStyle(lineWidth: current ? 2.2 : 1.6, lineCap: .round, lineJoin: .round, dash: empty && !current ? [3, 3] : []))
        }
        .frame(width: width, height: height)
        .animation(.easeOut(duration: 0.8), value: layers.map { $0.frac })
    }
}

/// The fraction rack: while brewing, what each vessel holds; while mixing, what is left and the cup filling in layers.
struct RackView: View {
    let session: Session
    var mixCup: Cup? = nil
    var steps: [MixPlanStep] = []

    var body: some View {
        let s = session
        let inv = inventory(s)
        let cap = max(40, s.stages.map { $0.waterTarget / Double(max(1, $0.fractionIds.count)) }.max() ?? 0,
                      s.fractions.compactMap { $0.collected?.valueGrams }.max() ?? 0)
        // The vessel under the dripper right now: in a multi-fraction stage, the one after the last vessel switch.
        let curFrac: String? = {
            guard mixCup == nil, s.status == "brewing", s.stageIndex < s.stages.count else { return nil }
            let st = s.stages[s.stageIndex]
            guard !st.fractionIds.isEmpty else { return nil }
            return st.fractionIds[min(st.vesselSwitches.count, st.fractionIds.count - 1)]
        }()
        HStack(alignment: .bottom, spacing: 10) {
            ForEach(s.fractions, id: \.id) { f in
                let g: Double? = mixCup == nil ? f.collected?.valueGrams : inv[f.id].flatMap { $0.remaining }
                VStack(spacing: 3) {
                    Beaker(layers: [Beaker.Layer(frac: (g ?? 0) / cap, color: fractionColor(s, f.id))], current: f.id == curFrac, empty: g == nil)
                    Text(f.id).font(.system(.subheadline, design: .serif).weight(.semibold))
                    Text(g.map { "\(fmt1($0)) g\(mixCup == nil ? "" : " left")" } ?? "empty")
                        .font(.caption).monospacedDigit().foregroundStyle(Theme.muted).lineLimit(1).minimumScaleFactor(0.8)
                }
                .frame(maxWidth: .infinity)
            }
            if mixCup != nil {
                let total = max(1, steps.last?.cumulative ?? 0)
                let done = steps.filter { $0.done }
                let inCup = done.reduce(0) { $0 + ($1.logged?.actualGrams ?? 0) }
                VStack(spacing: 3) {
                    Beaker(layers: done.map { (x: MixPlanStep) -> Beaker.Layer in Beaker.Layer(frac: (x.logged?.actualGrams ?? 0) / total, color: x.kind == "fraction" ? fractionColor(s, x.ref) : Theme.water) },
                           width: 66, height: 64)
                    Text("Cup").font(.system(.subheadline, design: .serif).weight(.semibold))
                    Text("\(fmt1(inCup)) of \(fmt1(total)) g").font(.caption).monospacedDigit().foregroundStyle(Theme.muted).lineLimit(1).minimumScaleFactor(0.8)
                }
                .frame(maxWidth: .infinity)
            }
        }
        .padding(.horizontal, 12).padding(.vertical, 12)
        .background(Theme.card, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
        .accessibilityElement(children: .combine)
    }
}

/// "mean of 3 (SD 0.01) at 24.6 °C, DiFluid R2 Extract"
func readingSummary(_ r: RefractometerReading) -> String {
    var t = r.tdsPercent.count > 1 ? "mean of \(r.tdsPercent.count)" + (r.sd.map { String(format: " (SD %.2f)", $0) } ?? "") : "one reading"
    if let c = r.sampleTempC { t += String(format: " at %.1f °C", c) }
    return t + ", " + r.device
}
