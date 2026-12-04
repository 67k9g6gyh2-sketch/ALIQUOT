# Feature → basis → test traceability

Basis codes: **DERIVED** = follows from mass/energy conservation with the stated assumptions; **R##** = source in `bibliography.json` (scope limits apply); **DESIGN** = a product decision from the dossier.

| Feature / equation | Basis | Where | Test |
|---|---|---|---|
| available_j = m_j − samples − losses; selected ≤ available; no double use | DERIVED | `fractionInventory`, `evaluateCup` | P1, P6, overbook checks |
| M_cup = Σ selected + Σ bypass + other | DERIVED | `evaluateCup` | golden fixture |
| S_delivered = Σ selected_j · c_j; TDS = S/M; served yield = S/D; recovered = S_collected/D | DERIVED | `evaluateCup` | golden fixture, P4, P5 |
| Bypass adds mass, never solids | DERIVED, R12 | `evaluateCup`, `bypassPath` | P2, P3 |
| Scenario: c_j = D·Y/100 · q_j / Σ m_k q_k (original collected masses) | DERIVED (dossier §05) | `scenarioConcentrations` | P8, scenario grid fixture, sample no-double-subtraction test |
| Scenario/measured/unknown modes; partial measurement stays unknown | DESIGN | `evaluateCup` | mode tests |
| "Both axes derived from the same assumption" notice | DERIVED (inverse pitfall) | scenario note | scenario label test |
| Non-identifiability demo (1.5:1:0.5 vs 3:2:1 %) | DERIVED | Explore | fixture `nonIdentifiability` |
| Final-mass discrepancy must be reconciled; spill scales solids, evaporation keeps them | DERIVED | `evaluateCup` | discrepancy test |
| Apparent unrecovered mass is an indicator, not retention | DERIVED, R03 limits | `massBalance` | P7 |
| Holds start at end of pour; drawdown separate; wall-clock timestamps | DESIGN | `stageTiming` | P10, E2E reload |
| Adiabatic mix temperature; refuses missing streams | DERIVED | `mixTemperature` | P12 |
| Equal-mass A/B cups with documented water compensation; reservation shortfall | DERIVED | `planEqualMassCups`, `checkReservations` | P11, E2E A/B |
| Intensity separate from liking; measured tasting temperature | R05, R13, R14, R15 | Taste | E2E taste |
| Historical 18–22 % / 1.15–1.35 % box as context only | R02 | chart | — |
| Grinder setting is a label, not a particle size | R08, R19 | schema | — |
| Water profile records composition; ppm never converted to hardness | R17, Hendon 2014 | Explore → Water | — |
| Paired preference summary with exact sign test | DERIVED (binomial) | `preferenceSummary` | stats test |
| Canonical JSON + SHA-256 checksum identical in JS and Swift | DESIGN | `canonicalJSON`, `CanonicalJSON` | shared vectors, web-export interop test |
| TIMEMORE framing and CRC variants | BLE-Timemore (official doc) | `ScaleProtocol.swift` | CRC catalogue values, 12 reference frames, fragmentation/corruption |
| Grams only after user-confirmed scale factor | DESIGN (scale factor unstated) | `ScaleCalibration` | calibration tests |
| Cup lies on TDS = EY × dose ÷ cup mass (exact) | DERIVED | `modelCupEstimate.ratioSlope`, chart | model ratio-line test |
| Equilibrium: dissolved = K × extractable remaining; TDS = K·Emax/(R + K·Emax) | R03 (eqs. 11, 15) | `simulateStages` | reduces to eq. 11; within Liang's 1.36 ± 0.09 % at R = 15 |
| Kinetics: C(t) = C0 + (Ceq − C0)(1 − e^(−kt)); k = 0.129 min⁻¹, C0/Ceq ≈ 0.51 | R03b (Liang 2023, Table 3-1) | `simulateStages` | reduces to the universal curve |
| Sequential stages, perfect mixing at drain, bed liquid carries over | DERIVED + hypothesis | `simulateStages` | conservation across 27 runs; monotonic in k and K·Emax |
| Model range from 3 × 3 × 3 parameter grid | R03, R03b (reported ranges) | `MODEL.grid` | range brackets central estimate |
| Model never exported or shown as measured (`model` provenance) | DESIGN | `PROV.MODEL`, UI tags | E2E |
| Expected taste: direction of 8 attributes vs a classic 1.25 % / 20 % drip cup from the chart position | R11, R05, R02 (signs); DERIVED index | `SENSORY`, `expectedTaste`, `ExpectedTaste.swift` | directions follow the maps; JS↔Swift parity vectors |
| Agreement = how many of the 27 model runs give the same direction (likely / leaning / uncertain) | DESIGN (unweighted grid, not a probability) | `expectedTaste` | fixture agreement counts |
| Outside 1.0–1.5 % TDS or 16–24 % extraction → "extrapolated" flag | R02 (studied window) | `expectedTaste.flags` | flag test |
| Reserved E pushes away from sour/bitter (direction only) | R01 (drip fractions, not V4.2 stages) | `expectedTaste.design` | fixture design text |
| Brew-to-brew comparison of model positions | DERIVED (shared parameter errors cancel) | `compareWithPrevious` | fixture vectors |
| Tasted vs expected against your own mean (≥ 3 tastings) or the midpoint; clean finish = inverse of astringency | DESIGN | `compareTasting` | personal-baseline test |
| Expected taste hidden until the cup is tasted | DESIGN (expectation bias; R05/R13 blind-tasting practice) | Mix / Journal / Explore | E2E: closed before tasting, open after |
| Clarity / separation not predicted | No published TDS/extraction link | `SENSORY.notPredicted` | — |
| R2 frames: DF DF func cmd len data… checksum; single/average/calibrate; result scaling and °F→°C | DIFLUID-SDK (official, MIT) | `r2Frame`, `r2Parser`, `r2Session` | every documented example frame; split/joined/corrupted notifications; simulated device in E2E |
| Reading = mean of the readings; SD when repeated; uncertainty √(0.03² + (SD/√n)²) % TDS | R2-SPEC (accuracy ±0.03 %, precision ±0.02 %) | `refractometerSummary` | summary test |
| Flags: spread > ±0.02 %, sample outside 20–40 °C, negative or > 30 % | R2-SPEC, DCN-RS-2026 | `refractometerSummary` | flag tests |
| Extraction uncertainty = TDS uncertainty × cup mass ÷ dose | DERIVED (EY = TDS × M ÷ D) | `extractionUncertainty`, chart error bar | 0.03 × 180 ÷ 15 = 0.36 |
| Cup reading vs Σ mᵢcᵢ ÷ M from fraction readings, tolerance √2 × 0.03 % | DERIVED (mass balance; same instrument twice) | `refractometerCheck` | within/outside tests; Swift parity |
| Grams taken for a reading are logged as a sample | DERIVED (inventory) | R2 sheet → fraction transaction | E2E |
| Expected taste from readings: measured TDS and extraction, agreement over the ±0.03 % corners; cup-only scales the model's extraction by measured ÷ model TDS | DESIGN (one-parameter calibration) | `expectedTasteForSession` | JS tests; Swift parity vectors |
| Reading advice: stir, sample at once into a covered cup or syringe, cool to room temperature, zero with distilled water | VST-PRECISION, BH-REFRACTOMETER, R2-SPEC | R2 sheet | — |
| Percolation: bed as one well-mixed pool with throughflow; wetting ∝ water taken up; same K·Emax and rinse fraction as immersion | R03, R03b + hypothesis | `simulatePercolation`, `ExtractionModel.simulatePercolation` | conservation across 27 runs; JS↔Swift parity |
| Retention = (water − Σ collected) ÷ dose; plausible 1.4–2.8 g/g | DERIVED (mass balance) | `percolationInput` | fixture retention; flag test |
| Outflow spread evenly between the user's vessel-switch taps; pours at ≈ 5 g/s on the recipe clock | DESIGN (stated assumption) | `percolationInput` | refusal when a switch is missing |
| k = 0.44 min⁻¹ for percolation; range 0.129 / 0.44 / 1.3 | LEE-CHANG-2026 (medium grind 1.45 %), R03b (agitation ≈ 3 ×, k ∝ 1/r²) | `MODEL.percolation` | benchmark within 0.01 %; coarse within 0.15 %, fine within 0.2 % |
| HyTrac P1: E/M/L by time, 35 % of E held back, 15 g bypass | DESIGN (model-guided; R01 for early-fraction strength) | recipe `hytrac-p1` | recipe parity JS↔Swift; E2E HyTrac brew |
| No-bypass cone, V01 paper, suspended body | MAVO-HYTRAC (product pages) | recipe equipment, tip text | — |
| Scale trace recorder: listen-only capture of all notify channels with user marks | DESIGN (to decode TES008) | `traceConnect`, `traceSave` | E2E simulated scale, no writes |
| Scale raw counts → grams only after the display check; divisor 1/10/100/1000 that alone matches within 0.15 g; verified after two checks ≥ 10 g apart | BLE-Timemore (unit not stated) + DESIGN | `inferScaleDivisor`, `scaleCheck`; `ScaleCalibration` | divisor tests; E2E |
| Pour detection: falls and > 30 g/s rises are steps (tare, vessel move), settled 0.5 s and removed; pour = rate ≥ 1 g/s for 0.3 s until < 0.4 g/s for 0.6 s; 1 s least-squares rate | DESIGN (PROVISIONAL thresholds; physics: water into a dripper on the scale only adds weight) | `pourAnalysis`, `PourAnalysis.analyze` | HyTrac trace, 300-brew property test, still-scale test; JS↔Swift parity |
| Auto pour start (back-dated to the rise) and pour end (flow stopped 2 s and ≥ 90 % of the water in) | DESIGN | `autoDetect` (web and native) | E2E simulated scale |
| Steady reading for "Use scale": within 0.2 g for 1 s | DESIGN (same provisional rule as the native app) | `stableReading`, `StableWeightDetector` | stable/moving/stale tests; E2E |
| Pours compared with the HyTrac schedule (match within −15…+25 s) and with V4.2 stages by time | DESIGN | `pourVsPulses`, `pourByStage` | lateness and stage tests; parity |
| Percolation model takes measured pours (scaled to the water used) when the trace covers the stage | DERIVED | `scalePours` | model-with-trace test; parity |
| Pour height and flow rate affect pour-over strength (reason to show rate and steadiness) | PARK-2025 | How you poured card | — |
| End-of-brew position: cup reading first, else mass-weighted fraction readings, else model; uncertainty √(0.03² + (SD/√n)²) % TDS, carried to extraction × cup ÷ dose (along the cup line) | R2-SPEC + DERIVED (mass balance) | `brewResult`, `BrewResult.evaluate` | identity tests; JS↔Swift parity |
| Classic region reported as a landmark (1.15–1.35 % TDS, 18–22 %), not a target; no taste words before tasting | R02 (Guinard 2023: consumer segments; classic "ideal" misleading) + DESIGN (expectation bias) | result card | E2E |
| Blend levers (return held-back fraction, drop bypass, +15 g, water for 1.25 %) | DERIVED (mass balance; E concentration measured, or model scaled to the cup reading) | `brewResult` levers | lever = full re-evaluation test; parity |
| Whether the cup line can reach the classic region at this cup size | DERIVED (TDS = EY × dose ÷ cup) | `brewResult.line` | unit test |
