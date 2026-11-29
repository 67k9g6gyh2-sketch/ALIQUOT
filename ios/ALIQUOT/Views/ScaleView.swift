import SwiftUI

/// Scale connection + diagnostics. Manual weighing always works; nothing here is required.
struct ScaleView: View {
    @EnvironmentObject var scale: ScaleConnection
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) var dismiss
    @State var displayed = ""
    @State var calibrationMessage: String? = nil
    @State var shareLog = false

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack { Text("Status"); Spacer(); Text(scale.pillText).bold() }
                    Text("Weights are always typed from the scale display unless a Bluetooth driver has been verified on your scale. Captured readings still need your tap to save.")
                        .font(.footnote).foregroundStyle(Theme.muted)
                    if let m = scale.message { Text(m).font(.footnote).foregroundStyle(Theme.warn) }
                }
                if !scale.isConnected {
                    Section("Your scale") {
                        Text("Label: TIMEMORE Black Mirror 2, model TES008 (2020). Two weighing platforms — Main up to 2,000 g and Slave up to 1,000 g, 0.1 g display. TIMEMORE's published Bluetooth protocol covers the newer TES017/TES016, so expect \"diagnostics only\" here until a decoder is written from a recorded trace of your scale.")
                            .font(.footnote)
                    }
                    Section("Find the scale") {
                        if scale.status == .looking {
                            HStack { ProgressView(); Text("Looking… (turn the scale on; close the TIMEMORE app so it isn't holding the connection)") }
                            Button("Stop") { scale.stopScan() }
                        } else {
                            Button("Look for Bluetooth scales") { scale.startScan() }
                        }
                        if scale.status == .unauthorized { Text("Bluetooth permission is off for ALIQUOT. Enable it in Settings › ALIQUOT.").foregroundStyle(Theme.danger) }
                        if scale.status == .poweredOff { Text("Bluetooth is off.").foregroundStyle(Theme.warn) }
                        ForEach(scale.discovered) { d in
                            Button { scale.connect(d.id) } label: {
                                VStack(alignment: .leading, spacing: 2) {
                                    HStack { Text(d.name).bold(); if d.likelyScale { Text("likely scale").font(.caption2).foregroundStyle(Theme.accent) }; Spacer(); Text("\(d.rssi) dBm").font(.caption.monospaced()) }
                                    if !d.services.isEmpty { Text("services: \(d.services.joined(separator: ", "))").font(.caption2.monospaced()).foregroundStyle(Theme.muted) }
                                    if !d.manufacturerHex.isEmpty { Text("mfr: \(d.manufacturerHex)").font(.caption2.monospaced()).foregroundStyle(Theme.muted) }
                                }
                            }
                        }
                    }
                } else {
                    Section("Connected device") {
                        LabeledContent("Name", value: scale.connectedName ?? "—")
                        LabeledContent("Model (DIS 2A24)", value: scale.deviceInfo["model"] ?? "not read")
                        LabeledContent("Firmware (2A26)", value: scale.deviceInfo["firmware"] ?? "not read")
                        LabeledContent("Manufacturer (2A29)", value: scale.deviceInfo["manufacturer"] ?? "not read")
                        Text(scale.family.rawValue).font(.footnote)
                        if scale.family == .legacyCandidate || scale.family == .unknown {
                            Text("No verified decoder exists for this protocol. ALIQUOT records raw packets only, so a decoder can be written from real traces. Keep weighing manually.")
                                .font(.footnote).foregroundStyle(Theme.warn)
                        }
                        Button("Disconnect", role: .destructive) { scale.disconnect() }
                    }
                    if scale.family == .timemoreOpen {
                        Section("Decoded stream (experimental)") {
                            LabeledContent("Frames / CRC failures", value: "\(scale.frames) / \(scale.crcFailures)")
                            LabeledContent("CRC variant matched", value: scale.crcVariant ?? "—")
                            LabeledContent("Raw weight counts", value: scale.lastRaw.map { "\($0)" } ?? "—")
                            LabeledContent("Grams", value: scale.currentGrams.map { fmt2($0) } ?? "uncalibrated")
                            LabeledContent("Stability", value: scale.stabilityText())
                            if let c = scale.calibration {
                                Text(c.verified ? "Verified by you: scale factor ÷\(Int(c.divisor)) confirmed at \(c.confirmations.map { fmt1($0) }.joined(separator: ", ")) g."
                                                : "Calibrated once (÷\(Int(c.divisor))). Confirm again at a weight at least 10 g different to verify.")
                                    .font(.footnote).foregroundStyle(c.verified ? Theme.accent : Theme.warn)
                            }
                            HStack {
                                TextField("Scale display shows (g)", text: $displayed).keyboardType(.decimalPad).textFieldStyle(.roundedBorder)
                                Button("Confirm") {
                                    calibrationMessage = parseNumber(displayed).map { scale.confirmCalibration(displayedGrams: $0) ?? "Saved." } ?? "Enter a number"
                                    displayed = ""
                                }
                            }
                            if let m = calibrationMessage { Text(m).font(.footnote) }
                            Text("Put something on the scale, wait for the display to settle, type what it shows. The protocol document does not state the weight unit or scale factor, so ALIQUOT will not show grams until you confirm them.")
                                .font(.caption).foregroundStyle(Theme.muted)
                        }
                        Section("Pour detection") {
                            Toggle("Start the clock and end each pour when the scale sees it", isOn: Binding(
                                get: { model.settings.scaleAuto }, set: { model.settings.scaleAuto = $0; model.saveSettings() }))
                            Text("Every reading during a brew is kept with it, so each pour is drawn afterwards. With a verified scale the pour end is taken when the flow has stopped for 2 s and at least 90 % of the water is in; Undo puts it back.")
                                .font(.caption).foregroundStyle(Theme.muted)
                        }
                    }
                    Section("GATT services & characteristics") {
                        ForEach(scale.gatt, id: \.self) { Text($0).font(.caption2.monospaced()) }
                        Text("Read-only: ALIQUOT never writes to the scale (no tare, timer or settings commands).").font(.caption).foregroundStyle(Theme.muted)
                    }
                }
                Section("Diagnostic log (opt-in)") {
                    Toggle("Record raw packets", isOn: $scale.rawLogging)
                    LabeledContent("Packets recorded", value: "\(scale.rawLog.count)")
                    HStack {
                        Button("Share log") { shareLog = true }.disabled(scale.rawLog.isEmpty && scale.gatt.isEmpty)
                        Button("Clear") { scale.clearLog() }
                    }
                    Text("The log stays on this phone unless you share it. Sharing one trace (scale on, weight on/off) is what lets a verified decoder be written.")
                        .font(.caption).foregroundStyle(Theme.muted)
                }
            }
            .navigationTitle("Scale")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
            .sheet(isPresented: $shareLog) { ShareSheet(items: [scale.rawLogText]) }
        }
    }
}
