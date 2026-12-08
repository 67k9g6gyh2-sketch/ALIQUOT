// Laboratory-notebook layer (lab.js): editing, cup changes, dilution, temperature, ledger,
// calibration and recommendations, checked against a real 15 g brew (December 2026).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../core.js');
const L = require('../lab.js');
const sample = require('../fixtures/web-export-sample.json');

const close = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b} (±${tol})`);
const clone = (x) => JSON.parse(JSON.stringify(x));

/** The person's brew: 15.0 g; E 34.2 g (22.2 used, 12.0 reserved), M 67.6, L 39.0; 8 g room + 13 g hot; 149.8 g at 1.80 %. */
function realBrew() {
  const p = typeof sample.payload === 'string' ? JSON.parse(sample.payload) : sample.payload;
  const s = clone(p.sessions[0]);
  s.bean = { name: 'Mt. Apo Adoin Espinosa' };
  s.dose.valueGrams = 15.0;
  const col = { E: 34.2, M: 67.6, L: 39.0 };
  for (const f of s.fractions) { f.collected.valueGrams = col[f.id]; f.concentration = { value: null, provenance: 'missing' }; f.transactions = []; }
  const cup = s.cups[0];
  cup.allocations = [{ fractionId: 'E', grams: 22.2 }, { fractionId: 'M', grams: 67.6 }, { fractionId: 'L', grams: 39.0 }].map((a) => ({ ...a, at: 1 }));
  cup.bypass = [{ id: 'room', label: 'Room-temperature water', grams: 8, tempC: null }, { id: 'hot', label: 'Hot water', grams: 13, tempC: null, nominalTempC: 90 }];
  cup.measuredFinalMass = { valueGrams: 149.8, provenance: 'observed_manual' };
  cup.reconciliation = null;
  cup.measuredCupTds = C.refractometerRecord({ values: [1.79, 1.81], mode: 'single', origin: 'manual', sampleTempC: 27.2 }, 2);
  s.tastings = [{ id: 't1', cupId: 'cup1', at: cup.blendedAt + 60000, round: 60, nominalTempC: 60, intensity: { sweetness: 4 }, liking: 6,
    descriptors: ['bitter orange', 'intense'], note: 'sweet; bitter-orange aftertaste; slightly intense' }];
  s.status = 'complete';
  return s;
}

test('1–3 · the 15 g brew: delivered yield 17.976 % from 2.6964 g of solids', () => {
  const s = realBrew();
  const st = L.cupStates(s, 'cup1').states[0];
  close(st.massGrams, 149.8, 1e-9, 'cup mass');
  close(st.solidsGrams, 2.6964, 1e-9, 'solids in the cup');
  close(st.deliveredYieldPercent, 17.976, 1e-9, 'delivered yield');
  assert.equal(st.basis, 'measured');
  assert.equal(st.measured.n, 2);
  close(st.measured.sd, 0.01414, 1e-4, 'reading SD');
  assert.equal(st.measured.tempC, 27.2);
  assert.equal(st.predicted.basis, 'model', 'the model prediction stays labelled model');
  assert.ok(st.predicted.tdsPercent < 1.3 && st.predicted.range[1] > 1.80, 'model central ~1.2 %, range reaches 1.80 %');
});

test('4 · dilution table for 149.8 g at 1.80 % matches the hand calculation', () => {
  const want = { 1.60: [18.7, 168.5], 1.50: [30.0, 179.8], 1.45: [36.2, 186.0], 1.40: [42.8, 192.6], 1.35: [49.9, 199.7], 1.30: [57.6, 207.4], 1.25: [65.9, 215.7] };
  for (const r of L.dilutionTable({ massGrams: 149.8, tdsPercent: 1.8 })) {
    const [w, m] = want[r.targetTdsPercent];
    assert.ok(r.ok);
    assert.equal(Math.round(r.waterGrams * 10) / 10, w, `${r.targetTdsPercent} %: water`);
    assert.equal(Math.round(r.finalMassGrams * 10) / 10, m, `${r.targetTdsPercent} %: final mass`);
  }
  const up = L.dilution({ massGrams: 149.8, tdsPercent: 1.8, targetTdsPercent: 1.9 });
  assert.equal(up.ok, false); assert.equal(up.reason, 'needs-concentration', 'a higher target is impossible by dilution');
  assert.equal(L.dilution({ massGrams: 149.8, tdsPercent: 1.8, targetTdsPercent: 1.8 }).waterGrams, 0);
});

test('4–5, 12 · adding 36.2 g to the finished cup gives ~1.45 % and leaves delivered yield unchanged', () => {
  const s = realBrew();
  L.applyEdit(s, ['cups', { id: 'cup1' }, 'mods', { id: 'm1' }], { id: 'm1', at: Date.now(), water: [{ grams: 36.2, tempC: 90 }], fractions: [] }, { op: 'insert' });
  const sr = L.cupStates(s, 'cup1');
  const cur = sr.current;
  close(cur.massGrams, 186.0, 1e-9, 'mass after water');
  close(cur.tdsPercent, 1.4497, 1e-4, 'TDS after water');
  assert.equal(cur.basis, 'derived', 'diluted strength is derived from the reading, not measured');
  close(cur.beverageYieldPercent, 17.976, 1e-9, 'delivered yield unchanged by dilution');
  close(cur.solidsGrams, 2.6964, 1e-9, 'solids unchanged by dilution');
  // the curve: yield constant, TDS falling
  const pts = L.dilutionCurve({ massGrams: 149.8, tdsPercent: 1.8, doseGrams: 15, maxWaterGrams: 60, steps: 6 });
  assert.ok(pts.every((p) => Math.abs(p.deliveredYieldPercent - 17.976) < 1e-9));
  assert.ok(pts.every((p, i) => i === 0 || p.tdsPercent < pts[i - 1].tdsPercent));
});

test('a reading after a change becomes that state\'s measured value, with the derived value kept for comparison', () => {
  const s = realBrew();
  const rec = C.refractometerRecord({ values: [1.46, 1.47], mode: 'single', origin: 'manual', sampleTempC: 30 }, 5);
  L.applyEdit(s, ['cups', { id: 'cup1' }, 'mods', { id: 'm1' }], { id: 'm1', water: [{ grams: 36.2 }], reading: rec }, { op: 'insert' });
  const cur = L.cupStates(s, 'cup1').current;
  assert.equal(cur.basis, 'measured');
  close(cur.tdsPercent, 1.465, 1e-9, 'measured after dilution');
  close(cur.predicted.tdsPercent, 1.4497, 1e-4, 'expected from the first reading');
});

test('returning reserved E and removing an aliquot', () => {
  const s = realBrew();
  // E unread: strength after returning it is unknown, never guessed
  L.applyEdit(s, ['cups', { id: 'cup1' }, 'mods', { id: 'm1' }], { id: 'm1', fractions: [{ fractionId: 'E', grams: 5 }] }, { op: 'insert' });
  let cur = L.cupStates(s, 'cup1').current;
  assert.equal(cur.tdsPercent, null); assert.equal(cur.basis, null);
  assert.equal(C.inventory(s).E.remaining.toFixed(1), '7.0', 'returned E leaves the reserve');
  // with E read, it is derived
  s.fractions.find((f) => f.id === 'E').concentration = C.refractometerRecord({ values: [3.2], mode: 'single', origin: 'manual' }, 3);
  cur = L.cupStates(s, 'cup1').current;
  close(cur.solidsGrams, 2.6964 + 5 * 0.032, 1e-9, 'solids with returned E');
  assert.equal(cur.basis, 'derived');
  // removing 30 g keeps strength and beverage yield, shrinks the cup
  const s2 = realBrew();
  L.applyEdit(s2, ['cups', { id: 'cup1' }, 'mods', { id: 'r1' }], { id: 'r1', removeGrams: 30 }, { op: 'insert' });
  const c2 = L.cupStates(s2, 'cup1').current;
  close(c2.massGrams, 119.8, 1e-9, 'mass after removal'); close(c2.tdsPercent, 1.8, 1e-9, 'strength after removal');
  close(c2.beverageYieldPercent, 17.976, 1e-9, 'beverage yield after removal');
});

test('aliquot plan reproduces the 30 g example', () => {
  const ap = L.aliquotPlan({ sourceMassGrams: 149.8, sourceTdsPercent: 1.8, aliquotGrams: 30, targets: [1.8, 1.5, 1.35, 1.25] });
  assert.ok(ap.ok);
  assert.deepEqual(ap.rows.map((r) => Math.round(r.waterGrams * 10) / 10), [0, 6, 10, 13.2]);
  assert.equal(L.aliquotPlan({ sourceMassGrams: 100, sourceTdsPercent: 1.8, aliquotGrams: 30, targets: [1.8, 1.5, 1.35, 1.25] }).ok, false, 'not enough coffee');
});

test('thermal plan: energy balance, clamping, assumptions stated', () => {
  const t = L.thermalPlan({ concentrateGrams: 149.8, concentrateTempC: 68, waterGrams: 42.8, hotTempC: 92, coolTempC: 28, targetTempC: 60 });
  assert.ok(t.ok);
  const mixed = (149.8 * 68 + t.hotGrams * 92 + t.coolGrams * 28) / (149.8 + 42.8);
  close(mixed, 60, 1e-9, 'energy balance lands on the target');
  assert.ok(t.assumptions.some((a) => /specific heat/.test(a)) && t.assumptions.some((a) => /Vessel/.test(a)));
  const hot = L.thermalPlan({ concentrateGrams: 149.8, concentrateTempC: 80, waterGrams: 10, hotTempC: 92, coolTempC: 28, targetTempC: 50 });
  assert.equal(hot.ok, false); assert.equal(hot.clamped, 'all-cool');
  const miss = L.thermalPlan({ concentrateGrams: 149.8, concentrateTempC: null, waterGrams: 10, hotTempC: 92, coolTempC: 28, targetTempC: 60 });
  assert.equal(miss.reason, 'missing'); assert.ok(miss.missing.includes('concentrate temperature'), 'an unknown temperature is reported, not assumed');
  const vessel = L.thermalPlan({ concentrateGrams: 149.8, concentrateTempC: 68, waterGrams: 42.8, hotTempC: 92, coolTempC: 28, targetTempC: 60, vesselJK: 400, vesselTempC: 28 });
  assert.ok(vessel.hotGrams > t.hotGrams, 'a cold cup needs more hot water');
});

test('6–10 · edits are recorded, restorable and every result recalculates', () => {
  const s = realBrew();
  const y0 = L.cupStates(s, 'cup1').current.deliveredYieldPercent;
  const r1 = L.applyEdit(s, ['dose', 'valueGrams'], 15.2, { reason: 'reweighed the dose' });
  assert.equal(r1.from, 15); assert.equal(r1.to, 15.2); assert.equal(r1.reason, 'reweighed the dose');
  close(L.cupStates(s, 'cup1').current.deliveredYieldPercent, 100 * 2.6964 / 15.2, 1e-9, 'yield follows the dose');
  L.applyEdit(s, ['cups', { id: 'cup1' }, 'measuredFinalMass'], { valueGrams: 150.0, provenance: 'observed_manual' });
  close(L.cupStates(s, 'cup1').current.solidsGrams, 150.0 * 0.018, 1e-9, 'solids follow the weighed mass');
  L.applyEdit(s, ['fractions', { id: 'E' }, 'collected', 'valueGrams'], 34.0);
  assert.equal(L.originalValue(s, ['fractions', { id: 'E' }, 'collected', 'valueGrams']), 34.2, 'original value kept');
  close(C.inventory(s).E.remaining, 11.8, 1e-9, 'inventory follows the edit');
  // 9: a fraction reading added after tasting
  L.applyEdit(s, ['fractions', { id: 'M' }, 'concentration'], C.refractometerRecord({ values: [1.5] }, 9));
  // 10: replaced by a corrected reading
  const wrong = s.revisions.length;
  L.applyEdit(s, ['fractions', { id: 'M' }, 'concentration'], C.refractometerRecord({ values: [1.52, 1.53] }, 10), { reason: 'first reading was off' });
  assert.equal(s.fractions.find((f) => f.id === 'M').concentration.reading.tdsPercent.length, 2);
  assert.equal(s.revisions[wrong].from.reading.tdsPercent[0], 1.5, 'the replaced reading stays in the history');
  // restore the dose; the restore is itself a revision
  const back = L.restoreRevision(s, r1.id);
  assert.equal(s.dose.valueGrams, 15); assert.equal(back.restores, r1.id);
  assert.ok(y0 > 0);
  // a no-op edit records nothing
  assert.equal(L.applyEdit(s, ['dose', 'valueGrams'], 15), null);
});

test('deleting and restoring list items (tastings, removals) by id', () => {
  const s = realBrew();
  const del = L.applyEdit(s, ['tastings', { id: 't1' }], null, { op: 'delete' });
  assert.equal(s.tastings.length, 0);
  L.restoreRevision(s, del.id);
  assert.equal(s.tastings.length, 1); assert.equal(s.tastings[0].id, 't1');
  const add = L.applyEdit(s, ['fractions', { id: 'E' }, 'transactions', { id: 'x1' }], { id: 'x1', type: 'sample', reason: 'refractometer', grams: 1.2 }, { op: 'insert' });
  assert.equal(C.inventory(s).E.sampled, 1.2, '19 · a refractometer sample leaves the inventory');
  L.restoreRevision(s, add.id);
  assert.equal(C.inventory(s).E.sampled, 0);
});

test('15–16 · unplanned pours add to the stage; deleting one takes it back off', () => {
  const s = realBrew();
  L.addPour(s, 'M', 12);
  assert.equal(L.stageWaterGrams(s.stages[1]).grams, 92, 'planned 80 g + 12 g');
  assert.equal(L.stageWaterGrams(s.stages[1]).nominal, true, 'still rests on the planned 80 g');
  assert.equal(C.modelInputFromSession(s).input.stages[1].waterGrams, 92, 'the model sees the real water');
  L.removePour(s, 'M', s.stages[1].extraPours[0].id);
  assert.equal(L.stageWaterGrams(s.stages[1]).grams, 80);
  const id = L.addFraction(s, { label: 'Tail', stageId: 'L', collectedGrams: 6 });
  assert.equal(id, 'X1'); assert.equal(C.inventory(s).X1.remaining, 6);
});

test('ledger: every gram accounted for; discards and spills kept apart', () => {
  const s = realBrew();
  s.fractions[0].transactions.push({ id: 'a', type: 'sample', reason: 'refractometer', grams: 1 }, { id: 'b', type: 'loss', reason: 'discard', grams: 2 }, { id: 'c', type: 'loss', reason: 'spill', grams: 0.5 });
  const led = L.fractionLedger(s);
  const E = led.rows.find((r) => r.id === 'E');
  assert.equal(E.sampled, 1); assert.equal(E.discarded, 2); assert.equal(E.lost, 0.5);
  close(E.reserved, 34.2 - 22.2 - 3.5, 1e-9, 'reserved'); close(E.closureGrams, 0, 1e-9, 'closure');
  close(led.notCollectedGrams, 180 - 140.8, 1e-9, 'water not collected');
  assert.equal(led.measuredAll, false); assert.equal(led.recoveredYieldPercent, null, 'no recovered yield without every reading');
});

test('one unread fraction is inferred from the cup reading, labelled inferred', () => {
  const s = realBrew();
  s.fractions.find((f) => f.id === 'M').concentration = C.refractometerRecord({ values: [1.4] }, 1);
  s.fractions.find((f) => f.id === 'L').concentration = C.refractometerRecord({ values: [0.8] }, 1);
  const inf = L.inferMissingFraction(s, 'cup1');
  assert.ok(inf.ok); assert.equal(inf.fractionId, 'E'); assert.equal(inf.basis, 'inferred');
  close(inf.tdsPercent, 100 * (2.6964 - 67.6 * 0.014 - 39 * 0.008) / 22.2, 1e-9, 'E by mass balance');
  assert.ok(inf.plusMinusPercent > 0.1, 'the uncertainty is reported');
  assert.equal(L.inferMissingFraction(realBrew(), 'cup1').reason, 'several-missing');
});

test('calibration: the 1.21 % vs 1.80 % miss is tracked, the model is not changed', () => {
  const s = realBrew();
  const before = JSON.stringify(C.MODEL);
  const cal = L.calibration([s]);
  assert.equal(cal.overall.n, 1);
  assert.ok(cal.points[0].percentError > 40, `reading ~50 % above the model (${cal.points[0].percentError})`);
  assert.equal(cal.overall.enough, false, 'one reading is not enough');
  assert.equal(JSON.stringify(C.MODEL), before);
});

test('recommendations: verify, then strength, then dilution; grind waits', () => {
  const recs = L.recommend(realBrew(), 'cup1');
  const by = Object.fromEntries(recs.map((r) => [r.id, r]));
  assert.deepEqual(recs.map((r) => r.step), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(by.verify.status, 'done');
  assert.equal(by.concentration.status, 'do-first');
  assert.match(by.dilution.intervention, /aliquots of 30 g/);
  assert.equal(by.extraction.status, 'later');
  assert.match(by.extraction.intervention, /Do not change grind/);
  for (const r of recs) for (const k of ['observations', 'mechanism', 'intervention', 'keepConstant', 'mathEffect', 'sensoryHypothesis', 'limitations', 'verify']) assert.ok(k in r, `${r.id}: ${k}`);
  // after diluting into range, strength is done and dilution is no longer proposed
  const s = realBrew();
  L.applyEdit(s, ['cups', { id: 'cup1' }, 'mods', { id: 'm1' }], { id: 'm1', water: [{ grams: 36.2 }] }, { op: 'insert' });
  const after = L.recommend(s, 'cup1');
  assert.equal(after.find((r) => r.id === 'concentration').status, 'done');
  assert.ok(!after.some((r) => r.id === 'dilution'));
});

test('20 · missing and inconsistent data never throw', () => {
  const s = realBrew();
  s.cups[0].measuredCupTds = null; s.cups[0].measuredFinalMass = { valueGrams: 120, provenance: 'observed_manual' };
  s.dose.valueGrams = null;
  assert.doesNotThrow(() => { L.cupStates(s, 'cup1'); L.fractionLedger(s); L.recommend(s, 'cup1'); L.softChecks(s); L.brewReport(s); L.cupsToCSV([s]); L.calibration([s]); });
  const sr = L.cupStates(s, 'cup1');
  assert.equal(sr.blocked, true, 'an unresolved weighed-cup gap blocks strength instead of guessing');
  assert.ok(L.softChecks(s).some((c) => c.level === 'block' && /Dose/.test(c.text)));
  assert.equal(L.cupStates(s, 'nope').ok, false);
});

test('soft checks warn without blocking', () => {
  const s = realBrew();
  s.fractions[0].transactions.push({ id: 'z', type: 'loss', reason: 'spill', grams: 20 });
  const c = L.softChecks(s);
  assert.ok(c.some((x) => x.level === 'warn' && /more is used/.test(x.text)));
  assert.ok(c.every((x) => ['info', 'warn', 'block'].includes(x.level)));
});

test('preferences: descriptive, with counts and a warning when there are few tastings', () => {
  const pts = L.tastingPoints([realBrew()]);
  assert.equal(pts.length, 1); close(pts[0].tdsPercent, 1.8, 1e-9, 'tasted at the measured strength');
  close(pts[0].eSharePercent, 100 * 22.2 / 149.8, 1e-9, 'E share by mass');
  const ps = L.preferenceSummary(pts);
  assert.equal(ps.vars[0].n, 1); assert.match(ps.vars[0].message, /Not enough/);
  close(L.spearman([1, 2, 3, 4], [2, 4, 6, 8]), 1, 1e-12, 'Spearman');
});

test('journal search, filters, CSV and report', () => {
  const a = realBrew(); a.tags = ['dilution']; a.equipment.water = 'Le Minerale';
  const b = realBrew(); b.id = 'other'; b.bean = { name: 'Kenya' }; b.cups[0].measuredCupTds = C.refractometerRecord({ values: [1.3] }, 1);
  assert.deepEqual(L.journalFilter([a, b], { text: 'bitter orange' }).map((s) => s.id), [a.id, b.id]);
  assert.deepEqual(L.journalFilter([a, b], { tag: 'dilution' }).map((s) => s.id), [a.id]);
  assert.deepEqual(L.journalFilter([a, b], { tdsMax: 1.5 }).map((s) => s.id), ['other']);
  assert.deepEqual(L.journalFilter([a, b], { water: 'minerale' }).map((s) => s.id), [a.id]);
  const csv = L.cupsToCSV([a]);
  assert.match(csv.split('\r\n')[0], /^session_id,brewed_at,bean/);
  assert.match(csv, /,149\.8,1\.8\d*,measured,17\.97/);
  const md = L.brewReport(a);
  assert.match(md, /# Mt\. Apo Adoin Espinosa/); assert.match(md, /\| As mixed \| 149\.8 \| 1\.80/);
});

test('22 · old records stay intact: lab functions never write defaults into a stored brew', () => {
  const s = realBrew(); const before = C.canonicalJSON(s);
  L.cupStates(s, 'cup1'); L.fractionLedger(s); L.recommend(s, 'cup1'); L.brewReport(s); L.cupsToCSV([s]); L.softChecks(s); L.journalFilter([s], { text: 'x' });
  assert.equal(C.canonicalJSON(s), before, 'reading a record never changes it');
  // core still evaluates the cup as first mixed, so an older app version reads a 1.10 record safely
  L.applyEdit(s, ['cups', { id: 'cup1' }, 'mods', { id: 'm1' }], { id: 'm1', water: [{ grams: 36.2 }] }, { op: 'insert' });
  close(C.evaluateSessionCup(s, 'cup1').measuredCup.cupTdsPercent, 1.8, 1e-9, 'core keeps the as-mixed cup');
});
