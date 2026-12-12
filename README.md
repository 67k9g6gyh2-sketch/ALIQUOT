# ALIQUOT — Coffee Lab

*Measure the fraction. Design the cup.*

A private, offline brewing instrument for multi-fraction recombination — built around the V4.2 E/M/L protocol — with four destinations only: **Brew → Mix → Taste → Journal**. Science (charts, scenarios, A/B tests, diagnostics) stays behind one optional **Explore** button.

Every number carries its provenance: *weighed*, *weighed by Bluetooth*, *measured TDS*, *recipe target*, *theoretical*, *scenario*, or *not recorded*. Measured values are drawn in ink, theoretical ones in dashed pencil, and E, M and L in their own coffee colours, dark to pale. Without a refractometer, measured strength stays **unknown**; after each brew a clearly labelled **theoretical position** on the brewing chart (published full-immersion extraction model + your logged times and weights, with a plausible range) shows where the cup probably sits. Below it, **expected taste** gives the direction of eight attributes versus a classic drip cup, from published sensory maps — hidden until you have tasted, then compared with what you rated. With a **DiFluid R2 Extract** refractometer, log readings for each fraction and the cup (typed anywhere, or over Bluetooth in a Web Bluetooth browser); strength and extraction then become measured, with their uncertainty, and the cup is checked against its fractions by mass balance. **Triple Immersion Bloom Titration** keeps the bloom apart, collects the main immersion and late wash in one server, brings the cup to a fixed 185 g with bypass, and records each small return of bloom with a quick tasting, so you can find how much bloom you like. An optional **Compete** tab rehearses service against editable competition rules. A second recipe runs the same E/M/L idea as **pure percolation on a MAVO HyTrac** (pour clock, timed vessel switches, percolation model calibrated on published pour-over data). In a Web Bluetooth browser (Bluefy) a **TIMEMORE scale** can weigh for you: the app detects each pour, starts and stops the timers from the weight, and draws how you poured against the recipe. At the end of every brew, one card shows where the cup sits on the brewing chart — read with a DiFluid R2, or estimated until you do — and what would move it.

## Editions

| Folder | What | Status |
|---|---|---|
| repo root (`index.html`, `app.js`, `core.js`, `sw.js`) | Web edition, manual scale, installable from Safari via GitHub Pages | Tested in headless Chrome (390/320 px) |
| `ios/` | Native SwiftUI + CoreBluetooth app (`ALIQUOT.xcodeproj`) and the `AliquotCore` Swift package | Builds for Simulator and device in GitHub Actions; core 52/52 tests pass. Not yet run on an iPhone or a scale |

Both editions read and write the same journal file (`aliquot-journal`, schema 1, SHA-256 checksum over canonical JSON).

## Layout

```
core.js                 calculation core (reference) — pure functions, no UI
lab.js                  lab notebook layer (web): edit history, cup changes, dilution, temperature,
                        ledger, calibration, recommendations, fixed-output yield, bloom titration,
                        phase editing, competition rules — pure functions on top of core.js
app.js, index.html,     web edition UI, offline service worker
styles.css, sw.js
fixtures/               shared test data: golden fixture, scenario grid, canonical-JSON vectors,
                        recipes, TIMEMORE reference frames, a real web-edition export
tests/                  node unit/property tests + Playwright end-to-end run
tools/                  fixture generator, TIMEMORE reference framing, scale-trace simulator (JS)
ios/AliquotCore/        Swift port of the core + scale protocol parser
ios/AliquotCoreTests/   XCTest: same fixtures as the JS tests
ios/ALIQUOT/            SwiftUI app, persistence, Bluetooth
docs/                   INSTALL, LIMITATIONS (dated verification report), EVIDENCE (traceability)
bibliography.json       sources with access status and what each does NOT establish
```

## Run the checks

```bash
node tools/make-fixtures.js          # regenerate shared fixtures from core.js
node --test tests/*.test.js          # 111 tests; core.test.js has 65 incl. the end-of-brew result, pour detection on simulated scale traces, 2,000-case property checks and model validation
python3 -m http.server 8765 &        # then:
node tests/e2e.js http://127.0.0.1:8765/
cd ios && swift test                 # on a Mac
```

Start with [`docs/INSTALL.md`](docs/INSTALL.md). What is and is not verified: [`docs/LIMITATIONS.md`](docs/LIMITATIONS.md).

*Working name only — no trademark or store-name clearance has been done.*
