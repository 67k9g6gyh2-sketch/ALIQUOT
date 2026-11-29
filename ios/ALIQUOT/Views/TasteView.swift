import SwiftUI

let tasteAttributes: [(String, String)] = [("fruit", "Fruit"), ("sweetness", "Sweetness"), ("juiciness", "Juicy acidity"),
                                           ("clarity", "Clarity / separation"), ("body", "Body"), ("finish", "Clean finish")]
let tasteDescriptors = ["red apple", "plum", "citrus", "berry", "stone fruit", "tropical", "grape", "floral", "tea-like", "honey",
                        "brown sugar", "caramel", "cocoa", "nutty", "spice", "winey", "sour", "bitter", "astringent", "papery", "flat", "watery"]
let likingWords = ["dislike extremely", "dislike very much", "dislike moderately", "dislike slightly", "neither",
                   "like slightly", "like moderately", "like very much", "like extremely"]

struct TasteView: View {
    @EnvironmentObject var model: AppModel

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text("Taste").font(.system(.largeTitle, design: .serif).weight(.semibold))
                if let s = model.active { content(s) } else { Card { Text("No brew selected. Resume one from Journal.") } }
            }
            .padding()
        }
    }

    @ViewBuilder
    private func content(_ s: Session) -> some View {
        let blind = s.cups.count > 1 && s.cups.allSatisfy { $0.code != nil }
        let rounds = Recipes.template(s.recipe.id)?.tasteAtC ?? [60, 45]
        let order: [String] = s.experiment?["tastingOrder"]?.arrayValue?.compactMap { $0.stringValue } ?? s.cups.map { $0.id }
        let cups = order.compactMap { id in s.cups.first { $0.id == id } }
        if blind {
            Card { Text("Blind trial: cups are shown by code only, in a randomised order. The key is revealed after you record a preference.").font(.footnote) }
        }
        ForEach(rounds, id: \.self) { r in
            Text("Around \(fmtPct(r)) °C").font(.title3.bold()).padding(.top, 6)
            ForEach(cups, id: \.id) { c in
                let name = blind ? "Cup \(c.code ?? "?")" : c.label
                let done = s.tastings.filter { $0.cupId == c.id && $0.round == r }
                if c.blendedAt == nil {
                    Card { Text("\(name) is not mixed yet.").foregroundStyle(Theme.muted) }
                } else if let t = done.first {
                    Card { HStack { Text("**\(name)** · liking \(t.liking.map { fmtPct($0) } ?? "–")\(t.descriptors.isEmpty ? "" : " · " + t.descriptors.joined(separator: ", "))"); Spacer(); ProvTag(provenance: Prov.observedManual) } }
                } else {
                    TasteCard(title: "\(name) · ~\(fmtPct(r)) °C", blendedAt: c.blendedAt) { m, i, l, d, n in
                        model.saveTasting(sessionId: s.id, cupId: c.id, fractionId: nil, round: r, measuredTempC: m, intensity: i, liking: l, descriptors: d, note: n)
                    }
                }
            }
            if blind && cups.allSatisfy({ c in s.tastings.contains { $0.cupId == c.id && $0.round == r } }) {
                if let p = s.preferences.first(where: { $0.round == r }) {
                    Card {
                        Text("Preferred at ~\(fmtPct(r)) °C: **\(p.preferredCupId.flatMap { id in s.cups.first { $0.id == id }.map { "Cup \($0.code ?? "?")" } } ?? "no preference")**")
                        Text("Key: " + s.cups.map { "\($0.code ?? "?") = \($0.condition ?? $0.label)" }.joined(separator: " · ")).font(.footnote).foregroundStyle(Theme.muted)
                    }
                } else {
                    Card {
                        Text("Which did you prefer at ~\(fmtPct(r)) °C?").font(.headline)
                        HStack {
                            ForEach(cups, id: \.id) { c in Button("Cup \(c.code ?? "?")") { model.prefer(sessionId: s.id, round: r, cupId: c.id) }.buttonStyle(.bordered) }
                            Button("No preference") { model.prefer(sessionId: s.id, round: r, cupId: nil) }
                        }
                    }
                }
            }
        }
        DisclosureGroup("Taste a fraction (E/M/L)") {
            FractionTasting(session: s)
        }
        Button("Finish & save to Journal") { model.finish(sessionId: s.id) }
            .buttonStyle(.borderedProminent).tint(Theme.accent).foregroundStyle(Theme.accentInk).frame(maxWidth: .infinity).padding(.top, 8)
        Text("Everything already saves as you go — Finish just marks the brew complete.").font(.caption).foregroundStyle(Theme.muted)
    }
}

struct FractionTasting: View {
    @EnvironmentObject var model: AppModel
    let session: Session
    @State var grams: [String: String] = [:]
    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Removing a sample changes the inventory, so log the grams.").font(.footnote).foregroundStyle(Theme.muted)
            ForEach(session.fractions.filter { $0.collected != nil }, id: \.id) { f in
                HStack {
                    Text(f.id).font(Theme.mono).frame(width: 24)
                    TextField("g removed", text: Binding(get: { grams[f.id] ?? "" }, set: { grams[f.id] = $0 })).keyboardType(.decimalPad).textFieldStyle(.roundedBorder)
                    Button("Log sample") {
                        if let e = model.transaction(sessionId: session.id, fractionId: f.id, type: "sample", grams: parseNumber(grams[f.id] ?? "") ?? 0) { model.flash(e) }
                        else { grams[f.id] = nil; model.flash("Sample logged") }
                    }.buttonStyle(.bordered)
                }
                let done = session.tastings.filter { $0.fractionId == f.id }
                if done.isEmpty {
                    TasteCard(title: f.label, blendedAt: nil) { m, i, l, d, n in
                        model.saveTasting(sessionId: session.id, cupId: nil, fractionId: f.id, round: nil, measuredTempC: m, intensity: i, liking: l, descriptors: d, note: n)
                    }
                } else {
                    Text("\(f.label): " + done.map { "liking \($0.liking.map { fmtPct($0) } ?? "–")" }.joined(separator: " | ")).font(.footnote)
                }
            }
        }
    }
}

/// Intensity (how strong) is recorded separately from liking (how much you like it).
struct TasteCard: View {
    let title: String
    let blendedAt: Double?
    let onSave: (Double?, [String: Double], Double?, [String], String) -> Void
    @State var temp = ""
    @State var intensity: [String: Double] = [:]
    @State var liking: Double? = nil
    @State var descriptors: [String] = []
    @State var own = ""

    var body: some View {
        Card {
            Text(title).font(.headline)
            if let b = blendedAt {
                TimelineView(.periodic(from: .now, by: 30)) { _ in
                    Text("\(Int((nowMs() - b) / 60000)) min since blending").font(.caption).foregroundStyle(Theme.muted)
                }
            }
            TextField("Measured temperature °C (optional)", text: $temp).keyboardType(.decimalPad).textFieldStyle(.roundedBorder)
            Text("How **strong** is each? 0 none · 5 very strong").font(.caption).foregroundStyle(Theme.muted)
            ForEach(tasteAttributes, id: \.0) { a in
                VStack(alignment: .leading, spacing: 4) {
                    Text(a.1).font(.subheadline)
                    HStack(spacing: 4) {
                        ForEach(0..<6, id: \.self) { v in
                            scaleButton("\(v)", on: intensity[a.0] == Double(v)) { intensity[a.0] = Double(v) }
                                .accessibilityLabel("\(a.1) \(v)")
                        }
                    }
                }
            }
            Text("How much do you **like** it? \(liking.map { "\(Int($0)) · \(likingWords[Int($0) - 1])" } ?? "")").font(.caption).foregroundStyle(Theme.muted)
            HStack(spacing: 3) {
                ForEach(1..<10, id: \.self) { v in
                    scaleButton("\(v)", on: liking == Double(v)) { liking = Double(v) }.accessibilityLabel("\(v), \(likingWords[v - 1])")
                }
            }
            FlowLayout().callAsFunction {
                ForEach(tasteDescriptors, id: \.self) { d in
                    Chip(title: d, on: descriptors.contains(d)) { if let i = descriptors.firstIndex(of: d) { descriptors.remove(at: i) } else { descriptors.append(d) } }
                }
            }
            TextField("Your own words (1–2, comma separated)", text: $own).textFieldStyle(.roundedBorder)
            Button("Save tasting") {
                let extra = own.split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.prefix(2)
                onSave(parseNumber(temp), intensity, liking, descriptors + extra, "")
            }
            .buttonStyle(.borderedProminent).tint(Theme.accent).foregroundStyle(Theme.accentInk).frame(maxWidth: .infinity)
        }
    }

    private func scaleButton(_ label: String, on: Bool, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(label).font(Theme.mono).frame(maxWidth: .infinity, minHeight: 40)
                .background(on ? Theme.accent : Theme.card, in: RoundedRectangle(cornerRadius: 8))
                .foregroundStyle(on ? Theme.accentInk : Theme.text)
                .overlay(RoundedRectangle(cornerRadius: 8).strokeBorder(Theme.line))
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}
