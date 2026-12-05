# Verifying the TIMEMORE Black Mirror 2 (TES008) and the DiFluid R2

Nothing in ALIQUOT treats a device as working until it has been checked against the device's own display. This is the procedure, what counts as a pass, and what to send back when something doesn't pass. Manual entry (typing weights and R2 readings) works throughout and needs none of this.

**Status at 1.9.0:** neither device has been tested on real hardware. Everything below has been exercised only against simulated devices in the automated tests.

## What can be known without your devices

| Question | Known from | Status |
| --- | --- | --- |
| TIMEMORE's published Bluetooth format | TIMEMORE's open-scale-protocol repository | Published for the DOT (TES017) and Basic3 Link (TES016). **Not** stated for the Black Mirror 2 (TES008) |
| Whether the app decodes that format | Simulated frames in the tests, including CRC variants | Yes, for the published format |
| Whether the TES008 uses it | Only a recording from your scale | **Unknown** |
| DiFluid R2 commands and frames | DiFluid's protocol document | Implemented and tested against a simulated R2 |
| Whether your R2 answers them | Only your R2 | **Unknown** |

## Before any test

1. Swipe away the TIMEMORE and DiFluid apps. A Bluetooth device usually talks to one app at a time and may not be listed while another app holds it.
2. Open ALIQUOT in **Bluefy** (Safari has no Web Bluetooth). iPhone Settings › Bluefy › Bluetooth: on.
3. Under every Connect button, **Bluetooth check › Copy the Bluetooth log** copies a step-by-step log. Paste it into any report.

## Scale (TES008)

| # | Do | Pass | If not |
| --- | --- | --- | --- |
| S1 | Tap the scale pill, then **Connect scale** | The scale appears in Bluefy's list and connects | Send the log. If it never appears, try with the scale freshly switched on, then with the TIMEMORE app uninstalled for the test |
| S2 | If the app says the scale doesn't use the published format: tap **Record its data**. Mark **empty**, then put on a weight and type what the **scale's display** shows, **Mark this weight**; repeat with a second weight at least 10 g away (e.g. 100 g and 300 g of water). **Save the trace** | A file named `aliquot-scale-trace-….json` | Send the file |
| S3 | Run `node tools/verify-trace.js <file>` (or send the file) | `VERIFIED: divisor …` | Not verified + candidate fields: a lead for writing a reader for your scale, to be confirmed with a second recording |
| S4 | If the scale connects in the published format: do the two display checks in the scale sheet | Both checks accepted, live grams in the header match the display within 0.1 g | Send the log and a trace |
| S5 | Brew once with the scale connected | The pour graph's totals match the display at each stage within 1 g | Export the journal and send it |
| S6 | Mid-brew, switch the scale off for 10 s and on again | "Reconnecting (try n of 3)", then readings resume; nothing already logged is lost | Send the log |

`tools/verify-trace.js` reads the recorder's file and never contacts a device. It verifies only when **one** divisor turns every weight reading into the grams you marked, within 0.15 g, across marks at least 10 g apart. For an unknown format it lists byte fields that follow your marks within 0.2 g; those are leads, never "verified".

## R2

| # | Do | Pass | If not |
| --- | --- | --- | --- |
| R1 | Open an R2 reading on Mix, **Connect the R2 by Bluetooth** | Model, firmware and serial shown | Send the log; try **show every nearby device** |
| R2 | Zero with distilled water, then **Read once** on distilled water | 0.00 % (±0.03) | Send the log |
| R3 | One sample: three readings typed from the R2's screen, three by Bluetooth | The two means agree within 0.03 % | Send the log and both sets of numbers |
| R4 | Read E, M, L and the cup | The cup-vs-fractions check agrees within about 0.04 % (√2 × 0.03 %) | Check stirring, sample temperature (20–40 °C) and samples logged as grams taken |

## Native app (SwiftUI with CoreBluetooth)

A native app would not answer the open question: the TES008's format is unknown in any app until a recording is decoded. What native adds once the format is known is background operation and a steadier connection.

Installing it without a Mac is possible:

- GitHub's macOS build machines can compile, sign and upload the app to TestFlight.
- You then install it with Apple's TestFlight app.

That route needs:

- an Apple Developer Program membership;
- a signing certificate and an App Store Connect API key stored as repository secrets;
- a new TestFlight build every 90 days, because builds expire.

Until then, the web app in Bluefy is the Bluetooth route, and manual entry is always available.
