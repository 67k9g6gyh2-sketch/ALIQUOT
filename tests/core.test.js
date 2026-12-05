'use strict';
// node --test tests/
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const C = require('../core.js');

const golden = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'golden.json'), 'utf8'));
const scenarioFx = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'scenario.json'), 'utf8'));
const vectors = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'canonical-vectors.json'), 'utf8'));
const TOL = golden.tolerance;
const near = (a, b, tol = TOL, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg || ''} expected ${b}, got ${a}`);
const M = C.PROV.MEASURED_TDS;

function goldenInput() {
  const g = golden.input;
  const sel = {};
  for (const f of g.fractions) sel[f.id] = C.resolveSelection({ mode: 'percent', value: g.returnPercent[f.id] }, f.collected).grams;
  return {
    doseGrams: g.doseGrams,
    fractions: g.fractions.map((f) => ({ id: f.id, collected: f.collected, concentration: { value: f.concentration, provenance: M } })),
    selected: sel,
    bypass: g.bypassGrams.map((b) => ({ grams: b }))
  };
}

// ------------------------------------------------------------ golden fixture
test('golden fixture: every required value (dossier §07)', () => {
  const r = C.evaluateCup(goldenInput());
  const e = golden.expected;
  assert.equal(r.mode, C.MODE.MEASURED);
  assert.equal(r.issues.length, 0, JSON.stringify(r.issues));
  for (const id of ['E', 'M', 'L']) {
    near(r.masses.perFraction.find((p) => p.id === id).selected, e.selected[id], TOL, `selected ${id}`);
    near(r.solids.perFraction.find((p) => p.id === id).solidsSelected, e.solidsSelected[id], TOL, `solids ${id}`);
  }
  near(r.masses.finalMass, e.finalMass);
  near(r.solids.solidsDelivered, e.solidsDelivered);
  near(r.strength.cupTdsPercent, e.cupTdsPercent);
  near(r.strength.servedYieldPercent, e.servedYieldPercent);
  near(r.solids.solidsCollected, e.solidsCollected);
  near(r.strength.recoveredYieldPercent, e.recoveredYieldPercent);
  near(r.masses.perFraction.find((p) => p.id === 'E').reserved, e.reservedE.grams);
  near(r.solids.perFraction.find((p) => p.id === 'E').solidsReserved, e.reservedE.solids);
  // dossier display strings
  assert.ok(r.strength.cupTdsPercent.toFixed(10).startsWith('1.0108363434'));
  assert.ok(r.strength.servedYieldPercent.toFixed(10).startsWith('12.1266666667'));
  assert.equal(r.strength.provenance, C.PROV.DERIVED);
});

test('golden fixture through the stored-session adapter', () => {
  const s = {
    id: 'g', dose: { valueGrams: 15, provenance: C.PROV.OBSERVED_MANUAL },
    fractions: golden.input.fractions.map((f) => ({ id: f.id, collected: { valueGrams: f.collected }, transactions: [], concentration: { value: f.concentration, provenance: M } })),
    cups: [{ id: 'c1', allocations: [{ fractionId: 'E', grams: 23 * 0.65 }, { fractionId: 'M', grams: 80 }, { fractionId: 'L', grams: 40 }], bypass: [{ grams: 15 }, { grams: 30 }] }]
  };
  const r = C.evaluateSessionCup(s, 'c1');
  near(r.strength.cupTdsPercent, golden.expected.cupTdsPercent);
  const inv = C.inventory(s);
  near(inv.E.remaining, 8.05);
});

// ------------------------------------------------------- epistemic modes
test('mass-only mode: no TDS, no chart point', () => {
  const inp = goldenInput();
  inp.fractions = inp.fractions.map((f) => ({ ...f, concentration: { value: null, provenance: C.PROV.MISSING } }));
  const r = C.evaluateCup(inp);
  assert.equal(r.mode, C.MODE.MASS_ONLY);
  assert.equal(r.strength, null);
  assert.equal(r.solids, null);
  near(r.masses.finalMass, 179.95);
  const p = C.chartPoint(r, 'fraction-aware');
  assert.equal(p.kind, 'none');
  assert.match(p.message, /unknown/);
});

test('partial measurement stays unknown (no mixing of measured and missing)', () => {
  const inp = goldenInput();
  inp.fractions[2].concentration = { value: null, provenance: C.PROV.MISSING };
  const r = C.evaluateCup(inp);
  assert.equal(r.mode, C.MODE.MASS_ONLY);
  assert.equal(r.strength, null);
  assert.ok(r.warnings.some((w) => w.code === 'partial-measurement'));
});

test('scenario mode is labelled and carries the inverse-pitfall note', () => {
  const inp = goldenInput();
  inp.fractions = inp.fractions.map((f) => ({ ...f, concentration: { value: null, provenance: C.PROV.MISSING } }));
  inp.scenario = { yieldPercent: 15, weights: { E: 1.7, M: 1, L: 0.55 } };
  const r = C.evaluateCup(inp);
  assert.equal(r.mode, C.MODE.SCENARIO);
  assert.equal(r.strength.provenance, C.PROV.SCENARIO);
  assert.ok(r.notes.some((n) => /SCENARIO \/ NOT MEASURED/.test(n)));
  assert.equal(C.chartPoint(r, 'fraction-aware').kind, 'scenario');
  // Allocation uses ORIGINAL collected masses: Σ c_j m_j == S_total
  near(r.solids.solidsCollected, 15 * 0.15, 1e-12);
});

test('scenario fixture grid matches core output', () => {
  const base = {
    doseGrams: 15,
    fractions: Object.entries(scenarioFx.base.collected).map(([id, m]) => ({ id, collected: m, concentration: { value: null, provenance: 'missing' } })),
    selected: scenarioFx.base.selected, bypass: scenarioFx.base.bypassGrams.map((g) => ({ grams: g }))
  };
  const grid = C.sensitivityGrid(base);
  assert.equal(grid.length, 9);
  grid.forEach((g, i) => { near(g.tdsPercent, scenarioFx.grid[i].tdsPercent, 1e-12); near(g.servedYieldPercent, scenarioFx.grid[i].servedYieldPercent, 1e-12); });
});

test('non-identifiability: same masses, two concentration profiles, two chart positions', () => {
  const [a, b] = scenarioFx.nonIdentifiability;
  assert.equal(a.finalMass, b.finalMass);
  assert.ok(Math.abs(a.cupTdsPercent - b.cupTdsPercent) > 0.5);
  near(b.cupTdsPercent, 2 * a.cupTdsPercent, 1e-12);
});

test('samples: allocation uses original m_j, selection uses post-sample availability (no double subtraction)', () => {
  const sc = C.scenarioConcentrations({ doseGrams: 15, yieldPercent: 15, weights: { E: 1, M: 1, L: 1 }, collected: { E: 23, M: 80, L: 40 } });
  const s = {
    dose: { valueGrams: 15 },
    fractions: [
      { id: 'E', collected: { valueGrams: 23 }, transactions: [{ type: 'sample', grams: 3 }] },
      { id: 'M', collected: { valueGrams: 80 }, transactions: [] },
      { id: 'L', collected: { valueGrams: 40 }, transactions: [] }
    ],
    cups: [{ id: 'c', allocations: [{ fractionId: 'E', grams: 20 * 0.65 }, { fractionId: 'M', grams: 80 }, { fractionId: 'L', grams: 40 }], bypass: [{ grams: 45 }] }],
    scenario: { enabled: true, yieldPercent: 15, weights: { E: 1, M: 1, L: 1 } }
  };
  const r = C.evaluateSessionCup(s, 'c');
  near(r.solids.perFraction.find((p) => p.id === 'E').concentration, sc.concentrations.E, 1e-15);
  near(r.masses.perFraction.find((p) => p.id === 'E').available, 20);
  near(r.masses.perFraction.find((p) => p.id === 'E').reserved, 7);
});

// ------------------------------------------------------ property tests
function randomCase(rng) {
  const ids = ['E', 'M', 'L'];
  const fr = ids.map((id) => {
    const collected = rng() * 120;
    const sampled = rng() < 0.5 ? rng() * collected * 0.3 : 0;
    const lost = rng() < 0.3 ? rng() * (collected - sampled) * 0.2 : 0;
    return { id, collected, sampled, lost, c: 0.002 + rng() * 0.04 };
  });
  const sel = {};
  for (const f of fr) sel[f.id] = (f.collected - f.sampled - f.lost) * rng();
  const bypass = [rng() * 60, rng() * 60];
  return { fr, sel, bypass, dose: 5 + rng() * 25 };
}
function toInput(k, overrides = {}) {
  return {
    doseGrams: k.dose,
    fractions: k.fr.map((f) => ({ id: f.id, collected: f.collected, sampled: f.sampled, lost: f.lost, concentration: { value: f.c, provenance: M } })),
    selected: k.sel, bypass: k.bypass.map((g) => ({ grams: g })), ...overrides
  };
}
const RUNS = 2000;

test('P1 conservation: collected = sampled + lost + allocated + remaining', () => {
  const rng = C.mulberry32(1);
  for (let i = 0; i < RUNS; i++) {
    const k = randomCase(rng);
    const s = { fractions: k.fr.map((f) => ({ id: f.id, collected: { valueGrams: f.collected }, transactions: [{ type: 'sample', grams: f.sampled }, { type: 'loss', grams: f.lost }] })),
      cups: [{ id: 'a', allocations: k.fr.map((f) => ({ fractionId: f.id, grams: k.sel[f.id] * 0.5 })) }, { id: 'b', allocations: k.fr.map((f) => ({ fractionId: f.id, grams: k.sel[f.id] * 0.5 })) }] };
    const inv = C.inventory(s);
    for (const f of k.fr) {
      const v = inv[f.id];
      assert.equal(v.issues.filter((x) => x.severity === 'error').length, 0);
      near(v.sampled + v.lost + v.allocated + v.remaining, f.collected, 1e-9);
      assert.ok(v.remaining >= 0);
    }
  }
});

test('P2 no phantom solutes: hot clean bypass never adds coffee solids', () => {
  const rng = C.mulberry32(2);
  for (let i = 0; i < RUNS; i++) {
    const k = randomCase(rng);
    const a = C.evaluateCup(toInput(k));
    const b = C.evaluateCup(toInput(k, { bypass: [...k.bypass, rng() * 100].map((g) => ({ grams: g, tempC: 99 })) }));
    near(b.solids.solidsDelivered, a.solids.solidsDelivered, 1e-12);
  }
});

test('P3 dilution: more bypass lowers TDS, leaves served yield unchanged', () => {
  const rng = C.mulberry32(3);
  for (let i = 0; i < RUNS; i++) {
    const k = randomCase(rng);
    const a = C.evaluateCup(toInput(k));
    const b = C.evaluateCup(toInput(k, { bypass: [...k.bypass, 1 + rng() * 50].map((g) => ({ grams: g })) }));
    if (a.solids.solidsDelivered > 0) assert.ok(b.strength.cupTdsPercent < a.strength.cupTdsPercent);
    near(b.strength.servedYieldPercent, a.strength.servedYieldPercent, 1e-12);
  }
});

test('P4 equal concentrations recombine to the same concentration (no bypass)', () => {
  const rng = C.mulberry32(4);
  for (let i = 0; i < RUNS; i++) {
    const k = randomCase(rng);
    const c = 0.005 + rng() * 0.03;
    k.fr.forEach((f) => { f.c = c; });
    if (Object.values(k.sel).reduce((a, b) => a + b, 0) <= 1e-6) continue;
    const r = C.evaluateCup(toInput(k, { bypass: [] }));
    near(r.strength.cupTdsPercent, 100 * c, 1e-9);
  }
});

test('P5 served solids ≤ collected solids; equality when everything is served', () => {
  const rng = C.mulberry32(5);
  for (let i = 0; i < RUNS; i++) {
    const k = randomCase(rng);
    const r = C.evaluateCup(toInput(k));
    assert.ok(r.solids.solidsDelivered <= r.solids.solidsCollected + 1e-12);
    k.fr.forEach((f) => { f.sampled = 0; f.lost = 0; k.sel[f.id] = f.collected; });
    const full = C.evaluateCup(toInput(k));
    near(full.solids.solidsDelivered, full.solids.solidsCollected, 1e-12);
  }
});

test('P6 invalid inputs never produce a plausible number', () => {
  const bad = [NaN, Infinity, -Infinity, -1, 'x', undefined];
  for (const v of bad) {
    for (const field of ['dose', 'collected', 'bypass', 'selected', 'concentration', 'sample']) {
      const k = { fr: [{ id: 'E', collected: 23, sampled: 0, lost: 0, c: 0.02 }], sel: { E: 10 }, bypass: [10], dose: 15 };
      const inp = toInput(k);
      if (field === 'dose') inp.doseGrams = v;
      if (field === 'collected') inp.fractions[0].collected = v === undefined ? 'x' : v;
      if (field === 'bypass') inp.bypass = [{ grams: v === undefined ? 'x' : v }];
      if (field === 'selected') inp.selected = { E: v === undefined ? 'x' : v };
      if (field === 'concentration') inp.fractions[0].concentration = { value: typeof v === 'number' && v < 0 ? -0.5 : 7, provenance: M };
      if (field === 'sample') inp.fractions[0].sampled = 40; // > collected
      const r = C.evaluateCup(inp);
      assert.equal(r.strength, null, `${field}=${String(v)} produced strength`);
      assert.ok(r.issues.some((x) => x.severity === 'error'), `${field}=${String(v)} raised no error`);
      const s = JSON.stringify(r);
      assert.ok(!/NaN|Infinity/.test(s));
    }
  }
  const zero = C.evaluateCup(toInput({ fr: [{ id: 'E', collected: 23, sampled: 0, lost: 0, c: 0.02 }], sel: { E: 10 }, bypass: [], dose: 0 }));
  assert.equal(zero.strength, null);
  const over = C.resolveSelection({ mode: 'grams', value: 30 }, 23);
  assert.equal(over.grams, null);
  assert.equal(C.resolveSelection({ mode: 'percent', value: 101 }, 23).grams, null);
});

test('P7 tare / label errors are flagged, measurements unchanged', () => {
  const r = C.massBalance({ doseGrams: 15, contactWater: [60, 80, 40], collected: [80, 90, 60] });
  assert.ok(r.issues.some((i) => i.code === 'collected-exceeds-input'));
  assert.ok(r.issues.some((i) => i.code === 'negative-unrecovered'));
  assert.equal(r.collectedGrams, 230);
  const ok = C.massBalance({ doseGrams: 15, contactWater: [60, 80, 40], collected: [23, 80, 40] });
  assert.equal(ok.issues.length, 0);
  near(ok.apparentUnrecoveredGrams, 37);
});

test('P8 hypothesis sensitivity: weight scaling invariant; yield scales linearly', () => {
  const rng = C.mulberry32(8);
  for (let i = 0; i < 500; i++) {
    const k = randomCase(rng);
    const base = toInput(k);
    base.fractions = base.fractions.map((f) => ({ ...f, concentration: { value: null, provenance: C.PROV.MISSING } }));
    const w = { E: 0.2 + rng() * 2, M: 0.2 + rng() * 2, L: 0.2 + rng() * 2 };
    const f = 0.1 + rng() * 10;
    const y = 5 + rng() * 20;
    const a = C.evaluateCup({ ...base, scenario: { yieldPercent: y, weights: w } });
    const b = C.evaluateCup({ ...base, scenario: { yieldPercent: y, weights: { E: w.E * f, M: w.M * f, L: w.L * f } } });
    const c = C.evaluateCup({ ...base, scenario: { yieldPercent: 2 * y, weights: w } });
    if (!a.strength) continue;
    near(b.strength.cupTdsPercent, a.strength.cupTdsPercent, 1e-9);
    near(c.strength.cupTdsPercent, 2 * a.strength.cupTdsPercent, 1e-9);
    near(c.strength.servedYieldPercent, 2 * a.strength.servedYieldPercent, 1e-9);
  }
});

test('P9 mass-only with masses stays unknown on the chart until assumptions or TDS exist', () => {
  const r = C.evaluateCup({ doseGrams: 15, fractions: [{ id: 'E', collected: 23 }], selected: { E: 10 }, bypass: [] });
  assert.equal(C.chartPoint(r, 'traditional').kind, 'none');
});

test('P10 time semantics: hold starts at end of pour; drawdown separate', () => {
  const t0 = 1_700_000_000_000;
  const st = { holdSec: 30, events: {} };
  assert.equal(C.stageTiming(st, t0).phase, 'pour');
  st.events.pourEndAt = t0 + 12_000;
  const h = C.stageTiming(st, t0 + 22_000);
  assert.equal(h.phase, 'hold');
  near(h.holdRemainingSec, 20);
  assert.equal(C.stageTiming(st, t0 + 45_000).phase, 'open-now');
  near(C.stageTiming(st, t0 + 45_000).overrunSec, 3);
  st.events.valveOpenAt = t0 + 43_000;
  assert.equal(C.stageTiming(st, t0 + 50_000).phase, 'draining');
  st.events.flowStopAt = t0 + 98_000;
  const d = C.stageTiming(st, t0 + 99_000);
  assert.equal(d.phase, 'drained');
  near(d.actualHoldSec, 31);
  near(d.drawdownSec, 55);
  // brew-clock hold (V3.2: until 2:00)
  const v32 = { holdSec: null, holdUntilBrewClockSec: 120, events: { pourEndAt: t0 + 20_000 } };
  near(C.stageTiming(v32, t0 + 30_000, t0).holdRemainingSec, 90);
});

test('P11 three-cup budget: impossible reservation shows exact shortfall', () => {
  const r = C.checkReservations({ E: 23, M: 80, L: 40 }, [{ grams: { M: 30 } }, { grams: { M: 30 } }, { grams: { M: 30 } }]);
  assert.equal(r.feasible, false);
  near(r.rows.find((x) => x.id === 'M').shortfall, 10);
  const plan = C.planEqualMassCups({ available: { E: 23, M: 80, L: 40 }, cups: [{ label: 'A', returnPercent: { E: 65 } }, { label: 'B', returnPercent: { E: 100 } }], bypassTotal: 45,
    bypassStreams: [{ label: 'room', share: 1 / 3 }, { label: 'hot', share: 2 / 3 }] });
  assert.ok(plan.ok);
  near(plan.plan[0].finalMass, plan.plan[1].finalMass);
  near(plan.plan[0].grams.E, 11.5 * 0.65);
  near(plan.plan[0].compensationWater, 11.5 * 0.35);
  near(plan.plan[0].bypass[0].grams + plan.plan[0].bypass[1].grams, 22.5);
});

test('P12 temperature: identical temperatures mix to the same; missing never guessed', () => {
  const rng = C.mulberry32(12);
  for (let i = 0; i < 500; i++) {
    const T = 20 + rng() * 70;
    const r = C.mixTemperature({ streams: [{ grams: rng() * 100, tempC: T }, { grams: 1 + rng() * 50, tempC: T }], vessel: { heatCapacityJPerK: rng() * 300, tempC: T } });
    near(r.tempC, T, 1e-9);
  }
  const miss = C.mixTemperature({ streams: [{ grams: 100, tempC: null, label: 'coffee' }, { grams: 30, tempC: 90 }] });
  assert.equal(miss.tempC, null);
  assert.deepEqual(miss.missing, ['coffee']);
});

test('P13 provenance: a scenario result can never export as measured', async () => {
  const inp = goldenInput();
  inp.fractions = inp.fractions.map((f) => ({ ...f, concentration: { value: null, provenance: C.PROV.MISSING } }));
  inp.scenario = { yieldPercent: 18, weights: { E: 1, M: 1, L: 1 } };
  const r = C.evaluateCup(inp);
  assert.notEqual(r.mode, C.MODE.MEASURED);
  assert.equal(r.strength.provenance, C.PROV.SCENARIO);
  const s = { id: 's', createdAt: 0, dose: { valueGrams: 15 }, recipe: { name: 'x' },
    fractions: golden.input.fractions.map((f) => ({ id: f.id, collected: { valueGrams: f.collected, provenance: 'observed_manual' }, transactions: [] })),
    cups: [{ id: 'c', allocations: [{ fractionId: 'M', grams: 80 }], bypass: [] }],
    scenario: { enabled: true, yieldPercent: 18, weights: { E: 1, M: 1, L: 1 } } };
  const csv = C.sessionsToCSV([s]);
  assert.ok(!/measured_tds/.test(csv.split('\r\n').slice(1).join('\n')));
  assert.ok(/scenario/.test(csv));
});

test('P14 persistence: export → validate → import is lossless; tampering is rejected', async () => {
  const sessions = [{ id: 'a', schemaVersion: 1, dose: { valueGrams: 15, provenance: 'observed_manual' }, fractions: [{ id: 'E', collected: { valueGrams: 23.4, provenance: 'observed_manual', recordedAt: 1 } }], notes: 'ünïcødé "quoted"\nline' }];
  const exp = await C.buildExport({ sessions, legacy: [{ raw: { anything: [1, 2] } }] }, 'web', '1.0.0');
  const text = JSON.stringify(exp, null, 2);
  const back = JSON.parse(text);
  const v = await C.validateImport(back);
  assert.ok(v.ok, v.problems.join('; '));
  assert.deepEqual(back.payload.sessions, sessions);
  back.payload.sessions[0].dose.valueGrams = 16;
  assert.equal((await C.validateImport(back)).ok, false);
  const future = JSON.parse(text); future.schemaVersion = 99;
  assert.equal((await C.validateImport(future)).ok, false);
  assert.equal((await C.validateImport({ some: 'legacy' })).legacy, true);
  const m = C.planMerge(sessions, [sessions[0], { ...sessions[0], notes: 'changed' }, { id: 'b' }]);
  assert.equal(m.add.length, 1); assert.equal(m.skip.length, 1); assert.equal(m.conflicts.length, 1);
});

test('final-mass discrepancy blocks strength until reconciled', () => {
  const base = goldenInput();
  const r = C.evaluateCup({ ...base, measuredFinalMass: 175 });
  assert.equal(r.masses.finalMassStatus, 'discrepancy');
  assert.equal(r.strength, null);
  const ok = C.evaluateCup({ ...base, measuredFinalMass: 180.1 });
  assert.equal(ok.masses.finalMassStatus, 'consistent');
  assert.ok(ok.strength);
  // within tolerance the weighed cup is kept, never replaced by the sum of logged parts; the gap stays visible
  near(ok.masses.finalMass, 180.1, 1e-12);
  near(ok.masses.modelMass, 179.95);
  near(ok.masses.discrepancyGrams, 0.15, 1e-9);
  near(ok.solids.solidsDelivered, 1.819);                                   // solids come from the fractions, not the scale
  near(ok.strength.cupTdsPercent, 100 * 1.819 / 180.1, 1e-9);
  const read = C.evaluateCup({ ...base, measuredFinalMass: 180.1, measuredCupTds: 0.0111 });
  near(read.measuredCup.solidsGrams, 180.1 * 0.0111, 1e-9);                   // the cup's solids from the weighed mass
  const spill = C.evaluateCup({ ...base, measuredFinalMass: 170, reconciliation: { type: 'cup-loss' } });
  near(spill.masses.finalMass, 170);
  near(spill.strength.cupTdsPercent, golden.expected.cupTdsPercent, 1e-9); // spilling mixed coffee keeps strength
  assert.ok(spill.solids.solidsDelivered < 1.819);
  const evap = C.evaluateCup({ ...base, measuredFinalMass: 170, reconciliation: { type: 'evaporation' } });
  near(evap.solids.solidsDelivered, 1.819);
  assert.ok(evap.strength.cupTdsPercent > golden.expected.cupTdsPercent);
  const wrong = C.evaluateCup({ ...base, measuredFinalMass: 170, reconciliation: { type: 'unlogged-water' } });
  assert.equal(wrong.strength, null);
});

test('measured cup TDS gives a residual against the fraction prediction', () => {
  const r = C.evaluateCup({ ...goldenInput(), measuredCupTds: 0.0105 });
  near(r.measuredCup.residualPercentPoints, 1.05 - golden.expected.cupTdsPercent);
});

test('bypass path is vertical on the served-yield chart; early-return path moves both axes', () => {
  const p = C.bypassPath({ solidsDelivered: 1.819, doseGrams: 15, baseMassWithoutBypass: 134.95, bypassFrom: 0, bypassTo: 90 });
  assert.ok(p.every((q) => Math.abs(q.x - p[0].x) < 1e-12));
  assert.ok(p[p.length - 1].y < p[0].y);
  const e = C.earlyReturnPath({ doseGrams: 15, availableE: 23, cE: 0.02, otherSolids: 1.52, otherMass: 165 });
  assert.ok(e[e.length - 1].x > e[0].x);
});

test('blinding and preference summary', () => {
  const rng = C.mulberry32(9);
  const codes = C.blindCodes(4, rng);
  assert.equal(new Set(codes).size, 4);
  assert.ok(codes.every((c) => /^\d{3}$/.test(c)));
  const s = C.preferenceSummary([{ preferred: 'B' }, { preferred: 'B' }, { preferred: 'A' }, { preferred: 'B' }, { preferred: 'none' }]);
  assert.equal(s.sentence, 'B preferred in 3 of 4 decided trials (1 no preference).');
  near(s.twoSidedSignTestP, 2 * (5 / 16), 1e-12);
  near(C.binomialTailAtLeast(3, 3, 1 / 3), 1 / 27, 1e-12);
});

test('canonical JSON vectors (shared with Swift)', async () => {
  for (const v of vectors.numbers) assert.equal(C.canonicalJSON(v.value), v.canonical);
  assert.equal(C.canonicalJSON(vectors.object), vectors.objectCanonical);
  assert.equal(await C.sha256Hex(vectors.objectCanonical), vectors.objectSha256);
  assert.throws(() => C.canonicalJSON({ a: NaN }));
});

test('recipes: V4.2 template matches the dossier protocol', () => {
  const v = C.RECIPES.find((r) => r.id === 'v4.2');
  assert.deepEqual(v.stages.map((s) => [s.waterGrams, s.holdSec]), [[60, 30], [80, 120], [40, 30]]);
  assert.equal(v.doseGrams, 15);
  assert.equal(v.blend.E.value, 65);
  assert.deepEqual(v.bypass.map((b) => b.grams), [15, 30]);
  const contact = v.stages.reduce((a, s) => a + s.waterGrams, 0);
  assert.equal(contact, 180);
  assert.equal(contact + 45, 225);
});

// ------------------------------------------------ theoretical stagewise model
function modelSession({ hold = [30, 120, 30], collected = [23, 80, 40], kinds = ['closed', 'closed', 'closed'] } = {}) {
  const t0 = 1.7e12;
  const ids = ['E', 'M', 'L'], water = [60, 80, 40];
  let t = t0;
  const stages = ids.map((id, i) => {
    const pourEndAt = t + 12e3; const valveOpenAt = pourEndAt + hold[i] * 1000; const flowStopAt = valveOpenAt + 30e3;
    t = flowStopAt + 20e3;
    return { id, label: id, kind: kinds[i], waterTarget: water[i], events: { pourEndAt, valveOpenAt, flowStopAt } };
  });
  return {
    dose: { valueGrams: 15, provenance: 'observed_manual' }, stages,
    fractions: ids.map((id, i) => ({ id, stageId: id, collected: { valueGrams: collected[i] }, transactions: [] })),
    cups: [{ id: 'c', allocations: [{ fractionId: 'E', grams: collected[0] * 0.65 }, { fractionId: 'M', grams: collected[1] }, { fractionId: 'L', grams: collected[2] }], bypass: [{ grams: 15 }, { grams: 30 }] }]
  };
}

test('model reduces to Liang 2021 equilibrium (eq. 11) for one long immersion', () => {
  const D = 15, W = 225, t0 = 1e12;
  const input = { doseGrams: D, stages: [{ id: 'S', label: 'S', waterGrams: W, pourEndAt: t0, valveOpenAt: t0 + 3 * 3600e3, flowStopAt: t0 + 3 * 3600e3, fractions: [{ id: 'S', collected: 100 }] }] };
  const p = C.MODEL.central;
  const sim = C.simulateStages(input, p);
  const R = W / D;
  near(sim.concentrations.S, p.eEq / (R + p.eEq), 1e-9);              // TDS = K·Emax / (R + K·Emax)
  assert.ok(Math.abs(100 * sim.concentrations.S - 1.36) < 0.1);       // Liang measured 1.36 ± 0.09 % at R = 15
});

test('model reduces to the universal brewing curve for one immersion', () => {
  const D = 20, W = 100, t0 = 1e12;
  for (const tSec of [0, 30, 120, 600]) {
    const input = { doseGrams: D, stages: [{ id: 'S', label: 'S', waterGrams: W, pourEndAt: t0, valveOpenAt: t0 + tSec * 1000, flowStopAt: t0 + tSec * 1000, fractions: [{ id: 'S', collected: 10 }] }] };
    const p = C.MODEL.central;
    const sim = C.simulateStages(input, p);
    const K = p.eEq / C.MODEL.emax, eqMass = K * C.MODEL.emax * D;
    const dissolved = p.rinse * eqMass + (eqMass - p.rinse * eqMass) * (1 - Math.exp(-p.kPerMin * tSec / 60));
    near(sim.concentrations.S, dissolved / (W + dissolved), 1e-12);
  }
});

test('model conserves extractable solubles and never lets water add solids', () => {
  const s = modelSession();
  const mi = C.modelInputFromSession(s);
  assert.ok(mi.ok, mi.reasons.join('; '));
  for (const p of C.modelGrid()) {
    const sim = C.simulateStages(mi.input, p);
    near(sim.drainedSolids + sim.remainingExtractable, C.MODEL.emax * 15, 1e-9);
    assert.ok(sim.residualDissolved >= 0 && sim.remainingExtractable >= sim.residualDissolved);
  }
  const est = C.modelCupEstimate(s, C.cupInputFromSession(s, 'c'));
  const more = JSON.parse(JSON.stringify(s)); more.cups[0].bypass.push({ grams: 50, tempC: 99 });
  const est2 = C.modelCupEstimate(more, C.cupInputFromSession(more, 'c'));
  near(est2.central.solidsInCup, est.central.solidsInCup, 1e-12);
  assert.ok(est2.central.cupTdsPercent < est.central.cupTdsPercent);
});

test('model is monotonic in rate and equilibrium yield; E > M > L for V4.2 timings', () => {
  const mi = C.modelInputFromSession(modelSession()).input;
  const base = C.simulateStages(mi, C.MODEL.central);
  const faster = C.simulateStages(mi, { ...C.MODEL.central, kPerMin: 0.5 });
  const richer = C.simulateStages(mi, { ...C.MODEL.central, eEq: 0.24 });
  for (const id of ['E', 'M', 'L']) {
    assert.ok(faster.concentrations[id] >= base.concentrations[id]);
    assert.ok(richer.concentrations[id] > base.concentrations[id]);
  }
  assert.ok(base.concentrations.E > base.concentrations.M && base.concentrations.M > base.concentrations.L);
  const longer = C.simulateStages(C.modelInputFromSession(modelSession({ hold: [30, 240, 30] })).input, C.MODEL.central);
  assert.ok(longer.concentrations.M > base.concentrations.M);
});

test('every model point for a cup lies on its mass-exact ratio line; range brackets the central estimate', () => {
  const s = modelSession();
  const est = C.modelCupEstimate(s, C.cupInputFromSession(s, 'c'));
  assert.ok(est.ok);
  assert.equal(est.provenance, C.PROV.MODEL);
  near(est.central.cupTdsPercent / est.central.servedYieldPercent, 15 / 179.95, 1e-12);
  for (const k of ['cupTdsPercent', 'servedYieldPercent', 'recoveredYieldPercent', 'groundsExtractionPercent']) {
    assert.ok(est.range[k][0] <= est.central[k] && est.central[k] <= est.range[k][1], k);
  }
  assert.ok(est.central.groundsExtractionPercent >= est.central.recoveredYieldPercent);
  assert.equal(est.runs, 27);
});

test('model refuses what it cannot represent', () => {
  const open = modelSession({ kinds: ['closed', 'open', 'closed'] });
  assert.equal(C.modelCupEstimate(open, C.cupInputFromSession(open, 'c')).ok, false);
  const missing = modelSession(); delete missing.stages[1].events.valveOpenAt;
  assert.equal(C.modelInputFromSession(missing).ok, false);
  const absurd = modelSession({ collected: [80, 80, 40] });       // more out of E than the 60 g poured
  const est = C.modelCupEstimate(absurd, C.cupInputFromSession(absurd, 'c'));
  assert.equal(est.ok, false);
  assert.match(est.reasons.join(' '), /exceeds/);
  const nominal = modelSession(); nominal.dose.provenance = 'nominal';
  assert.ok(C.modelInputFromSession(nominal).assumptions.some((a) => /Dose/.test(a)));
});

test('model fixture matches (shared with Swift)', () => {
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'model.json'), 'utf8'));
  const est = C.modelCupEstimate(fx.session, C.cupInputFromSession(fx.session, fx.session.cups[0].id));
  near(est.central.cupTdsPercent, fx.expected.central.cupTdsPercent, 1e-12);
  near(est.range.cupTdsPercent[0], fx.expected.range.cupTdsPercent[0], 1e-12);
  near(est.range.cupTdsPercent[1], fx.expected.range.cupTdsPercent[1], 1e-12);
  assert.ok(est.assumptions.some((a) => /Early: water taken as the 60 g target/.test(a)));
  assert.ok(!est.assumptions.some((a) => /Middle: water/.test(a)));
});

// ------------------------------------------------ expected taste
test('taste directions follow the published maps', () => {
  const at = (tds, pe) => Object.fromEntries(C.expectedTaste({ tds, pe }).items.map((i) => [i.id, i.index]));
  const centre = at(1.25, 20);
  for (const id of ['sour', 'citrus', 'teaFloral', 'body', 'bitter', 'astringent', 'roast']) near(centre[id], 0, 1e-12);
  const strong = at(1.5, 20), weak = at(1.0, 20);
  for (const id of ['bitter', 'astringent', 'body', 'sour', 'citrus', 'roast']) assert.ok(strong[id] > weak[id], id);   // rise with TDS
  for (const id of ['sweet', 'teaFloral']) assert.ok(strong[id] < weak[id], id);                                      // fall with TDS
  const lowPE = at(1.25, 16), highPE = at(1.25, 24);
  assert.ok(lowPE.sour > highPE.sour && lowPE.citrus > highPE.citrus);       // sour/citrus fall with extraction
  assert.ok(lowPE.teaFloral < highPE.teaFloral && lowPE.bitter < highPE.bitter);
  assert.ok(at(1.25, 18).sweet > at(1.25, 24).sweet && at(1.25, 18).sweet > at(1.25, 14).sweet);   // sweet peaks near 18 %
  // TDS outweighs extraction (Batali 2020): one half-range of TDS moves sour more than one half-range of PE
  assert.ok(Math.abs(at(1.5, 20).sour) > Math.abs(at(1.25, 16).sour));
});

test('taste flags extrapolation and reports agreement honestly', () => {
  const r = C.expectedTaste({ tds: 1.05, pe: 13.9, runs: [{ tds: 0.8, pe: 11 }, { tds: 1.6, pe: 22 }] });
  assert.ok(r.flags.some((f) => /16–24 %/.test(f)));
  assert.ok(!r.flags.some((f) => /1\.0–1\.5 %/.test(f)));
  const bitter = r.items.find((i) => i.id === 'bitter');
  assert.equal(bitter.total, 2);
  assert.equal(bitter.confidence, 'uncertain');          // one variant says more, one says less
  assert.match(r.headline, /^Central estimate/);
  assert.equal(C.expectedTaste({ tds: null, pe: 20 }).ok, false);
});

test('expected taste from the model fixture; reserved E noted; brew-to-brew comparison', () => {
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'model.json'), 'utf8'));
  const inp = C.cupInputFromSession(fx.session, fx.session.cups[0].id);
  const est = C.modelCupEstimate(fx.session, inp);
  const ex = C.expectedTasteForEstimate(est, inp);
  assert.ok(ex.ok);
  assert.equal(ex.items[0].total, 27);
  assert.match(ex.design, /held back \d+ % of E/);
  assert.deepEqual(ex.items.map((i) => i.word), fx.expectedTaste.words);
  const same = C.compareWithPrevious(ex, ex);
  assert.ok(same.changed.length === 0 && /essentially the same/.test(same.sentence));
  const stronger = C.expectedTaste({ tds: ex.tds + 0.2, pe: ex.pe });
  const cmp = C.compareWithPrevious(stronger, ex);
  assert.ok(cmp.items.find((i) => i.id === 'bitter').word.includes('more'));
  assert.ok(cmp.items.find((i) => i.id === 'sweet').word.includes('less'));
});

test('tasted vs expected: clean finish is the inverse of astringency; personal baseline after 3 brews', () => {
  const ex = C.expectedTaste({ tds: 0.95, pe: 20 });          // weak → less astringent → cleaner finish expected
  const astr = ex.items.find((i) => i.id === 'astringent');
  assert.ok(astr.dir < 0);
  const c1 = C.compareTasting(ex, { intensity: { finish: 5 } }, []);
  assert.equal(c1.find((x) => x.id === 'astringent').verdict, 'as expected');
  assert.equal(c1[0].baselineKind, 'scale midpoint');
  const hist = [{ intensity: { finish: 5 } }, { intensity: { finish: 5 } }, { intensity: { finish: 5 } }];
  const c2 = C.compareTasting(ex, { intensity: { finish: 5 } }, hist);
  assert.equal(c2[0].baselineKind, 'your mean of 3');
  assert.equal(c2[0].verdict, 'in between');                 // same as your usual
});

// ---------------------------------------------------------------- DiFluid R2
// Frames copied from DiFluid's own protocol document (difluid-sdk-demo, docs/protocolR2.md, MIT licence).
const hex = (s) => s.trim().split(/\s+/).map((x) => parseInt(x, 16));
const R2_DOC = {
  serial: ['DF DF 00 00 06 00 36 38 42 36 42 EC', 'DF DF 00 00 06 01 33 32 34 31 37 C6', 'DF DF 00 00 06 02 42 30 30 30 30 C8'],
  model: 'DF DF 00 01 08 44 46 54 2D 52 31 30 32 B7',
  firmware: 'DF DF 00 02 04 54 30 30 33 AB',
  single: ['DF DF 03 00 03 00 0B 00 CF', 'DF DF 03 00 03 00 00 00 C4', 'DF DF 03 00 06 01 03 17 03 14 01 FA', 'DF DF 03 00 07 02 00 4F 00 02 09 3D 61'],
  average: ['DF DF 03 01 03 00 04 00 C9',
    'DF DF 03 01 03 00 05 00 CA', 'DF DF 03 01 06 01 03 20 03 1C 01 0C', 'DF DF 03 01 07 02 FF F9 00 02 08 A6 73', 'DF DF 03 01 07 03 FF F9 FF FF E4 44 EA', 'DF DF 03 01 07 04 03 21 03 1B 01 03 13',
    'DF DF 03 01 03 00 05 00 CA', 'DF DF 03 01 06 01 03 1F 03 1B 01 0A', 'DF DF 03 01 07 02 FF F9 00 02 08 A6 73', 'DF DF 03 01 07 03 FF F9 FF FF E4 44 EA', 'DF DF 03 01 07 04 03 1F 03 1B 02 03 12',
    'DF DF 03 01 03 00 05 00 CA', 'DF DF 03 01 06 01 03 1F 03 1B 01 0A', 'DF DF 03 01 07 02 FF FA 00 02 08 A9 77', 'DF DF 03 01 07 03 FF F9 FF FF E4 44 EA', 'DF DF 03 01 07 04 03 1F 03 1B 03 03 13',
    'DF DF 03 01 03 00 06 00 CB'],
  commands: { 'DF DF 00 00 00 BE': () => C.R2_COMMANDS.serial(), 'DF DF 00 01 00 BF': () => C.R2_COMMANDS.model(), 'DF DF 00 02 00 C0': () => C.R2_COMMANDS.firmware(),
    'DF DF 03 00 00 C1': () => C.R2_COMMANDS.singleTest(), 'DF DF 03 01 01 03 C6': () => C.R2_COMMANDS.averageTest(3), 'DF DF 01 03 01 01 C4': () => C.r2Frame(1, 3, [1]) }
};
const feed = (frames) => { const p = C.r2Parser(); const s = C.r2Session(); const ev = []; for (const f of frames) for (const fr of p.push(hex(f))) ev.push(...s.frame(fr)); return ev; };

test('R2: command frames and checksums match the DiFluid document', () => {
  for (const [want, make] of Object.entries(R2_DOC.commands)) assert.deepEqual(make(), hex(want), want);
  const all = [...R2_DOC.serial, R2_DOC.model, R2_DOC.firmware, ...R2_DOC.single, ...R2_DOC.average];
  const p = C.r2Parser();
  for (const f of all) { const out = p.push(hex(f)); assert.equal(out.length, 1, f); assert.ok(out[0].ok, f); }
});

test('R2: parser survives split, joined and corrupted notifications', () => {
  const p = C.r2Parser();
  const a = hex(R2_DOC.single[2]), b = hex(R2_DOC.single[3]);
  assert.equal(p.push(a.slice(0, 4)).length, 0);
  const joined = p.push([...a.slice(4), ...b, 0x00, 0x13]);         // rest of a, all of b, then junk
  assert.deepEqual(joined.map((x) => x.ok), [true, true]);
  const bad = b.slice(); bad[7] ^= 0x01;
  const out = C.r2Parser().push(bad);
  assert.equal(out[0].ok, false); assert.equal(out[0].error, 'checksum mismatch');
});

test('R2: device info decodes to the documented strings', () => {
  const ev = feed([...R2_DOC.serial, R2_DOC.model, R2_DOC.firmware]);
  const info = Object.fromEntries(ev.filter((e) => e.type === 'info').map((e) => [e.key, e.value]));
  assert.deepEqual(info, { serial: '68B6B32417B0000', model: 'DFT-R102', firmware: 'T003' });
});

test('R2: single test → one reading, °F converted to °C', () => {
  const ev = feed(R2_DOC.single);
  assert.deepEqual(ev.map((e) => e.type), ['started', 'reading', 'done']);
  const r = ev[1];
  assert.equal(r.tdsPercent, 0.79);
  assert.equal(r.refractiveIndex, 1.33437);
  assert.ok(Math.abs(r.prismTempC - (79.1 - 32) * 5 / 9) < 1e-9);
  assert.ok(Math.abs(r.sampleTempC - (78.8 - 32) * 5 / 9) < 1e-9);
});

test('R2: average test → three readings, progress, one done; signed TDS, implausible RI dropped', () => {
  const ev = feed(R2_DOC.average);
  const reads = ev.filter((e) => e.type === 'reading');
  assert.deepEqual(reads.map((r) => r.tdsPercent), [-0.07, -0.07, -0.06]);
  assert.deepEqual(ev.filter((e) => e.type === 'progress').map((e) => `${e.count}/${e.total}`), ['1/3', '2/3', '3/3']);
  const done = ev.filter((e) => e.type === 'done');
  assert.equal(done.length, 1);
  assert.equal(done[0].average.tdsPercent, -0.07);
  assert.equal(done[0].average.refractiveIndex, null);              // 0xFFFFE444 is not a refractive index
});

test('R2: error frames become readable messages', () => {
  const p = C.r2Parser(); const s = C.r2Session();
  const ev = p.push(C.r2Frame(3, 254, [2, 3])).flatMap((f) => s.frame(f));
  assert.equal(ev[0].type, 'error'); assert.match(ev[0].message, /no liquid/);
  // Calibration responds like a single test; success reports 0.00 % (protocolR2.md, "Calibration Respond").
  const toHex = (b) => b.map((x) => x.toString(16).padStart(2, '0')).join(' ');
  const cal = feed([C.r2Frame(3, 2, [0, 12, 0]), C.r2Frame(3, 2, [1, 0, 0xf5, 0, 0xf0, 0]), C.r2Frame(3, 2, [2, 0, 0, 0, 2, 0x08, 0xa6])].map(toHex));
  assert.deepEqual(cal.map((e) => e.type), ['started', 'calibrated']);
  assert.equal(cal[1].ok, true); assert.ok(Math.abs(cal[1].sampleTempC - 24.0) < 1e-9);
});

test('R2: reading summary, flags and stored record', () => {
  const a = C.refractometerSummary([1.42, 1.43, 1.41]);
  assert.ok(Math.abs(a.mean - 1.42) < 1e-12); assert.ok(Math.abs(a.sd - 0.01) < 1e-12); assert.deepEqual(a.flags, []);
  assert.ok(Math.abs(a.uncertaintyPercent - Math.sqrt(0.03 ** 2 + (0.01 / Math.sqrt(3)) ** 2)) < 1e-12);
  assert.equal(C.refractometerSummary([1.40, 1.46]).flags.length, 1);              // spread beyond ±0.02
  assert.match(C.refractometerSummary([1.40], { sampleTempC: 55 }).flags[0], /20–40 °C/);
  assert.match(C.refractometerSummary([-0.02]).flags[0], /Zero the R2/);
  const rec = C.refractometerRecord({ values: [1.42, 1.43, 1.41], mode: 'single', origin: 'manual', sampleTempC: 24.5, sampleGrams: null, serial: '' }, 1000);
  assert.ok(Math.abs(rec.value - 0.0142) < 1e-15);
  assert.equal(rec.provenance, 'measured_tds');
  assert.deepEqual(Object.keys(rec.reading).sort(), ['device', 'mode', 'origin', 'sampleTempC', 'tdsPercent']);  // no nulls, no empty strings
  assert.ok(!JSON.stringify(rec).includes('null'));
  assert.equal(C.extractionUncertainty(0.03, 180, 15), 0.36);
});

test('R2: cup reading checked against its measured fractions by mass balance', () => {
  const base = { doseGrams: 15, fractions: [
    { id: 'E', collected: 23, concentration: { value: 0.028, provenance: 'measured_tds' } },
    { id: 'M', collected: 80, concentration: { value: 0.013, provenance: 'measured_tds' } },
    { id: 'L', collected: 40, concentration: { value: 0.006, provenance: 'measured_tds' } }],
    selected: { E: 14.95, M: 80, L: 40 }, bypass: [{ grams: 45 }] };
  const predicted = 100 * (14.95 * 0.028 + 80 * 0.013 + 40 * 0.006) / 179.95;
  const ok = C.refractometerCheck(C.evaluateCup({ ...base, measuredCupTds: predicted / 100 + 0.0002 }));
  assert.ok(Math.abs(ok.predictedTdsPercent - predicted) < 1e-12); assert.equal(ok.within, true);
  const high = C.refractometerCheck(C.evaluateCup({ ...base, measuredCupTds: predicted / 100 + 0.0012 }));
  assert.equal(high.within, false); assert.match(high.message, /higher/);
  assert.equal(C.refractometerCheck(C.evaluateCup({ ...base, measuredCupTds: null })), null);
});

test('R2: expected taste uses readings when they exist', () => {
  const d = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'web-export-r2.json'), 'utf8'));
  const s = d.export.payload.sessions[0];
  const all = C.expectedTasteForSession(s, s.cups[0].id);
  assert.equal(all.source, 'measured');
  assert.match(all.headline, /^From your refractometer readings/);
  assert.ok(Math.abs(all.tds - 1.26) < 1e-12);                                   // the direct cup reading
  // whole-brew extraction anchored to the cup reading: the cup's own extraction plus the measured held-back solids
  const ev = C.evaluateCup(C.cupInputFromSession(s, s.cups[0].id));
  const held = ev.strength.recoveredYieldPercent - ev.strength.servedYieldPercent;
  assert.ok(held >= 0);
  assert.ok(Math.abs(all.pe - (ev.measuredCup.servedYieldPercent + held)) < 1e-9);
  assert.ok(all.pe >= ev.measuredCup.servedYieldPercent - 1e-9, 'the whole brew never extracts less than the cup it contains');
  const r = C.brewResult(s, s.cups[0].id);
  // the result card's yield leaves out the R2 sample (it can't be returned); the whole brew counts it
  const sampled = s.fractions.reduce((a, f) => a + (ev.masses.perFraction.find((x) => x.id === f.id).collected - ev.masses.perFraction.find((x) => x.id === f.id).available) * (f.concentration.value || 0), 0);
  assert.ok(Math.abs(all.pe - r.grounds.percent - 100 * sampled / 15) < 1e-6, 'expected taste and the result card differ only by the R2 sample');
  const cupOnly = JSON.parse(JSON.stringify(s));
  cupOnly.fractions.forEach((f) => { f.concentration = { value: null, provenance: 'missing' }; });
  const c = C.expectedTasteForSession(cupOnly, cupOnly.cups[0].id);
  assert.equal(c.source, 'measured-cup'); assert.ok(Math.abs(c.tds - 1.26) < 1e-12);
  const none = JSON.parse(JSON.stringify(cupOnly)); none.cups[0].measuredCupTds = null;
  const m = C.expectedTasteForSession(none, none.cups[0].id);
  const inp = C.cupInputFromSession(none, none.cups[0].id);
  assert.equal(m.source, 'model');
  assert.equal(m.headline, C.expectedTasteForEstimate(C.modelCupEstimate(none, inp), inp).headline);
});

// ------------------------------------------------------------ percolation
const PERC = () => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'percolation.json'), 'utf8'));
const lcBench = (stopS, bevG) => { const T = 1e12; return { doseGrams: 20, stages: [], percolation: { startAt: T, pourEndAt: T + 120000, flowStopAt: T + stopS * 1000, waterGrams: 300,
  retentionGPerG: (300 - bevG) / 20, pours: [{ startAt: T, endAt: T + 15000, grams: 60 }, { startAt: T + 30000, endAt: T + 70000, grams: 120 }, { startAt: T + 80000, endAt: T + 120000, grams: 120 }],
  switches: [], fractions: [{ id: 'C', collected: bevG }] } }; };

test('percolation: reproduces Lee & Chang 2026 medium grind; coarse and fine land on the right side', () => {
  const pc = C.MODEL.percolation.central;
  const tds = (stop, bev, k) => 100 * C.simulatePercolation(lcBench(stop, bev), { ...pc, kPerMin: k }).concentrations.C;
  assert.ok(Math.abs(tds(203, 258, pc.kPerMin) - 1.45) < 0.01);                              // calibration point
  const coarse = tds(175, 263, pc.kPerMin * (1010.1 / 1814.6) ** 2), fine = tds(258, 250, pc.kPerMin * (1010.1 / 592.1) ** 2);
  assert.ok(coarse < 1.45 && fine > 1.45);                                                   // direction (measured 1.17 / 1.64)
  assert.ok(Math.abs(coarse - 1.17) < 0.15 && Math.abs(fine - 1.64) < 0.2);                  // magnitude, out of sample
  const all = C.modelGrid(true).map((p) => 100 * C.simulatePercolation(lcBench(203, 258), p).concentrations.C);
  assert.ok(Math.min(...all) < 1.17 && Math.max(...all) > 1.64);                             // the range spans all three grinds
});

test('percolation: conserves solubles and returns every logged gram to its fraction', () => {
  const fx = PERC();
  for (const p of C.modelGrid(true)) {
    const r = C.simulatePercolation(fx.input, p);
    assert.ok(Math.abs(r.drainedSolids + r.remainingExtractable - C.MODEL.emax * fx.input.doseGrams) < 1e-9);
    assert.ok(r.issues.length === 0);
  }
  const r = C.simulatePercolation(fx.input, C.MODEL.percolation.central);
  assert.ok(r.concentrations.E > 2 * r.concentrations.M && r.concentrations.E > 2 * r.concentrations.L);   // early drips most concentrated
  for (const [k, v] of Object.entries(fx.central.concentrations)) assert.ok(Math.abs(r.concentrations[k] - v) < 1e-15);
});

test('percolation: HyTrac session is estimated in percolation mode on its exact ratio line', () => {
  const s = PERC().session;
  const est = C.modelCupEstimate(s, C.cupInputFromSession(s, s.cups[0].id));
  assert.ok(est.ok); assert.equal(est.mode, 'percolation'); assert.equal(est.runs, 27);
  assert.ok(est.range.cupTdsPercent[0] < est.central.cupTdsPercent && est.central.cupTdsPercent < est.range.cupTdsPercent[1]);
  assert.ok(Math.abs(est.central.cupTdsPercent - est.central.servedYieldPercent * est.ratioSlope) < 1e-12);
  const ex = C.expectedTasteForSession(s, s.cups[0].id);
  assert.equal(ex.source, 'model'); assert.ok(ex.items.length === 8);
});

test('percolation: stage timing has no hold and no valve', () => {
  const st = { kind: 'percolation', events: {} };
  assert.deepEqual(C.stageTiming(st, 1000, null), { phase: 'pour', started: false });
  st.events.pourStartAt = 1000;
  assert.equal(C.stageTiming(st, 31000, null).elapsedSec, 30);
  st.events.pourEndAt = 81000;
  const d = C.stageTiming(st, 91000, null); assert.equal(d.phase, 'draining'); assert.equal(d.drainElapsedSec, 10);
  st.events.flowStopAt = 151000;
  const z = C.stageTiming(st, 999999, null); assert.equal(z.phase, 'drained'); assert.equal(z.drawdownSec, 70); assert.equal(z.brewSec, 150);
});

test('percolation: incomplete logs are refused, not guessed', () => {
  const s = JSON.parse(JSON.stringify(PERC().session));
  s.stages[0].vesselSwitches = s.stages[0].vesselSwitches.slice(0, 1);
  const mi = C.modelInputFromSession(s);
  assert.equal(mi.ok, false); assert.match(mi.reasons[0], /2 vessel switches expected, 1 logged/);
});

test('TIMEMORE frames: the web parser decodes the same reference frames as the native driver', () => {
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'timemore-frames.json'), 'utf8'));
  assert.equal(C.crc16Modbus([...Buffer.from('123456789')]), 0x4b37);
  assert.equal(C.crc16Cms([...Buffer.from('123456789')]), 0xaee7);
  for (const f of fx.frames) {
    const p = C.timemoreParser();
    const bytes = f.hex.match(/../g).map((x) => parseInt(x, 16));
    const out = [...p.push(bytes.slice(0, 5)), ...p.push(bytes.slice(5))];          // fragmented on purpose
    assert.equal(out.length, 1, f.hex); assert.equal(out[0].variant, f.variant);
    const w = C.timemoreWeight(out[0]);
    if (f.expect.cmd === 1 && f.expect.opcode === 1) assert.deepEqual(w, { weightRaw: f.expect.weightRaw, flowRaw: f.expect.flowRaw, timerSec: f.expect.timerSec, overload: f.expect.overload });
  }
  const bad = C.timemoreParser(); bad.push([0xa5, 0x5a, 1, 1, 0, 9, 0, 0, 9, 0x24, 0, 0x0f, 0, 0x2a, 0, 0x00, 0x00]);
  assert.equal(bad.failures > 0, true);
});

// ------------------------------------------------------------------ pour detection (scale traces)
const SIM = require('../tools/pour-sim.js');
const sum = (a) => a.reduce((x, y) => x + y, 0);
const rel = (sc, at) => (at - sc.startedAt) / 1000;

test('pours: HyTrac trace with vessel swaps and a tare — three pours, steps taken out of the total', () => {
  const sc = SIM.hytracScenario();
  const an = C.pourAnalysis(sc);
  assert.ok(an.ok);
  assert.equal(an.pours.length, 3);
  an.pours.forEach((p, i) => {
    const tr = sc.truth[i];
    near(rel(sc, p.startAt), rel(sc, tr.startAt), 0.3, `pour ${i} start`);
    near(rel(sc, p.endAt), rel(sc, tr.endAt), 0.4, `pour ${i} end`);
    near(p.grams, tr.grams, 1.0, `pour ${i} grams`);
  });
  assert.deepEqual(an.steps.map((s) => s.kind), ['lifted', 'placed', 'tare', 'lifted', 'placed']);
  near(an.summary.waterInGrams, 210, 1.5, 'water in');
  near(an.pours[1].meanRate, 4.6, 0.15, 'second pour rate');
  assert.ok(an.pours.every((p) => p.steadinessPercent < 10), 'steady synthetic pours read as steady');
});

test('pours: 300 random brews — every pour found, timed and weighed (property)', () => {
  const rnd = SIM.lcg(20261129);
  const u = (a, b) => a + (b - a) * rnd();
  for (let c = 0; c < 300; c++) {
    const events = []; let t = u(1, 5); const nPours = 1 + Math.floor(rnd() * 5);
    for (let k = 0; k < nPours; k++) {
      const grams = u(10, 100), rate = u(2, 10);
      events.push({ at: t, pour: { grams, rate } });
      t += grams / rate;
      const pause = u(3, 30);
      if (rnd() < 0.5 && pause > 5) {          // a step somewhere in the pause, clear of both pours
        const at = t + 1.5 + rnd() * (pause - 3.5);
        if (rnd() < 0.4) events.push({ at, set: 0 });
        else { const v = u(50, 400); events.push({ at, add: -v, over: u(0, 0.25) }); events.push({ at: at + 1.2, add: v + u(-60, 60), over: u(0, 0.25) }); }
      }
      t += pause;
    }
    const sc = SIM.simulate({ seed: c + 1, events, durationSec: t + 2, start: u(0, 500), jitterMs: u(0, 40) });
    const an = C.pourAnalysis(sc);
    assert.equal(an.pours.length, sc.truth.length, `case ${c}: pours`);
    an.pours.forEach((p, i) => {
      const tr = sc.truth[i];
      assert.ok(Math.abs(rel(sc, p.startAt) - rel(sc, tr.startAt)) <= 0.35, `case ${c} pour ${i}: start ${rel(sc, p.startAt)} vs ${rel(sc, tr.startAt)}`);
      assert.ok(Math.abs(rel(sc, p.endAt) - rel(sc, tr.endAt)) <= 0.5, `case ${c} pour ${i}: end`);
      assert.ok(Math.abs(p.grams - tr.grams) <= Math.max(0.8, 0.02 * tr.grams), `case ${c} pour ${i}: ${p.grams} g vs ${tr.grams} g`);
    });
    const truthTotal = sum(sc.truth.map((p) => p.grams));
    assert.ok(Math.abs(an.summary.waterInGrams - truthTotal) <= 1 + 0.3 * an.steps.length, `case ${c}: water in ${an.summary.waterInGrams} vs ${truthTotal}`);
  }
});

test('pours: a still scale with noise shows no pour; short hesitations stay one pour', () => {
  const still = SIM.simulate({ seed: 5, events: [], durationSec: 60, start: 300, noise: 0.2, jitterMs: 40 });
  assert.equal(C.pourAnalysis(still).pours.length, 0);
  const hes = SIM.simulate({ seed: 6, durationSec: 40, events: [{ at: 2, pour: { grams: 30, rate: 5 } }, { at: 9, pour: { grams: 30, rate: 5 } }] });
  const an = C.pourAnalysis(hes);
  assert.equal(an.pours.length, 1, '1 s hesitation is not a new pour');
  near(an.pours[0].grams, 60, 1);
});

test('pours: live state reports an ongoing pour and its rate', () => {
  const sc = SIM.simulate({ seed: 9, durationSec: 12, events: [{ at: 2, pour: { grams: 200, rate: 6 } }] });
  const an = C.pourAnalysis(sc);
  assert.ok(an.live.pouring && an.pours[0].ongoing);
  near(an.live.rate, 6, 0.6, 'live rate');
  near(an.live.waterIn, 60, 1.5, 'water in so far');
});

test('pours: compared with the HyTrac schedule, lateness and running totals are reported', () => {
  const sc = SIM.hytracScenario({ late: -3 });
  const an = C.pourAnalysis(sc);
  const r = C.RECIPES.find((x) => x.id === 'hytrac-p1');
  const vs = C.pourVsPulses(an, { startAt: an.pours[0].startAt, pulses: r.stages[0].pulses });
  assert.equal(vs.rows.filter((x) => x.matched).length, 3);
  near(vs.rows[1].lateSec, -3, 0.4, 'second pour 3 s early');   // started at 35 s vs 3 + 35 = 38 s
  near(vs.rows[1].actualToGrams, 130, 1.5);
  near(vs.rows[2].actualToGrams, 210, 2);
  assert.equal(vs.unmatchedPours, 0);
});

test('pours: assigned to V4.2 stages by time', () => {
  const T = 1795824000000;
  const sc = SIM.simulate({ startedAt: T, seed: 11, durationSec: 280, start: 520, events: [
    { at: 2, pour: { grams: 60, rate: 6 } }, { at: 60, add: -200, over: 0.3 }, { at: 63, add: 190, over: 0.3 },
    { at: 66, pour: { grams: 80, rate: 5 } }, { at: 220, add: -250, over: 0.3 }, { at: 223, add: 185, over: 0.3 }, { at: 226, pour: { grams: 40, rate: 4 } }] });
  const an = C.pourAnalysis(sc);
  const s = { stages: [
    { id: 'E', label: 'Early', kind: 'closed', waterTarget: 60, events: { pourStartAt: T + 2000, pourEndAt: T + 12000, valveOpenAt: T + 42000, flowStopAt: T + 58000 } },
    { id: 'M', label: 'Middle', kind: 'closed', waterTarget: 80, events: { pourStartAt: T + 66000, pourEndAt: T + 82000, valveOpenAt: T + 202000, flowStopAt: T + 218000 } },
    { id: 'L', label: 'Late', kind: 'closed', waterTarget: 40, events: { pourStartAt: T + 226000, pourEndAt: T + 236000, valveOpenAt: T + 266000, flowStopAt: null } }] };
  const by = C.pourByStage(an, s);
  assert.deepEqual(by.map((x) => x.pours), [1, 1, 1]);
  near(by[0].grams, 60, 1); near(by[1].grams, 80, 1); near(by[2].grams, 40, 1);
  near(by[1].meanRate, 5, 0.2);
});

test('pours: the percolation model uses the scale trace instead of the assumed schedule', () => {
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'percolation.json'), 'utf8'));
  const s = JSON.parse(JSON.stringify(fx.session));
  const st = s.stages[0];
  const sc = SIM.hytracScenario();
  const shift = st.events.pourStartAt - sc.truth[0].startAt;     // put the trace on the session's clock
  s.scaleTrace = { startedAt: sc.startedAt + shift, source: 'ble', device: 'test', divisor: 10, verified: true, samples: sc.samples };
  const mi = C.modelInputFromSession(s);
  assert.ok(mi.ok, mi.reasons.join('; '));
  assert.ok(mi.assumptions.some((a) => /from the scale: 3 pours/.test(a)), mi.assumptions.join(' | '));
  assert.ok(!mi.assumptions.some((a) => /about 5 g\/s/.test(a)));
  near(sum(mi.input.percolation.pours.map((p) => p.grams)), mi.input.percolation.waterGrams, 1e-9, 'pours scaled to the water used');
  const est = C.modelCupEstimate(s, C.cupInputFromSession(s, s.cups[0].id));
  assert.ok(est.ok && est.mode === 'percolation');
});

test('scale: divisor confirmed against the display; stable reading needs a quiet second', () => {
  assert.equal(C.inferScaleDivisor(2340, 234.0), 10);
  assert.equal(C.inferScaleDivisor(23400, 234.0), 100);
  assert.equal(C.inferScaleDivisor(2340, 0.5), null, 'too small to tell');
  assert.equal(C.inferScaleDivisor(2340, 200), null, 'no divisor matches');
  const st = []; for (let k = 0; k <= 12; k++) st.push([k * 100, 49.6 + (k % 2) * 0.1]);
  assert.equal(C.stableReading(st, 1250).state, 'stable');
  near(C.stableReading(st, 1250).grams, 49.65, 0.05);
  assert.equal(C.stableReading(st, 4000).state, 'stale');
  const mv = st.map(([t, g], k) => [t, g + k * 0.3]);
  assert.equal(C.stableReading(mv, 1250).state, 'moving');
});

// ------------------------------------------------------------------ end-of-brew result (where the cup sits)
const r2Export = () => { const ex = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'web-export-r2.json'), 'utf8')).export;
  const pl = (typeof ex === 'string' ? JSON.parse(ex) : ex); const p2 = pl.payload || pl; return JSON.parse(JSON.stringify((typeof p2 === 'string' ? JSON.parse(p2) : p2).sessions[0])); };

test('result: the R2 cup reading is the point; zones, mass line and model check follow from it', () => {
  const s = r2Export();
  const r = C.brewResult(s, s.cups[0].id);
  assert.ok(r.ok);
  assert.equal(r.point.source, 'cup');
  near(r.point.tds, 1.26, 1e-12);
  const M = r.line.cupGrams, D = r.line.doseGrams;
  near(r.point.ey, 1.26 * M / D, 1e-9, 'served extraction = TDS × cup ÷ dose');
  near(r.point.uEy, r.point.uTds * M / D, 1e-12);
  assert.equal(r.zones.tds.where, 'inside'); assert.equal(r.zones.ey.where, 'below');
  near(r.zones.ey.by, 18 - r.point.ey, 1e-12);
  near(r.line.eyForClassicStrength[0], 1.15 * M / D, 1e-9);
  assert.equal(r.line.reachesClassicRegion, false, 'at 15 g → ~211 g the classic strengths need 16–19 % … ');
  assert.equal(typeof r.model.residual, 'number'); assert.equal(r.model.inside, true);
});

test('result: blend levers are exact mass balance — returning E matches a full re-evaluation', () => {
  const s = r2Export();
  s.cups[0].measuredCupTds = null;                         // position from the measured fractions
  s.cups[0].measuredFinalMass = null; s.cups[0].reconciliation = null;   // cup mass = logged pours, so a re-evaluation adds E's grams too
  const r = C.brewResult(s, s.cups[0].id);
  assert.equal(r.point.source, 'fractions');
  const lever = r.levers.find((l) => l.id === 'return-E');
  assert.equal(lever.basis, 'measured');
  const inp = C.cupInputFromSession(s, s.cups[0].id);
  const held = r.held.find((h) => h.id === 'E');
  inp.selected = { ...inp.selected, E: inp.selected.E + held.grams };
  const ev = C.evaluateCup(inp);
  near(lever.tds, ev.strength.cupTdsPercent, 1e-9, 'TDS');
  near(lever.ey, ev.strength.servedYieldPercent, 1e-9, 'extraction');
  const strong = r.levers.find((l) => l.id === 'to-classic-strength');
  near(strong.tds, 1.25, 1e-12, 'the water lever lands on 1.25 %');
  near(strong.ey, r.point.ey, 1e-12, 'water never changes extraction');
  const nb = r.levers.find((l) => l.id === 'no-bypass');
  near(nb.ey, r.point.ey, 1e-12); assert.ok(nb.tds > r.point.tds);
  near(r.grounds.percent, lever.ey, 1e-9, 'what the brew yielded = cup + what was held back');
});

test('result: without a reading the model places the cup; history keeps earlier measured cups of the same recipe', () => {
  const a = r2Export();
  const b = JSON.parse(JSON.stringify(a)); b.id = 'b'; b.cups[0].measuredCupTds.value = 0.0121; b.cups[0].blendedAt += 86400000;
  const other = JSON.parse(JSON.stringify(a)); other.id = 'o'; other.recipe.id = 'hytrac-p1';
  const now = JSON.parse(JSON.stringify(a)); now.id = 'now';
  const r = C.brewResult(now, now.cups[0].id, { history: [a, b, other, now] });
  assert.deepEqual(r.history.map((h) => h.sessionId), [a.id, 'b'], 'same recipe only, oldest first, not this brew');
  near(r.historySummary.meanTds, (1.26 + 1.21) / 2, 1e-9);
  near(r.historySummary.vsLast.dTds, 1.26 - 1.21, 1e-9);
  now.cups[0].measuredCupTds = null; now.fractions.forEach((f) => { f.concentration = { value: null, provenance: C.PROV.MISSING }; });
  const m = C.brewResult(now, now.cups[0].id);
  assert.ok(m.ok); assert.equal(m.point.source, 'model'); assert.equal(m.model.residual, null);
  assert.ok(m.levers.every((l) => l.basis === 'model' || l.basis === 'mass balance'));
});

test('classic chart: ratio lines match the printed chart, and every cell has its printed name', () => {
  near(C.classicRatioSlope(55) * 26, 1.607, 0.01, '55 g line meets 26 % at ~1.60 %');
  near(1.6 / C.classicRatioSlope(70), 19.66, 0.05, '70 g line meets 1.60 % at ~19.7 %');
  near(C.classicRatioSlope(45) * 26, 1.286, 0.01, '45 g line meets 26 % at ~1.29 %');
  near(C.classicRatioOf(C.classicRatioSlope(62.5)), 62.5, 1e-9, 'inverse');
  const names = [[1.5, 16], [1.5, 20], [1.5, 24], [1.25, 16], [1.25, 20], [1.25, 24], [1.0, 16], [1.0, 20], [1.0, 24]].map(([t, e]) => C.classicZone(t, e).name);
  assert.deepEqual(names, ['STRONG UNDER-DEVELOPED', 'STRONG', 'STRONG BITTER', 'UNDER-DEVELOPED', 'IDEAL OPTIMUM BALANCE', 'BITTER', 'WEAK UNDER-DEVELOPED', 'WEAK', 'WEAK BITTER']);
  const s = r2Export(); const r = C.brewResult(s, s.cups[0].id);
  assert.equal(r.classicZone.name, 'UNDER-DEVELOPED');
  near(C.classicRatioSlope(r.line.classicGramsPerLiter), r.line.slope, 1e-12, 'cup line expressed as its classic g/L equivalent');
});

// ------------------------------------------------------------ Bluetooth device recognition
test('Bluetooth: devices recognised by name first, services second', () => {
  const u = (x) => `0000${x}-0000-1000-8000-00805f9b34fb`;
  const k = (n, sv) => C.classifyBleDevice(n, sv);
  assert.equal(k('TIMEMORE Black Mirror 2', [u('fff0')]).protocol, 'timemore-open');
  assert.equal(k('TIMEMORE Black Mirror 2', [u('180a'), u('ffe0')]).protocol, 'other');           // a TIMEMORE that speaks another format
  assert.equal(k('Black Mirror 2').kind, 'timemore');
  assert.equal(k('TES008', null).protocol, 'unknown');                                            // not connected yet
  assert.equal(k('R2', [u('00ff')]).kind, 'r2');
  assert.equal(k('DiFluid R2 Extract').kind, 'r2');
  assert.equal(k('', [u('00ff')]).kind, 'r2');                                                     // unnamed, but the R2's service
  assert.equal(k('Weigh-2000', [0xfff0]).kind, 'scale');                                           // numeric UUIDs too
  assert.equal(k('JBL Flip 5', [u('180f')]).kind, 'unknown');
  assert.equal(k('R2-D2 speaker', []).kind, 'r2');                                                 // names can mislead: services confirm later
  assert.equal(k(undefined, undefined).kind, 'unknown');
});

// ------------------------------------------------------------ the three yields
test('three yields: delivered, recovered and total extraction are never the same thing', () => {
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'result.json'), 'utf8'));
  const cupOnly = fx.sessions.cupOnly, fractions = fx.sessions.fractionsOnly, model = fx.sessions.modelOnly;
  // cup read, E held back and unread: delivered measured; recovered and total from the model, with a range around them
  const a = C.yieldLadder(cupOnly, cupOnly.cups[0].id);
  assert.ok(a.ok);
  assert.equal(a.delivered.basis, 'measured');
  assert.ok(a.delivered.uncertainty > 0);
  assert.equal(a.recovered.basis, 'model');
  assert.ok(a.recovered.range[0] <= a.recovered.percent + 1e-9 && a.recovered.percent <= a.recovered.range[1] + 1e-9);
  assert.ok(a.recovered.percent > a.delivered.percent, 'recovered adds what was held back');
  assert.ok(a.total.percent > a.recovered.percent, 'total adds the liquid left in the wet bed');
  assert.ok(a.total.range[0] <= a.total.percent + 1e-9 && a.total.percent <= a.total.range[1] + 1e-9);
  assert.deepEqual(a.unreadHeld, ['E']);
  // every fraction read: recovered is measured, with the reading accuracy as its uncertainty; total stays a model
  const b = C.yieldLadder(fractions, fractions.cups[0].id);
  assert.equal(b.recovered.basis, 'measured');
  assert.equal(b.recovered.range, null);
  assert.ok(b.recovered.uncertainty > 0 && b.recovered.uncertainty < 0.5);
  assert.equal(b.total.basis, 'model');
  assert.deepEqual(b.unreadHeld, []);
  // the order delivered ≤ recovered ≤ total always holds: what was recovered came out of the grounds
  for (const [name, x] of Object.entries(fx.sessions)) {
    const y = C.yieldLadder(x, x.cups[0].id);
    if (!y.ok || !y.recovered || !y.total) continue;
    assert.ok(y.delivered.percent <= y.recovered.percent + 1e-9, `${name}: delivered ≤ recovered`);
    assert.ok(y.recovered.percent <= y.total.percent + 1e-9, `${name}: recovered ≤ total (${y.recovered.percent} vs ${y.total.percent})`);
  }
  // nothing read: all three are the model's, each with its own range
  const c = C.yieldLadder(model, model.cups[0].id);
  for (const k of ['delivered', 'recovered', 'total']) assert.equal(c[k].basis, 'model', k);
  assert.ok(c.delivered.range && c.recovered.range && c.total.range);
  assert.ok(c.delivered.percent < c.recovered.percent && c.recovered.percent < c.total.percent);
});

// ------------------------------------------------------------ Blend Designer
test('Blend Designer: equal mass, equal measured strength, water per cup — mass conserved, nothing used twice', () => {
  const available = { E: 33, M: 69.9, L: 40 };              // the 5 December Mt. Apo fractions, nothing allocated yet
  const conc = { E: 0.0285, M: 0.0124, L: 0.0063 };
  const cups = [{ label: 'A', percent: { E: 100, M: 100, L: 100 } }, { label: 'B', percent: { E: 70, M: 100, L: 100 } }];
  // equal mass: B's withheld E becomes water
  const em = C.planBlends({ available, concentrations: conc, cups, mode: 'equal-mass', baseWater: 22.5, doseGrams: 15 });
  assert.ok(em.ok, JSON.stringify(em.issues));
  near(em.plan[0].finalMass, em.plan[1].finalMass, 1e-9);
  near(em.plan[0].grams.E, 16.5, 1e-9); near(em.plan[1].grams.E, 11.55, 1e-9);
  near(em.plan[1].water - em.plan[0].water, 16.5 - 11.55, 1e-9);
  for (const id of Object.keys(available)) assert.ok(em.plan[0].grams[id] + em.plan[1].grams[id] <= available[id] + 1e-9, `${id} never over-allocated`);
  assert.ok(em.plan[0].tdsPercent > em.plan[1].tdsPercent, 'less E at equal mass is weaker');
  near(em.plan[0].solids, 16.5 * 0.0285 + 34.95 * 0.0124 + 20 * 0.0063, 1e-12);
  // equal measured strength: water brings both to the same TDS; the target can't pass the weakest undiluted cup
  const et = C.planBlends({ available, concentrations: conc, cups, mode: 'equal-tds', targetTds: 1.2, doseGrams: 15 });
  assert.ok(et.ok, JSON.stringify(et.issues));
  near(et.plan[0].tdsPercent, 1.2, 1e-9); near(et.plan[1].tdsPercent, 1.2, 1e-9);
  assert.ok(et.plan[0].finalMass > et.plan[1].finalMass, 'the stronger blend takes more water');
  const tooStrong = C.planBlends({ available, concentrations: conc, cups, mode: 'equal-tds', targetTds: 2.0 });
  assert.equal(tooStrong.ok, false);
  assert.ok(tooStrong.issues.some((i) => i.code === 'tds-unreachable' && /never concentrate/.test(i.message)));
  const unread = C.planBlends({ available, concentrations: { E: 0.0285 }, cups, mode: 'equal-tds', targetTds: 1.2 });
  assert.ok(unread.issues.some((i) => i.code === 'tds-needs-readings'), 'no equal strength without a reading of every fraction');
  // water per cup: the bypass study — same coffee, different water; solids identical, strength differs
  const w = C.planBlends({ available, concentrations: conc, cups: [{ label: '45 g', percent: { E: 70 } }, { label: '20 g', percent: { E: 70 } }], mode: 'water', waterGrams: [22.5, 10], doseGrams: 15 });
  assert.ok(w.ok);
  near(w.plan[0].solids, w.plan[1].solids, 1e-12);
  near(w.plan[0].deliveredYieldPercent, w.plan[1].deliveredYieldPercent, 1e-12);
  assert.ok(w.plan[1].tdsPercent > w.plan[0].tdsPercent);
  near(w.plan[0].finalMass - w.plan[1].finalMass, 12.5, 1e-9);
  // without readings: strength stays unknown, never guessed
  const none = C.planBlends({ available, cups, mode: 'equal-mass' });
  assert.ok(none.ok && none.plan.every((p) => p.tdsPercent === null && p.solids === null));
  // a remainder already allocated elsewhere is not available again
  const tight = C.planBlends({ available: { E: 10, M: 0, L: 0 }, cups: [{ label: 'A', percent: { E: 100 } }], mode: 'water' });
  assert.ok(tight.ok); near(tight.plan[0].grams.E, 10);
  assert.equal(C.planBlends({ available, cups: [{ label: 'A', percent: { E: 120 } }] }).ok, false, '120 % is refused');
});

// ------------------------------------------------------------ learning from your own brews
test('Learning: comparable brews, what changed, single vs repeated, blind pairs, one next experiment', () => {
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'fixtures', 'result.json'), 'utf8'));
  const base = fx.sessions.cupRead;
  let t0 = Date.UTC(2026, 11, 1);
  const brew = ({ grind = '4.2', liking = [6, 6], read = true, bean = 'Mt. Apo Adoin Espinosa' } = {}) => {
    const s = JSON.parse(JSON.stringify(base));
    s.id = `s${t0}`; s.createdAt = t0; s.cups[0].blendedAt = t0 + 60e3; t0 += 864e5;
    s.bean = { name: bean }; s.equipment.grinder.setting = grind;
    if (!read) { s.cups[0].measuredCupTds = null; s.fractions.forEach((f) => { f.concentration = { value: null, provenance: C.PROV.MISSING }; }); }
    s.tastings = [60, 45].map((r, i) => ({ id: `${s.id}-${r}`, cupId: 'cup1', fractionId: null, at: t0, round: r, liking: liking[i], intensity: { sweetness: liking[i] - 3 }, descriptors: [] }));
    return s;
  };
  const other = brew({ bean: 'Kenya', liking: [9, 9] });
  const s1 = brew({ liking: [6, 6] }), s2 = brew({ grind: '4.0', liking: [8, 8] });
  let L = C.learningSummary([other, s1, s2]);
  assert.equal(L.bean, 'Mt. Apo Adoin Espinosa', 'defaults to the most recent coffee');
  assert.equal(L.counts.brews, 2, 'only the same coffee is compared');
  assert.deepEqual(L.changes.keys.map((k) => [k.key, k.from, k.to]), [['grind', '1Zpresso ZP6 Special 4.2', '1Zpresso ZP6 Special 4.0']], 'what changed: one setting');
  assert.equal(L.findings.length, 1);
  assert.equal(L.findings[0].level, 'single observation');
  near(L.findings[0].dLiking, 2, 1e-12);
  assert.equal(L.next.kind, 'repeat', 'best brew seen once: repeat it before trusting it');
  assert.equal(L.next.sessionId, s2.id);
  assert.ok(L.points.length === 4 && L.points.every((p) => Number.isFinite(p.tds)), 'chart points are measured cups only');
  // repeated: both settings brewed twice, the difference larger than the spread
  const s3 = brew({ liking: [6, 7] }), s4 = brew({ grind: '4.0', liking: [8, 9] });
  L = C.learningSummary([other, s1, s2, s3, s4]);
  assert.equal(L.findings[0].level, 'repeated');
  assert.equal(L.groups.find((g) => g.settings.grind.endsWith('4.0')).brews, 2);
  assert.ok(L.groups.every((g) => g.tds.n === g.n), 'strength from readings');
  assert.equal(L.next.kind, 'strength', 'with a repeated best and 45 g of water: test strength on its own');
  assert.equal(L.next.from, 45); assert.equal(L.next.to, 20);
  // an unread cup is not plotted and asks for a reading; nothing is estimated for it
  const s5 = brew({ grind: '4.0', liking: [8, 8], read: false });
  L = C.learningSummary([other, s1, s2, s3, s4, s5]);
  assert.equal(L.next.kind, 'measure');
  assert.equal(L.records.at(-1).tds, null);
  assert.equal(L.counts.unplotted, 1);
  // a blind pair from one extraction answers the strength question
  const pair = brew({ grind: '4.0' });
  const a = pair.cups[0];
  pair.cups = [{ ...a, id: 'cupA', label: 'Cup A', code: '123', condition: 'E 70 %, water 22.5 g' }, { ...a, id: 'cupB', label: 'Cup B', code: '456', condition: 'E 70 %, water 10.0 g' }];
  pair.experiment = { type: 'blend-design', variable: 'water 22.5 vs 10.0 g' };
  pair.tastings = [];
  pair.preferences = [{ at: t0, round: 60, preferredCupId: 'cupB' }, { at: t0, round: 45, preferredCupId: 'cupB' }];
  L = C.learningSummary([other, s1, s2, s3, s4, pair]);
  assert.equal(L.blind.length, 2);
  assert.ok(L.blind.every((b) => b.winner === 'E 70 %, water 10.0 g' && /water/.test(b.variable)));
  assert.notEqual(L.next.kind, 'strength', 'already studied blind');
  assert.equal(C.learningSummary([]).ok, false);
});
