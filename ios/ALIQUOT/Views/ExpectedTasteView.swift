import SwiftUI

/// Expected taste from the chart position. Collapsed until the cup has been tasted, because knowing a
/// prediction changes what tasters notice (expectation bias). Directional only — never a liking score.
struct ExpectedTasteView: View {
    @EnvironmentObject var model: AppModel
    let session: Session
    let input: CupInput
    let estimate: ExtractionModel.Estimate
    let cupId: String?
    @State private var expanded: Bool? = nil
    @State private var showEvidence = false

    private let arrows: [Int: String] = [2: "▲▲", 1: "▲", 0: "＝", -1: "▼", -2: "▼▼"]

    var body: some View {
        if let ex = (cupId.flatMap { ExpectedTaste.forSession(session, cupId: $0)?.result }) ?? ExpectedTaste.forEstimate(estimate, cupInput: input) {
            let mine = session.tastings.filter { $0.cupId != nil && $0.cupId == cupId && $0.fractionId == nil }.sorted { $0.at < $1.at }
            let latest = mine.last
            DisclosureGroup(isExpanded: Binding(get: { expanded ?? false }, set: { expanded = $0 })) {
                content(ex, latest: latest)
            } label: {
                HStack {
                    Text("Research comparison: drip-study taste maps").font(.headline)
                    if latest == nil && !(expanded ?? false) { Text("— tap to reveal").font(.caption).foregroundStyle(Theme.muted) }
                }
            }
        }
    }

    @ViewBuilder private func content(_ ex: ExpectedTaste.Result, latest: Tasting?) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if latest == nil {
                Text("Taste first, then reveal: knowing a prediction changes what you notice (expectation bias).").font(.caption).foregroundStyle(Theme.muted)
            }
            Text("Hypothesis: what published taste maps of drip coffee would predict. They were not made with sequential immersion, withheld fractions or bypass, and have never been checked against your cups. Your blind scores are the evidence.").font(.caption)
            Text(ex.headline).font(.subheadline.weight(.semibold))
            if let a = ex.agreement { Text("Model-variant agreement: " + a + " Not statistical confidence, not a probability, not a tested accuracy." + (ex.headline.hasPrefix("Central estimate") ? " A refractometer reading would settle the strength and sharpen every line." : "")).font(.caption).foregroundStyle(Theme.muted) }
            ForEach(ex.items) { i in
                HStack(alignment: .firstTextBaseline) {
                    Text(i.label).font(.subheadline)
                    Spacer()
                    VStack(alignment: .trailing, spacing: 2) {
                        Text("\(arrows[i.dir] ?? "") \(i.word)").font(.subheadline)
                        Text("\(i.agree ?? 0) of \(i.total) variants").font(.caption.weight(.semibold))
                            .foregroundStyle(i.confidence == "likely" ? Theme.accent : i.confidence == "leaning" ? Theme.model : Theme.muted)
                    }
                }
                .accessibilityElement(children: .combine)
                Divider()
            }
            ForEach(ex.flags, id: \.self) { Text("Outside studied range: " + $0).font(.caption).foregroundStyle(Theme.warn) }
            if let d = ex.design { Text("**Your blend design.** " + d).font(.caption) }
            if let prev = previous(ex) {
                Text("**\(prev.sentence)** ").font(.caption) + Text(prev.note).font(.caption).foregroundStyle(Theme.muted)
            }
            if let t = latest {
                let history = model.sessions.filter { $0.id != session.id }.flatMap { $0.tastings.filter { $0.cupId != nil && $0.fractionId == nil } }
                let checks = ExpectedTaste.compare(ex, tasting: t, history: history)
                if !checks.isEmpty {
                    Text("You tasted vs expected").font(.subheadline.weight(.semibold)).padding(.top, 4)
                    ForEach(checks) { c in
                        HStack {
                            Text(c.label).font(.caption)
                            Spacer()
                            Text("\(Int(c.rating))/5 · \(c.tasted > 0 ? "higher" : c.tasted < 0 ? "lower" : "middling")").font(.caption.monospaced())
                            Text(c.verdict).font(.caption.weight(.semibold))
                                .foregroundStyle(c.verdict == "as expected" ? Theme.accent : c.verdict == "opposite to expected" ? Theme.danger : Theme.muted)
                        }
                    }
                    Text("\"You\" is compared with \(checks[0].baselineKind). Clean finish is read as the opposite of astringency.").font(.caption2).foregroundStyle(Theme.muted)
                }
            }
            Text((ExpectedTaste.notPredicted + [ExpectedTaste.basis]).joined(separator: " ")).font(.caption2).foregroundStyle(Theme.muted)
            DisclosureGroup("Evidence for each line", isExpanded: $showEvidence) {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(ex.items) { i in Text("**\(i.label):** \(i.evidence) [\(i.sources.joined(separator: ", "))]").font(.caption2) }
                }
            }.font(.caption)
        }
    }

    private func previous(_ ex: ExpectedTaste.Result) -> ExpectedTaste.VersusPrevious? {
        let earlier = model.sessions.filter { $0.id != session.id && $0.createdAt < session.createdAt && $0.recipe.id == session.recipe.id }
            .sorted { $0.createdAt > $1.createdAt }
        for s in earlier {
            guard let cup = s.cups.first(where: { $0.blendedAt != nil }) else { continue }
            if let p = ExpectedTaste.forSession(s, cupId: cup.id)?.result { return ExpectedTaste.compare(ex, previous: p) }
        }
        return nil
    }
}
