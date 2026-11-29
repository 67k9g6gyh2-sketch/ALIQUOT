import SwiftUI
import UIKit

/// Espresso charcoal, parchment, mineral grey, restrained citrus — light and dark variants.
enum Theme {
    static func dynamic(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light) })
    }
    static let bg = dynamic(0xF2EBDF, 0x17130F)
    static let card = dynamic(0xFBF7EF, 0x221C17)
    static let line = dynamic(0xD8CDBB, 0x3B332B)
    static let text = dynamic(0x1D1813, 0xEFE7D8)
    static let muted = dynamic(0x5F5B53, 0xA7A69C)
    static let accent = dynamic(0x4E5C0E, 0xD6E26B)
    static let accentInk = dynamic(0xFBF7EF, 0x1A1A0C)
    static let warn = dynamic(0x8A5A12, 0xE7AD5F)
    static let danger = dynamic(0xA43C2B, 0xEC8A78)
    static let scenario = dynamic(0x2F5A8F, 0x9DB8DF)
    static let mineral = dynamic(0x6C716C, 0x8F958F)
    static let model = dynamic(0xA0522D, 0xE0976A)

    static let mono = Font.system(.body, design: .monospaced)
    static let bigDigits = Font.system(size: 64, weight: .regular, design: .monospaced)
}

extension UIColor {
    convenience init(hex: UInt32) {
        self.init(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
}

/// Text status label — never colour alone.
struct ProvTag: View {
    let provenance: String
    var body: some View {
        let (text, color, dash): (String, Color, Bool) = {
            switch provenance {
            case Prov.observedManual: return ("scale · manual", Theme.text, false)
            case Prov.observedBLE: return ("scale · bluetooth", Theme.text, false)
            case Prov.measuredTDS: return ("measured TDS", Theme.text, false)
            case Prov.derived: return ("from measured TDS", Theme.text, false)
            case Prov.nominal: return ("nominal", Theme.mineral, false)
            case Prov.scenario: return ("scenario · not measured", Theme.scenario, true)
            case Prov.assumed: return ("assumed", Theme.scenario, true)
            case "model": return ("theoretical · not measured", Theme.model, true)
            default: return ("not recorded", Theme.muted, true)
            }
        }()
        Text(text.uppercased())
            .font(.caption2.weight(.bold))
            .tracking(0.6)
            .foregroundStyle(color)
            .padding(.horizontal, 6).padding(.vertical, 2)
            .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(color, style: StrokeStyle(lineWidth: 1, dash: dash ? [4, 3] : [])))
            .accessibilityLabel("Status: \(text)")
    }
}

struct Card<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 10) { content }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: 14))
            .overlay(RoundedRectangle(cornerRadius: 14).strokeBorder(Theme.line))
    }
}

struct GiantButton: View {
    let title: String
    var primary = true
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Text(title.uppercased())
                .font(.title3.weight(.bold)).tracking(1)
                .frame(maxWidth: .infinity, minHeight: 84)
        }
        .buttonStyle(.borderedProminent)
        .tint(primary ? Theme.accent : Theme.mineral)
        .foregroundStyle(primary ? Theme.accentInk : Theme.text)
    }
}

/// Large decimal entry with unit.
struct GramsField: View {
    let label: String
    @Binding var text: String
    var body: some View {
        HStack {
            TextField("0.0", text: $text)
                .keyboardType(.decimalPad)
                .font(.system(size: 34, design: .monospaced))
                .multilineTextAlignment(.trailing)
                .accessibilityLabel(label)
            Text("g").font(Theme.mono).foregroundStyle(Theme.muted)
        }
        .padding(10)
        .background(Theme.bg, in: RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Theme.line))
    }
}

/// Simple wrapping layout for chips.
struct FlowLayout: Layout {
    var spacing: CGFloat = 6
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 320
        var x: CGFloat = 0, y: CGFloat = 0, rowH: CGFloat = 0
        for v in subviews {
            let s = v.sizeThatFits(.unspecified)
            if x + s.width > width && x > 0 { x = 0; y += rowH + spacing; rowH = 0 }
            x += s.width + spacing; rowH = max(rowH, s.height)
        }
        return CGSize(width: width, height: y + rowH)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, rowH: CGFloat = 0
        for v in subviews {
            let s = v.sizeThatFits(.unspecified)
            if x + s.width > bounds.maxX && x > bounds.minX { x = bounds.minX; y += rowH + spacing; rowH = 0 }
            v.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(s))
            x += s.width + spacing; rowH = max(rowH, s.height)
        }
    }
}

struct Chip: View {
    let title: String
    let on: Bool
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Text(title).font(.subheadline)
                .padding(.horizontal, 12).padding(.vertical, 8)
                .background(on ? Theme.accent : Theme.card, in: Capsule())
                .foregroundStyle(on ? Theme.accentInk : Theme.text)
                .overlay(Capsule().strokeBorder(Theme.line))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// UIKit share sheet for exported files.
struct ShareSheet: UIViewControllerRepresentable {
    let items: [Any]
    func makeUIViewController(context: Context) -> UIActivityViewController { UIActivityViewController(activityItems: items, applicationActivities: nil) }
    func updateUIViewController(_ vc: UIActivityViewController, context: Context) {}
}
