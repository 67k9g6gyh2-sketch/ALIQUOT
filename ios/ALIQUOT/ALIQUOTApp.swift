import SwiftUI

@main
struct ALIQUOTApp: App {
    @StateObject private var model = AppModel()
    @StateObject private var scale = ScaleConnection()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(model)
                .environmentObject(scale)
                .tint(Theme.accent)
                .onAppear {
                    let m = model
                    scale.onWeight = { [weak m] t, g, name, divisor, verified in
                        MainActor.assumeIsolated { m?.scaleSample(tMs: t, grams: g, device: name, divisor: divisor, verified: verified) }
                    }
                }
        }
    }
}

/// Four destinations only: Brew → Mix → Taste → Journal. Science lives behind Explore.
struct RootView: View {
    @EnvironmentObject var model: AppModel
    @EnvironmentObject var scale: ScaleConnection
    @State private var showExplore = false
    @State private var showScale = false

    var body: some View {
        TabView(selection: $model.tab) {
            screen(BrewView()).tabItem { Label("Brew", systemImage: "drop") }.tag(AppModel.Tab.brew)
            screen(MixView()).tabItem { Label("Mix", systemImage: "scalemass") }.tag(AppModel.Tab.mix)
            screen(TasteView()).tabItem { Label("Taste", systemImage: "cup.and.saucer") }.tag(AppModel.Tab.taste)
            screen(JournalView()).tabItem { Label("Journal", systemImage: "book") }.tag(AppModel.Tab.journal)
        }
        .sheet(isPresented: $showExplore) { ExploreView() }
        .sheet(isPresented: $showScale) { ScaleView() }
        .sheet(isPresented: Binding(get: { !model.settings.seenWalkthrough },
                                    set: { if !$0 { model.settings.seenWalkthrough = true; model.saveSettings() } })) { WalkthroughView() }
        .overlay(alignment: .bottom) {
            if let t = model.toast {
                Text(t).font(.subheadline).padding(.horizontal, 16).padding(.vertical, 10)
                    .background(Theme.text, in: RoundedRectangle(cornerRadius: 12)).foregroundStyle(Theme.bg)
                    .padding(.bottom, 70).accessibilityAddTraits(.isStaticText)
            }
        }
    }

    private func screen<V: View>(_ v: V) -> some View {
        NavigationStack {
            v.background(Theme.bg)
                .toolbar {
                    ToolbarItem(placement: .topBarLeading) {
                        HStack(spacing: 7) {
                            HStack(alignment: .bottom, spacing: 2.5) {
                                RoundedRectangle(cornerRadius: 1.5).fill(Theme.e).frame(width: 5.5, height: 13)
                                RoundedRectangle(cornerRadius: 1.5).fill(Theme.m).frame(width: 5.5, height: 18)
                                RoundedRectangle(cornerRadius: 1.5).fill(Theme.l).frame(width: 5.5, height: 9)
                            }.accessibilityHidden(true)
                            Text("Aliquot").font(.system(.headline, design: .serif).weight(.semibold))
                        }.accessibilityElement(children: .combine).accessibilityLabel("ALIQUOT Coffee Lab")
                    }
                    ToolbarItemGroup(placement: .topBarTrailing) {
                        Button { showScale = true } label: {
                            HStack(spacing: 6) {
                                Circle().fill(scale.isConnected ? Theme.text : Color.clear).overlay(Circle().strokeBorder(Theme.muted, lineWidth: 1.5)).frame(width: 8, height: 8)
                                Text(scale.pillText).font(.subheadline).foregroundStyle(Theme.muted)
                            }
                        }
                        .accessibilityLabel("Scale connection: \(scale.pillText). Opens scale details.")
                        Button("Explore") { showExplore = true }.font(.caption)
                    }
                }
                .navigationBarTitleDisplayMode(.inline)
        }
    }
}

struct WalkthroughView: View {
    @Environment(\.dismiss) var dismiss
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Text("15-second walkthrough").font(.title2.bold())
            Label("**Brew**: tap Start. For each fraction tare, pour, tap **I finished pouring**, wait for the hold, **Open valve**, tap **Flow stopped**, then type the grams (or accept a verified scale reading).", systemImage: "1.circle")
            Label("**Mix**: tare the carafe and follow the scale targets — M, then L, then 65 % of the E you have, then bypass water.", systemImage: "2.circle")
            Label("**Taste** at ~60 °C and ~45 °C. **Journal** saves everything as you go.", systemImage: "3.circle")
            Text("Without a refractometer, cup strength is shown as unknown. That is deliberate.").font(.footnote).foregroundStyle(Theme.muted)
            Spacer()
            GiantButton(title: "Got it") { dismiss() }
        }
        .padding(22)
        .presentationDetents([.medium, .large])
    }
}
