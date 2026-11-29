# Verification and limitations report — ALIQUOT 1.1.0

**Date:** 29 November 2026 · **Core:** 1.1.0 · **Schema:** 1 (unchanged; 1.0 journals open as-is)

This report separates what was actually checked from what was only written. Nothing below claims an iPhone or a scale was tested.

## Verified during this build

| What | How | Result |
|---|---|---|
| Golden fixture (dossier §07) | `tests/core.test.js` | Every value matches: 14.95 g E, 179.95 g cup, 1.819 g solids, 1.0108363434…% TDS, 12.1266666667…% served yield, 13.20% recovered, 8.05 g / 0.161 g E reserved |
| Property invariants P1–P14 | 2,000 random cases each (seeded) | Conservation, no phantom solutes, dilution, equal-concentration recombination, served ≤ collected, invalid inputs blocked, tare flags, weight-scaling invariance and yield linearity, time semantics, three-cup shortfall, temperature identity, provenance in exports, lossless export/import with tamper detection |
| Web edition end-to-end | `tests/e2e.js`, headless Chrome at 390 px and 320 px | 45 checks: full V4.2 brew with simulated clock, **reload mid-hold resumes from timestamps**, overrun prompt, scale-guided mix, E reserved, final-mass discrepancy blocks strength until reconciled, measured-TDS mode, scenario chart, A/B planner with blind codes and compensation water, JSON/CSV export, re-import dry run, tampered import rejected, no horizontal overflow, no console errors |
| CRC implementations | Catalogue check values for "123456789" | CRC-16/MODBUS = 0x4B37, CRC-16/CMS = 0xAEE7 |
| TIMEMORE protocol layout | Official repository document, read 28 Nov 2026 | Service FFF0, notify FFF1, write FFF2, A5 5A framing, Int32 big-endian weight every 100 ms |
| Swift core (`swift test`, GitHub Actions macOS 15, Xcode 16.4, Swift 6.1) | Same fixtures as the JS tests | 25/25: golden fixture, scenario grid parity with JS, properties, a real web-edition export decoded and re-encoded losslessly with matching checksum, recipe parity, 12 reference BLE frames, fragmentation/corruption, calibration, stable-weight logic |
| Native app compiles | `xcodebuild` for iOS Simulator and for device (unsigned) | Both `BUILD SUCCEEDED`; unsigned `.ipa` published as the `ios-build` artifact |

## New in 1.1 — theoretical brew position

After you mix a cup, **Where this brew sits** places it on the brewing chart, labelled *theoretical · not measured*.

- **Exact part:** with dose and cup mass measured, the cup must lie on the line TDS = extraction × dose ÷ cup mass. That line is drawn and is not an estimate.
- **Estimated part:** where on that line. Your logged times, water and fraction weights run through the full-immersion model of Liang, Chan & Ristenpart (2021) and Liang (2023): equilibrium extraction K·Emax = 0.215, an immediate "rinse" of about half of the equilibrium amount, then exponential approach with k = 0.129 min⁻¹ (94 °C, medium roast, 972 µm). Sequential stages and perfect mixing at each drain are an extension and a hypothesis.
- **Range:** 27 combinations of equilibrium yield (19.5 / 21.5 / 24 %), rinse fraction (0.40 / 0.511 / 0.70) and rate (0.07 / 0.129 / 0.5 min⁻¹), spanning the grind, agitation, roast and temperature effects reported. It is a spread of plausible physics, not a confidence interval. For a typical V4.2 brew it is wide — roughly 0.75–1.7 % TDS — which is the honest answer without a refractometer.
- **Checks:** the model reproduces Liang's equilibrium equation and the universal brewing curve exactly in tests, conserves extractable solubles across all 27 runs, never adds solids with water, and puts every run on the cup's ratio line. At brew ratio 15 its equilibrium TDS (1.41 %) sits within Liang's measured 1.36 ± 0.09 %.
- **Not validated on your brewer.** Beaker immersion data do not include a Switch/UFO bed, paper filter, cooling slurry or the ZP6. The first refractometer readings will show whether the model is biased; the card then compares measured against model.

## Written but not yet verified

- **The native app compiles, but its screens have never run.** CI proves the Swift code builds and the core is correct; it does not launch the UI. No simulator UI test and no on-device run yet.
- CI found and fixed one real cross-edition bug during this build: Apple's `JSONSerialization` mis-reads integers beyond 64 bits, which would have broken checksum agreement for very large numbers. The Swift reader now uses `JSONDecoder`.
- **No real iPhone run** of either edition. Headless Chrome is not iOS Safari: Home Screen install, wake lock, the share sheet, IndexedDB durability and the beep are untested on a phone.
- **No Bluetooth hardware test.** The driver is read-only and decodes only the published open protocol. The weight scale factor, CRC reflection and CRC byte order are **not stated** in the protocol document, so ALIQUOT accepts four CRC variants, records which matched, and shows grams only after you confirm against the display twice (≥ 10 g apart). Whether your Black Mirror 2 uses this protocol at all is unknown.
- **Stable-weight policy is provisional** (1.0 s window, ±0.2 g, 5 samples, stale after 2 s). It needs tuning from real traces.
- **Research papers were not re-read** for this build. Summaries come from the dossier; each record in `bibliography.json` says so (`rereadThisBuild: false`). No app equation depends on a published coefficient — they are mass-balance derivations.
- **Your scale is a TES008** (label photo, 29 Nov 2026): Black Mirror 2 from 2020 with two weighing platforms (Main ≤ 2,000 g, Slave ≤ 1,000 g, 0.1 g). TIMEMORE's published protocol covers TES017/TES016, so Bluetooth stays diagnostics-only until a raw trace from your scale is decoded. The BrewOS notes could not be fetched.
- **FRACT Lab 3.0 migration**: neither its source nor an export was provided. Any non-ALIQUOT JSON is archived verbatim as a legacy record (kept in every backup), not converted.

## Deliberate limits (by design)

- No TDS or extraction without measured TDS or an explicitly chosen, visibly labelled scenario. Default report: unknown.
- No writes to the scale (tare, timer, settings) in 1.0.
- Temperature estimate is adiabatic (ignores heat loss to air); it never assumes a missing temperature and never promises 60 °C.
- Yields count solids that reached the vessels or cup, not total extraction from the grounds.
- Preference summaries are exploratory counts with an exact sign test, not proof.
- The native app has no water-profile editor or in-app research library yet (the web edition has both); journal files carry water profiles across.

## Facts I need from you (one list)

1. ~~Scale model~~ — confirmed TES008.
2. The firmware version shown in the TIMEMORE app.
3. Once the native app runs: Scale → *Record raw packets* → put 100 g on and off three times → *Share log*.
4. A FRACT Lab 3.0 export file (or its source) if you want old brews converted, not just archived.
5. Whether you can get Mac access, or want the paid Apple Developer route (TestFlight).
6. If you buy a refractometer: which one. Three to five brews with E, M, L and cup readings are enough to see whether the model needs re-fitting for your brewer.
