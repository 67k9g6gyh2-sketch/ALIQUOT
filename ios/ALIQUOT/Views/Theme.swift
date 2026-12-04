import SwiftUI
import UIKit

/// "Ink, pencil and coffee": cool paper or night slate, ink for what was measured, pencil for what the
/// model guesses, and the coffee itself (Early dark, Middle amber, Late pale) as the only warm colour.
/// Same tokens as the web edition's styles.css.
enum Theme {
    static func dynamic(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light) })
    }
    static let bg = dynamic(0xECEEE8, 0x1A2027)        // paper / slate
    static let card = dynamic(0xF7F8F4, 0x232B34)      // sheet
    static let line = dynamic(0xCDD2CC, 0x36414C)      // rule
    static let edge = dynamic(0x7C848D, 0x6E7985)      // control borders
    static let text = dynamic(0x1D2733, 0xE6E9E3)      // ink
    static let muted = dynamic(0x5A626C, 0x9BA4AD)     // pencil
    static let accent = text                            // primary actions are written in ink
    static let accentInk = dynamic(0xF7F8F4, 0x1A2027)
    static let warn = dynamic(0x7F5300, 0xE2B35F)
    static let danger = dynamic(0xB0281E, 0xF08B80)
    static let scenario = dynamic(0x2D5F8F, 0x8CB2DA)
    static let mineral = muted
    static let e = dynamic(0x5B2D16, 0xB0643A)          // Early fraction
    static let m = dynamic(0x9A5A25, 0xD2914A)          // Middle
    static let l = dynamic(0xC7984C, 0xE8C887)          // Late
    static let water = dynamic(0xB9CCD8, 0x56718A)
    static let model = m                                // theoretical marks are drawn in the coffee, dashed
    // classic Coffee Brewing Control Chart, as printed
    static let bccPaper = dynamic(0xFFFFFF, 0x1F262E)
    static let bccExt = dynamic(0xFBF3D1, 0x3A3522)
    static let bccStr = dynamic(0xEBEBF2, 0x2B2C3A)
    static let bccMid = dynamic(0xECE3C9, 0x44402C)
    static let bccRatio = dynamic(0x2AA6DF, 0x5CBCE9)
    static let bccCell = dynamic(0x4B5A6B, 0xB9C2CC)

    /// Coffee colour by collection order: first (strongest) dark, last pale.
    static func fraction(_ index: Int, of count: Int) -> Color {
        guard count > 1 else { return m }
        let t = Double(index) / Double(count - 1)
        return t < 0.34 ? e : t > 0.66 ? l : m
    }

    /// Figures are set in the serif (New York), labels in the system sans; never monospace.
    static let mono = Font.system(.body, design: .serif).monospacedDigit()
    static let bigDigits = Font.system(size: 76, weight: .light, design: .serif).monospacedDigit()
    static let figure = Font.system(.title2, design: .serif).weight(.medium).monospacedDigit()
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
            case Prov.observedManual: return ("weighed", Theme.text, false)
            case Prov.observedBLE: return ("weighed by Bluetooth", Theme.text, false)
            case Prov.measuredTDS: return ("measured TDS", Theme.text, false)
            case Prov.derived: return ("from measured TDS", Theme.text, false)
            case Prov.nominal: return ("recipe target", Theme.muted, false)
            case Prov.scenario: return ("scenario", Theme.scenario, true)
            case Prov.assumed: return ("assumed", Theme.scenario, true)
            case "model": return ("theoretical, not measured", Theme.muted, true)
            default: return ("not recorded", Theme.muted, true)
            }
        }()
        Text(text)
            .font(.caption.weight(.semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 7).padding(.vertical, 1)
            .overlay(RoundedRectangle(cornerRadius: 6).strokeBorder(color, style: StrokeStyle(lineWidth: 1, dash: dash ? [4, 3] : [])))
            .accessibilityLabel("Status: \(text)")
    }
}

struct Card<Content: View>: View {
    @ViewBuilder var content: Content
    var body: some View {
        VStack(alignment: .leading, spacing: 10) { content }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.card, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
    }
}

struct GiantButton: View {
    let title: String
    var primary = true
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            Text(title)
                .font(.title3.weight(.semibold))
                .frame(maxWidth: .infinity, minHeight: 84)
                .foregroundStyle(primary ? Theme.accentInk : Theme.text)
                .background(primary ? Theme.text : Color.clear, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(primary ? Theme.text : Theme.edge, lineWidth: 1.5))
                .contentShape(RoundedRectangle(cornerRadius: 18))
        }
        .buttonStyle(.plain)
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
                .font(.system(size: 36, weight: .medium, design: .serif).monospacedDigit())
                .multilineTextAlignment(.trailing)
                .accessibilityLabel(label)
            Text("g").foregroundStyle(Theme.muted)
        }
        .padding(10)
        .background(Theme.bg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Theme.edge, lineWidth: 1.5))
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
                .background(on ? Theme.text : Color.clear, in: Capsule())
                .foregroundStyle(on ? Theme.accentInk : Theme.text)
                .overlay(Capsule().strokeBorder(on ? Theme.text : Theme.edge))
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
