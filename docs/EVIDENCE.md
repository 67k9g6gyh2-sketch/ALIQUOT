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
