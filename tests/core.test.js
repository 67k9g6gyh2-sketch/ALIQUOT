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
