# Verification and limitations report — ALIQUOT 1.12.0

**Date:** 13 December 2026 · **App:** 1.12.0 · **Core:** 1.11.0, lab layer 1.12.0 (native core 1.7.0) · **Schema:** 1 (unchanged; earlier journals open as-is)

This report separates what was actually checked from what was only written. Nothing below claims an iPhone or a scale was tested.

## Verified during this build

| What | How | Result |
|---|---|---|
| Golden fixture (dossier §07) | `tests/core.test.js` | Every value matches: 14.95 g E, 179.95 g cup, 1.819 g solids, 1.0108363434…% TDS, 12.1266666667…% served yield, 13.20% recovered, 8.05 g / 0.161 g E reserved |
| Property invariants P1–P14 | 2,000 random cases each (seeded) | Conservation, no phantom solutes, dilution, equal-concentration recombination, served ≤ collected, invalid inputs blocked, tare flags, weight-scaling invariance and yield linearity, time semantics, three-cup shortfall, temperature identity, provenance in exports, lossless export/import with tamper detection |
| Web edition end-to-end | `tests/e2e.js`, headless Chrome at 390 px and 320 px | 227 checks: full V4.2 brew with simulated clock, **reload mid-hold resumes from timestamps**, overrun prompt, scale-guided mix, E reserved, final-mass discrepancy blocks strength until reconciled, measured-TDS mode, scenario chart, A/B planner with blind codes and compensation water, JSON/CSV export, re-import dry run, tampered import rejected, theoretical position and ratio line, expected taste hidden before tasting and opened after, tasted-vs-expected line, journal rows with model position, last-brew card, no horizontal overflow, no console errors, HyTrac percolation brew (schedule advances, switch turns due, rack follows the vessel, weigh three fractions, percolation estimate), Bluefy scale trace recorder against a simulated scale (recognised TIMEMORE frame, saved trace, no writes), live TIMEMORE scale against a simulated scale (two display checks, first water starts the clock, last pour ended by the scale and back-dated, water and every weight taken from the scale, the whole trace kept, How you poured chart with each scheduled pour matched, percolation estimate on measured pours, nothing written to the scale), end-of-brew result: estimate before any reading with the R2 offered without a setting, then the measured cup with its uncertainty along the cup line, verdict against the classic region, levers drawn and listed, returning E computed from the measured E, the R2 remembered, the classic chart as printed (nine named cells, 40–70 g/L ratio lines, 14–26 % and 0.80–1.60 % axes, the cup's cell named), both extractions named and drawn (cup and whole brew, the one expected taste reads), chart labels ≥ 10 px at 390 px, full-screen chart with 2× zoom, an uncaught error and a rejected promise shown as a banner (repeats counted, a cancelled Bluetooth chooser ignored), a broken sheet closing without blanking the screen, the update banner after a new service worker takes over and its absence mid-brew, Bluetooth against a simulated browser that stalls, refuses, drops and hands back the wrong device (a list that never answers keeps Try again and Cancel on screen; Cancel restores Connect; a hung connection times out after 20 s with advice; closing the list is not an error; not-allowed and a list that fails to open are explained; a pick after Cancel is let go; a dropped scale reconnects by itself, three tries, then Reconnect without the list; the R2 picked as a scale is named; a TIMEMORE scale without the published format is named with its services and recorded without a second list; Bluetooth off opens the check by itself; the log records each step) |
| Pour detection | `tests/core.test.js`, simulated scale traces (`tools/pour-sim.js`) | HyTrac trace with two vessel swaps and a tare: 3 pours, starts within 0.3 s, grams within 1 g, total within 1.5 g. 300 random brews (1–5 pours at 2–10 g/s, tares and vessel moves in the pauses, ±0.1 g noise, ±40 ms timing jitter): every pour found, start within 0.35 s, end within 0.5 s, grams within 2 % or 0.8 g. A separate 2,000-brew run with wider settings (1.5–14 g/s, ±0.2 g noise): no pour missed or invented. A still, noisy scale shows no pour. |
| CRC implementations | Catalogue check values for "123456789" | CRC-16/MODBUS = 0x4B37, CRC-16/CMS = 0xAEE7 |
| TIMEMORE protocol layout | Official repository document, read 28 Nov 2026 | Service FFF0, notify FFF1, write FFF2, A5 5A framing, Int32 big-endian weight every 100 ms |
| Swift core (`swift test`, GitHub Actions macOS 15, Xcode 16.4, Swift 6.1) | Same fixtures as the JS tests | 53/53: golden fixture, classic chart geometry and cell names, end-of-brew result parity (cup read, fractions only, cup only, unread, with history), pour-detection parity with JS (simulated TIMEMORE traces), scale trace kept through a journal round trip, model, percolation-model and HyTrac-recipe parity with JS (Lee & Chang benchmark included), expected-taste and R2-reading parity with JS, scenario grid parity with JS, properties, a real web-edition export decoded and re-encoded losslessly with matching checksum, recipe parity, 12 reference BLE frames, fragmentation/corruption, calibration, stable-weight logic |
| Native app compiles | `xcodebuild` for iOS Simulator and for device (unsigned) | Both `BUILD SUCCEEDED`; unsigned `.ipa` published as the `ios-build` artifact |

## New in 1.12.0 — one answer per brew (13 December 2026)

Asked for: a simpler app that says whether a brew is within standard, without too much information.

| What | How | Result |
|---|---|---|
| Standards check | unit + browser | One card: *Within standard*, *Outside standard* or *Not checked yet*; strength, extraction and (for a fixed-output recipe) weight, each with its range; one line of advice |
| Which standard | unit + browser | Automatic: the recipe's own target when it has one (bloom titration: 1.35–1.50 % at 185 g, extraction not judged), otherwise the SCA Golden Cup centre (1.15–1.35 % TDS, 18–22 % extraction). Switchable to SCA or your own targets |
| No guessing | unit | Judged only on a strength that was read or worked out from readings and weights, on the cup as it is now; compared as shown (0.01 %, 0.1 %, 1 g). A model estimate never gives a verdict |
| Less on screen | browser | Mix after mixing: the verdict and a Taste button; everything else under *More detail*. Journal entry: the verdict, your liking, Edit, Repeat and notes; the rest under *Full record*. Brew: two main methods, others one tap away; three numbers while brewing. Journal and last-brew rows show the verdict instead of TDS and yield |
| Bloom titration | browser | The card keeps only target, cup now, bloom left, still to add, the bloom buttons, one *Add water* button and the scale; temperatures, readings and tables are folded or under More detail. Quick tasting: sweetness, bitterness, astringency, clean finish and liking |
| Totals | — | 115 unit tests and 312 browser checks pass |

## New in 1.11.1 — the method is easy to find (12 December 2026)

Reported: the new method could not be found. Cause: the method was a drop-down below the Start button, the last-brew card and saved recipes, so on a phone with earlier brews it sat below the tab bar (623 px down on a 664 px-tall screen).

| What | How | Result |
|---|---|---|
| Method chooser | browser | Buttons for every method directly under the Brew heading, above Start; the new one is marked *new* |
| One-time news | browser | After an update, Brew shows what is new with a *Try bloom titration* button; once used or dismissed it does not come back; a new install shows nothing |
| Bean kept | browser | Switching method keeps the bean you typed |
| Version shown | browser | The bottom of Journal says which version is running |
| Fresh files after an update | — | Scripts and styles are requested with the version in their address, so a browser without the offline worker (Bluefy) cannot mix old and new files |
| Totals | — | 111 unit tests and 305 browser checks pass |

## New in 1.11.0 — Triple Immersion Bloom Titration, Compete (12 December 2026)

A new method inside the same app: bloom (45 g, 45 s), main immersion (75 g, 90 s) and late wash (45 g, 30 s), each a closed-Switch immersion. The bloom drains into its own vessel and is kept whole; main and late wash drain into one server, which is the cup. Bypass then brings the cup to a fixed 185 g, and the bloom is returned in small steps while you taste.

| What | How | Result |
|---|---|---|
| Recipe | `tests/tibt.test.js` | 45 + 75 + 45 = 165 g, three closed immersions, B reserved whole, S shared by main and late wash, target 185 g, 15 g dose, 93 °C, 51 ppm, TDS goal 1.35–1.50 % |
| Validation 1 | unit + browser | 115 g server + 20 g bloom: bloom 0/5/10/15/20 g → total bypass 70/65/60/55/50 g, final 185 g |
| Validation 2 | unit + browser | 45 g bypass in + 10 g bloom → 170 g now, 15 g still to add; water already in the cup counted once |
| Bloom additions | unit + browser | Each +1/+2.5/+5 g or custom saved on its own; the remainder updates; corrected (5 → 4 g) and deleted after brewing, with undo |
| Fixed output | unit + browser | Target changed after brewing (185 → 195 g); a weighed 184.6 g is kept as weighed, 0.4 g short, not adjusted |
| Strength and yield | unit | Served EY = mass × TDS ÷ dose; table 1.25 → 15.42 … 1.55 → 19.12 % at 185 g/15 g. The kept-out bloom counts in recovered yield, not served; returned bloom counts in both |
| No invented numbers | unit + browser | Without readings the titration has masses only; strength appears once the cup, or the server and the bloom, are read. Charts plot points only |
| Temperature | unit + browser | The planned bloom addition enters the energy balance; a missing temperature is named; an unreachable target says so and suggests letting the cup cool; a thermometer reading replaces the estimate |
| Phases | unit + browser | Add, delete, move, merge, split and reassign phases; vessels are handed on, never lost; every change in history and undoable |
| Controlled comparison | browser | With server and bloom read: three coded 40 g portions with 0/2/4 g bloom, each diluted to 1.40 %, poured on Mix |
| Fix: aliquot cups | browser | A portion of another cup is shown as a portion: no whole-brew position, yield or verdict |
| Fix: Learn | unit + browser | Each tasting is charted at the strength of the cup when tasted (water or bloom added later included), not the strength as first mixed; aliquots are charted but kept out of brew comparisons |
| Neutral chart words | browser | The classic chart's cells read "lower yield", "classic centre", "higher yield"; a cup below 18 % is not called under-developed |
| Compete | unit + browser | Editable rule presets (PCBL left blank until the rulebook; World Brewers Cup 2026 Open and Compulsory; a blind-vote heat as an example); count-down with spoken warnings, overrun, time penalty, disqualification limit, cup-size and TDS-limit checks, saved rehearsals; triangle test (8 of 12 significant, p = 0.019) |
| Old records | unit + browser | 1.10 brews open unchanged; new fields are optional; the Swift schema keeps them (round-trip test added; runs in CI on macOS) |
| Totals | — | 111 unit tests and 300 browser checks at 390 px and 320 px, no console errors |

**Not done or not validated**

- No iPhone, scale or refractometer was used. The browser tests simulate a phone-sized Chrome.
- The brewing model does not cover phases that drain into one vessel, so the TIBT cup has no model estimate: its position comes only from R2 readings.
- Timers cannot be paused: an immersion keeps extracting whether or not the app is watching. Timings are corrected afterwards in Edit brew.
- PCBL and ACBL rules are not published online. The PCBL preset is empty and marked unverified until you enter the organiser's numbers.
- The native app keeps 1.11 records losslessly but has no titration, flow diagram or Compete screens, and treats the shared server as belonging to the main immersion.
- Phase mechanisms (what the bloom, main and late wash each extract) are explained as theory, not measured.

## New in 1.10.0 — a laboratory notebook that follows how you actually brewed (8 December 2026)

Validated against a real brew: 15.0 g; E 34.2 g (22.2 g used, 12.0 g reserved), M 67.6 g, L 39.0 g; 8 g room + 13 g hot water; 149.8 g weighed at 1.80 % (two readings, SD 0.01, 27.2 °C).

| What | How | Result |
|---|---|---|
| Delivered yield of the real brew | `tests/lab.test.js` | 2.6964 g of solids, 17.976 % delivered; the model's ~1.2 % stays labelled model |
| Dilution table | `tests/lab.test.js` | 1.60 → 18.7 g / 168.5 g … 1.25 → 65.9 g / 215.7 g, every row as calculated by hand; a higher target is refused as "needs more coffee" |
| Water added to the finished cup | lab tests + browser | +36.2 g → 186.0 g at 1.450 % (derived from the reading); delivered yield unchanged at 17.976 %; a later reading is measured and shown beside the derived value |
| Editing after brewing | lab tests + browser | Dose, weighed cup, a fraction mass, a fraction reading added after tasting and then replaced: each recorded with the value it replaced, restorable, every result recalculated |
| Unplanned and accidental pours, extra fraction, skipped stage | lab tests + browser | 80 g + 12 g = 92 g; deleting the pour returns 80 g; the model sees the real water |
| Ledger | lab tests | Collected = cups + left + sampled + discarded + lost, to the gram; one unread fraction is inferred from the cup reading and labelled inferred |
| Temperature plan | lab tests | Energy balance lands on the target; impossible targets are clamped and say so; an unknown temperature is reported, never assumed |
| Calibration | lab tests | The real brew read ~52 % above the model's central value; tracked, the model itself unchanged |
| Recommendations | lab tests | Order: measurement, strength, dilution, composition, matched strength, extraction, water, bean. Grind waits while strength is out of range |
| Aliquot strength test | browser | Three coded 30 g aliquots made from one cup, tasted blind |
| Export and restore | browser | History, cup changes and lab settings survive an empty-app restore field for field; schema still 1 |
| Old records | lab tests + browser | Reading a record never writes defaults into it; core still evaluates the cup as first mixed, so 1.9 and 1.8 read a 1.10 record safely |
| Totals | — | 93 unit tests and 261 browser checks (the new screens at 390 px and 320 px), no console errors |

**Not done or not validated**

- No iPhone, scale or refractometer was used. The browser tests simulate a phone-sized Chrome.
- The native app keeps 1.10 records losslessly but has none of the 1.10 screens.
- Split and merge of fractions are not built; add a fraction and edit the masses instead.
- The 2023 sensory chart is not drawn: its fitted surfaces are not available here, and none are invented.
- Temperature planning ignores cooling over time unless you enter it; a thermometer reading replaces the estimate.
- Preference analysis is descriptive (counts, ranges, rank correlation). It names no optimum below eight tastings per variable.

## New in 1.9.0 — experiments you can trust (audit response, 5 December 2026)

- **Three yields, one name each.** *Delivered yield* (dissolved solids in your cup ÷ dose), *recovered yield* (in every fraction collected, held-back coffee and R2 samples included) and *total extraction* (left the grounds, including liquid still in the wet bed; model only, not measurable here). The result card shows all three in one table, each with how it is known: measured with the R2's ±0.03 % as uncertainty, or model with the spread of its variants. With only the cup read, recovered yield and total extraction come from the model's variants each scaled to your reading (`yieldLadder`). The order delivered ≤ recovered ≤ total is enforced and tested.
- **No mixed points on the chart.** The hollow "whole brew" ring (1.7.2–1.8.0) paired your cup's strength with the whole brew's yield, which is no cup you could pour. It is gone; recovered yield as a real cup is the "return the rest of E" lever point. The chart's extraction axis is delivered yield, and says so.
- **Drip-study maps moved out of the brewing flow.** Mix and Taste now show only your cup, the model, and your own scores; after a tasting, the Taste tab compares it with your last tasting of the same coffee at the same temperature. The drip-study predictions remain in each journal entry as a closed *Research comparison*. Agreement is named for what it counts (model variants, or corners of the R2's accuracy) and stated as not statistical confidence, not a probability and not a tested accuracy.
- **Blend Designer (Mix).** Two or three blind-coded cups from one extraction: equal final mass, equal measured strength (from R2 readings of E, M and L; refuses a target above the weakest cup's undiluted strength, since water can't concentrate), or water per cup (the bypass study). Each cup's strength and delivered yield are predicted only from readings; planned grams are rounded down so the cups together never take more of a fraction than exists (`planBlends`).
- **Journal › Learn.** Brews of one coffee compared by what was set and measured. It shows:
    - what changed since the previous brew;
    - your liking against measured strength (one chart; unread cups are left out);
    - one-change comparisons marked *single observation*, *repeated* or *within the spread*;
    - blind pairs from one extraction;
    - consistency of repeated settings;
    - one rule-based next experiment.

  Model estimates never enter it (`learningSummary`).
- **Repeat this brew.** From any journal entry, the Learn card, or *Repeat last brew* on Brew. It copies the recipe, equipment, water and blend (E return, bypass); every measurement starts empty.
- **Fixes.** The duplicate-import test ended in `|| true` and could not fail; it now checks 0 new, 1 identical, 0 conflicts and that importing adds nothing. Other weak checks (a tampered file, a mass gap) now check what the screen says. The service worker returned `index.html` for any failed request offline, including scripts; only page navigations fall back now. Native screens use the same terms (delivered and recovered yield, research comparison, model-variant agreement).
- **Records across editions.** Restoring a backup into an empty app gives back every brew field for field (browser test). Native decodes and re-encodes this release's new fields (`repeatOf`, a cup's `design`) without loss (native test).
- **Hardware verification.** `tools/verify-trace.js` checks a scale recording against the weights you marked: verified only when one divisor fits every mark within 0.15 g; for an unknown format it lists candidate fields and never calls them verified. Procedure: `docs/HARDWARE-VERIFICATION.md`.
- **Not verified on hardware:** the TES008's format, the R2 over Bluetooth, pour thresholds. No physical device was used in testing.

## New in 1.8.0 — every number says how it was obtained (blueprint review)

From a review of the *ALIQUOT Improvement Blueprint v2* against the code. The arithmetic was right; some results were presented with more certainty than the evidence had.

- **Whole brew, measured or model.** The whole brew's extraction (the cup plus what you held back) is labelled **measured** only when every held-back fraction has its own R2 reading. Otherwise it reads *Whole brew ≈ 14.0 % (model)*, says which fraction to read to measure it, and is drawn as a dashed ring. (1.7.2 showed it as a plain fact even when the held-back strength came from the model, as in the 5 December brew: 15.2 % with only a cup reading.)
- **Model agreement is not a probability.** The taste tendencies said "likely, 27 of 27"; they now say "27 of 27 variants", and the summary adds that this counts model variants, not chances.
- **Drip-study hypothesis.** "Expected taste" is renamed and opens with what it is: what published taste maps of drip coffee would predict, a hypothesis to test with blind scores, not a forecast for fractionated immersion. Still hidden until you taste (expectation bias). Its whole-brew extraction says *model* when not every fraction was read.
- **Classic chart cell.** The card names the cell as "a reference drawn for drip brews, not a verdict on how your cup tastes: your blind scores are". The chart itself keeps the printed labels.
- **The weighed cup is kept (core 1.7.0, web and native).** When the weighed cup and the logged parts agree within scale tolerance (0.5 g or 0.3 %), the weighed mass is now used for strength and yield, and the gap stays visible in the journal. Before, the sum of logged parts silently replaced it (176.9 g for a 177.3 g cup). Outside tolerance nothing changed: strength stays blocked until you say why.
- **Model-only figures say so** on the model card: *Model: whole brew, all of E/M/L* and *Model: total from the grounds, incl. liquid left in the bed (not measurable here)*.
- **Your target strength.** The dilution lever uses your target (default 1.25 %, any value 0.50–3.00 %): *To reach your 1.30 %: use 25 g less bypass (dilution only: same coffee, same extraction)*.
- **Journal** keeps its scroll position when you come back from an entry.
- **Already true, now stated:** the blueprint's mandatory synthetic fixture (15 g; E 23 g at 2.00 %, M 80 g at 1.50 %, L 40 g at 0.80 %; 65 % E; 45 g bypass → 179.95 g, 1.819 g, 1.0108363434 %, 12.1266666667 %, 13.20 %) is the app's golden test, checked in the web and native suites.
- **Not changed:** the native app's screens (it can't be installed without a Mac) still use the 1.7.1 wording; only its core changed.

## New in 1.7.3 — Bluetooth that can't get stuck, and says what it found

Reported: after one tap on **Connect scale** in Bluefy, nothing could be tapped. The cause: the card switched to "Connecting…" with no button (the R2's and the trace recorder's buttons were disabled the same way) and waited on Bluefy's device list. If that list closes without answering, or the connection hangs, the wait never ends.

- **Never stuck.** While the list is open the card says *Pick your scale in the list Bluefy shows*, with **Try again** and **Cancel**. While connecting: **Cancel** and **Pick another device**. Each Bluetooth step has a time limit (20 s to connect, 15 s for each step after), then a plain explanation and the Connect button. A device picked after Cancel is let go. The same for the R2 and the trace recorder; the header pill shows *Connecting…*.
- **Errors in plain words.** Closing the list is not an error. Not allowed → *Settings › Bluefy › Bluetooth*. Nothing found → wake the device, keep it close, close the TIMEMORE or DiFluid app. Dropped or timed out → the same, plus turn it off and on. A list that fails to open is reported with the browser's own message.
- **Recognises what you picked** (`classifyBleDevice`, name first, services second): a TIMEMORE scale in the published format; a TIMEMORE scale that speaks another format (likely for your Black Mirror 2, TES008: TIMEMORE published its format for the DOT and Basic3 Link); the DiFluid R2 picked as a scale, or the scale picked as an R2; anything else. A TIMEMORE scale without the published format is named with the services it offers, and **Record its data** records it at once, with no second device list.
- **Reconnects.** If the scale drops while connected, the app retries after 1, 3 and 8 s; readings already taken stay with the brew. After three failures: **Reconnect** (no device list) or pick another.
- **Bluetooth check** under every Connect button: whether this browser has Web Bluetooth, whether Bluetooth is on (opens by itself when it's off), a four-step checklist, and the last 40 lines of a Bluetooth log with **Copy the Bluetooth log**. If the page's security policy ever blocks part of the browser's Bluetooth bridge, that is logged too.
- **Still unverified on your devices:** whether Bluefy lists the TES008 at all while the TIMEMORE app is closed, and what it offers. The log from one attempt answers both.

## New in 1.7.2 — fixes from the December audit

- **Two extractions, named.** The card's large figure is the extraction **in the cup**. When part of a fraction was held back, a second line gives the **whole brew** (everything collected ÷ dose) and the chart draws it as a hollow ring beside the cup. Expected taste reads the cup at the whole-brew figure, because the published taste maps were made from whole drip brews; the card and the taste section now say so.
- **Bug fixed (core 1.6.2, web and native):** with a cup reading *and* fraction readings, expected taste took the strength from the cup but the whole-brew extraction from the fractions' own sum. When the two readings disagreed, the whole brew could come out *below* the cup it contains (13.0 % against 14.3 % in the test brew). It is now the cup's extraction plus the held-back solids from the fraction readings (15.8 %). The R2 sample counts as extracted, so this sits a little above "return the rest of E", which can't return the sample.
- **Chart text.** Labels are drawn at 10.5–12 units (was 8.5–10.5), the chart runs to the card's edges, and extraction is labelled every 2 % when 1 % labels would touch. On a 390 px phone the smallest label is now about 10 px. **Open the chart full screen** (or tap the chart) shows it edge to edge with **Zoom 2×**, which scrolls to your cup.
- **When something breaks.** An error anywhere (a script, a promise, the clock, a sheet) shows a banner pinned under the header: what went wrong, that your brews are saved, **Reload**, **Copy details** and **Dismiss**. A repeated error is counted, not stacked. Platform refusals (a cancelled Bluetooth chooser, no permission) are not reported. A sheet that fails to draw closes; if even the frame fails, a plain page offers Reload, Export backup and Copy details.
- **Updates.** When a new version takes over in the background, a banner offers **Reload**. It waits while a brew is in progress. The app also checks for a new version when you return to it (at most every 15 minutes), since iOS rarely checks on its own.
- **Tap targets.** Descriptor chips and banner buttons are 44 px tall.
- **Audit correction.** The audit reported grey text in light mode at 3.4:1. That was a measuring error (the see-through header and tab bar were read as black). Measured correctly, the lowest is 5.3:1 in light mode and 5.8:1 in dark, above the 4.5:1 needed.

## New in 1.7 — at the end of the brew, where the cup sits

When the cup is mixed, the first card on the Mix screen (and in the Journal) answers one question: where is this cup on the brewing chart?

- **Before you read it:** the model's estimate, drawn as a diamond, with **Read the cup with the R2**. No setting is needed; the R2 is remembered after the first reading. The card repeats the sample routine: a spoonful in a small covered cup, cooled to 20–40 °C (the R2 Extract's sample range), zeroed with distilled water, three readings averaged.
- **After you read it:**
  - the strength and extraction in large figures, each with its uncertainty (±0.03 % stated accuracy, plus the spread of your repeats);
  - a chart zoomed on your cup. The reading's uncertainty is drawn **along your cup's line**, because extraction is computed from the same reading: TDS × cup ÷ dose.
  - Against the classic 1.15–1.35 % / 18–22 % region, each axis is reported as inside, or so many points above or below, and flagged when it is within reading accuracy of an edge.
  - When you held part of E back, the card says the cup shows only what you served, and gives the whole brew's extraction with E included (named and drawn since 1.7.2).
  - Whether your cup size can reach the classic region at all. At 15 g → ~180 g the classic strengths need about 14–16 % extraction, so grind and time alone cannot put a V4.2 cup in the box; the cup size has to change too.
  - The model's prediction against your reading, and your earlier cups of the same recipe (the last ten) as a trail on the chart.
- **To move it next time:** each change is drawn as a lettered point on the chart and listed with where it would land. All of them are exact mass balance from your cup reading:
  - return the rest of the held-back fraction;
  - leave out the bypass water;
  - add 15 g more water;
  - the water that would read 1.25 %.

  Only returning E needs a concentration for E. That comes from your reading of E if you took one; otherwise from the model's estimate scaled to your cup reading, and it is labelled so. Grind, temperature and hold move the cup along its line; the card gives the direction, not a distance.
- **The chart is the classic Coffee Brewing Control Chart, drawn as printed (1.7.1):**
  - extraction 14–26 % across, strength 0.80–1.60 % up;
  - the 18–22 % column and the 1.15–1.35 % row shaded, with their overlap in the middle;
  - the nine cells with their printed names, STRONG UNDER-DEVELOPED through WEAK BITTER, and the cell your cup is in set in bold and named in the first line below the chart;
  - blue brewing-ratio lines for 40–70 g of coffee per litre of water.

  The printed ratio lines take the drink as water − 2 × coffee. That rule was read off the chart: the 55 g line meets 26 % at 1.60 %, and the 70 g line meets 1.60 % at 19.7 %. A fractionated cup with bypass doesn't follow it, so your cup gets its own dashed line, labelled with its g/L equivalent (≈ 71–75 g/L for V4.2). The axes widen only when your cup itself falls outside the printed range. Levers, earlier cups or the model that fall outside are pinned to the edge with a dashed outline.
- **Taste words:** the cell names are the 1950s chart's words, shown because you asked for the chart as printed. The app's own expected taste stays hidden until you have tasted, as before.
- **Limits:**
  - A reading of a hot, evaporating or unstirred sample moves the point along the line. Sample handling decides accuracy as much as the instrument does.
  - For fractionated cups the classic chart's sensory meaning is untested: the same TDS and extraction made from different fractions is not the same drink.

## New in 1.6 — the TIMEMORE scale weighs, sees how you pour and draws it

Open the app in **Bluefy**, tap the scale pill, **Connect scale**.

- **What it reads:** TIMEMORE's published Bluetooth format (service FFF0, weight every 100 ms). Nothing is ever sent to the scale.
- **Checking it:** the scale sends raw numbers. Type what its display shows once and pours are drawn; check a second weight at least 10 g different and the app also starts the clock, ends pours and fills in weights. A number that matches no scale factor is refused.
- **During a brew:** every reading (about ten a second, up to 20 min) is kept with the brew. The brew card shows water in, *Pouring 5.0 g/s* or *Not pouring*, and the grams left to the current target; below it a live graph against the recipe's schedule.
  - First water starts the clock, set to the moment the weight began to rise rather than when you tapped.
  - A pour ends when the flow has stopped for 2 s and at least 90 % of the stage's water is in; the hold or drain is timed from the moment the flow stopped. The water poured is filled in from the scale. **Undo** reverts either; the Scale sheet has a switch to turn this off.
- **How a pour is recognised:** the scale stands under the dripper and its vessel, so pouring can only add weight. Any fall, or a rise faster than 30 g/s, is a tare or a vessel being lifted or set down. The app waits 0.5 s for the reading to settle and leaves the jump out of the water count. A pour starts when the weight climbs at ≥ 1 g/s for 0.3 s and ends when it climbs at < 0.4 g/s for 0.6 s; pauses under 1.5 s count as one pour. Flow rate is the slope over 1 s. These are first settings, checked on simulated traces (table above), to be tuned on yours.
- **After the brew — *How you poured*** (Mix and Journal) shows:
  - the graph, with vessel bands E/M/L and the detected pours;
  - for the HyTrac, each scheduled pour with the grams reached, its flow rate and whether it was early or late; for V4.2, each stage's grams against its target;
  - average and fastest flow, how steady the flow was inside each pour, and the pauses.
- **What the numbers feed:**
  - The percolation estimate uses your measured pours instead of an assumed 5 g/s schedule.
  - *Use scale: 49.6 g* appears beside fraction weights and mix readings once the reading has held within 0.2 g for 1 s. Those weights are stored as Bluetooth readings.
- **Why the pour is worth seeing:** the falling stream is what stirs a pour-over bed. In Park et al. (Physics of Fluids, 2025), higher, unbroken streams and slower flow gave stronger brews from the same coffee. The graph shows your rate and steadiness; it does not yet score your pour against an optimum, because none has been established for your setup.
- **Limits:**
  - **Not yet run against your Black Mirror 2.** TIMEMORE published this format for newer models (TES017/TES016); whether the TES008 uses it is unknown. If it doesn't, the sheet says so, and the trace recorder below it captures the data so a decoder can be written.
  - The scale sees water going in, not coffee coming out: dripping into a vessel on the same scale doesn't change the weight.
  - A vessel set down more slowly than 30 g/s would be counted as water, and a pour faster than that would be taken as a jump.
  - If the phone locks, Bluefy may stop receiving; keep the screen on during the brew (the app already asks iOS to keep it awake).
- **Native app:** the same recording and detection (Swift port, matched to the web results in tests), live row and charts. It compiles in CI but has not been run on a phone.

## New in 1.5 — MAVO HyTrac as pure percolation, same E/M/L idea

Choose **HyTrac P1 percolation fractionation** under *Recipe & equipment*. No valve, no hold: water goes in on a clock and you slide the next vessel under the dripper at set times.

- **The recipe (a trial setting, not a tested optimum):** 15 g, 210 g at 94 °C, V01 cone paper. 0:00 bloom to 45 g · 0:35 pour to 130 g · 0:55 switch to **M** · 1:05 tare, pour 80 g (210 g total) · 1:45 switch to **L** · flow stops near 2:35 (grind so it does). Then the V4.2 cup: hold back 35 % of E, return M and L whole, add 15 g room-temperature water. Cup ≈ 176 g.
- **The brew screen:** *Start: first water* starts the clock; the pour list ticks off; the switch button becomes **Switch to Middle (M) now** with a beep at its time; *Last pour done* → *Flow stopped* → weigh E, M and L. The rack shows which vessel is under the dripper. Switch whenever you actually do — the model uses your taps, not the plan.
- **How it is modelled (hypothesis):** the same equilibrium and wetting release as the immersion model, with the bed treated as one well-mixed pool that water runs through. How much water the bed kept comes from your own numbers ((water − collected) ÷ dose; flagged outside 1.4–2.8 g/g), and the outflow is spread evenly between your switch taps.
- **Calibration and check:** the dissolution rate (0.44 min⁻¹, ≈ 3.4 × the still-immersion rate, consistent with Liang's ≈ 3 × for agitation) was fitted to one published pour-over data set — Lee & Chang 2026, 20 g / 300 g in a conical brewer, medium grind 1.45 ± 0.10 % TDS. Scaling the rate with 1/size², the model then predicts 1.07 % for their coarse grind (measured 1.17 ± 0.08 %) and 1.78 % for fine (measured 1.64 ± 0.08 %): right direction, 0.1–0.15 % off at the ends. One calibration point is not validation.
- **What the model says for this recipe:** E ≈ 3.0 %, M ≈ 0.7 %, L ≈ 1.0 % TDS; cup ≈ 1.17 % TDS at ≈ 13.7 % served extraction (27-run range 0.67–1.63 %). V4.2 in the same model sits at ≈ 1.03–1.06 % and ≈ 12.4–12.9 %. Both are on nearly the same dose ÷ cup-mass line, so the difference is where along it, not the ratio.
- **A prediction you can test:** the model puts **L above M**, because M is mostly fresh water passing a bed that has not caught up, while L drains liquid that has had time to approach equilibrium. Batali's drip fractions fall steadily from first to last. One R2 reading of M and L decides it; if L < M, the well-mixed assumption is wrong for this bed and the model will be revised.
- **Not covered:** HyTrac's snug paper and grooved ribs enter only through the flow you measure. Lee & Chang's brewer, dose and schedule differ from yours; the ZP6 setting for a 2:35 drawdown is yours to find.

## New in 1.5 — Bluefy

- **Scale trace recorder** (Scale sheet, Web Bluetooth browsers only): connects to any Bluetooth device you pick, listens on every notifying channel, reads the device name strings, and records raw packets with marks you add (*empty*, *100 g weight on*, …). It recognises TIMEMORE A5 5A frames and shows the raw value, never a guessed gram figure. *Save trace* downloads a JSON file — send it and a driver for your TES008 can be written. It never writes to the scale.
- **Bluefy keeps its own storage.** Brews logged in Bluefy are not in the Home Screen app's journal; move them with Export and Import.

## New in 1.1 — theoretical brew position

After you mix a cup, **Where this brew sits** places it on the brewing chart, labelled *theoretical · not measured*.

- **Exact part:** with dose and cup mass measured, the cup must lie on the line TDS = extraction × dose ÷ cup mass. That line is drawn and is not an estimate.
- **Estimated part:** where on that line. Your logged times, water and fraction weights run through the full-immersion model of Liang, Chan & Ristenpart (2021) and Liang (2023): equilibrium extraction K·Emax = 0.215, an immediate "rinse" of about half of the equilibrium amount, then exponential approach with k = 0.129 min⁻¹ (94 °C, medium roast, 972 µm). Sequential stages and perfect mixing at each drain are an extension and a hypothesis.
- **Range:** 27 combinations of equilibrium yield (19.5 / 21.5 / 24 %), rinse fraction (0.40 / 0.511 / 0.70) and rate (0.07 / 0.129 / 0.5 min⁻¹), spanning the grind, agitation, roast and temperature effects reported. It is a spread of plausible physics, not a confidence interval. For a typical V4.2 brew it is wide — roughly 0.75–1.7 % TDS — which is the honest answer without a refractometer.
- **Checks:** the model reproduces Liang's equilibrium equation and the universal brewing curve exactly in tests, conserves extractable solubles across all 27 runs, never adds solids with water, and puts every run on the cup's ratio line. At brew ratio 15 its equilibrium TDS (1.41 %) sits within Liang's measured 1.36 ± 0.09 %.
- **Not validated on your brewer.** Beaker immersion data do not include a Switch/UFO bed, paper filter, cooling slurry or the ZP6. The first refractometer readings will show whether the model is biased; the card then compares measured against model.

## New in 1.4 — DiFluid R2 refractometer readings

Choose **Refractometer → DiFluid R2 Extract** under *Recipe & equipment*. Mix then offers a reading for each fraction before mixing, and for the cup afterwards.

- **Typed readings work everywhere.** Type what the R2 shows (one or several values, e.g. `1.42 1.43`), optionally the sample temperature and, for a fraction, the grams you took. Those grams are logged as a sample so the mix targets stay right.
- **Bluetooth works only in a browser with Web Bluetooth.** Safari on iPhone has none, so the Home Screen app can't talk to the R2. In a Web Bluetooth browser (Bluefy on iPhone, Chrome on Android or a computer) the sheet connects, reads model, firmware and serial, zeroes with distilled water, and takes single readings or an average of 3. That browser keeps its **own journal**; move brews with Export and Import.
- **Protocol source:** DiFluid's own published protocol (SDK demo, MIT licence; R2 firmware 2.1.2 or later). Every documented example frame is a unit test, and the end-to-end test drives a simulated R2 that answers with frames built to that document. **No real R2 has been connected yet.** If yours doesn't connect, the sheet's *Bluetooth log* shows what was found; send it and I can adapt the channel choice.
- **What is stored:** the mean as the TDS, plus each reading, device, Bluetooth or typed, sample and prism temperature, refractive index, grams taken and when the R2 was last zeroed. Missing details are left out rather than written as empty. CSV gains nine refractometer columns. The native app reads and writes the same fields losslessly.
- **What the numbers do:**
  - Strength and extraction become measured, with an uncertainty from the R2's stated ±0.03 % accuracy (± about 0.4 % extraction for a 180 g cup from 15 g), drawn as a bar along your cup's ratio line.
  - With fractions and cup both read, the cup is checked against what its fractions predict by mass balance; a gap beyond √2 × 0.03 % is flagged with the usual causes (evaporation while cooling, unstirred sampling).
  - Expected taste switches from the model to your readings; with only the cup read, the model's extraction split is scaled to your measured strength.
  - Flags: readings that spread more than ±0.02 % (the R2's precision), a sample outside 20–40 °C, or a negative reading (zero the R2 again).
- **Native app:** typed readings (several at once) with the same storage and checks; no Bluetooth to the R2 yet.

## New in 1.3 — interface redesign

The look changed; the data, maths and file formats did not.

- **Ink, pencil and coffee.** Cool paper (or night slate in dark mode) replaces near-black and neon green. What you measured is shown in ink, the model's estimates in dashed pencil, and E, M and L in their own coffee colours from dark to pale, the only warm colours in the app.
- **The rack.** Three beakers show what each fraction holds while brewing and what is left while mixing; the cup fills in coloured layers as you pour.
- **Brew screen.** The target grams lead while you pour, the hold fills a bar in the fraction's colour, and the valve button pulses only when the hold is done (no pulse if the phone asks for reduced motion). The background-timing note appears once, not on every stage.
- **Type.** Bitter for figures and headings, Fira Sans for text, both bundled (SIL Open Font License, files in `fonts/`) so they work offline. No monospace, no all-caps labels.
- **Quieter screens.** Taste scales are joined rulers; journal file tools sit under *Backup and files*; plain-language status words (*weighed*, *recipe target*, *theoretical*).
- **Checked:** text and control-border contrast meet WCAG AA in both themes (body text ≥ 4.6:1, borders ≥ 3.2:1); no horizontal overflow at 320 px; new icon in the same palette.
- **Native app:** same palette, beaker rack and wording; figures use Apple's New York serif instead of bundling fonts. It compiles in CI but its screens have still not been run on a phone.

## New in 1.2 — expected taste

Under the chart, **Expected taste** turns the theoretical position into directions for eight attributes — sweetness, acidity, citrus/berry fruit, tea/floral, body, bitterness, astringency, roast/ash — each compared with a classic 1.25 % TDS / 20 % extraction drip cup.

- **Source of the directions:** trained-panel sensory maps of drip coffee. Batali, Ristenpart & Guinard (2020, *Sci Rep*) found TDS had by far the largest effect and extraction a smaller one; sour, citrus and berry rise with TDS and fall with extraction; bitter, astringent and body rise with TDS; tea-like rises with extraction. Frost et al. (2020) found coffee sweeter at lower TDS. Guinard et al. (2023) mapped the same regions on a sensory brewing chart.
- **What is shown:** words (*noticeably more / more / about typical / less / noticeably less*), never scores. Each line says how many of the 27 model variants give the same direction (*likely*, *leaning* or *uncertain*). That is a count of plausible physics, not a probability.
- **Honest flags:** a typical V4.2 cup models at about 14 % whole-brew extraction, below the studied 16–24 % window, so the extraction part is flagged as extrapolated. Clarity/separation is not predicted — no study links it to TDS or extraction.
- **Your blend design:** holding back early E is described in direction only. In time-separated drip fractions the early liquid was the most sour and bitter (Batali et al. 2020, *JSFA*), but drip fractions are not V4.2 stages.
- **Expectation bias:** the section stays collapsed until you have tasted that cup ("tap to reveal"). After you taste, it opens and compares each rating with your own average over earlier brews (or the scale midpoint until you have three), giving *as expected*, *opposite* or *in between*.
- **Brew to brew:** each brew is compared with your previous one on the same recipe. Model errors shared by both brews largely cancel, so this difference is more trustworthy than either absolute position.
- **Not a liking prediction.** Guinard et al. found consumers split into preference clusters; your blind tastings decide what you like.

## Written but not yet verified

- **The native app compiles, but its screens have never run.** CI proves the Swift code builds and the core is correct; it does not launch the UI. No simulator UI test and no on-device run yet.
- CI found and fixed one real cross-edition bug during this build: Apple's `JSONSerialization` mis-reads integers beyond 64 bits, which would have broken checksum agreement for very large numbers. The Swift reader now uses `JSONDecoder`.
- **No real iPhone run** of either edition. Headless Chrome is not iOS Safari: Home Screen install, wake lock, the share sheet, IndexedDB durability and the beep are untested on a phone.
- **No Bluetooth hardware test.** The driver is read-only and decodes only the published open protocol. The weight scale factor, CRC reflection and CRC byte order are **not stated** in the protocol document, so ALIQUOT accepts four CRC variants, records which matched, and shows grams only after you confirm against the display twice (≥ 10 g apart). Whether your Black Mirror 2 uses this protocol at all is unknown.
- **Stable-weight policy is provisional** (1.0 s window, ±0.2 g, 5 samples, stale after 2 s). It needs tuning from real traces.
- **Most research papers were not re-read.** Liang 2021, Liang 2023 and Batali, Ristenpart & Guinard 2020 (*Sci Rep*) were read for 1.1–1.2; other summaries come from the dossier, and each record in `bibliography.json` says which (`rereadThisBuild`). The cup math is mass balance; the model and expected taste use published coefficients and directions, labelled theoretical.
- **Expected taste is untested against your palate.** The maps come from drip coffee at ~65 °C tasted by trained panels; V4.2 is fractionated and you taste at ~60 °C and ~45 °C.
- **Your scale is a TES008** (label photo, 29 Nov 2026): Black Mirror 2 from 2020 with two weighing platforms (Main ≤ 2,000 g, Slave ≤ 1,000 g, 0.1 g). TIMEMORE's published protocol covers TES017/TES016, so Bluetooth stays diagnostics-only until a raw trace from your scale is decoded. The BrewOS notes could not be fetched.
- **FRACT Lab 3.0 migration**: neither its source nor an export was provided. Any non-ALIQUOT JSON is archived verbatim as a legacy record (kept in every backup), not converted.

## Deliberate limits (by design)

- Measured strength stays *unknown* without a refractometer reading. The theoretical position and expected taste are always labelled *theoretical · not measured* and are never exported as measurements.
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
