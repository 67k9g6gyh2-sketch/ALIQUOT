// Triple Immersion Bloom Titration (1.11): fixed-output mass balance, bloom titration, strength and yield,
// phase editing, competition helpers. Every expected number below is worked out by hand in the comments.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../core.js');
const L = require('../lab.js');

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (±${tol})`);
const W = (g) => ({ valueGrams: g, provenance: 'observed_manual', recordedAt: 1 });
const R = L.RECIPES_EXTRA.find((r) => r.id === 'tibt');

/** A session as the app builds it from the recipe: B kept apart; main + late wash in one server S that is the cup. */
function tibt({ bloom = 20, main = 70, server = 115, bypass = [15, 30] } = {}) {
  const stages = R.stages.map((s) => ({ id: s.id, label: s.label, kind: s.kind, waterTarget: s.waterGrams, holdSec: s.holdSec, stir: 'none', water: null,
    events: { pourStartAt: 1, pourEndAt: 2, valveOpenAt: 3, flowStopAt: 4 }, vesselSwitches: [], fractionIds: s.fractions.map((f) => f.id) }));
  stages[1].vesselReading = { grams: main, phaseGrams: main }; stages[2].vesselReading = { grams: server, phaseGrams: server - main };
  const fractions = [
    { id: 'B', label: 'B', stageId: 'BL', collected: W(bloom), transactions: [], concentration: { value: null, provenance: 'missing' } },
    { id: 'S', label: 'S', stageId: 'MN', stageIds: ['MN', 'LW'], shared: true, directToCup: 'cup1', collected: W(server), transactions: [], concentration: { value: null, provenance: 'missing' } }
  ];
  const cup = { id: 'cup1', label: 'Cup', code: null, plan: { S: { mode: 'percent', value: 100 } }, order: ['S'], bypassPlan: R.bypass.map((b) => ({ ...b })),
    steps: [], allocations: [{ fractionId: 'S', grams: server, at: 1, direct: true }],
    bypass: bypass.map((g, i) => ({ id: i ? 'hot' : 'room', label: i ? 'Hot' : 'Room', grams: g, tempC: null })), other: [], measuredFinalMass: null, reconciliation: null,
    measuredCupTds: null, blendedAt: 10, mods: [], output: { ...R.output } };
  return { id: 'x', schemaVersion: C.SCHEMA_VERSION, createdAt: Date.parse('2026-12-12T08:00:00Z'), status: 'tasting', recipe: { id: 'tibt', name: R.name },
    bean: { name: 'Test', roastDate: '2026-11-28' }, dose: { valueGrams: 15, provenance: 'observed_manual' }, equipment: { kettleTempC: { value: 93 } },
    stages, stageIndex: 3, fractions, cups: [cup], tastings: [], preferences: [], revisions: [] };
}
const bloomMod = (g, id = 'm' + Math.random()) => ({ id, at: 20, kind: 'bloom', water: [], fractions: [{ fractionId: 'B', grams: g }], removeGrams: null });

test('recipe: 45 + 75 + 45 g, all closed-Switch immersions, bloom kept apart, main and late wash share the server, target 185 g', () => {
  assert.deepEqual(R.stages.map((s) => [s.waterGrams, s.holdSec, s.kind]), [[45, 45, 'closed'], [75, 90, 'closed'], [45, 30, 'closed']]);
  assert.deepEqual(R.stages.map((s) => s.fractions.map((f) => f.id)), [['B'], ['S'], ['S']]);
  assert.equal(R.blend.B, undefined, 'the bloom is not in the blend: it is reserved whole');
  assert.equal(R.output.targetGrams, 185);
  assert.equal(R.doseGrams, 15); assert.equal(R.kettleTempC, 93); assert.deepEqual(R.targets.tdsPercent, [1.35, 1.50]);
  assert.equal(sumW(R), 165, 'extraction water 165 g');
});
function sumW(r) { return r.stages.reduce((a, s) => a + s.waterGrams, 0); }

test('validation 1: 115 g server + 20 g bloom; bloom 0/5/10/15/20 g → bypass 70/65/60/55/50 g, final 185 g', () => {
  const rows = L.bypassTable({ serverGrams: 115, bloomAvailableGrams: 20, targetGrams: 185, bloomSteps: [0, 5, 10, 15, 20] });
  assert.deepEqual(rows.map((r) => r.totalBypassGrams), [70, 65, 60, 55, 50]);
  assert.ok(rows.every((r) => r.finalGrams === 185 && r.feasible));
  assert.equal(L.bypassTable({ serverGrams: 115, bloomAvailableGrams: 20, targetGrams: 185, bloomSteps: [25] })[0].feasible, false, 'more bloom than was collected');
});

test('validation 2: 45 g bypass already in + 10 g bloom → 170 g now, 15 g still to add (nothing counted twice)', () => {
  const s = tibt();
  s.cups[0].mods = [bloomMod(5, 'a'), bloomMod(5, 'b')];
  const o = L.outputStatus(s, 'cup1');
  assert.equal(o.serverGrams, 115); assert.equal(o.bypassAddedGrams, 45); assert.equal(o.bloomReturnedGrams, 10);
  assert.equal(o.currentGrams, 170); assert.equal(o.additionalBypassGrams, 15);
  assert.equal(o.totalBypassRequiredGrams, 60, 'total bypass 60 g of which 45 g are already in');
  assert.equal(o.bloomLeftGrams, 10);
  assert.deepEqual(L.yieldPlan({ targetGrams: 185, currentGrams: 160, plannedBloomGrams: 10 }), { ok: true, remainingGrams: 15, over: false });
});

test('each bloom addition updates the amount still to add; deleting or correcting one is reflected at once', () => {
  const s = tibt(); const cup = s.cups[0];
  assert.equal(L.outputStatus(s, 'cup1').additionalBypassGrams, 25);
  L.applyEdit(s, ['cups', { id: 'cup1' }, 'mods', { id: 'a' }], bloomMod(2.5, 'a'), { op: 'insert' });
  assert.equal(L.outputStatus(s, 'cup1').additionalBypassGrams, 22.5);
  L.applyEdit(s, ['cups', { id: 'cup1' }, 'mods', { id: 'b' }], bloomMod(5, 'b'), { op: 'insert' });
  assert.equal(L.outputStatus(s, 'cup1').additionalBypassGrams, 17.5);
  L.applyEdit(s, ['cups', { id: 'cup1' }, 'mods', { id: 'b' }, 'fractions', 0, 'grams'], 4);
  assert.equal(L.outputStatus(s, 'cup1').additionalBypassGrams, 18.5, 'corrected 5 → 4 g');
  assert.equal(L.describeMod(cup.mods[1]), 'Bloom +4 g', 'the label follows the corrected grams');
  L.applyEdit(s, ['cups', { id: 'cup1' }, 'mods', { id: 'a' }], null, { op: 'delete' });
  assert.equal(L.outputStatus(s, 'cup1').additionalBypassGrams, 21);
  L.restoreRevision(s, s.revisions[s.revisions.length - 1].id);
  assert.equal(L.outputStatus(s, 'cup1').additionalBypassGrams, 18.5, 'undo brings the deleted addition back');
  assert.equal(C.inventory(s).B.remaining, 20 - 6.5, 'bloom inventory follows');
});

test('a tasting sample taken out raises the water still needed by the same amount; a weighed mass wins', () => {
  const s = tibt(); const cup = s.cups[0];
  cup.mods = [bloomMod(10, 'a'), { id: 'smp', at: 30, kind: 'sample', water: [], fractions: [], removeGrams: 8 }];
  let o = L.outputStatus(s, 'cup1');
  assert.equal(o.currentGrams, 162); assert.equal(o.additionalBypassGrams, 23);
  cup.mods[1].measuredMassGrams = 161.2;
  o = L.outputStatus(s, 'cup1');
  assert.equal(o.currentGrams, 161.2); assert.equal(o.currentBasis, 'weighed'); close(o.additionalBypassGrams, 23.8, 1e-9, 'from the weighed mass');
});

test('the target can change after brewing; the final cup may differ from it', () => {
  const s = tibt(); const cup = s.cups[0];
  cup.mods = [bloomMod(10, 'a'), { id: 'w', at: 40, kind: 'final-water', water: [{ grams: 15, tempC: 90 }], fractions: [], measuredMassGrams: 184.6 }];
  assert.equal(L.outputStatus(s, 'cup1').currentGrams, 184.6);
  close(L.outputStatus(s, 'cup1').additionalBypassGrams, 0.4, 1e-9, '0.4 g short of 185 and kept as weighed');
  L.applyEdit(s, ['cups', { id: 'cup1' }, 'output', 'targetGrams'], 195);
  close(L.outputStatus(s, 'cup1').additionalBypassGrams, 10.4, 1e-9, 'retargeted to 195 g');
});

test('initial bypass leaves room for the bloom: 15 + 30 g kept when 55 g are available, scaled when less', () => {
  const a = L.initialBypassSuggestion({ plan: R.bypass, serverGrams: 115, targetGrams: 185, bloomRoomGrams: 15 });
  assert.equal(a.allowanceGrams, 55); assert.equal(a.scaled, false); assert.deepEqual(a.rows.map((r) => r.grams), [15, 30]);
  const b = L.initialBypassSuggestion({ plan: R.bypass, serverGrams: 130, targetGrams: 185, bloomRoomGrams: 15 });
  assert.equal(b.allowanceGrams, 40); assert.equal(b.scaled, true); close(b.rows[0].grams + b.rows[1].grams, 40, 1e-9, 'scaled to 40 g');
  close(b.rows[1].grams / b.rows[0].grams, 2, 1e-9, 'the room : hot split is kept');
});

test('EY table for 185 g at 15 g: 1.25 → 15.42 … 1.55 → 19.12 %', () => {
  const t = L.yieldTargets(15, 185);
  assert.deepEqual(t.map((r) => +r.deliveredYieldPercent.toFixed(2)), [15.42, 16.03, 16.65, 17.27, 17.88, 18.50, 19.12]);
  close(t[2].solidsGrams, 2.4975, 1e-9, 'solids = 185 × 1.35 / 100');
});

test('served yield excludes the bloom kept out; recovered yield includes it when it was read', () => {
  const s = tibt();
  s.fractions[0].concentration = { value: 0.030, provenance: 'measured_tds' }; // bloom 3.00 %
  s.fractions[1].concentration = { value: 0.0230, provenance: 'measured_tds' }; // server 2.30 %
  // as mixed: 115 g × 2.30 % = 2.645 g solids in 160 g → 1.653 %, served 2.645 / 15 = 17.63 %
  let st = L.cupStates(s, 'cup1').states[0];
  assert.equal(st.basis, 'derived'); close(st.tdsPercent, 100 * 2.645 / 160, 1e-9, 'as mixed'); close(st.deliveredYieldPercent, 100 * 2.645 / 15, 1e-9, 'served');
  const ev = C.evaluateSessionCup(s, 'cup1');
  close(ev.strength.recoveredYieldPercent, 100 * (2.645 + 0.6) / 15, 1e-9, 'recovered counts the 20 g of bloom at 3.00 % once');
  // +10 g bloom: 2.645 + 0.3 = 2.945 g in 170 g; final water 15 g → 185 g at 1.592 %
  s.cups[0].mods = [bloomMod(10, 'a'), { id: 'w', at: 40, kind: 'final-water', water: [{ grams: 15, tempC: null }], fractions: [] }];
  const states = L.cupStates(s, 'cup1').states;
  close(states[1].tdsPercent, 100 * 2.945 / 170, 1e-9, 'after the bloom');
  st = states[2]; close(st.massGrams, 185, 1e-9, 'final mass'); close(st.tdsPercent, 100 * 2.945 / 185, 1e-9, 'final strength (derived)');
  close(st.beverageYieldPercent, 100 * 2.945 / 15, 1e-9, 'served yield now includes the returned bloom');
});

test('no number is invented: without readings the titration has masses only', () => {
  const s = tibt(); s.cups[0].mods = [bloomMod(5, 'a')];
  const ser = L.titrationSeries(s, 'cup1');
  assert.deepEqual(ser.map((p) => p.bloomReturnedGrams), [0, 5]);
  assert.ok(ser.every((p) => p.tdsPercent === null && p.basis === null));
  assert.equal(L.bloomComparisonPlan({ baseGrams: 40, baseTdsPercent: null, bloomTdsPercent: 3, targetTdsPercent: 1.4 }).reason, 'needs-readings');
});

test('controlled comparison: equal portions, different bloom, each diluted to the same strength', () => {
  const p = L.bloomComparisonPlan({ baseGrams: 40, baseTdsPercent: 1.65, bloomTdsPercent: 3.0, bloomGrams: [0, 2, 4], targetTdsPercent: 1.40 });
  assert.ok(p.ok);
  // 0 g: 0.66 g solids → 47.14 g; 2 g: 0.72 g → 51.43 g; 4 g: 0.78 g → 55.71 g
  close(p.rows[0].finalGrams, 0.66 / 0.014, 1e-9, '0 g'); close(p.rows[2].waterGrams, 0.78 / 0.014 - 44, 1e-9, '4 g bloom water');
  assert.ok(p.rows.every((r) => Math.abs(100 * r.solidsGrams / r.finalGrams - 1.4) < 1e-9));
});

test('temperature: the planned bloom return enters the energy balance; missing temperatures are said, not guessed', () => {
  const allCool = (160 * 70 + 5 * 30 + 20 * 28) / 185; // 64.38 °C
  const t = L.thermalPlan({ concentrateGrams: 160, concentrateTempC: 70, waterGrams: 20, hotTempC: 90, coolTempC: 28, targetTempC: allCool, extras: [{ grams: 5, tempC: 30 }] });
  close(t.hotGrams, 0, 1e-9, 'all room water'); close(t.predictedTempC, allCool, 1e-9, 'mixing estimate with the bloom in it');
  assert.equal(L.thermalPlan({ concentrateGrams: 160, concentrateTempC: 70, waterGrams: 20, hotTempC: 90, coolTempC: 28, targetTempC: 60, extras: [{ grams: 5, tempC: null }] }).reason, 'missing');
  const hot = L.thermalPlan({ concentrateGrams: 160, concentrateTempC: 40, waterGrams: 10, hotTempC: 90, coolTempC: 28, targetTempC: 60 });
  assert.equal(hot.clamped, 'all-hot', 'unreachable target is reported');
});

test('phases: add, split, merge, move, reassign and delete, with fractions kept and revisions recorded', () => {
  const s = tibt(); const n0 = s.revisions.length;
  const id = L.addStage(s, { afterId: 'LW', label: 'Second late wash', waterGrams: 30, holdSec: 20, drainsInto: 'S' });
  assert.equal(s.stages.length, 4); assert.deepEqual(s.fractions.find((f) => f.id === 'S').stageIds, ['MN', 'LW', id]);
  L.splitStage(s, 'MN', 50); assert.equal(s.stages.length, 5); assert.equal(s.stages[1].waterTarget, 50); assert.equal(s.stages[2].waterTarget, 25);
  L.mergeStages(s, 'MN'); assert.equal(s.stages.length, 4); assert.equal(s.stages[1].waterTarget, 75);
  L.moveStage(s, id, -1); assert.equal(s.stages[2].id, id);
  L.setStageDrain(s, id, []); assert.deepEqual(s.stages[2].fractionIds, []);
  L.deleteStage(s, 'BL'); assert.equal(s.stages[0].id, 'MN'); assert.ok(s.stages[0].fractionIds.includes('B'), 'the bloom vessel is handed on, not lost');
  assert.equal(C.inventory(s).B.collected, 20);
  assert.ok(s.revisions.length > n0);
  // every structural change can be undone from history
  for (const r of [...s.revisions].reverse()) if (!r.restores) L.restoreRevision(s, r.id);
  assert.deepEqual(s.stages.map((x) => x.id), ['BL', 'MN', 'LW']);
});

test('triangle test: 8 of 12 correct is significant, 7 of 12 is not', () => {
  const a = L.triangleResult(8, 12); assert.ok(a.significant); close(a.pValue, 0.0188, 5e-4, 'p'); assert.equal(a.critical, 8);
  const b = L.triangleResult(7, 12); assert.equal(b.significant, false); close(b.pValue, 0.066, 1e-3, 'p');
  assert.equal(L.triangleResult(2, 2).critical, null, 'two trials can never be significant');
  assert.equal(L.triangleResult(3, 3).significant, true, 'three of three is (p = 1/27)');
});

test('competition rehearsal: penalty, disqualification, short cups and TDS near the limit', () => {
  const open = L.COMPETE_PRESETS.find((p) => p.id === 'wbrc-open');
  const r = L.rehearsalResult(open, { elapsedSec: 640, cups: [{ grams: 130, tdsPercent: 1.4 }, { grams: 115, tdsPercent: 1.98 }, { grams: 128, tdsPercent: 2.1 }] });
  assert.equal(r.overSec, 40); assert.equal(r.penalty, 20); assert.equal(r.dq, false);
  assert.ok(r.issues.some((x) => /Cup 2: 115 g is under 120/.test(x)) && r.issues.some((x) => /Cup 2: 1\.98 % is within/.test(x)) && r.issues.some((x) => /Cup 3: 2\.10 % is over/.test(x)));
  assert.equal(L.rehearsalResult(open, { elapsedSec: 661, cups: [] }).dq, true);
  assert.equal(L.rehearsalResult(open, { elapsedSec: 700, cups: [] }).penalty, 30, 'capped at 30');
  const pcbl = L.COMPETE_PRESETS.find((p) => p.id === 'pcbl');
  assert.equal(pcbl.verified, false); assert.equal(pcbl.runSec, null, 'PCBL numbers are left for the rulebook, not guessed');
  assert.equal(L.rehearsalResult(pcbl, { elapsedSec: 999, cups: [] }).penalty, 0);
});

test('days off roast', () => {
  assert.equal(L.daysOffRoast(tibt()), 14);
  assert.equal(L.daysOffRoast({ bean: {}, createdAt: 1 }), null);
});

test('Learn places each tasting at the strength of the cup when it was tasted', () => {
  const s = tibt();
  s.fractions[0].concentration = { value: 0.030, provenance: 'measured_tds' };
  s.fractions[1].concentration = { value: 0.0230, provenance: 'measured_tds' };
  s.cups[0].mods = [{ ...bloomMod(10, 'a'), at: 20 }];
  s.tastings = [{ id: 't0', cupId: 'cup1', at: 15, round: 58, liking: 6, intensity: {}, stateId: 'base' }, { id: 't1', cupId: 'cup1', at: 25, round: 58, liking: 7, intensity: {}, stateId: 'a' }];
  const pts = L.tastingPoints([s]);
  close(pts[0].tdsPercent, 100 * 2.645 / 160, 1e-9, 'first tasting'); close(pts[1].tdsPercent, 100 * 2.945 / 170, 1e-9, 'after the bloom');
  assert.equal(pts[0].round, 58); assert.equal(pts[0].daysOffRoast, 14);
  const ov = (sess, cup) => ({ tastingTds: Object.fromEntries(pts.map((p) => [p.tastingId, p.tdsPercent])), changed: true, tds: pts[1].tdsPercent });
  const Ls = C.learningSummary([s], { cupOverride: ov });
  assert.deepEqual(Ls.points.map((p) => +p.tds.toFixed(3)), [1.653, 1.732]);
  close(Ls.records[0].tds, 100 * 2.945 / 170, 1e-9, 'the cup as served, not as first mixed');
});

test('old records are untouched: a 1.10 session has no output and outputStatus says so', () => {
  const s = tibt(); delete s.cups[0].output;
  assert.deepEqual(L.outputStatus(s, 'cup1'), { ok: false, mode: 'input' });
  assert.equal(L.describeMod({ water: [{ grams: 10 }] }), '+10 g water');
});

// ------------------------------------------------------------------ 1.12: is my brew within standard?
test('standards: SCA Golden Cup for a recipe without its own target; judged only on a read strength', () => {
  assert.deepEqual(L.STANDARDS.sca.tdsPercent, [1.15, 1.35]); assert.deepEqual(L.STANDARDS.sca.eyPercent, [18, 22]);
  const s = tibt(); s.recipe = { id: 'v4.2', name: 'V4.2' }; delete s.cups[0].output;
  let c = L.standardsCheck(s);
  assert.equal(c.standard.id, 'sca'); assert.equal(c.verdict, 'unchecked'); assert.match(c.advice, /refractometer/);
  // read cup: 1.30 % in 160 g → 2.08 g solids, 13.9 % of 15 g → strength fine, extraction low
  s.cups[0].measuredCupTds = { value: 0.0130, provenance: 'measured_tds' };
  c = L.standardsCheck(s);
  assert.equal(c.rows[0].status, 'ok'); assert.equal(c.rows[1].status, 'low'); assert.equal(c.verdict, 'outside');
  assert.match(c.advice, /grind finer or steep longer/);
});

test('standards: the bloom-titration recipe is judged on its own target, 1.35–1.50 % at 185 g, and extraction is not judged', () => {
  const s = tibt();
  s.fractions[0].concentration = { value: 0.030, provenance: 'measured_tds' };
  s.fractions[1].concentration = { value: 0.0230, provenance: 'measured_tds' };
  s.cups[0].mods = [bloomMod(10, 'a'), { id: 'w', at: 40, kind: 'final-water', water: [{ grams: 15, tempC: null }], fractions: [] }];
  let c = L.standardsCheck(s);
  assert.equal(c.standard.id, 'recipe'); assert.deepEqual(c.standard.tdsPercent, [1.35, 1.5]);
  assert.deepEqual(c.rows.map((r) => [r.key, r.value, r.status]), [['tds', 1.59, 'high'], ['mass', 185, 'ok']]);
  assert.equal(c.verdict, 'outside'); assert.match(c.advice, /Stronger than 1\.50 % at 185 g/); assert.match(c.advice, /return less bloom/);
  // 2.945 g at 1.50 % needs 196.3 g: 11.3 g more water
  assert.match(c.advice, /about 11\.3 g more water/);
  // the same cup against the SCA range
  c = L.standardsCheck(s, null, { choice: 'sca' });
  assert.equal(c.standard.id, 'sca'); assert.deepEqual(c.rows.map((r) => r.status), ['high', 'ok']);
});

test('standards: within means every judged value is inside, compared as shown', () => {
  const s = tibt(); s.recipe = { id: 'v4.2', name: 'V4.2' }; delete s.cups[0].output;
  s.cups[0].measuredCupTds = { value: 0.013504, provenance: 'measured_tds' }; // shown as 1.35 %
  s.cups[0].bypass = [{ id: 'room', grams: 115 }]; // 230 g at 1.35 % → 3.105 g, 20.7 %
  const c = L.standardsCheck(s);
  assert.deepEqual(c.rows.map((r) => [r.value, r.status]), [[1.35, 'ok'], [20.7, 'ok']]);
  assert.equal(c.verdict, 'within'); assert.equal(c.advice, '');
  const mine = L.standardsCheck(s, null, { choice: 'mine', mine: { tdsPercent: [1.3, 1.45], deliveredYieldPercent: [18, 20] } });
  assert.equal(mine.standard.name, 'Your targets'); assert.equal(mine.rows[1].status, 'high');
});

test('standards: short of the fixed output weight is reported before strength', () => {
  const s = tibt();
  s.cups[0].measuredCupTds = { value: 0.0145, provenance: 'measured_tds' };
  const c = L.standardsCheck(s);
  assert.equal(c.rows.find((r) => r.key === 'mass').status, 'low');
  assert.match(c.advice, /25 g short of 185 g/);
});
