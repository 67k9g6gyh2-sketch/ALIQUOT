/*
 * ALIQUOT — Coffee Lab · calculation core (reference implementation)
 *
 * Pure, deterministic functions. No DOM, no storage, no Bluetooth.
 * The Swift module ios/AliquotCore mirrors this file and is tested against
 * the same fixtures in fixtures/*.json.
 *
 * Conventions
 *  - Every mass is grams. Every concentration passed between functions is a
 *    DECIMAL mass fraction (1.5 % TDS = 0.015). Percent values are labelled
 *    `...Percent` and are 0–100.
 *  - Nothing is rounded here. Rounding happens only for display.
 *  - A result that cannot be computed is `null` plus an issue explaining why.
 *    The core never returns NaN or Infinity.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AliquotCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const CORE_VERSION = '1.11.0';
  const SCHEMA_VERSION = 1;
  const EPS = 1e-9;

  /** Per-field provenance codes (dossier §02 numerical contract). */
  const PROV = Object.freeze({
    OBSERVED_BLE: 'observed_ble',       // weight decoded from a verified scale stream
    OBSERVED_MANUAL: 'observed_manual', // user read the scale display and typed it
    SENSOR_TIME: 'sensor_time',         // timestamp captured by the app clock / tap
    MEASURED_TDS: 'measured_tds',       // coffee-specific TDS from an instrument
    NOMINAL: 'nominal',                 // recipe target (e.g. 94 °C kettle setting)
    ASSUMED: 'assumed',                 // user-declared assumption (e.g. cp of coffee)
    DERIVED: 'derived',                 // computed from measured inputs only
    SCENARIO: 'scenario',               // computed from at least one assumption
    MODEL: 'model',                     // theoretical physical model with published parameters
    MISSING: 'missing'
  });

  const MODE = Object.freeze({
    MASS_ONLY: 'observed-mass-only',
    SCENARIO: 'scenario',
    MEASURED: 'measured'
  });

  /** Historical SCA/Lockhart context region. Context only — not a target. */
  const REFERENCE_REGION = Object.freeze({
    tdsPercent: [1.15, 1.35],
    extractionPercent: [18, 22],
    label: 'Historical SCA/Lockhart filter-coffee region (context only, conventional brewing)'
  });

  /** Heuristic, user-visible thresholds. Not measured limits. */
  const DEFAULTS = Object.freeze({
    finalMassToleranceGrams: 0.5,
    finalMassTolerancePercent: 0.3,
    implausibleFractionTdsPercent: 6.0,
    declaredMaxSolubleFractionOfDose: 0.30,
    waterCpJPerGK: 4.18
  });

  // ---------------------------------------------------------------- helpers
  const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
  const sum = (arr) => arr.reduce((a, b) => a + b, 0);

  function issue(list, severity, code, message, field) {
    list.push({ severity, code, message, field: field || null });
  }
  const hasErrors = (issues) => issues.some((i) => i.severity === 'error');

  /** Validate a mass; returns the number or null and records an issue. */
  function mass(value, field, issues, { allowNull = false } = {}) {
    if (value === null || value === undefined) {
      if (!allowNull) issue(issues, 'error', 'missing-mass', `${field} is missing`, field);
      return null;
    }
    if (!isNum(value)) {
      issue(issues, 'error', 'invalid-number', `${field} is not a finite number`, field);
      return null;
    }
    if (value < 0) {
      issue(issues, 'error', 'negative-mass', `${field} is negative (${value} g)`, field);
      return null;
    }
    return value;
  }

  const gramsOf = (rec) => (rec && typeof rec === 'object' ? rec.valueGrams : rec);

  // ------------------------------------------------------------- inventory
  /**
   * Fraction ledger. Samples, losses and cup allocations are separate
   * transactions against one collected mass; nothing is used twice.
   */
  function fractionInventory(fraction, cups) {
    const issues = [];
    const id = fraction.id;
    const collected = mass(gramsOf(fraction.collected), `${id}.collected`, issues, { allowNull: true });
    const tx = Array.isArray(fraction.transactions) ? fraction.transactions : [];
    let sampled = 0, lost = 0;
    for (const t of tx) {
      const g = mass(t.grams, `${id}.${t.type || 'transaction'}`, issues);
      if (g === null) continue;
      if (t.type === 'sample') sampled += g;
      else if (t.type === 'loss') lost += g;
      else issue(issues, 'error', 'unknown-transaction', `${id}: unknown transaction type "${t.type}"`, id);
    }
    const allocations = [];
    for (const cup of cups || []) {
      for (const a of cup.allocations || []) {
        if (a.fractionId !== id) continue;
        const g = mass(a.grams, `${cup.id}.${id}`, issues);
        if (g !== null) allocations.push({ cupId: cup.id, grams: g });
      }
      // fraction returned to a cup after it was mixed (web 1.10 cup changes)
      for (const m of cup.mods || []) {
        for (const a of m.fractions || []) {
          if (a.fractionId !== id) continue;
          const g = mass(a.grams, `${cup.id}.${m.id || 'change'}.${id}`, issues);
          if (g !== null) allocations.push({ cupId: cup.id, grams: g, later: true });
        }
      }
    }
    const allocated = sum(allocations.map((a) => a.grams));

    if (collected === null) {
      if (sampled > 0 || lost > 0 || allocated > 0) {
        issue(issues, 'error', 'uncollected-use', `${id} has samples or allocations but no collected mass`, id);
      }
      return { id, collected: null, sampled, lost, allocated, allocations,
        availableAfterLosses: null, remaining: null, issues };
    }
    const afterLossesRaw = collected - sampled - lost;
    if (afterLossesRaw < -EPS) {
      issue(issues, 'error', 'sample-exceeds-collected',
        `${id}: samples + losses (${(sampled + lost)} g) exceed the collected ${collected} g`, id);
    }
    const availableAfterLosses = Math.max(0, afterLossesRaw);
    const remainingRaw = availableAfterLosses - allocated;
    if (remainingRaw < -EPS) {
      issue(issues, 'error', 'overbooked',
        `${id}: cups use ${allocated} g but only ${availableAfterLosses} g is available (short ${-remainingRaw} g)`, id);
    }
    return { id, collected, sampled, lost, allocated, allocations,
      availableAfterLosses, remaining: Math.max(0, remainingRaw), issues };
  }

  /** Inventory for every fraction in a session. */
  function inventory(session) {
    const out = {};
    for (const f of session.fractions || []) out[f.id] = fractionInventory(f, session.cups || []);
    return out;
  }

  /**
   * Resolve a selection spec against available grams.
   * spec = { mode: 'percent', value: 0–100 } | { mode: 'grams', value }
   * Percent is of the mass available AFTER logged samples and losses.
   */
  function resolveSelection(spec, availableGrams) {
    const issues = [];
    if (!spec) return { grams: 0, issues };
    if (!isNum(availableGrams) || availableGrams < 0) {
      issue(issues, 'error', 'no-available-mass', 'Available mass is unknown', null);
      return { grams: null, issues };
    }
    if (spec.mode === 'percent') {
      if (!isNum(spec.value) || spec.value < 0 || spec.value > 100) {
        issue(issues, 'error', 'invalid-percent', `Return percent must be 0–100 (got ${spec.value})`, null);
        return { grams: null, issues };
      }
      return { grams: availableGrams * spec.value / 100, issues };
    }
    if (spec.mode === 'grams') {
      const g = mass(spec.value, 'selection', issues);
      if (g === null) return { grams: null, issues };
      if (g > availableGrams + EPS) {
        issue(issues, 'error', 'selection-exceeds-available',
          `Requested ${g} g but only ${availableGrams} g is available`, null);
        return { grams: null, issues };
      }
      return { grams: g, issues };
    }
    issue(issues, 'error', 'invalid-selection', `Unknown selection mode "${spec.mode}"`, null);
    return { grams: null, issues };
  }

  // -------------------------------------------------------------- scenario
  /**
   * Normalised recovered-solubles allocation (dossier §05).
   * S_total = D·Y/100; c_j = S_total·q_j / Σ(m_j·q_j). Uses ORIGINAL collected
   * masses m_j (samples are not subtracted here).
   */
  function scenarioConcentrations({ doseGrams, yieldPercent, weights, collected }) {
    const issues = [];
    const D = mass(doseGrams, 'dose', issues);
    if (D !== null && D <= 0) issue(issues, 'error', 'zero-dose', 'Dose must be greater than 0 g', 'dose');
    if (!isNum(yieldPercent) || yieldPercent < 0 || yieldPercent > 100) {
      issue(issues, 'error', 'invalid-yield', 'Assumed recovered yield must be 0–100 %', 'yieldPercent');
    }
    const ids = Object.keys(collected || {});
    for (const id of ids) {
      const q = weights ? weights[id] : undefined;
      if (!isNum(q) || q <= 0) issue(issues, 'error', 'invalid-weight', `Relative weight for ${id} must be > 0`, id);
      mass(collected[id], `${id}.collected`, issues);
    }
    if (hasErrors(issues)) return { ok: false, concentrations: null, issues };
    const S = D * yieldPercent / 100;
    const Z = sum(ids.map((id) => collected[id] * weights[id]));
    if (!(Z > 0)) {
      issue(issues, 'error', 'scenario-not-evaluable', 'Σ(m·q) is 0 — no collected mass to allocate', null);
      return { ok: false, concentrations: null, issues };
    }
    const concentrations = {};
    for (const id of ids) concentrations[id] = S * weights[id] / Z;
    return { ok: true, totalSolidsGrams: S, concentrations, issues };
  }

  // ------------------------------------------------------------- cup maths
  /**
   * Evaluate one cup.
   *
   * input = {
   *   doseGrams,
   *   fractions: [{ id, collected, sampled, lost, allocatedElsewhere,
   *                 concentration: { value: decimal|null, provenance } }],
   *   selected: { [fractionId]: grams },
   *   bypass: [{ grams, label }], other: [{ grams, solidsGrams, label }],
   *   measuredFinalMass: grams|null, reconciliation: null|{ type },
   *   measuredCupTds: decimal|null,
   *   scenario: null|{ yieldPercent, weights }
   * }
   */
  function evaluateCup(input) {
    const issues = [];
    const warnings = [];
    const D = mass(input.doseGrams, 'dose', issues);
    const doseOk = D !== null && D > 0;
    if (D !== null && D <= 0) issue(issues, 'error', 'zero-dose', 'Dose must be greater than 0 g', 'dose');

    const rows = [];
    for (const f of input.fractions || []) {
      const collected = mass(f.collected, `${f.id}.collected`, issues, { allowNull: true });
      const sampled = mass(f.sampled ?? 0, `${f.id}.sampled`, issues) || 0;
      const lost = mass(f.lost ?? 0, `${f.id}.lost`, issues) || 0;
      const elsewhere = mass(f.allocatedElsewhere ?? 0, `${f.id}.allocatedElsewhere`, issues) || 0;
      const sel = mass((input.selected || {})[f.id] ?? 0, `${f.id}.selected`, issues) || 0;
      let available = null;
      if (collected !== null) {
        const raw = collected - sampled - lost;
        if (raw < -EPS) issue(issues, 'error', 'sample-exceeds-collected', `${f.id}: samples + losses exceed collected mass`, f.id);
        available = Math.max(0, raw);
        if (sel > available - elsewhere + EPS) {
          issue(issues, 'error', 'selection-exceeds-available',
            `${f.id}: ${sel} g selected but only ${Math.max(0, available - elsewhere)} g remains`, f.id);
        }
      } else if (sel > 0) {
        issue(issues, 'error', 'uncollected-use', `${f.id} selected but never collected`, f.id);
      }
      rows.push({ id: f.id, collected, available, selected: sel, elsewhere,
        concentration: f.concentration || { value: null, provenance: PROV.MISSING } });
    }

    const bypassGrams = sum((input.bypass || []).map((b, i) => mass(b.grams, `bypass[${i}]`, issues) || 0));
    const otherGrams = sum((input.other || []).map((o, i) => mass(o.grams, `other[${i}]`, issues) || 0));
    const otherSolids = sum((input.other || []).map((o, i) => mass(o.solidsGrams ?? 0, `other[${i}].solids`, issues) || 0));
    const selectedGrams = sum(rows.map((r) => r.selected));
    const modelMass = selectedGrams + bypassGrams + otherGrams;

    // ---- final mass reconciliation (never silent)
    let finalMass = modelMass;
    let solidsFactor = 1;
    let finalMassStatus = 'model-only';
    const measured = input.measuredFinalMass === null || input.measuredFinalMass === undefined
      ? null : mass(input.measuredFinalMass, 'measuredFinalMass', issues);
    let discrepancyGrams = null;
    if (measured !== null) {
      discrepancyGrams = measured - modelMass;
      const tol = Math.max(DEFAULTS.finalMassToleranceGrams, modelMass * DEFAULTS.finalMassTolerancePercent / 100);
      if (Math.abs(discrepancyGrams) <= tol) {
        // Within scale tolerance: keep the weighed cup. It is one direct measurement of the liquid the
        // refractometer sampled, where the logged parts add up several weighings; the gap stays visible.
        finalMass = measured; finalMassStatus = 'consistent';
      } else {
        const rec = input.reconciliation && input.reconciliation.type;
        if (!rec) {
          finalMassStatus = 'discrepancy';
          issue(issues, 'error', 'final-mass-discrepancy',
            `Weighed cup ${measured} g differs from logged streams ${modelMass} g by ${discrepancyGrams} g. Reconcile before deriving strength.`,
            'measuredFinalMass');
        } else if (rec === 'unlogged-water' && discrepancyGrams > 0) {
          finalMass = measured; finalMassStatus = 'reconciled:unlogged-water';
        } else if (rec === 'cup-loss' && discrepancyGrams < 0) {
          finalMass = measured; solidsFactor = modelMass > 0 ? measured / modelMass : 0;
          finalMassStatus = 'reconciled:cup-loss';
        } else if (rec === 'evaporation' && discrepancyGrams < 0) {
          finalMass = measured; finalMassStatus = 'reconciled:evaporation';
        } else if (rec === 'scale-error') {
          finalMass = modelMass; finalMassStatus = 'reconciled:scale-error';
        } else {
          finalMassStatus = 'discrepancy';
          issue(issues, 'error', 'reconciliation-mismatch',
            `Reconciliation "${rec}" does not fit a ${discrepancyGrams > 0 ? 'heavier' : 'lighter'} cup`, 'reconciliation');
        }
      }
    }

    // ---- concentrations: measured, scenario, or unknown
    const relevantCollected = rows.filter((r) => r.collected !== null && r.collected > 0);
    const relevantSelected = rows.filter((r) => r.selected > 0);
    const isMeasured = (r) => r.concentration && r.concentration.provenance === PROV.MEASURED_TDS && isNum(r.concentration.value);
    for (const r of rows) {
      if (isMeasured(r) && (r.concentration.value < 0 || r.concentration.value > 1)) {
        issue(issues, 'error', 'invalid-concentration', `${r.id}: concentration must be a decimal 0–1`, r.id);
      }
    }
    let mode = MODE.MASS_ONLY;
    let conc = null;
    let concProv = null;
    let scenarioResult = null;
    const allMeasured = relevantCollected.length > 0 && relevantCollected.every(isMeasured);
    const someMeasured = rows.some(isMeasured);
    if (allMeasured) {
      mode = MODE.MEASURED; concProv = PROV.DERIVED;
      conc = Object.fromEntries(rows.map((r) => [r.id, isMeasured(r) ? r.concentration.value : null]));
    } else if (input.scenario) {
      const collectedMap = Object.fromEntries(relevantCollected.map((r) => [r.id, r.collected]));
      scenarioResult = scenarioConcentrations({
        doseGrams: D, yieldPercent: input.scenario.yieldPercent,
        weights: input.scenario.weights, collected: collectedMap
      });
      issues.push(...scenarioResult.issues);
      if (scenarioResult.ok) {
        mode = MODE.SCENARIO; concProv = PROV.SCENARIO; conc = scenarioResult.concentrations;
      }
    } else if (someMeasured) {
      const missing = relevantCollected.filter((r) => !isMeasured(r)).map((r) => r.id);
      issue(warnings, 'warning', 'partial-measurement',
        `Measured TDS missing for ${missing.join(', ')} — cup strength stays unknown`, null);
    }

    const result = {
      mode,
      masses: {
        selectedGrams, bypassGrams, otherGrams, modelMass, measuredFinalMass: measured,
        finalMass, finalMassStatus, discrepancyGrams,
        perFraction: rows.map((r) => ({ id: r.id, collected: r.collected, available: r.available,
          selected: r.selected, reserved: r.available === null ? null : Math.max(0, r.available - r.elsewhere - r.selected) }))
      },
      solids: null,
      strength: null,
      measuredCup: null,
      issues, warnings,
      notes: []
    };

    if (mode !== MODE.MASS_ONLY && !hasErrors(issues)) {
      const c = (id) => conc[id];
      const solidsCollected = sum(relevantCollected.map((r) => r.collected * c(r.id)));
      const solidsAvailable = sum(relevantCollected.map((r) => (r.available || 0) * c(r.id)));
      const solidsSelected = sum(relevantSelected.map((r) => r.selected * c(r.id)));
      const solidsDelivered = solidsSelected * solidsFactor + otherSolids;
      const perFraction = rows.map((r) => ({
        id: r.id,
        concentration: r.collected ? c(r.id) : null,
        solidsCollected: r.collected === null ? null : r.collected * c(r.id),
        solidsSelected: r.selected * (c(r.id) || 0),
        solidsReserved: r.available === null ? null : Math.max(0, r.available - r.elsewhere - r.selected) * (c(r.id) || 0)
      }));
      for (const r of relevantCollected) {
        if (c(r.id) * 100 > DEFAULTS.implausibleFractionTdsPercent) {
          issue(warnings, 'warning', 'implausible-concentration',
            `${r.id} works out to ${c(r.id) * 100} % TDS — unusually concentrated for a filter-coffee fraction (heuristic flag, not capped)`, r.id);
        }
      }
      result.solids = { provenance: concProv, solidsCollected, solidsAvailable, solidsSelected,
        solidsDelivered, perFraction, solidsFactor };
      if (finalMass > 0 && doseOk) {
        result.strength = {
          provenance: concProv,
          cupTdsPercent: 100 * solidsDelivered / finalMass,
          servedYieldPercent: 100 * solidsDelivered / D,
          recoveredYieldPercent: 100 * solidsCollected / D
        };
      } else if (!(finalMass > 0)) {
        issue(issues, 'error', 'empty-cup', 'Cup mass is 0 g — strength undefined', null);
      }
      if (mode === MODE.SCENARIO) {
        result.notes.push('SCENARIO / NOT MEASURED. Both axes are derived from the same assumed solids inventory; the plotted location is a conditional accounting result, not empirical evidence.');
      }
    }

    if (input.measuredCupTds !== null && input.measuredCupTds !== undefined) {
      const t = input.measuredCupTds;
      if (!isNum(t) || t < 0 || t > 1) {
        issue(issues, 'error', 'invalid-concentration', 'Measured cup TDS must be a decimal 0–1', 'measuredCupTds');
      } else if (finalMassStatus === 'discrepancy') {
        // blocked above
      } else if (doseOk && finalMass > 0) {
        const s = t * finalMass;
        result.measuredCup = {
          provenance: PROV.MEASURED_TDS,
          cupTdsPercent: 100 * t,
          solidsGrams: s,
          servedYieldPercent: 100 * s / D,
          predictedTdsPercent: mode === MODE.MEASURED && result.strength ? result.strength.cupTdsPercent : null,
          residualPercentPoints: mode === MODE.MEASURED && result.strength ? 100 * t - result.strength.cupTdsPercent : null
        };
      }
    }
    return result;
  }

  // --------------------------------------------------- session adapters
  /** Build evaluateCup() input from the stored session schema. */
  function cupInputFromSession(session, cupId) {
    const inv = inventory(session);
    const cup = (session.cups || []).find((c) => c.id === cupId);
    if (!cup) throw new Error(`No cup ${cupId}`);
    const selected = {};
    for (const a of cup.allocations || []) selected[a.fractionId] = (selected[a.fractionId] || 0) + (a.grams || 0);
    const fractions = (session.fractions || []).map((f) => {
      const i = inv[f.id];
      const here = sum((cup.allocations || []).filter((a) => a.fractionId === f.id).map((a) => a.grams || 0));
      return {
        id: f.id,
        collected: i.collected,
        sampled: i.sampled,
        lost: i.lost,
        allocatedElsewhere: i.allocated - here,
        concentration: f.concentration || { value: null, provenance: PROV.MISSING }
      };
    });
    return {
      doseGrams: gramsOf(session.dose),
      fractions,
      selected,
      bypass: (cup.bypass || []).map((b) => ({ grams: b.grams, label: b.label })),
      other: (cup.other || []).map((o) => ({ grams: o.grams, solidsGrams: o.solidsGrams || 0, label: o.label })),
      measuredFinalMass: cup.measuredFinalMass ? gramsOf(cup.measuredFinalMass) : null,
      reconciliation: cup.reconciliation || null,
      measuredCupTds: cup.measuredCupTds && isNum(cup.measuredCupTds.value) ? cup.measuredCupTds.value : null,
      scenario: session.scenario && session.scenario.enabled ? session.scenario : null
    };
  }

  function evaluateSessionCup(session, cupId) {
    return evaluateCup(cupInputFromSession(session, cupId));
  }

  // ------------------------------------------------------- mass balance
  /**
   * apparent_unrecovered = Σ contact water − Σ collected − logged pre-collection loss.
   * NOT retained water: extracted solubles add mass to the liquid.
   */
  function massBalance({ doseGrams, contactWater, collected, loggedWaterLoss = 0,
    declaredMaxSolubleFraction = DEFAULTS.declaredMaxSolubleFractionOfDose }) {
    const issues = [];
    const water = sum((contactWater || []).map((w, i) => mass(gramsOf(w), `contactWater[${i}]`, issues) || 0));
    const got = sum((collected || []).map((c, i) => mass(gramsOf(c), `collected[${i}]`, issues) || 0));
    const loss = mass(loggedWaterLoss, 'loggedWaterLoss', issues) || 0;
    const apparentUnrecovered = water - got - loss;
    if (apparentUnrecovered < 0) {
      issue(issues, 'warning', 'negative-unrecovered',
        'More liquid collected than water added — check tare, samples, extra streams and units', null);
    }
    const D = isNum(doseGrams) ? doseGrams : 0;
    const ceiling = water + D * declaredMaxSolubleFraction;
    if (got > ceiling + EPS) {
      issue(issues, 'warning', 'collected-exceeds-input',
        `Collected ${got} g exceeds water in plus the declared maximum dissolved solids (${ceiling} g) — possible tare or label error. Measurements were not altered.`, null);
    }
    return { contactWaterGrams: water, collectedGrams: got, loggedWaterLossGrams: loss,
      apparentUnrecoveredGrams: apparentUnrecovered, provenance: PROV.DERIVED, issues,
      note: 'Session accounting indicator — not a retention coefficient and not a property of the brewer.' };
  }

  // ------------------------------------------------------------- timing
  /** Stage phase from wall-clock timestamps (ms). Holds start at END of pour. */
  function stageTiming(stage, nowMs, brewStartAt) {
    const e = stage.events || {};
    if (stage.kind === 'percolation') {
      // Water and drip overlap: no hold, no valve. Clock runs from the first water.
      if (!isNum(e.pourStartAt)) return { phase: 'pour', started: false };
      const elapsedSec = Math.max(0, (nowMs - e.pourStartAt) / 1000);
      if (!isNum(e.pourEndAt)) return { phase: 'pour', started: true, elapsedSec };
      if (!isNum(e.flowStopAt)) return { phase: 'draining', actualHoldSec: null, elapsedSec, drainElapsedSec: Math.max(0, (nowMs - e.pourEndAt) / 1000) };
      return { phase: 'drained', actualHoldSec: null, drawdownSec: (e.flowStopAt - e.pourEndAt) / 1000, brewSec: (e.flowStopAt - e.pourStartAt) / 1000 };
    }
    let hold = isNum(stage.holdSec) ? stage.holdSec : null;
    if (!isNum(e.pourEndAt)) return { phase: 'pour' };
    // "Hold until 2:00 on the brew clock" (V3.2): convert to a hold after pour end.
    if (hold === null && isNum(stage.holdUntilBrewClockSec) && isNum(brewStartAt)) {
      hold = Math.max(0, stage.holdUntilBrewClockSec - (e.pourEndAt - brewStartAt) / 1000);
    }
    if (!isNum(e.valveOpenAt)) {
      const elapsed = Math.max(0, (nowMs - e.pourEndAt) / 1000);
      if (hold === null) return { phase: 'ready-to-open', holdElapsedSec: elapsed };
      const remaining = hold - elapsed;
      return remaining > 0
        ? { phase: 'hold', holdElapsedSec: elapsed, holdRemainingSec: remaining }
        : { phase: 'open-now', holdElapsedSec: elapsed, holdRemainingSec: 0, overrunSec: -remaining };
    }
    const actualHoldSec = (e.valveOpenAt - e.pourEndAt) / 1000;
    if (!isNum(e.flowStopAt)) {
      return { phase: 'draining', actualHoldSec, drainElapsedSec: Math.max(0, (nowMs - e.valveOpenAt) / 1000) };
    }
    return { phase: 'drained', actualHoldSec, drawdownSec: (e.flowStopAt - e.valveOpenAt) / 1000 };
  }

  // --------------------------------------------------------- temperature
  /**
   * Adiabatic mixing estimate: T = (Σ m·cp·T + C_v·T_v) / (Σ m·cp + C_v).
   * Refuses to guess any missing stream temperature.
   */
  function mixTemperature({ streams, vessel = null, cpJPerGK = DEFAULTS.waterCpJPerGK }) {
    const issues = [];
    const missing = [];
    let num = 0, den = 0;
    for (const [i, s] of (streams || []).entries()) {
      const m = mass(s.grams, `stream[${i}]`, issues);
      if (m === null || m === 0) continue;
      if (!isNum(s.tempC)) { missing.push(s.label || `stream ${i + 1}`); continue; }
      const cp = isNum(s.cpJPerGK) ? s.cpJPerGK : cpJPerGK;
      num += m * cp * s.tempC; den += m * cp;
    }
    if (vessel) {
      if (!isNum(vessel.heatCapacityJPerK) || vessel.heatCapacityJPerK < 0) {
        issue(issues, 'error', 'invalid-vessel', 'Vessel heat capacity must be ≥ 0 J/K', 'vessel');
      } else if (!isNum(vessel.tempC)) missing.push('vessel');
      else { num += vessel.heatCapacityJPerK * vessel.tempC; den += vessel.heatCapacityJPerK; }
    }
    if (missing.length) {
      issue(issues, 'error', 'missing-temperature', `Temperature not recorded for: ${missing.join(', ')}`, null);
      return { tempC: null, missing, issues };
    }
    if (hasErrors(issues) || !(den > 0)) return { tempC: null, missing, issues };
    return {
      tempC: num / den, missing, issues, provenance: PROV.SCENARIO,
      assumptions: [
        `Specific heat ${cpJPerGK} J/(g·K) used for coffee and water alike`,
        vessel ? 'Vessel heat capacity as entered' : 'Vessel heat capacity ignored (cup/carafe absorbs heat in reality)',
        'No heat loss to air during pouring — real cups end cooler'
      ]
    };
  }

  // ------------------------------------------------------- chart helpers
  /** One chart point from an evaluation. Unknown strength → no point. */
  function chartPoint(evaluation, chartMode) {
    const s = evaluation.measuredCup && chartMode !== 'fraction-recovered'
      ? { tds: evaluation.measuredCup.cupTdsPercent, served: evaluation.measuredCup.servedYieldPercent, kind: 'measured-cup' }
      : null;
    if (!evaluation.strength && !s) return { kind: 'none', message: 'Cup TDS unknown; chart point not identified' };
    const st = evaluation.strength;
    const kind = evaluation.mode === MODE.SCENARIO ? 'scenario' : 'measured';
    if (chartMode === 'traditional') {
      // Apparent beverage extraction of what was served: solids in cup / dose.
      return st ? { kind, x: st.servedYieldPercent, y: st.cupTdsPercent,
        xLabel: 'Apparent extraction of served cup (%) = cup solids ÷ dose',
        yLabel: 'TDS (%)' } : { kind: 'measured', x: s.served, y: s.tds, xLabel: 'Apparent extraction (%)', yLabel: 'TDS (%)' };
    }
    return st ? { kind, x: st.servedYieldPercent, y: st.cupTdsPercent,
      secondaryX: st.recoveredYieldPercent,
      xLabel: 'Delivered solids ÷ dose (%)', yLabel: 'Cup TDS (%)',
      secondaryLabel: 'All recovered fractions ÷ dose (%)' } : { kind: 'measured', x: s.served, y: s.tds };
  }

  /** Fixed delivered solids, varying bypass → vertical dilution path. */
  function bypassPath({ solidsDelivered, doseGrams, baseMassWithoutBypass, bypassFrom, bypassTo, steps = 10 }) {
    const pts = [];
    for (let i = 0; i <= steps; i++) {
      const b = bypassFrom + (bypassTo - bypassFrom) * i / steps;
      const m = baseMassWithoutBypass + b;
      if (m > 0 && doseGrams > 0) pts.push({ bypassGrams: b, x: 100 * solidsDelivered / doseGrams, y: 100 * solidsDelivered / m });
    }
    return pts;
  }

  /**
   * Early-return path: vary selected E from 0 → available E with concentration cE;
   * other contributions fixed. Optionally replace withheld E with water.
   */
  function earlyReturnPath({ doseGrams, availableE, cE, otherSolids, otherMass, replaceWithWater = false, steps = 10 }) {
    const pts = [];
    for (let i = 0; i <= steps; i++) {
      const e = availableE * i / steps;
      const solids = otherSolids + e * cE;
      const m = otherMass + e + (replaceWithWater ? (availableE - e) : 0);
      if (m > 0 && doseGrams > 0) pts.push({ eGrams: e, cupMass: m, x: 100 * solids / doseGrams, y: 100 * solids / m });
    }
    return pts;
  }

  /** Two-axis hypothesis grid (not probabilities, not confidence intervals). */
  const TUTORIAL_PROFILES = Object.freeze([
    { id: 'front-heavy', label: 'Front-heavy 1.7 : 1.0 : 0.55', weights: { E: 1.7, M: 1.0, L: 0.55 } },
    { id: 'equal', label: 'Equal 1 : 1 : 1', weights: { E: 1, M: 1, L: 1 } },
    { id: 'late-heavy', label: 'Late-heavy 0.8 : 1.0 : 1.2', weights: { E: 0.8, M: 1.0, L: 1.2 } }
  ]);
  const TUTORIAL_YIELDS = Object.freeze([11, 15, 21]);

  function sensitivityGrid(baseInput, yields = TUTORIAL_YIELDS, profiles = TUTORIAL_PROFILES) {
    const out = [];
    for (const y of yields) {
      for (const p of profiles) {
        const r = evaluateCup({ ...baseInput, fractions: baseInput.fractions.map((f) => ({ ...f, concentration: { value: null, provenance: PROV.MISSING } })),
          measuredCupTds: null, scenario: { yieldPercent: y, weights: p.weights } });
        out.push({ yieldPercent: y, profile: p.id, profileLabel: p.label,
          tdsPercent: r.strength ? r.strength.cupTdsPercent : null,
          servedYieldPercent: r.strength ? r.strength.servedYieldPercent : null,
          label: `Y=${y} % · ${p.label}` });
      }
    }
    return out;
  }

  // ------------------------------------- theoretical stagewise immersion model
  /*
   * Where would this brew sit on the chart, in theory?
   *
   * Physics (published, full-immersion coffee):
   *  - Equilibrium desorption (Liang, Chan & Ristenpart 2021, Sci Rep 11:6904): of the total
   *    extractable solubles in the system (Emax·dose ≈ 30 % of dose, minus anything already
   *    drained), a fraction K is dissolved at equilibrium, independent of the liquid amount;
   *    K·Emax = 0.215 ± 0.002 (measured mean E 20.70 ± 1.08 %).
   *  - Approach to equilibrium (Liang 2023 dissertation, "universal brewing curve"):
   *    C(t) = C0 + (Ceq − C0)(1 − e^(−k t)). At 94 °C, medium roast, x50 ≈ 972 µm:
   *    k = 2.152 × 10⁻³ s⁻¹ (0.129 min⁻¹); rinse ratio C0/Ceq = 0.511 (R = 5) – 0.632 (R = 15).
   *    k ∝ 1/r²; stirring ≈ 3× quiescent k; finer grind raises C0/Ceq and Ceq.
   *
   * Extension to V4.2 (DERIVED; perfect mixing is a HYPOTHESIS): stages run on the logged
   * timestamps; at first wetting a rinse fraction ρ of the equilibrium amount dissolves; between
   * events dissolved mass relaxes toward K·(extractable still in the bed) at rate k; each drain
   * removes the logged mass at the bed's current concentration (evaluated at mid-drain); the
   * retained liquid carries over. Fresh water never adds solids.
   *
   * Uncertainty: a 3 × 3 × 3 grid over (K·Emax, ρ, k) spanning the published values and the
   * grind/agitation/temperature effects reported. Its spread is a PARAMETER RANGE, not a
   * confidence interval. Every output is provenance "model" — never "measured".
   */
  const MODEL = Object.freeze({
    emax: 0.30,
    central: Object.freeze({ eEq: 0.215, rinse: 0.511, kPerMin: 0.129 }),
    grid: Object.freeze({ eEq: [0.195, 0.215, 0.24], rinse: [0.40, 0.511, 0.70], kPerMin: [0.07, 0.129, 0.5] }),
    assumedDrainSec: 30,
    percolation: Object.freeze({
      pourRateGPerS: 5, dtMs: 250, retentionPlausible: Object.freeze([1.4, 2.8]),
      // k calibrated so the central run reproduces Lee & Chang 2026's medium grind (20 g/300 g, 203 s, 258 g, 1.45 % TDS);
      // 0.44 min⁻¹ ≈ 3.4 × the quiescent immersion k, in line with Liang's "agitation ≈ 3×". Range: quiescent → 3× again.
      central: Object.freeze({ eEq: 0.215, rinse: 0.511, kPerMin: 0.44 }),
      grid: Object.freeze({ eEq: [0.195, 0.215, 0.24], rinse: [0.40, 0.511, 0.70], kPerMin: [0.129, 0.44, 1.3] }),
      basis: Object.freeze([
        'Same equilibrium (Liang 2021) and rinse fraction (Liang 2023) as the immersion model',
        'Bed treated as one well-mixed pool with throughflow; water retained by the bed and the flow between your vessel switches come from your own weights and taps',
        'Rate k = 0.44 min⁻¹ calibrated on one published percolation data set (Lee & Chang 2026, medium grind: 1.45 % TDS); with k ∝ 1/size² it predicts 1.07 % for their coarse grind (measured 1.17 %) and 1.78 % for fine (measured 1.64 %)'
      ])
    }),
    label: 'THEORETICAL ESTIMATE — not measured',
    basis: Object.freeze([
      'Liang, Chan & Ristenpart 2021 (Sci Rep 11:6904): equilibrium desorption, K·Emax = 0.215, Emax ≈ 0.30',
      'Liang 2023 (UC Davis dissertation): C(t) = C0 + (Ceq − C0)(1 − e^(−kt)); 94 °C medium roast, 972 µm: k = 0.129 min⁻¹, C0/Ceq = 0.511–0.632',
      'Liang 2023 ch. 4: k ∝ 1/r²; agitation ≈ 3× quiescent k; finer grind raises C0/Ceq and Ceq',
      'Perfect mixing of bed liquid at each drain — hypothesis, not measured'
    ]),
    validity: 'Parameters come from beaker immersion brews (360–1319 µm, 80–99 °C, brew ratio 2–25). A Switch/UFO bed, paper filter, cooling slurry and your grinder are not part of that data. Treat the position as a physically reasoned guess until a refractometer reading checks it.'
  });

  /** Model input from a stored session. Requires closed (immersion) stages with logged times and weights. */
  function modelInputFromSession(session) {
    const reasons = [];
    const assumptions = [];
    const D = gramsOf(session.dose);
    if (!isNum(D) || D <= 0) reasons.push('Dose missing');
    const percStages = (session.stages || []).filter((st) => st.kind === 'percolation');
    if (percStages.length) {
      if (percStages.length !== (session.stages || []).length || percStages.length > 1) {
        reasons.push('Only a single percolation stage can be modelled');
        return { ok: false, input: null, reasons, assumptions };
      }
      const pi = percolationInput(session, percStages[0], D, reasons, assumptions);
      if (session.dose && session.dose.provenance !== PROV.OBSERVED_MANUAL && session.dose.provenance !== PROV.OBSERVED_BLE) {
        assumptions.push('Dose is the recipe target (not marked as weighed)');
      }
      return { ok: reasons.length === 0 && !!pi, input: pi ? { doseGrams: D, stages: [], percolation: pi } : null, reasons, assumptions };
    }
    const stages = [];
    for (const st of session.stages || []) {
      const e = st.events || {};
      const fr = (session.fractions || []).filter((f) => f.stageId === st.id);
      if (st.kind !== 'closed') { reasons.push(`${st.label}: open-valve (percolation) stages are outside this immersion model`); continue; }
      if (!fr.length) { reasons.push(`${st.label}: stage collects no fraction`); continue; }
      if (!isNum(e.pourEndAt) || !isNum(e.valveOpenAt)) { reasons.push(`${st.label}: pour-end and valve-open times are needed`); continue; }
      if (fr.some((f) => !f.collected || !isNum(gramsOf(f.collected)))) { reasons.push(`${st.label}: fraction weight not saved`); continue; }
      const water = st.water && isNum(st.water.valueGrams) ? st.water.valueGrams : st.waterTarget;
      if (!(st.water && isNum(st.water.valueGrams))) assumptions.push(`${st.label}: water taken as the ${st.waterTarget} g target (actual not entered)`);
      let stop = e.flowStopAt;
      if (!isNum(stop)) { stop = e.valveOpenAt + MODEL.assumedDrainSec * 1000; assumptions.push(`${st.label}: drain end not logged — assumed ${MODEL.assumedDrainSec} s`); }
      stages.push({ id: st.id, label: st.label, waterGrams: water, pourEndAt: e.pourEndAt, valveOpenAt: e.valveOpenAt, flowStopAt: stop,
        fractions: fr.map((f) => ({ id: f.id, collected: gramsOf(f.collected) })) });
    }
    if (session.dose && session.dose.provenance !== PROV.OBSERVED_MANUAL && session.dose.provenance !== PROV.OBSERVED_BLE) {
      assumptions.push('Dose is the recipe target (not marked as weighed)');
    }
    return { ok: reasons.length === 0 && stages.length > 0, input: { doseGrams: D, stages }, reasons, assumptions };
  }

  /**
   * Percolation stage → model input. Hydraulics come from your own data: water poured, the weight of
   * each fraction and the times you switched vessels; only the chemistry comes from the model.
   */
  /** Pours seen by the scale during this percolation stage, scaled to the water used; null when the trace can't say. */
  function scalePours(session, e, water) {
    if (!session.scaleTrace) return null;
    const an = pourAnalysis(session.scaleTrace);
    if (!an.ok) return null;
    const ps = an.pours.filter((p) => !p.ongoing && p.endAt >= e.pourStartAt - 10000 && p.startAt <= e.flowStopAt);
    const g = sum(ps.map((p) => p.grams));
    if (!ps.length || !(g >= 0.5 * water) || !(g <= 1.5 * water)) return null;
    return ps.map((p) => ({ startAt: p.startAt, endAt: Math.max(p.endAt, p.startAt + 1), grams: p.grams * water / g }));
  }
  function percolationInput(session, st, D, reasons, assumptions) {
    const e = st.events || {};
    const fr = (session.fractions || []).filter((f) => f.stageId === st.id);
    if (!isNum(e.pourStartAt) || !isNum(e.pourEndAt) || !isNum(e.flowStopAt)) { reasons.push(`${st.label}: start, last-pour and flow-stop times are needed`); return null; }
    if (!fr.length || fr.some((f) => !f.collected || !isNum(gramsOf(f.collected)))) { reasons.push(`${st.label}: fraction weights not saved`); return null; }
    const sw = (st.vesselSwitches || []).slice(0, fr.length - 1);
    if (sw.length !== fr.length - 1) { reasons.push(`${st.label}: ${fr.length - 1} vessel switches expected, ${sw.length} logged`); return null; }
    const water = st.water && isNum(st.water.valueGrams) ? st.water.valueGrams : st.waterTarget;
    if (!(st.water && isNum(st.water.valueGrams))) assumptions.push(`${st.label}: water taken as the ${st.waterTarget} g target (actual not entered)`);
    let pours = scalePours(session, e, water);
    if (pours) {
      const secs = sum(pours.map((p) => (p.endAt - p.startAt) / 1000));
      assumptions.push(`Pour timing from the scale: ${pours.length} pour${pours.length === 1 ? '' : 's'} at ${(water / secs).toFixed(1)} g/s on average`);
    } else {
      const pulses = (st.pulses && st.pulses.length ? st.pulses : [{ atSec: 0, toGrams: st.waterTarget }]);
      const scale = water / pulses[pulses.length - 1].toGrams;
      const rate = MODEL.percolation.pourRateGPerS;
      pours = [];
      let prevTo = 0;
      pulses.forEach((pu, i) => {
        const g = (pu.toGrams - prevTo) * scale; prevTo = pu.toGrams;
        let start = e.pourStartAt + pu.atSec * 1000, end = start + 1000 * g / rate;
        if (i === pulses.length - 1) { end = Math.max(e.pourEndAt, start + 1); start = Math.max(pours.length ? pours[pours.length - 1].endAt : e.pourStartAt, end - 1000 * g / rate); }
        pours.push({ startAt: start, endAt: Math.max(end, start + 1), grams: g });
      });
      assumptions.push(`Pours follow the recipe schedule at about ${rate} g/s; the last one ends when you tapped`);
    }
    const collected = fr.map((f) => gramsOf(f.collected));
    const out = sum(collected);
    if (out > water + EPS) { reasons.push(`${st.label}: ${out.toFixed(1)} g collected exceeds the ${water.toFixed(1)} g poured — check weights and water`); return null; }
    const retention = (water - out) / D;
    const [lo, hi] = MODEL.percolation.retentionPlausible;
    if (retention < lo || retention > hi) assumptions.push(`The bed kept ${retention.toFixed(2)} g of water per g of coffee — outside the ${lo}–${hi} g/g usually seen; check the water and fraction weights`);
    assumptions.push('Effluent assumed to flow evenly between your vessel switches; bed liquid treated as well mixed (stirred-tank approximation)');
    return { startAt: e.pourStartAt, pourEndAt: e.pourEndAt, flowStopAt: e.flowStopAt, waterGrams: water, retentionGPerG: retention,
      pours, switches: sw, fractions: fr.map((f, i) => ({ id: f.id, collected: collected[i] })) };
  }

  /**
   * Percolation as a well-mixed bed with throughflow (an extension of the immersion model, hypothesis):
   *   grounds wet as water reaches the bed's retention; the newly wetted part releases rinse·K·T at once,
   *   dissolved solids approach K·T·wet at rate k; effluent leaves at the bed-liquid concentration.
   *   T = extractable solids still in the bed (grounds + bed liquid). Fixed 0.25 s steps.
   */
  function simulatePercolation(input, p) {
    const issues = [];
    const D = input.doseGrams, P = input.percolation;
    const K = p.eEq / MODEL.emax, kPerS = p.kPerMin / 60;
    const ret = P.retentionGPerG * D;
    const inCum = (t) => { let a = 0; for (const q of P.pours) { if (t >= q.endAt) a += q.grams; else if (t > q.startAt) a += q.grams * (t - q.startAt) / (q.endAt - q.startAt); } return a; };
    // First drip: when the bed has taken up its retained water (never after the first switch).
    let tDrip = P.startAt;
    for (let t = P.startAt; t <= P.flowStopAt; t += MODEL.percolation.dtMs) { tDrip = t; if (inCum(t) >= Math.min(ret, P.waterGrams)) break; }
    if (P.switches.length) tDrip = Math.min(tDrip, P.switches[0] - MODEL.percolation.dtMs);
    const knots = [[tDrip, 0]];
    let cum = 0;
    P.fractions.forEach((f, i) => { cum += f.collected; knots.push([i < P.switches.length ? P.switches[i] : P.flowStopAt, cum]); });
    const outCum = (t) => {
      if (t <= knots[0][0]) return 0;
      for (let i = 1; i < knots.length; i++) {
        const [t0, m0] = knots[i - 1], [t1, m1] = knots[i];
        if (t <= t1) return t1 > t0 ? m0 + (m1 - m0) * (t - t0) / (t1 - t0) : m1;
      }
      return knots[knots.length - 1][1];
    };
    let T = MODEL.emax * D, S = 0, W = 0, wet = 0, inSoFar = 0, clamped = 0;
    const solids = P.fractions.map(() => 0), mass = P.fractions.map(() => 0);
    const dt = MODEL.percolation.dtMs;
    for (let t = P.startAt; t < P.flowStopAt; t += dt) {
      const t1 = Math.min(t + dt, P.flowStopAt), h = (t1 - t) / 1000;
      const dIn = inCum(t1) - inCum(t);
      W += dIn; inSoFar += dIn;
      const w = ret > 0 ? Math.min(1, inSoFar / ret) : 1;
      if (w > wet) { S += p.rinse * K * T * (w - wet); wet = w; }
      const target = K * T * wet;
      if (target > S) S = target - (target - S) * Math.exp(-kPerS * h);
      let dOut = outCum(t1) - outCum(t);
      const L = W + S;
      if (dOut > L) { clamped += dOut - L; dOut = L; }
      const c = L > 0 ? S / L : 0, sOut = c * dOut;
      S -= sOut; W -= dOut - sOut; T -= sOut;
      let k = 0; const mid = (t + t1) / 2;
      while (k < P.switches.length && P.switches[k] <= mid) k++;
      solids[k] += sOut; mass[k] += dOut;
    }
    if (clamped > 0.5) issue(issues, 'warning', 'outflow-clamped', `The logged weights imply ${clamped.toFixed(1)} g leaving before it was poured — timing approximated`, null);
    const conc = {};
    P.fractions.forEach((f, i) => { conc[f.id] = mass[i] > 0 ? solids[i] / mass[i] : 0; });
    const drained = sum(solids);
    return { ok: true, concentrations: conc, stages: [], drainedSolids: drained, residualDissolved: S,
      extractedFromGrounds: drained + S, remainingExtractable: T, issues, retainedLiquid: W + S };
  }

  /** One deterministic simulation for one parameter set. */
  function simulateStages(input, p) {
    if (input.percolation) return simulatePercolation(input, p);
    const issues = [];
    const D = input.doseGrams;
    const K = p.eEq / MODEL.emax;
    const kPerMs = p.kPerMin / 60000;
    let total = MODEL.emax * D;          // extractable still in the bed (adsorbed + dissolved in bed liquid)
    let dissolved = 0;                   // dissolved solids in bed liquid (g)
    let water = 0;                       // water in bed liquid (g)
    let t = null;
    let wetted = false;
    let drained = 0;
    const conc = {};
    const stageConc = [];
    const relax = (until) => {
      if (t !== null && until > t) {
        const target = K * total;
        dissolved = target - (target - dissolved) * Math.exp(-kPerMs * (until - t));
      }
      t = until;
    };
    for (const st of input.stages) {
      relax(st.pourEndAt);
      water += st.waterGrams;
      if (!wetted) { dissolved = Math.max(dissolved, p.rinse * K * total); wetted = true; }
      const mid = (st.valveOpenAt + st.flowStopAt) / 2;
      relax(Math.max(mid, st.pourEndAt));
      const liquid = water + dissolved;
      const c = liquid > 0 ? dissolved / liquid : 0;
      const m = st.fractions.reduce((a, f) => a + f.collected, 0);
      if (m > liquid + EPS) {
        issue(issues, 'error', 'drain-exceeds-liquid', `${st.label}: collected ${m} g exceeds the ${liquid.toFixed(1)} g of liquid the model holds — check water and weights`, st.id);
        return { ok: false, issues };
      }
      const solidsOut = c * m;
      dissolved -= solidsOut; water -= (m - solidsOut); total -= solidsOut; drained += solidsOut;
      for (const f of st.fractions) conc[f.id] = c;
      stageConc.push({ stage: st.id, concentration: c, retainedLiquid: water + dissolved });
      relax(Math.max(st.flowStopAt, t));
    }
    return { ok: true, concentrations: conc, stages: stageConc, drainedSolids: drained,
      residualDissolved: dissolved, extractedFromGrounds: drained + dissolved, remainingExtractable: total, issues };
  }

  function modelGrid(percolation = false) {
    const g = percolation ? MODEL.percolation.grid : MODEL.grid;
    const out = [];
    for (const eEq of g.eEq) for (const rinse of g.rinse) for (const kPerMin of g.kPerMin) out.push({ eEq, rinse, kPerMin });
    return out;
  }

  /**
   * Theoretical position of a cup on the chart.
   * cupInput: evaluateCup input (actual pours, or the planned blend before pouring).
   * Returns the central estimate, the parameter-range envelope and the cup's exact ratio line.
   */
  function modelCupEstimate(session, cupInput) {
    const mi = modelInputFromSession(session);
    const out = { ok: false, label: MODEL.label, basis: MODEL.basis, validity: MODEL.validity, reasons: mi.reasons, assumptions: mi.assumptions };
    if (!mi.ok) return out;
    const base = evaluateCup({ ...cupInput, measuredCupTds: null, scenario: null,
      fractions: cupInput.fractions.map((f) => ({ ...f, concentration: { value: null, provenance: PROV.MISSING } })) });
    if (hasErrors(base.issues)) { out.reasons = base.issues.map((i) => i.message); return out; }
    const D = mi.input.doseGrams;
    const M = base.masses.finalMass;
    if (!(M > 0)) { out.reasons = ['Cup has no mass yet']; return out; }
    const factor = base.masses.finalMassStatus === 'reconciled:cup-loss' && base.masses.modelMass > 0 ? M / base.masses.modelMass : 1;
    const otherSolids = (cupInput.other || []).reduce((a, o) => a + (o.solidsGrams || 0), 0);
    const run = (p) => {
      const sim = simulateStages(mi.input, p);
      if (!sim.ok) return { p, ok: false, issues: sim.issues };
      let sCup = 0, sAll = 0, mAll = 0;
      for (const f of cupInput.fractions) {
        const c = sim.concentrations[f.id];
        if (!isNum(c)) continue;
        sCup += ((cupInput.selected || {})[f.id] || 0) * c;
        if (isNum(f.collected)) { sAll += f.collected * c; mAll += f.collected; }
      }
      sCup = sCup * factor + otherSolids;
      return { p, ok: true, concentrations: sim.concentrations,
        cupTdsPercent: 100 * sCup / M, servedYieldPercent: 100 * sCup / D, solidsInCup: sCup,
        wholeBrewTdsPercent: mAll > 0 ? 100 * sAll / mAll : null, recoveredYieldPercent: 100 * sAll / D,
        groundsExtractionPercent: 100 * sim.extractedFromGrounds / D };
    };
    const perc = !!mi.input.percolation;
    if (perc) { out.basis = MODEL.percolation.basis; out.validity = 'Calibrated on one published percolation data set (a conical brewer, 20 g in 300 g) and the immersion experiments behind the equilibrium. A no-bypass HyTrac bed, your filter and grinder are not part of that data; the well-mixed bed is a simplification of a packed bed.'; }
    const central = run(perc ? MODEL.percolation.central : MODEL.central);
    if (!central.ok) { out.reasons = central.issues.map((i) => i.message); return out; }
    const runs = modelGrid(perc).map(run).filter((r) => r.ok);
    const keys = ['cupTdsPercent', 'servedYieldPercent', 'wholeBrewTdsPercent', 'recoveredYieldPercent', 'groundsExtractionPercent'];
    const range = {};
    for (const k of keys) {
      const v = runs.map((r) => r[k]).filter(isNum);
      range[k] = v.length ? [Math.min(...v), Math.max(...v)] : null;
    }
    const fractionRange = {};
    for (const f of cupInput.fractions) {
      const v = runs.map((r) => r.concentrations[f.id]).filter(isNum);
      if (v.length) fractionRange[f.id] = [Math.min(...v), Math.max(...v)];
    }
    return { ...out, ok: true, provenance: PROV.MODEL, mode: perc ? 'percolation' : 'immersion', central, range, fractionRange, runs: runs.length,
      allRuns: runs.map((r) => ({ cupTdsPercent: r.cupTdsPercent, servedYieldPercent: r.servedYieldPercent, recoveredYieldPercent: r.recoveredYieldPercent, groundsExtractionPercent: r.groundsExtractionPercent })),
      cupMass: M, doseGrams: D, ratioSlope: D / M,   // cup TDS % = served yield % × D / M — exact from masses
      note: 'All model points for this cup lie on its ratio line: the cup mass and dose are measured, only the dissolved coffee is estimated.' };
  }

  // ------------------------------------------- expected taste from chart position
  /*
   * Directional taste tendencies from published sensory maps of drip coffee, read at the cup's
   * theoretical position. NOT an intensity prediction and NOT a liking score.
   *
   *  - Batali, Ristenpart & Guinard 2020 (Sci Rep, doi 10.1038/s41598-020-73341-4): TDS had the greatest impact
   *    (PCA dim. 1, 72.2 %), extraction a lesser one (dim. 2, 10.5 %). Bitter, astringent, viscous
   *    rise with TDS; sour, citrus, berry rise with TDS and fall with PE (sour: largest effect,
   *    ~20/100 points corner to corner); black tea rises with PE and falls with TDS; brown roast /
   *    ashy peak at high TDS and high PE; nutty and fruity lean to lower TDS. Served at 65 °C.
   *  - Frost, Ristenpart & Guinard 2020 (J Food Sci): more bitter and sour at higher TDS, sweeter
   *    at lower TDS, across three roasts.
   *  - Guinard et al. 2023 (J Food Sci 88:2168): Sensory BCC — sour/citrus/red fruit at high TDS &
   *    low PE; bitter/astringent/roasted at high TDS & high PE; "sweet" at low TDS & low-to-medium
   *    PE (~18 %). Studied window TDS 1.0–1.5 %, PE 16–24 %, drip only.
   *  - Batali et al. 2020 (JSFA): in time-fractionated drip, bitter/sour/smoky correlated with
   *    fraction TDS; sweet/fruity/floral negatively — used only as a direction for reserved fractions.
   *
   * Index = sT·(TDS − 1.25)/0.25 + 0.5·sP·(PE − 20)/4, signs sT/sP ∈ {−1, 0, +1} from the papers,
   * the 0.5 reflecting PE's smaller effect; sweet uses distance from its ~18 % PE peak. Words, not
   * numbers, are shown. Every tendency is re-evaluated on all 27 model runs and labelled by how many
   * agree with the central call (likely ≥ 80 %, leaning ≥ 55 %, else uncertain) — an unweighted
   * count of plausible physics, not a probability.
   */
  const SENSORY = Object.freeze({
    centre: Object.freeze({ tds: 1.25, pe: 20 }),
    half: Object.freeze({ tds: 0.25, pe: 4 }),
    peWeight: 0.5,
    studied: Object.freeze({ tds: [1.0, 1.5], pe: [16, 24] }),
    attributes: Object.freeze([
      { id: 'sweet', label: 'Sweet impression', short: 'sweetness', tasteKey: 'sweetness', tds: -1, pePeak: 18,
        evidence: 'Sweeter at lower TDS (Frost 2020); "sweet" sits at low TDS and ~18 % extraction on the Sensory BCC (Guinard 2023).', sources: ['R05', 'R02'] },
      { id: 'sour', label: 'Sourness / acidity', short: 'acidity', tasteKey: 'juiciness', tds: 1, pe: -1,
        evidence: 'Sour rises with TDS and falls with extraction — the largest effect measured (Batali 2020); high TDS / low extraction corner (Guinard 2023).', sources: ['R11', 'R02', 'R05'] },
      { id: 'citrus', label: 'Citrus / berry fruit', short: 'citrus/berry fruit', tasteKey: 'fruit', tds: 1, pe: -1,
        evidence: 'Citrus and berry rise with TDS and fall with extraction (Batali 2020; Guinard 2023).', sources: ['R11', 'R02'] },
      { id: 'teaFloral', label: 'Tea-like / floral', short: 'tea/floral notes', tasteKey: null, tds: -1, pe: 1,
        evidence: 'Black tea rises with extraction and falls with TDS (Batali 2020); floral and fruity lean to lower TDS (Batali 2020, drip fractions).', sources: ['R11', 'R01'] },
      { id: 'body', label: 'Body / viscosity', short: 'body', tasteKey: 'body', tds: 1, pe: 0.5,
        evidence: 'Viscous rises with TDS (Batali 2020) and with extraction in later work.', sources: ['R11', 'R02'] },
      { id: 'bitter', label: 'Bitterness', short: 'bitterness', tasteKey: null, tds: 1, pe: 1,
        evidence: 'Bitter rises with TDS (Batali 2020; Frost 2020); bitter corner is high TDS and high extraction (Guinard 2023).', sources: ['R11', 'R05', 'R02'] },
      { id: 'astringent', label: 'Astringency (dry finish)', short: 'astringency', tasteKey: 'finish', inverseTaste: true, tds: 1, pe: 1,
        evidence: 'Astringent rises with TDS (Batali 2020); astringent corner is high TDS and high extraction (Guinard 2023).', sources: ['R11', 'R02'] },
      { id: 'roast', label: 'Roasted / ashy', short: 'roast/ash', tasteKey: null, tds: 1, pe: 1,
        evidence: 'Brown roast and ashy peak at high TDS and high extraction (Batali 2020; Guinard 2023).', sources: ['R11', 'R02'] }
    ]),
    notPredicted: Object.freeze(['Clarity / separation — no published link to TDS or extraction; only your tasting can tell.'])
  });

  function sensoryIndex(attr, tds, pe) {
    const t = (tds - SENSORY.centre.tds) / SENSORY.half.tds;
    if (isNum(attr.pePeak)) return attr.tds * t - SENSORY.peWeight * Math.abs(pe - attr.pePeak) / SENSORY.half.pe;
    return attr.tds * t + SENSORY.peWeight * attr.pe * (pe - SENSORY.centre.pe) / SENSORY.half.pe;
  }
  function tendencyWord(i) {
    if (i >= 1) return { dir: 2, word: 'noticeably more' };
    if (i >= 0.35) return { dir: 1, word: 'more' };
    if (i > -0.35) return { dir: 0, word: 'about typical' };
    if (i > -1) return { dir: -1, word: 'less' };
    return { dir: -2, word: 'noticeably less' };
  }

  /**
   * Expected taste for a modelled (or measured) cup.
   * position = { tds, pe, runs?: [{tds, pe}], reservedShare?: {fractionId, share, concentration} }
   *   tds = cup TDS %, pe = whole-brew extraction % (all collected fractions ÷ dose — the drip-PE analogue).
   */
  const countPhrase = (lo, hi, n) => (lo !== hi ? `${lo}–${hi} of ${n}` : lo === n ? `All ${n}` : `${lo} of ${n}`);
  function expectedTaste(position) {
    const { tds, pe } = position;
    if (!isNum(tds) || !isNum(pe)) return { ok: false, reason: 'No position on the chart' };
    const runs = (position.runs || []).filter((r) => isNum(r.tds) && isNum(r.pe));
    const flags = [];
    if (tds < SENSORY.studied.tds[0] || tds > SENSORY.studied.tds[1]) flags.push(`Cup strength ${tds.toFixed(2)} % is outside the studied 1.0–1.5 % TDS window — directions are extrapolated.`);
    if (pe < SENSORY.studied.pe[0] || pe > SENSORY.studied.pe[1]) flags.push(`Extraction ${pe.toFixed(1)} % is outside the studied 16–24 % window — the extraction part is extrapolated.`);
    const items = SENSORY.attributes.map((a) => {
      const idx = sensoryIndex(a, tds, pe);
      const t = tendencyWord(idx);
      // Agreement across the plausible-physics variants (not a probability — the grid is unweighted).
      let agree = null, total = 0;
      if (runs.length) {
        total = runs.length;
        agree = runs.filter((r) => Math.sign(tendencyWord(sensoryIndex(a, r.tds, r.pe)).dir) === Math.sign(t.dir)).length;
      }
      const share = total ? agree / total : 1;
      const confidence = share >= 0.8 ? 'likely' : share >= 0.55 ? 'leaning' : 'uncertain';
      return { id: a.id, label: a.label, short: a.short, tasteKey: a.tasteKey, inverseTaste: !!a.inverseTaste, index: idx, dir: t.dir, word: t.word,
        agree, total, confidence, consistent: confidence !== 'uncertain', evidence: a.evidence, sources: a.sources };
    });
    // Headline from the central estimate (published parameter values), with agreement stated alongside.
    const groups = {};
    for (const i of items) (groups[i.word] = groups[i.word] || []).push(i);
    const join = (l) => (l.length <= 1 ? l.join('') : l.slice(0, -1).join(', ') + ' and ' + l[l.length - 1]);
    const order = ['noticeably more', 'more', 'noticeably less', 'less', 'about typical'];
    const phrases = order.filter((w) => groups[w]).map((w) => w === 'about typical'
      ? `${join(groups[w].map((i) => i.short))} about typical`
      : `${w} ${join(groups[w].map((i) => i.short))}`);
    const headline = `${position.lead || 'Central estimate'}, compared with a classic ${SENSORY.centre.tds} % / ${SENSORY.centre.pe} % drip cup: ${phrases.join('; ')}.`;
    const firm = items.filter((i) => i.dir !== 0);
    const agreement = runs.length && firm.length
      ? `${countPhrase(Math.min(...firm.map((i) => i.agree)), Math.max(...firm.map((i) => i.agree)), runs.length)} ${position.runsNoun || 'plausible model variants'} agree with the ${firm.length > 1 ? 'more/less calls' : 'call'}.`
      : null;
    let design = null;
    const rs = position.reservedShare;
    if (rs && rs.share > 0.02) {
      design = `You held back ${Math.round(rs.share * 100)} % of ${rs.fractionId}${isNum(rs.concentration) ? ` (${rs.measured ? 'measured' : 'model ≈'} ${(100 * rs.concentration).toFixed(rs.measured ? 2 : 1)} % TDS, your most concentrated fraction)` : ''}. In time-fractionated drip brews the first fractions were the most sour, bitter and smoky, later ones sweeter, fruitier and more floral (Batali 2020) — so holding early liquid back should, if anything, push this cup further toward sweet and tea/floral and away from sour and bitter than its strength alone suggests. Direction only: drip fractions are not V4.2 stages.`;
    }
    return { ok: true, tds, pe, items, headline, agreement, flags, design, notPredicted: SENSORY.notPredicted,
      basis: 'Published sensory maps of drip coffee tasted at ~65 °C by trained panels (Batali 2020; Frost 2020; Guinard 2023). They describe tendencies, not your preferences; your blind tastings decide what you like.' };
  }

  /** The reserved fraction that matters most: held back by more than 2 % and the most concentrated. */
  function reservedShareOf(cupInput, concOf) {
    let reservedShare = null;
    for (const f of cupInput.fractions || []) {
      if (!isNum(f.collected) || f.collected <= 0) continue;
      const avail = Math.max(0, f.collected - (f.sampled || 0) - (f.lost || 0) - (f.allocatedElsewhere || 0));
      const sel = (cupInput.selected || {})[f.id] || 0;
      const share = avail > 0 ? (avail - sel) / avail : 0;
      const c = concOf(f);
      if (share > 0.02 && (!reservedShare || (isNum(c) && c > (reservedShare.concentration || 0)))) reservedShare = { fractionId: f.id, share, concentration: c };
    }
    return reservedShare;
  }
  /** Expected taste straight from a model estimate (central + all 27 runs) and the cup's reserved fractions. */
  function expectedTasteForEstimate(est, cupInput) {
    if (!est || !est.ok) return { ok: false, reason: (est && est.reasons || []).join('; ') || 'No model estimate' };
    const reservedShare = reservedShareOf(cupInput, (f) => est.central.concentrations[f.id]);
    return expectedTaste({ tds: est.central.cupTdsPercent, pe: est.central.recoveredYieldPercent,
      runs: (est.allRuns || []).map((r) => ({ tds: r.cupTdsPercent, pe: r.recoveredYieldPercent })), reservedShare });
  }

  /**
   * Expected taste for a cup, using refractometer readings when they exist:
   *  - every fraction measured → cup TDS (direct cup reading if present) and whole-brew extraction from
   *    the readings; agreement over the corners of the ±0.03 % reading accuracy.
   *  - only the cup measured → its TDS, with whole-brew extraction scaled from the model by the same
   *    ratio (one-parameter calibration); agreement over the 27 model splits.
   *  - nothing measured → the model alone.
   */
  function expectedTasteForSession(session, cupId) {
    const input = cupInputFromSession(session, cupId);
    const est = modelCupEstimate(session, input);
    const ev = evaluateCup(input);
    const cupRead = ev.measuredCup;
    const acc = R2.accuracyPercent;
    if (ev.mode === MODE.MEASURED && ev.strength) {
      const tds = cupRead ? cupRead.cupTdsPercent : ev.strength.cupTdsPercent;
      // Whole-brew extraction on the same footing as the strength: with a cup reading, the cup's own
      // extraction plus what the fraction readings say was held back. (Taking the strength from the cup but
      // the extraction from the fractions' sum put the whole brew below the cup when the two disagreed.)
      const pe = cupRead ? cupRead.servedYieldPercent + (ev.strength.recoveredYieldPercent - ev.strength.servedYieldPercent)
        : ev.strength.recoveredYieldPercent;
      const collected = sum((input.fractions || []).filter((f) => isNum(f.collected)).map((f) => f.collected));
      const dPe = acc * collected / input.doseGrams;
      const runs = [[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([a, b]) => ({ tds: tds + a * acc, pe: pe + b * dPe }));
      const ex = expectedTaste({ tds, pe, runs, lead: 'From your refractometer readings', runsNoun: 'corners of the ±0.03 % reading accuracy',
        reservedShare: (() => { const r = reservedShareOf(input, (f) => (f.concentration && isNum(f.concentration.value) ? f.concentration.value : null)); return r ? { ...r, measured: true } : null; })() });
      return { ...ex, source: 'measured' };
    }
    if (cupRead && est.ok) {
      const tds = cupRead.cupTdsPercent;
      const pe = est.central.recoveredYieldPercent * tds / est.central.cupTdsPercent;
      const runs = (est.allRuns || []).map((r) => ({ tds, pe: r.recoveredYieldPercent * tds / r.cupTdsPercent }));
      const ex = expectedTaste({ tds, pe, runs, lead: 'From your cup reading', runsNoun: 'model splits of that measured strength',
        reservedShare: reservedShareOf(input, (f) => est.central.concentrations[f.id]) });
      return { ...ex, source: 'measured-cup' };
    }
    const ex = expectedTasteForEstimate(est, input);
    return ex.ok ? { ...ex, source: 'model' } : ex;
  }

  /**
   * Model-to-model comparison with an earlier brew. Parameter errors shared by both brews largely
   * cancel, so differences are more trustworthy than either absolute position.
   */
  function compareWithPrevious(cur, prev) {
    if (!cur || !cur.ok || !prev || !prev.ok) return null;
    const z = (x, d) => (Math.abs(x) < 0.5 * Math.pow(10, -d) ? 0 : x);   // no '-0.00'
    const dT = z(cur.tds - prev.tds, 2), dP = z(cur.pe - prev.pe, 1);
    const items = cur.items.map((it) => {
      const before = prev.items.find((x) => x.id === it.id);
      const d = it.index - (before ? before.index : it.index);
      const word = d >= 0.6 ? 'more' : d >= 0.2 ? 'slightly more' : d <= -0.6 ? 'less' : d <= -0.2 ? 'slightly less' : 'about the same';
      return { id: it.id, label: it.label, short: it.short, delta: d, word };
    });
    const changed = items.filter((i) => i.word !== 'about the same');
    return { dTds: dT, dPe: dP, items, changed,
      sentence: changed.length ? `Versus your previous brew (${dT >= 0 ? '+' : ''}${dT.toFixed(2)} % TDS, ${dP >= 0 ? '+' : ''}${dP.toFixed(1)} % extraction): ` + changed.map((i) => `${i.word} ${i.short}`).join(', ') + '.'
        : `Versus your previous brew: essentially the same position (${dT >= 0 ? '+' : ''}${dT.toFixed(2)} % TDS, ${dP >= 0 ? '+' : ''}${dP.toFixed(1)} % extraction).`,
      note: 'Model-to-model difference: errors common to both brews largely cancel. Most reliable when recipe, grind and filter are unchanged.' };
  }

  /**
   * Compare a tasting with expectations. Baseline = your own mean for that attribute across other
   * brews when ≥ 3 exist (personal scale), otherwise the scale midpoint 2.5.
   */
  function compareTasting(expected, tasting, history) {
    if (!expected || !expected.ok || !tasting) return [];
    const out = [];
    for (const it of expected.items) {
      if (!it.tasteKey || !tasting.intensity || !isNum(tasting.intensity[it.tasteKey])) continue;
      const prev = (history || []).map((h) => h.intensity && h.intensity[it.tasteKey]).filter(isNum);
      const baseline = prev.length >= 3 ? prev.reduce((a, b) => a + b, 0) / prev.length : 2.5;
      const r = tasting.intensity[it.tasteKey];
      const d = r - baseline;
      let tasted = d >= 0.75 ? 1 : d <= -0.75 ? -1 : 0;
      const expDir = Math.sign(it.dir) * (it.inverseTaste ? -1 : 1);   // clean finish is the inverse of astringency
      const verdict = !it.consistent || expDir === 0 ? 'not a firm expectation' : tasted === 0 ? 'in between' : tasted === expDir ? 'as expected' : 'opposite to expected';
      out.push({ id: it.id, label: it.label, tasteKey: it.tasteKey, rating: r, baseline, baselineKind: prev.length >= 3 ? `your mean of ${prev.length}` : 'scale midpoint',
        tasted, expected: expDir, verdict });
    }
    return out;
  }

  // ------------------------------------------------ DiFluid R2 Extract refractometer
  /*
   * Facts from DiFluid's own documents:
   *  - BLE protocol: DiFluid SDK demo (MIT), docs/difluid-protocol.md and docs/protocolR2.md, v1.0.0,
   *    18 Mar 2023, R2 firmware ≥ 2.1.2. Frames: DF DF func cmd len data… sum, where sum is the low byte
   *    of the sum of every preceding byte. Advertised service 0x00FF; cleartext channel 0xAA01
   *    (encrypted 0xFF01), both on by default. Test result: concentration ×100 (signed 16-bit),
   *    refractive index ×100000 (32-bit), prism and sample-tank temperatures ×10, unit byte 0 °C / 1 °F.
   *  - Specification (retailer sheets, consistent across sellers): 0–30 % TDS, accuracy ±0.03 %,
   *    precision ±0.02 %, resolution 0.01 %; samples should be at 20–40 °C (Daily Coffee News, 2026).
   */
  const R2 = Object.freeze({
    device: 'DiFluid R2 Extract',
    advertisedService: 0x00ff, cleartext: 0xaa01, encrypted: 0xff01, minFirmware: '2.1.2',
    accuracyPercent: 0.03, precisionPercent: 0.02, resolutionPercent: 0.01,
    rangePercent: Object.freeze([0, 30]), sampleTempC: Object.freeze([20, 40]),
    errors: Object.freeze({ 1: 'test error', 2: 'calibration failed', 3: 'no liquid on the prism', 4: 'beyond the measuring range' })
  });
  const r2Sum = (bytes) => bytes.reduce((a, x) => a + x, 0) & 0xff;
  /** Build one command frame. */
  function r2Frame(func, cmd, data = []) {
    const b = [0xdf, 0xdf, func & 0xff, cmd & 0xff, data.length & 0xff, ...data.map((x) => x & 0xff)];
    b.push(r2Sum(b));
    return b;
  }
  const R2_COMMANDS = Object.freeze({
    serial: () => r2Frame(0, 0), model: () => r2Frame(0, 1), firmware: () => r2Frame(0, 2),
    singleTest: () => r2Frame(3, 0), averageTest: (n) => r2Frame(3, 1, [Math.max(1, Math.min(10, Math.round(n)))]),
    calibrate: () => r2Frame(3, 2)
  });
  /** Split a byte stream (notifications may carry several frames or split one) into verified frames. */
  function r2Parser() {
    let buf = [];
    return {
      push(bytes) {
        buf.push(...Array.from(bytes, (x) => x & 0xff));
        const out = [];
        for (;;) {
          let i = -1;
          for (let k = 0; k + 1 < buf.length; k++) if (buf[k] === 0xdf && buf[k + 1] === 0xdf) { i = k; break; }
          if (i < 0) { buf = buf.length && buf[buf.length - 1] === 0xdf ? [0xdf] : []; break; }
          if (i > 0) buf = buf.slice(i);
          if (buf.length < 5) break;
          const len = buf[4];
          if (len > 32) { out.push({ ok: false, error: 'implausible length' }); buf = buf.slice(1); continue; }
          const total = 6 + len;
          if (buf.length < total) break;
          const fr = buf.slice(0, total);
          if (r2Sum(fr.slice(0, -1)) !== fr[total - 1]) { out.push({ ok: false, error: 'checksum mismatch', bytes: fr }); buf = buf.slice(1); continue; }
          out.push({ ok: true, func: fr[2], cmd: fr[3], data: fr.slice(5, 5 + len), bytes: fr });
          buf = buf.slice(total);
        }
        return out;
      },
      pending: () => buf.length
    };
  }
  const i16 = (hi, lo) => { const v = (hi << 8) | lo; return v & 0x8000 ? v - 0x10000 : v; };
  const u32 = (a, b, c, d) => ((a << 24) >>> 0) + (b << 16) + (c << 8) + d;
  const fToC = (f) => (f - 32) * 5 / 9;
  /**
   * Turn verified frames into events: info (serial/model/firmware), started, reading (one test),
   * done (single or average finished), calibrated, error. Temperatures are returned in °C.
   */
  function r2Session() {
    let unit = 0, temps = null, serialParts = [], avg = null, finished = false, readings = 0;
    const toC = (x) => (unit === 1 ? fToC(x) : x);
    return {
      frame(f) {
        const ev = [];
        if (!f || !f.ok) return ev;
        const d = f.data;
        if (f.func === 0) {
          if (f.cmd === 0 && d.length >= 1) {
            serialParts[d[0]] = String.fromCharCode(...d.slice(1));
            if (serialParts.filter((x) => x !== undefined).length >= 3) ev.push({ type: 'info', key: 'serial', value: serialParts.join('') });
          } else if (f.cmd === 1) ev.push({ type: 'info', key: 'model', value: String.fromCharCode(...d) });
          else if (f.cmd === 2) ev.push({ type: 'info', key: 'firmware', value: String.fromCharCode(...d) });
          return ev;
        }
        if (f.func !== 3) return ev;
        if (f.cmd === 254) {
          const kind = d[0] === 3 ? 'hardware error' : 'error';
          ev.push({ type: 'error', code: d[1] ?? null, message: d[0] === 2 ? `R2 ${R2.errors[d[1]] || 'error ' + d[1]}` : `R2 ${kind} ${d[1] ?? ''}`.trim() });
          return ev;
        }
        if (f.cmd === 255) { ev.push({ type: 'error', code: null, message: 'R2 reported an unknown error' }); return ev; }
        const mode = f.cmd === 0 ? 'single' : f.cmd === 1 ? 'average' : 'calibration';
        const pkg = d[0];
        if (pkg === 0) {
          const st = d[1];
          if (st === 11 || st === 4 || st === 12) { finished = false; avg = null; readings = 0; ev.push({ type: 'started', mode }); }
          if (st === 6 && !finished) { finished = true; ev.push({ type: 'done', mode, average: avg }); }
        } else if (pkg === 1 && d.length >= 6) {
          unit = d[5];
          temps = { prismTempC: toC(i16(d[1], d[2]) / 10), sampleTempC: toC(i16(d[3], d[4]) / 10), unit: unit === 1 ? 'F' : 'C' };
        } else if (pkg === 2 && d.length >= 7) {
          const r = { tdsPercent: i16(d[1], d[2]) / 100, refractiveIndex: u32(d[3], d[4], d[5], d[6]) / 100000,
            prismTempC: temps ? temps.prismTempC : null, sampleTempC: temps ? temps.sampleTempC : null };
          if (mode === 'calibration') { ev.push({ type: 'calibrated', ok: Math.abs(r.tdsPercent) < 1e-9, ...r }); return ev; }
          readings++;
          ev.push({ type: 'reading', mode, ...r });
          if (mode === 'single') { finished = true; ev.push({ type: 'done', mode, average: null }); }
        } else if (pkg === 3 && d.length >= 7) {
          const ri = u32(d[3], d[4], d[5], d[6]) / 100000;
          avg = { tdsPercent: i16(d[1], d[2]) / 100, refractiveIndex: ri > 1 && ri < 2 ? ri : null };
        } else if (pkg === 4 && d.length >= 7) {
          const count = d[5], total = d[6];
          if (avg) Object.assign(avg, { prismTempC: toC(i16(d[1], d[2]) / 10), sampleTempC: toC(i16(d[3], d[4]) / 10), count, total });
          ev.push({ type: 'progress', count, total });
          if (count >= total && total > 0 && !finished) { finished = true; ev.push({ type: 'done', mode, average: avg }); }
        }
        return ev;
      }
    };
  }

  /** Summary of one or more readings of the same sample, with plain-language flags. */
  function refractometerSummary(values, { sampleTempC = null } = {}) {
    const v = (values || []).filter(isNum);
    if (!v.length) return { ok: false, n: 0, flags: ['No reading'] };
    const n = v.length, mean = sum(v) / n;
    const sd = n > 1 ? Math.sqrt(sum(v.map((x) => (x - mean) ** 2)) / (n - 1)) : null;
    const flags = [];
    if (v.some((x) => x < 0)) flags.push('A reading is below zero. Zero the R2 with distilled water, then re-read.');
    if (v.some((x) => x > R2.rangePercent[1])) flags.push('A reading is above the R2’s 30 % range.');
    if (isNum(sd) && sd > R2.precisionPercent + 1e-9) flags.push(`The readings spread more (SD ${sd.toFixed(3)} %) than the R2’s stated ±${R2.precisionPercent} % precision. Re-sample: stir, wipe the prism, let the sample settle to room temperature.`);
    if (isNum(sampleTempC) && (sampleTempC < R2.sampleTempC[0] || sampleTempC > R2.sampleTempC[1])) {
      flags.push(`The sample was ${sampleTempC.toFixed(1)} °C. The R2 expects ${R2.sampleTempC[0]}–${R2.sampleTempC[1]} °C; let a hot sample cool in a covered container first.`);
    }
    // Stated accuracy is systematic (same for every reading); the spread of repeats adds a random part.
    const uncertaintyPercent = Math.sqrt(R2.accuracyPercent ** 2 + (isNum(sd) ? (sd / Math.sqrt(n)) ** 2 : 0));
    return { ok: true, n, mean, sd, min: Math.min(...v), max: Math.max(...v), flags, uncertaintyPercent };
  }

  /**
   * A stored concentration from refractometer readings. value = mean of the readings (decimal).
   * Optional details are omitted rather than written as null so both editions round-trip losslessly.
   */
  function refractometerRecord({ values, mode = 'single', origin = 'manual', sampleTempC, prismTempC, refractiveIndex, sampleGrams, serial, model, firmware, zeroedAt }, at) {
    const sm = refractometerSummary(values, { sampleTempC });
    if (!sm.ok) throw new Error('No reading');
    const reading = { device: R2.device, origin, mode, tdsPercent: values.filter(isNum).slice() };
    const opt = { sampleTempC, prismTempC, refractiveIndex, sampleGrams, zeroedAt };
    for (const [k, x] of Object.entries(opt)) if (isNum(x)) reading[k] = x;
    for (const [k, x] of Object.entries({ serial, model, firmware })) if (typeof x === 'string' && x) reading[k] = x;
    return { value: sm.mean / 100, provenance: PROV.MEASURED_TDS, instrument: R2.device, recordedAt: at, reading };
  }

  /** Extraction uncertainty implied by a TDS uncertainty: EY = TDS × cup mass ÷ dose. */
  const extractionUncertainty = (tdsUncertaintyPercent, cupMassGrams, doseGrams) =>
    (isNum(tdsUncertaintyPercent) && cupMassGrams > 0 && doseGrams > 0 ? tdsUncertaintyPercent * cupMassGrams / doseGrams : null);

  /**
   * Cup reading vs the cup its measured fractions predict (mass balance: cup TDS = Σ mᵢcᵢ ÷ M).
   * Both use the same instrument, so agreement within √2 × accuracy is all a refractometer can show.
   */
  function refractometerCheck(evaluation) {
    const mc = evaluation && evaluation.measuredCup;
    if (!mc || !isNum(mc.residualPercentPoints)) return null;
    const tol = Math.SQRT2 * R2.accuracyPercent;
    const r = mc.residualPercentPoints;
    const within = Math.abs(r) <= tol + 1e-9;
    return { predictedTdsPercent: mc.predictedTdsPercent, measuredTdsPercent: mc.cupTdsPercent, residualPercentPoints: r, tolerancePercentPoints: tol, within,
      message: within
        ? `The cup reading agrees with its fractions within what the R2 can resolve (±${tol.toFixed(2)} %).`
        : r > 0
          ? `The cup reads ${r.toFixed(2)} % higher than its fractions predict. Usual causes: the cup sample evaporated while it cooled, or a fraction was sampled before it was swirled.`
          : `The cup reads ${(-r).toFixed(2)} % lower than its fractions predict. Usual causes: a fraction sample evaporated while it cooled, or the cup wasn't stirred before sampling.` };
  }

  // ------------------------------------------------ TIMEMORE scale frames (read-only)
  /*
   * TIMEMORE open-scale-protocol v1.0.3 (official repository): A5 5A | opcode | cmd | length (2, BE) |
   * payload | CRC-16 (poly 0x8005, init 0xFFFF). Reflection and CRC byte order are not stated, so all
   * four variants are tried. Weight notify: opcode 1, cmd 1, Int32 BE weight (unit not stated), Int16
   * flow, UInt16 timer, UInt8 overload. Mirrors ScaleProtocol.swift. Used only to recognise frames in
   * a recorded trace; grams are never inferred from raw counts.
   */
  function crc16Modbus(bytes) { let c = 0xffff; for (const b of bytes) { c ^= b; for (let i = 0; i < 8; i++) c = (c & 1) ? (c >>> 1) ^ 0xa001 : c >>> 1; } return c & 0xffff; }
  function crc16Cms(bytes) { let c = 0xffff; for (const b of bytes) { c ^= b << 8; for (let i = 0; i < 8; i++) c = (c & 0x8000) ? ((c << 1) ^ 0x8005) & 0xffff : (c << 1) & 0xffff; } return c & 0xffff; }
  const TM_VARIANTS = ['modbus-be', 'modbus-le', 'cms-be', 'cms-le'];
  function tmMatches(variant, body, hi, lo) {
    const c = variant.startsWith('modbus') ? crc16Modbus(body) : crc16Cms(body);
    return variant.endsWith('be') ? hi === (c >> 8) && lo === (c & 0xff) : lo === (c >> 8) && hi === (c & 0xff);
  }
  function timemoreParser() {
    let buf = []; let locked = null; let failures = 0;
    return {
      push(bytes) {
        buf.push(...Array.from(bytes, (x) => x & 0xff));
        const out = [];
        for (;;) {
          let i = -1;
          for (let k = 0; k + 1 < buf.length; k++) if (buf[k] === 0xa5 && buf[k + 1] === 0x5a) { i = k; break; }
          if (i < 0) { buf = buf.length && buf[buf.length - 1] === 0xa5 ? [0xa5] : []; break; }
          if (i > 0) buf = buf.slice(i);
          if (buf.length < 6) break;
          const len = (buf[4] << 8) | buf[5];
          if (len > 64) { buf = buf.slice(1); continue; }
          const total = 8 + len;
          if (buf.length < total) break;
          const body = buf.slice(0, 6 + len), hi = buf[6 + len], lo = buf[7 + len];
          const v = (locked ? [locked] : TM_VARIANTS).find((x) => tmMatches(x, body, hi, lo));
          if (v) { locked = locked || v; out.push({ opcode: body[2], cmd: body[3], payload: body.slice(6), variant: v }); buf = buf.slice(total); }
          else { failures++; buf = buf.slice(1); }
        }
        return out;
      },
      get failures() { return failures; }, get variant() { return locked; }
    };
  }
  function timemoreWeight(f) {
    if (!f || f.opcode !== 1 || f.cmd !== 1 || f.payload.length !== 9) return null;
    const p = f.payload;
    const w = ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) | 0;
    const fl = ((p[4] << 8) | p[5]); 
    return { weightRaw: w, flowRaw: fl & 0x8000 ? fl - 0x10000 : fl, timerSec: (p[6] << 8) | p[7], overload: p[8] ? 1 : 0 };
  }

  /** Raw counts → grams: the divisor (1, 10, 100 or 1000) whose conversion matches the display, if exactly one does. */
  const SCALE_DIVISORS = [1, 10, 100, 1000];
  // ------------------------------------------------ which Bluetooth device is this?
  /*
   * From the advertised name and the GATT services found after connecting. The name decides first: FFF0 and
   * 00FF are generic vendor services that many unrelated devices use, so a service alone only says "a scale
   * that speaks TIMEMORE's published format" or "something with the R2's service".
   *  - TIMEMORE's open protocol (service FFF0, notify FFF1) is published for the DOT (TES017) and Basic3 Link
   *    (TES016); other TIMEMORE models, the Black Mirror 2 (TES008) among them, may use another format.
   *  - DiFluid R2: advertised service 0x00FF, cleartext characteristic 0xAA01 (DiFluid's document).
   */
  const BLE_KINDS = Object.freeze({ timemore: 'TIMEMORE scale', r2: 'DiFluid R2', scale: 'scale', unknown: 'device' });
  const short16 = (u) => {
    if (typeof u === 'number') return u.toString(16).padStart(4, '0');
    const m = /^0000([0-9a-f]{4})-0000-1000-8000-00805f9b34fb$/i.exec(String(u || ''));
    return m ? m[1].toLowerCase() : String(u || '').toLowerCase();
  };
  function classifyBleDevice(name, serviceUuids = null) {
    const n = String(name || '').trim();
    const known = Array.isArray(serviceUuids);
    const sv = known ? serviceUuids.map(short16) : [];
    const timemoreName = /timemore|black\s*mirror|^tes0\d\d/i.test(n);
    const r2Name = /difluid|\br2\b|r2\s*extract|^dft-?r/i.test(n);
    const open = sv.includes('fff0');
    if (r2Name) return { kind: 'r2', label: BLE_KINDS.r2, name: n, protocol: !known ? 'unknown' : sv.includes('00ff') ? 'r2' : 'other' };
    if (timemoreName) return { kind: 'timemore', label: BLE_KINDS.timemore, name: n, protocol: !known ? 'unknown' : open ? 'timemore-open' : 'other' };
    if (known && open) return { kind: 'scale', label: BLE_KINDS.scale, name: n, protocol: 'timemore-open' };
    if (known && sv.includes('00ff')) return { kind: 'r2', label: BLE_KINDS.r2, name: n, protocol: 'r2', byService: true };
    return { kind: 'unknown', label: BLE_KINDS.unknown, name: n, protocol: known ? 'other' : 'unknown' };
  }

  function inferScaleDivisor(raw, displayedGrams, toleranceGrams = 0.15) {
    if (!isNum(raw) || !isNum(displayedGrams) || Math.abs(displayedGrams) < 1) return null;
    const m = SCALE_DIVISORS.filter((d) => Math.abs(raw / d - displayedGrams) <= toleranceGrams);
    return m.length === 1 ? m[0] : null;
  }
  /** Stable-weight state from recent [tMs, grams] samples (same provisional rule as the native app). */
  function stableReading(samples, nowMs, { windowMs = 1000, toleranceGrams = 0.2, minSamples = 5, staleMs = 2000 } = {}) {
    if (!samples || !samples.length) return { state: 'none', grams: null };
    const last = samples[samples.length - 1];
    if (nowMs - last[0] > staleMs) return { state: 'stale', grams: last[1] };
    const w = samples.filter((p) => p[0] >= last[0] - windowMs);
    if (w.length < minSamples || w[w.length - 1][0] - w[0][0] < windowMs * 0.8) return { state: 'moving', grams: last[1] };
    const gs = w.map((p) => p[1]);
    if (Math.max(...gs) - Math.min(...gs) <= toleranceGrams) return { state: 'stable', grams: sum(gs) / gs.length };
    return { state: 'moving', grams: last[1] };
  }

  // ------------------------------------------------ end-of-brew result: where the cup sits
  /**
   * The classic Coffee Brewing Control Chart as it is printed: 14–26 % extraction, 0.80–1.60 % TDS, nine named
   * cells around the 18–22 % / 1.15–1.35 % centre, and brewing-ratio lines in grams of coffee per litre of brew
   * water. The printed ratio lines put the beverage at water − 2 × coffee (read off the chart: the 55 g line
   * meets 26 % at 1.60 %, the 70 g line meets 1.60 % at 19.7 %, the 45 g line meets 26 % at 1.29 %).
   */
  const CLASSIC_CHART = Object.freeze({
    extractionPercent: [14, 26], tdsPercent: [0.8, 1.6], retainedWaterPerGram: 2,
    ratioLinesGPerL: [40, 45, 50, 55, 60, 65, 70],
    rows: ['STRONG', '', 'WEAK'], cols: ['UNDER-DEVELOPED', '', 'BITTER'],
  });
  /** TDS (%) per extraction (%) on a classic ratio line. */
  const classicRatioSlope = (gPerL) => gPerL / (1000 - CLASSIC_CHART.retainedWaterPerGram * gPerL);
  /** The classic ratio (g/L) whose line has this slope (TDS % per extraction %). */
  const classicRatioOf = (slope) => (1000 * slope) / (1 + CLASSIC_CHART.retainedWaterPerGram * slope);
  /** The classic chart's cell for a point: row by strength, column by extraction, and its printed name. */
  function classicZone(tds, ey) {
    const R = REFERENCE_REGION;
    const row = tds > R.tdsPercent[1] ? 0 : tds < R.tdsPercent[0] ? 2 : 1;
    const col = ey < R.extractionPercent[0] ? 0 : ey > R.extractionPercent[1] ? 2 : 1;
    const name = row === 1 && col === 1 ? 'IDEAL OPTIMUM BALANCE' : [CLASSIC_CHART.rows[row], CLASSIC_CHART.cols[col]].filter(Boolean).join(' ');
    return { row, col, name };
  }
  /** Measured position of a cup: the cup's own reading, else its fractions' readings blended by mass. Null without readings. */
  function measuredPosition(session, cup, ev, D, M) {
    if (ev.measuredCup) {
      const r = cup.measuredCupTds && cup.measuredCupTds.reading;
      const u = r ? refractometerSummary(r.tdsPercent).uncertaintyPercent : R2.accuracyPercent;
      return { source: 'cup', tds: ev.measuredCup.cupTdsPercent, ey: ev.measuredCup.servedYieldPercent, uTds: u, uEy: extractionUncertainty(u, M, D),
        readings: r ? r.tdsPercent.length : 1 };
    }
    if (ev.mode === MODE.MEASURED && ev.strength) {
      const u = R2.accuracyPercent;
      return { source: 'fractions', tds: ev.strength.cupTdsPercent, ey: ev.strength.servedYieldPercent, uTds: u, uEy: extractionUncertainty(u, M, D), readings: null };
    }
    return null;
  }
  /** Measured position of every blended cup in a session (for history). */
  // ------------------------------------------------ the three yields, never interchangeable
  /*
   * delivered  — dissolved solids in the finished cup ÷ dose: what you drink. Measured with a cup reading
   *              (or derived from fraction readings and the grams in the cup).
   * recovered  — dissolved solids in every fraction collected (the cup, what you held back, R2 samples) ÷ dose.
   *              Measured only when every fraction was read; with only the cup read, the held-back part is the
   *              model's, so it comes with the spread of the model's variants, each scaled to your reading.
   * total      — solids that left the grounds, including liquid still held in the wet bed. Not measurable in
   *              this workflow: always the model, scaled to your reading when there is one.
   * A reading's own uncertainty (±0.03 % TDS on the R2) is stated separately from the model's spread.
   */
  function yieldLadder(session, cupId, opts = {}) {
    const input = cupInputFromSession(session, cupId);
    if (!input) return { ok: false, reason: 'no such cup' };
    const ev = evaluateCup(input);
    const D = input.doseGrams;
    const r = brewResult(session, cupId, opts);
    const est = modelCupEstimate(session, input);
    const out = { ok: false, delivered: null, recovered: null, total: null, notes: [] };
    if (!(D > 0)) { out.reason = 'no dose'; return out; }
    const acc = R2.accuracyPercent / 100;
    const runs = est.ok ? est.allRuns || [] : [];
    const span = (vals) => { const v = vals.filter(isNum); return v.length ? [Math.min(...v), Math.max(...v)] : null; };
    // delivered: the point the chart draws
    if (r.ok) {
      out.delivered = { percent: r.point.ey, basis: r.point.source === 'model' ? 'model' : 'measured', from: r.point.source,
        uncertainty: r.point.source === 'model' ? null : r.point.uEy, range: r.point.source === 'model' && est.ok ? est.range.servedYieldPercent : null };
    }
    // recovered and total: anchored to what was measured
    const strength = ev.mode === MODE.MEASURED && ev.strength ? ev.strength : null;
    const collected = sum(ev.masses.perFraction.map((f) => f.collected || 0));
    if (strength) {
      const pct = ev.measuredCup ? ev.measuredCup.servedYieldPercent + (strength.recoveredYieldPercent - strength.servedYieldPercent) : strength.recoveredYieldPercent;
      out.recovered = { percent: pct, basis: 'measured', from: ev.measuredCup ? 'cup reading plus fraction readings' : 'fraction readings',
        uncertainty: 100 * collected * acc / D, range: null };
      if (est.ok && est.central.recoveredYieldPercent > 0) {
        // anchored to the same recovered yield shown above, so the three always stand in order
        const k = pct / est.central.recoveredYieldPercent;
        out.total = { percent: est.central.groundsExtractionPercent * k, basis: 'model', from: 'model scaled to your readings',
          range: span(runs.map((x) => (x.recoveredYieldPercent > 0 ? x.groundsExtractionPercent * pct / x.recoveredYieldPercent : null))), uncertainty: null };
      }
    } else if (ev.measuredCup && est.ok && est.central.cupTdsPercent > 0) {
      const t = ev.measuredCup.cupTdsPercent;
      const k = t / est.central.cupTdsPercent;
      out.recovered = { percent: est.central.recoveredYieldPercent * k, basis: 'model', from: 'model scaled to your cup reading',
        range: span(runs.map((x) => (x.cupTdsPercent > 0 ? x.recoveredYieldPercent * t / x.cupTdsPercent : null))), uncertainty: null };
      out.total = { percent: est.central.groundsExtractionPercent * k, basis: 'model', from: 'model scaled to your cup reading',
        range: span(runs.map((x) => (x.cupTdsPercent > 0 ? x.groundsExtractionPercent * t / x.cupTdsPercent : null))), uncertainty: null };
    } else if (est.ok) {
      out.recovered = { percent: est.central.recoveredYieldPercent, basis: 'model', from: 'model', range: est.range.recoveredYieldPercent, uncertainty: null };
      out.total = { percent: est.central.groundsExtractionPercent, basis: 'model', from: 'model', range: est.range.groundsExtractionPercent, uncertainty: null };
    }
    // everything in the cup (nothing held back, no samples): recovered and delivered are the same solids
    out.heldBackGrams = sum(r.ok ? r.held.map((h) => h.grams) : []);
    out.unreadHeld = r.ok ? r.held.filter((h) => h.basis !== 'measured' && h.grams > 0.5).map((h) => h.id) : [];
    out.ok = !!(out.delivered || out.recovered);
    return out;
  }

  function cupPositions(session) {
    const out = [];
    for (const cup of session.cups || []) {
      if (!cup.blendedAt) continue;
      let ev; try { ev = evaluateCup(cupInputFromSession(session, cup.id)); } catch (e) { continue; }
      const D = gramsOf(session.dose), M = ev.masses.finalMass;
      if (!(D > 0) || !(M > 0) || ev.masses.finalMassStatus === 'discrepancy') continue;
      const p = measuredPosition(session, cup, ev, D, M);
      if (p) out.push({ sessionId: session.id, cupId: cup.id, at: cup.blendedAt, recipeId: session.recipe && session.recipe.id, tds: p.tds, ey: p.ey, source: p.source });
    }
    return out;
  }
  /**
   * Where a finished cup sits on the brewing chart, for the end-of-brew result.
   *  - point: the R2 reading of the cup (or its measured fractions); the model estimate only when nothing was read.
   *  - zones: against the historical 1.15–1.35 % / 18–22 % region (context, not a target).
   *  - line: the cup's exact mass line (TDS = extraction × dose ÷ cup) and whether it can reach that region at this cup size.
   *  - levers: blend changes computed by mass balance from the cup's own solids — returning the held-back fraction,
   *    dropping or adding bypass water, the water that would read 1.25 % — exact except for the concentration of
   *    the held-back fraction, which is measured, or the model's scaled to the cup reading, or the model's.
   *  - history: earlier measured cups of the same recipe.
   */
  function brewResult(session, cupId, { history = [], targetTds = 1.25 } = {}) {
    const out = { ok: false, reason: null, point: null, model: null, zones: null, classicZone: null, line: null, levers: [], held: [], grounds: null, history: [], historySummary: null };
    const cup = (session.cups || []).find((c) => c.id === cupId);
    if (!cup) { out.reason = 'No such cup'; return out; }
    const input = cupInputFromSession(session, cupId);
    const ev = evaluateCup(input);
    const D = gramsOf(session.dose), M = ev.masses.finalMass;
    if (ev.masses.finalMassStatus === 'discrepancy') { out.reason = 'The weighed cup and the logged pours disagree — say why first'; return out; }
    if (!(D > 0) || !(M > 0)) { out.reason = 'Dose and cup mass are needed'; return out; }
    const est = modelCupEstimate(session, input);
    const meas = measuredPosition(session, cup, ev, D, M);
    if (meas) out.point = meas;
    else if (est.ok) out.point = { source: 'model', tds: est.central.cupTdsPercent, ey: est.central.servedYieldPercent, uTds: null, uEy: null, readings: null };
    else { out.reason = (est.reasons || []).join('; ') || 'Not enough logged data'; return out; }
    const p = out.point;
    if (est.ok) {
      out.model = { tds: est.central.cupTdsPercent, ey: est.central.servedYieldPercent, tdsRange: est.range.cupTdsPercent, eyRange: est.range.servedYieldPercent,
        mode: est.mode, residual: null, inside: null };
      if (p.source !== 'model') {
        out.model.residual = p.tds - est.central.cupTdsPercent;
        out.model.inside = p.tds >= est.range.cupTdsPercent[0] - 1e-9 && p.tds <= est.range.cupTdsPercent[1] + 1e-9;
      }
    }
    const R = REFERENCE_REGION;
    const zone = (v, [lo, hi], u) => ({ value: v, lo, hi, where: v < lo ? 'below' : v > hi ? 'above' : 'inside', by: v < lo ? lo - v : v > hi ? v - hi : 0,
      nearEdge: isNum(u) && (Math.abs(v - lo) <= u || Math.abs(v - hi) <= u) });
    out.zones = { tds: zone(p.tds, R.tdsPercent, p.uTds), ey: zone(p.ey, R.extractionPercent, p.uEy) };
    const slope = D / M, solids = p.tds / 100 * M;
    const eyForStrength = R.tdsPercent.map((t) => t / slope);
    const lo = Math.max(eyForStrength[0], R.extractionPercent[0]), hi = Math.min(eyForStrength[1], R.extractionPercent[1]);
    out.classicZone = classicZone(p.tds, p.ey);
    out.line = { slope, doseGrams: D, cupGrams: M, solidsGrams: solids, eyForClassicStrength: eyForStrength, classicGramsPerLiter: classicRatioOf(slope),
      reachesClassicRegion: lo <= hi, classicExtractionOnLine: lo <= hi ? [lo, hi] : null };
    // held-back fractions and their concentration
    const k = p.source !== 'model' && est.ok && est.central.cupTdsPercent > 0 ? p.tds / est.central.cupTdsPercent : 1;
    const frById = Object.fromEntries((session.fractions || []).map((f) => [f.id, f]));
    for (const r of ev.masses.perFraction) {
      if (!(r.reserved > 0.5)) continue;
      const f = frById[r.id];
      let c = null, basis = null;
      if (f && f.concentration && f.concentration.provenance === PROV.MEASURED_TDS && isNum(f.concentration.value)) { c = f.concentration.value; basis = 'measured'; }
      else if (est.ok && isNum(est.central.concentrations[r.id])) { c = est.central.concentrations[r.id] * k; basis = p.source === 'model' ? 'model' : 'model scaled to your reading'; }
      out.held.push({ id: r.id, grams: r.reserved, share: r.available > 0 ? r.reserved / r.available : null, concentration: c, basis });
    }
    const at = (id, label, dm, ds, basis, extra = {}) => {
      const m = M + dm, sv = solids + ds;
      if (!(m > 0)) return;
      out.levers.push({ id, label, deltaGrams: dm, tds: 100 * sv / m, ey: 100 * sv / D, dTds: 100 * sv / m - p.tds, dEy: 100 * sv / D - p.ey, basis, ...extra });
    };
    for (const h of out.held) if (isNum(h.concentration)) at(`return-${h.id}`, `Return the rest of ${h.id}`, h.grams, h.grams * h.concentration, h.basis, { fractionId: h.id });
    const bypass = ev.masses.bypassGrams || 0;
    if (bypass > 0.5) at('no-bypass', 'Leave out the bypass water', -bypass, 0, 'mass balance');
    at('more-bypass', 'Add 15 g more water', 15, 0, 'mass balance');
    // dilution only: the water that would bring these solids to your target strength (default 1.25 %)
    const target = isNum(targetTds) && targetTds > 0 ? targetTds : 1.25, need = 100 * solids / target - M;
    if (Math.abs(p.tds - target) >= R2.accuracyPercent && Math.abs(need) >= 2 && need >= -bypass - 1e-9) at('to-classic-strength', need >= 0 ? `Add ${Math.round(need)} g water` : `Use ${Math.round(-need)} g less bypass`, need, 0, 'mass balance', { targetTds: target });
    // what the brew yielded: the cup plus what was held back (samples and spills aside)
    const heldKnown = out.held.filter((h) => isNum(h.concentration));
    if (heldKnown.length === out.held.length) {
      out.grounds = { percent: p.ey + 100 * sum(heldKnown.map((h) => h.grams * h.concentration)) / D,
        basis: out.held.length ? out.held.map((h) => h.basis).join(', ') : 'everything is in the cup' };
    }
    // history: earlier measured cups of the same recipe
    const recipeId = session.recipe && session.recipe.id;
    out.history = history.filter((x) => x && x.id !== session.id && x.recipe && x.recipe.id === recipeId)
      .flatMap(cupPositions).sort((a, b) => a.at - b.at).slice(-10);
    if (out.history.length) {
      const t = out.history.map((h) => h.tds), e = out.history.map((h) => h.ey);
      const mean = (a) => sum(a) / a.length, sd = (a) => (a.length > 1 ? Math.sqrt(sum(a.map((x) => (x - mean(a)) ** 2)) / (a.length - 1)) : null);
      const last = out.history[out.history.length - 1];
      out.historySummary = { n: out.history.length, meanTds: mean(t), sdTds: sd(t), meanEy: mean(e), sdEy: sd(e),
        vsLast: p.source !== 'model' ? { dTds: p.tds - last.tds, dEy: p.ey - last.ey } : null };
    }
    out.ok = true;
    return out;
  }

  // ------------------------------------------------ pour detection from a scale trace
  /**
   * How you poured, from the weight stream of a scale under the dripper. PROVISIONAL thresholds for a
   * gooseneck pour sampled at ~10 Hz (TIMEMORE sends every 100 ms), to be tuned on real traces.
   *  - Water poured into a dripper standing on the scale can only add weight, and no kettle pours
   *    30 g/s. A fall, or a rise that fast, is a step (tare, vessel lifted or set down); the reading
   *    is allowed 0.5 s to settle and the step is taken out of the running total ("water in").
   *  - Flow rate = least-squares slope of water-in over a centred 1 s window.
   *  - A pour starts when the rate stays ≥ 1 g/s for 0.3 s and ends when it stays < 0.4 g/s for 0.6 s;
   *    pauses under 1.5 s are one pour; edges are placed where water-in moves by 0.3 g.
   */
  const POUR = Object.freeze({
    minDtMs: 50, stepRiseGrams: 2.0, stepRiseRateGPerS: 30, stepDropGrams: 0.8, settleMs: 500,
    rateWindowMs: 1000, onRateGPerS: 1.0, offRateGPerS: 0.4, onHoldMs: 300, offHoldMs: 600,
    edgeGrams: 0.3, mergeGapMs: 1500, minPourGrams: 2, minPourMs: 500, tareZeroGrams: 1.0, maxSeriesPoints: 400,
    planMatchWindowSec: [-15, 25],
  });
  const median3 = (a, b, c) => Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));
  function lsSlope(x, y, a, b) {
    const m = b - a + 1; if (m < 2) return 0;
    let sx = 0, sy = 0; for (let q = a; q <= b; q++) { sx += x[q]; sy += y[q]; }
    const mx = sx / m, my = sy / m; let num = 0, den = 0;
    for (let q = a; q <= b; q++) { const dx = x[q] - mx; num += dx * (y[q] - my); den += dx * dx; }
    return den > 0 ? num / den : 0;
  }
  /**
   * @param trace { startedAt: ms epoch, samples: [[msFromStart, grams], …] }
   * @returns { ok, reason, pours[], steps[], series[], summary, live, pouredAt(ms) }
   */
  function pourAnalysis(trace) {
    const K = POUR;
    const out = { ok: false, reason: null, pours: [], steps: [], series: [], summary: null, live: null, pouredAt: () => 0 };
    const base = trace && isNum(trace.startedAt) ? trace.startedAt : 0;
    const pts = ((trace && trace.samples) || []).map((p, i) => [p && p[0], p && p[1], i]).filter((p) => isNum(p[0]) && isNum(p[1]))
      .sort((a, b) => a[0] - b[0] || a[2] - b[2]);
    const sm = [];
    for (const p of pts) { if (sm.length && sm[sm.length - 1][0] === p[0]) sm[sm.length - 1] = p; else sm.push(p); }
    const n = sm.length;
    if (n < 5) { out.reason = 'Not enough scale readings'; return out; }
    const t = sm.map((p) => p[0]);
    const g = sm.map((p, i) => (i === 0 || i === n - 1) ? p[1] : median3(sm[i - 1][1], p[1], sm[i + 1][1]));
    // 1. steps
    const fast = new Array(n).fill(false);
    for (let i = 1; i < n; i++) {
      const d = g[i] - g[i - 1], dt = Math.max(t[i] - t[i - 1], K.minDtMs);
      if (d <= -K.stepDropGrams || (d >= K.stepRiseGrams && d * 1000 / dt >= K.stepRiseRateGPerS)) fast[i] = true;
    }
    const absorb = new Array(n).fill(false);
    for (let i = 1; i < n;) {
      if (!fast[i]) { i++; continue; }
      const a = i - 1; let until = t[i] + K.settleMs; let j = i + 1;
      while (j < n && t[j] <= until) { if (fast[j]) until = t[j] + K.settleMs; j++; }
      for (let k = a + 1; k < j; k++) absorb[k] = true;
      const before = g[a], after = g[j - 1], delta = after - before;
      out.steps.push({ at: base + t[i], endAt: base + t[j - 1], before, after, delta,
        kind: Math.abs(after) <= K.tareZeroGrams && Math.abs(before) > 3 ? 'tare' : delta < 0 ? 'lifted' : 'placed' });
      i = j;
    }
    // 2. water in (steps removed)
    const P = new Array(n); P[0] = 0;
    for (let k = 1; k < n; k++) P[k] = P[k - 1] + (absorb[k] ? 0 : g[k] - g[k - 1]);
    // 3. flow rate
    const ts = t.map((x) => (x - t[0]) / 1000);
    const half = K.rateWindowMs / 2000;
    const rate = new Array(n);
    for (let k = 0, lo = 0, hi = 0; k < n; k++) {
      while (ts[lo] < ts[k] - half) lo++;
      if (hi < k) hi = k;
      while (hi + 1 < n && ts[hi + 1] <= ts[k] + half) hi++;
      rate[k] = lsSlope(ts, P, lo, hi);
    }
    // 4. pours (hysteresis), then edges, merging and filtering
    const segs = [];
    let on = false, above = -1, below = -1, startIdx = -1, lastEnd = 0;
    for (let k = 0; k < n; k++) {
      const r = rate[k];
      if (!on) {
        if (r >= K.onRateGPerS) {
          if (above < 0) above = k;
          if (t[k] - t[above] >= K.onHoldMs) {
            let s0 = above; while (s0 > lastEnd && rate[s0 - 1] >= K.offRateGPerS) s0--;
            on = true; startIdx = s0; below = -1;
          }
        } else above = -1;
      } else if (r < K.offRateGPerS) {
        if (below < 0) below = k;
        if (t[k] - t[below] >= K.offHoldMs) { segs.push([startIdx, below, false]); lastEnd = below; on = false; above = -1; below = -1; }
      } else below = -1;
    }
    if (on) segs.push([startIdx, below >= 0 ? below : n - 1, true]);
    const edged = segs.map(([a, b, ongoing]) => {
      let s0 = a; for (let k = a; k <= b; k++) if (P[k] - P[a] > K.edgeGrams) { s0 = Math.max(a, k - 1); break; }
      let e0 = b; if (!ongoing) for (let k = b; k >= s0; k--) if (P[b] - P[k] > K.edgeGrams) { e0 = Math.min(b, k + 1); break; }
      return [s0, e0, ongoing];
    });
    const merged = [];
    for (const sg of edged) {
      const last = merged[merged.length - 1];
      if (last && t[sg[0]] - t[last[1]] < K.mergeGapMs) { last[1] = sg[1]; last[2] = sg[2]; } else merged.push(sg.slice());
    }
    for (const [a, b, ongoing] of merged) {
      const grams = P[b] - P[a], ms = t[b] - t[a];
      if (ongoing ? grams < 0.5 : (grams < K.minPourGrams || ms < K.minPourMs)) continue;
      let peak = 0; for (let k = a; k <= b; k++) peak = Math.max(peak, rate[k]);
      const mid = []; for (let k = a; k <= b; k++) if (ts[k] >= ts[a] + 0.5 && ts[k] <= ts[b] - 0.5) mid.push(rate[k]);
      let steadiness = null;
      if (mid.length >= 4) {
        const mu = sum(mid) / mid.length;
        if (mu > 0) steadiness = 100 * Math.sqrt(sum(mid.map((r) => (r - mu) * (r - mu))) / mid.length) / mu;
      }
      out.pours.push({ startAt: base + t[a], endAt: base + t[b], grams, seconds: ms / 1000, meanRate: ms > 0 ? grams * 1000 / ms : 0,
        peakRate: peak, steadinessPercent: steadiness, ongoing });
    }
    // 5. summary, live state, series
    const pouringSec = sum(out.pours.map((p) => p.seconds));
    const poured = sum(out.pours.map((p) => p.grams));
    const pauses = out.pours.slice(1).map((p, j) => (p.startAt - out.pours[j].endAt) / 1000);
    out.summary = { pours: out.pours.length, pouredGrams: poured, waterInGrams: P[n - 1], pouringSec,
      meanRate: pouringSec > 0 ? poured / pouringSec : null, peakRate: out.pours.length ? Math.max(...out.pours.map((p) => p.peakRate)) : null,
      pausesSec: pauses, steps: out.steps.length, durationSec: ts[n - 1], samples: n };
    let lo = n - 1; while (lo > 0 && ts[lo - 1] >= ts[n - 1] - 1) lo--;
    const lastPour = out.pours[out.pours.length - 1];
    out.live = { at: base + t[n - 1], reading: sm[n - 1][1], waterIn: P[n - 1], rate: lsSlope(ts, P, lo, n - 1),
      pouring: !!(lastPour && lastPour.ongoing), settling: absorb[n - 1] };
    const stride = Math.max(1, Math.ceil(n / K.maxSeriesPoints));
    for (let k = 0; k < n; k += stride) out.series.push({ at: base + t[k], waterIn: P[k], rate: rate[k], reading: g[k] });
    if ((n - 1) % stride !== 0) out.series.push({ at: base + t[n - 1], waterIn: P[n - 1], rate: rate[n - 1], reading: g[n - 1] });
    out.pouredAt = (at) => {
      const x = at - base;
      if (!(x > t[0])) return P[0];
      if (x >= t[n - 1]) return P[n - 1];
      let a = 0, b = n - 1; while (b - a > 1) { const m = (a + b) >> 1; if (t[m] <= x) a = m; else b = m; }
      return P[a] + (P[b] - P[a]) * (x - t[a]) / (t[b] - t[a]);
    };
    out.ok = true;
    return out;
  }

  /** Detected pours against a percolation pour schedule (pulses on the brew clock). */
  function pourVsPulses(an, { startAt, pulses }) {
    if (!an || !an.ok || !isNum(startAt) || !pulses || !pulses.length) return null;
    const [w0, w1] = POUR.planMatchWindowSec;
    const first = an.pours.find((p) => p.startAt >= startAt + w0 * 1000);
    const zeroAt = first ? Math.min(first.startAt, startAt) : startAt;
    const baseline = an.pouredAt(zeroAt);
    let from = 0;
    const rows = pulses.map((pu, j) => {
      const planned = startAt + pu.atSec * 1000;
      let best = -1, bestD = Infinity;
      for (let q = from; q < an.pours.length; q++) {
        const d = (an.pours[q].startAt - planned) / 1000;
        if (d < w0 || d > w1) continue;
        if (Math.abs(d) < bestD) { bestD = Math.abs(d); best = q; }
      }
      if (best < 0) return { index: j, label: pu.label || null, plannedAtSec: pu.atSec, plannedToGrams: pu.toGrams, matched: false };
      from = best + 1;
      const p = an.pours[best];
      return { index: j, label: pu.label || null, plannedAtSec: pu.atSec, plannedToGrams: pu.toGrams, matched: true,
        actualAtSec: (p.startAt - startAt) / 1000, lateSec: (p.startAt - planned) / 1000, actualToGrams: an.pouredAt(p.endAt) - baseline,
        grams: p.grams, meanRate: p.meanRate, ongoing: p.ongoing };
    });
    return { zeroAt, baseline, rows, unmatchedPours: an.pours.length - rows.filter((r) => r.matched).length };
  }

  /** Detected pours assigned to brew stages by time (immersion stages and percolation alike). */
  function pourByStage(an, session) {
    if (!an || !an.ok) return [];
    const st = session.stages || [];
    return st.map((x, i) => {
      const e = x.events || {};
      const prev = st[i - 1] && st[i - 1].events || {};
      const next = st[i + 1] && st[i + 1].events || {};
      const fromRaw = isNum(e.pourStartAt) ? e.pourStartAt : isNum(prev.flowStopAt) ? prev.flowStopAt : isNum(prev.valveOpenAt) ? prev.valveOpenAt : -Infinity;
      const from = fromRaw - 3000;
      const to = x.kind === 'percolation' ? (isNum(e.flowStopAt) ? e.flowStopAt : Infinity)
        : isNum(e.valveOpenAt) ? e.valveOpenAt : isNum(e.flowStopAt) ? e.flowStopAt : isNum(next.pourStartAt) ? next.pourStartAt - 3000 : Infinity;
      const ps = an.pours.filter((p) => { const m = (p.startAt + p.endAt) / 2; return m >= from && m <= to; });
      const grams = sum(ps.map((p) => p.grams)), secs = sum(ps.map((p) => p.seconds));
      return { stageId: x.id, label: x.label, kind: x.kind, targetGrams: x.waterTarget, pours: ps.length, grams,
        meanRate: secs > 0 ? grams / secs : null, startAt: ps.length ? ps[0].startAt : null, endAt: ps.length ? ps[ps.length - 1].endAt : null };
    });
  }

  // ------------------------------------------------ experiment planning
  /** Reservation feasibility across several planned cups. */
  function checkReservations(available, requests) {
    const totals = {};
    for (const r of requests) for (const [id, g] of Object.entries(r.grams || {})) totals[id] = (totals[id] || 0) + g;
    const rows = Object.keys({ ...available, ...totals }).map((id) => {
      const a = available[id] || 0; const t = totals[id] || 0;
      return { id, requested: t, available: a, shortfall: Math.max(0, t - a) };
    });
    return { feasible: rows.every((r) => r.shortfall <= EPS), rows };
  }

  /**
   * Equal-final-mass cups from ONE brew. Each cup's 100 % reference is its equal
   * share of each fraction; withheld fraction mass is replaced with water so
   * every cup ends at the same mass (documented compensation).
   */
  function planEqualMassCups({ available, cups, bypassTotal = 0, bypassStreams = null }) {
    const n = cups.length;
    const issues = [];
    if (n < 1) { issue(issues, 'error', 'no-cups', 'Plan needs at least one cup', null); return { ok: false, issues }; }
    const ids = Object.keys(available);
    const share = Object.fromEntries(ids.map((id) => [id, available[id] / n]));
    const reference = sum(ids.map((id) => share[id]));
    const bypassPerCup = bypassTotal / n;
    const target = reference + bypassPerCup;
    const plan = cups.map((c) => {
      const grams = {};
      for (const id of ids) {
        const pct = c.returnPercent && isNum(c.returnPercent[id]) ? c.returnPercent[id] : 100;
        if (pct < 0 || pct > 100) issue(issues, 'error', 'invalid-percent', `${c.label}: ${id} return must be 0–100 %`, id);
        grams[id] = share[id] * Math.min(100, Math.max(0, pct)) / 100;
      }
      const fractionMass = sum(Object.values(grams));
      const compensation = reference - fractionMass;
      const streams = (bypassStreams || [{ label: 'bypass', share: 1 }]).map((s) => ({ label: s.label, grams: bypassPerCup * s.share, tempC: s.tempC ?? null }));
      return { label: c.label, grams, fractionMass, compensationWater: compensation, bypass: streams, finalMass: fractionMass + compensation + bypassPerCup };
    });
    const check = checkReservations(available, plan.map((p) => ({ grams: p.grams })));
    return { ok: check.feasible && !hasErrors(issues), targetFinalMass: target, perCupShare: share, plan, check, issues,
      note: 'Withheld fraction mass is replaced by clean water so cups are compared at equal mass.' };
  }

  /**
   * Blend Designer: several tasting cups from ONE extraction, so the cups differ only in how they are blended.
   * Each cup takes a percentage of its equal share of every fraction (100 % = what is left ÷ number of cups),
   * then water by one rule:
   *   'equal-mass' — every cup brought to the same final mass (withheld coffee replaced by water);
   *   'equal-tds'  — every cup brought to the same strength, from measured fraction readings only. Water can
   *                  dilute but never concentrate, so the target can't exceed the weakest cup's undiluted strength;
   *   'water'      — the grams of water you set for each cup (a bypass study).
   * Strength and delivered yield are predicted only from measured readings of every fraction a cup uses;
   * otherwise they stay unknown. Water adds mass, never solids. No fraction is planned beyond what is left.
   */
  function planBlends({ available, concentrations = {}, cups, mode = 'equal-mass', targetTds = null, targetMass = null, baseWater = 0, waterGrams = [], doseGrams = null }) {
    const issues = [];
    const n = (cups || []).length;
    if (n < 1 || n > 4) { issue(issues, 'error', 'cup-count', 'Plan 1 to 4 cups', null); return { ok: false, issues, plan: [] }; }
    const ids = Object.keys(available || {});
    const share = Object.fromEntries(ids.map((id) => [id, Math.max(0, available[id] || 0) / n]));
    const plan = cups.map((c, k) => {
      const grams = {};
      for (const id of ids) {
        const raw = c.percent && isNum(c.percent[id]) ? c.percent[id] : 100;
        if (raw < 0 || raw > 100) issue(issues, 'error', 'invalid-percent', `${c.label}: ${id} must be 0–100 %`, id);
        grams[id] = share[id] * Math.min(100, Math.max(0, raw)) / 100;
      }
      const fractionMass = sum(Object.values(grams));
      const used = ids.filter((id) => grams[id] > EPS);
      const measured = used.length > 0 && used.every((id) => isNum(concentrations[id]) && concentrations[id] > 0);
      const solids = measured ? sum(used.map((id) => grams[id] * concentrations[id])) : null;
      return { label: c.label, percent: Object.fromEntries(ids.map((id) => [id, c.percent && isNum(c.percent[id]) ? c.percent[id] : 100])),
        grams, fractionMass, solids, measured, undilutedTdsPercent: measured && fractionMass > 0 ? 100 * solids / fractionMass : null, water: 0 };
    });
    if (plan.some((p) => !(p.fractionMass > 0))) issue(issues, 'error', 'empty-cup', 'A cup has no coffee in it', null);
    let target = null;
    if (mode === 'equal-mass') {
      target = isNum(targetMass) ? targetMass : Math.max(...plan.map((p) => p.fractionMass)) + Math.max(0, baseWater || 0);
      for (const p of plan) p.water = target - p.fractionMass;
      if (plan.some((p) => p.water < -EPS)) issue(issues, 'error', 'mass-unreachable',
        `${target.toFixed(1)} g is lighter than a cup's coffee alone (${Math.max(...plan.map((p) => p.fractionMass)).toFixed(1)} g); water can't be taken out`, 'targetMass');
    } else if (mode === 'equal-tds') {
      if (!plan.every((p) => p.measured)) {
        issue(issues, 'error', 'tds-needs-readings', 'Equal strength needs an R2 reading of every fraction the cups use', 'concentrations');
      } else {
        const weakest = plan.reduce((a, b) => (b.undilutedTdsPercent < a.undilutedTdsPercent ? b : a));
        const dflt = Math.min(...plan.map((p) => 100 * p.solids / (p.fractionMass + Math.max(0, baseWater || 0))));
        target = isNum(targetTds) ? targetTds : dflt;
        if (target > weakest.undilutedTdsPercent + 1e-9) {
          issue(issues, 'error', 'tds-unreachable',
            `${weakest.label} is ${weakest.undilutedTdsPercent.toFixed(2)} % with no water at all; water can dilute but never concentrate, so the cups can only meet at ${weakest.undilutedTdsPercent.toFixed(2)} % or below`, 'targetTds');
        } else {
          for (const p of plan) p.water = p.solids / (target / 100) - p.fractionMass;
        }
      }
    } else if (mode === 'water') {
      plan.forEach((p, k) => { const w = waterGrams[k]; p.water = isNum(w) ? w : 0; if (p.water < 0) issue(issues, 'error', 'negative-water', `${p.label}: water can't be negative`, 'water'); });
    } else issue(issues, 'error', 'mode', `Unknown mode ${mode}`, 'mode');
    for (const p of plan) {
      p.water = Math.max(0, p.water);
      p.finalMass = p.fractionMass + p.water;
      p.tdsPercent = p.measured && p.finalMass > 0 ? 100 * p.solids / p.finalMass : null;
      p.deliveredYieldPercent = p.measured && doseGrams > 0 ? 100 * p.solids / doseGrams : null;
    }
    const check = checkReservations(available, plan.map((p) => ({ grams: p.grams })));
    return { ok: check.feasible && !hasErrors(issues), mode, target, plan, check, issues, perCupShare: share,
      note: mode === 'equal-tds' ? 'Strength from your R2 readings of each fraction, blended by mass; the cups still need reading to confirm it.'
        : mode === 'equal-mass' ? 'Withheld coffee is replaced by water so every cup weighs the same; strengths differ.'
          : 'Each cup gets the water you set; water adds mass, never coffee.' };
  }

  // ------------------------------------------------ learning from your own brews
  /*
   * Organises measurements and blind scores; predicts nothing. Brews of the same coffee are compared by what
   * was actually set and measured. A cup is an observation; the same settings brewed twice or more make a
   * replicate group; a difference is "repeated" only when both sides were brewed at least twice, and
   * "blind-confirmed" only when a blind pair from one extraction chose the same way. Strength and yields come
   * from R2 readings only; model estimates are left out on purpose.
   */
  const LEARN_KEYS = Object.freeze([
    ['recipe', 'Recipe'], ['dose', 'Dose (g)'], ['grind', 'Grind'], ['dripper', 'Dripper'], ['filter', 'Filter'],
    ['water', 'Water'], ['kettle', 'Kettle (°C)'], ['stageWater', 'Stage water (g)'],
    ['returnE', 'E returned (%)'], ['returnM', 'M returned (%)'], ['returnL', 'L returned (%)'], ['bypass', 'Water added (g)']
  ]);
  const LEARN_ATTRS = Object.freeze(['fruit', 'sweetness', 'juiciness', 'clarity', 'body', 'finish']);
  const beanKey = (s) => String((s.bean && s.bean.name) || '').trim().toLowerCase();
  const meanSd = (v) => {
    const x = v.filter(isNum); if (!x.length) return { n: 0, mean: null, sd: null };
    const m = sum(x) / x.length;
    return { n: x.length, mean: m, sd: x.length > 1 ? Math.sqrt(sum(x.map((a) => (a - m) ** 2)) / (x.length - 1)) : null };
  };
  function cupRecord(session, cup, override = null) {
    const ev = evaluateSessionCup(session, cup.id);
    const pf = Object.fromEntries(ev.masses.perFraction.map((f) => [f.id, f]));
    const ret = (id) => (pf[id] && pf[id].available > 0 ? Math.round(100 * pf[id].selected / pf[id].available) : null);
    const logged = sum((cup.bypass || []).map((b) => b.grams || 0));
    const planned = sum((cup.bypassPlan || []).map((b) => b.grams || 0));
    const eq = session.equipment || {};
    const settings = {
      recipe: session.recipe && session.recipe.id, dose: isNum(gramsOf(session.dose)) ? Math.round(gramsOf(session.dose) * 10) / 10 : null,
      grind: eq.grinder ? `${eq.grinder.name || ''} ${eq.grinder.setting || ''}`.trim() : null,
      dripper: eq.dripper || null, filter: eq.filter || null, water: eq.water || null,
      kettle: eq.kettleTempC && isNum(eq.kettleTempC.value) ? eq.kettleTempC.value : null,
      stageWater: (session.stages || []).map((st) => (st.water && isNum(st.water.valueGrams) ? Math.round(st.water.valueGrams) : st.waterTarget)).join('/'),
      returnE: ret('E'), returnM: ret('M'), returnL: ret('L'),
      bypass: Math.round(2 * (logged > 0 ? logged : planned)) / 2
    };
    let tds = null, delivered = null, recovered = null, from = null;
    if (ev.measuredCup) { tds = ev.measuredCup.cupTdsPercent; delivered = ev.measuredCup.servedYieldPercent; from = 'cup'; }
    else if (ev.mode === MODE.MEASURED && ev.strength) { tds = ev.strength.cupTdsPercent; delivered = ev.strength.servedYieldPercent; from = 'fractions'; }
    if (ev.mode === MODE.MEASURED && ev.strength) recovered = ev.measuredCup ? ev.measuredCup.servedYieldPercent + (ev.strength.recoveredYieldPercent - ev.strength.servedYieldPercent) : ev.strength.recoveredYieldPercent;
    const blind = !!cup.code && session.cups.length > 1;
    // a caller that tracks the cup after mixing (water added, bloom returned) can supply the strength of the cup as served
    // and of each tasting; aliquot cups (portions of another cup) are charted but kept out of the settings comparisons
    const o = typeof override === 'function' ? override(session, cup) : null;
    if (o && (isNum(o.tds) || o.changed || o.aliquot)) { tds = isNum(o.tds) ? o.tds : null; delivered = isNum(o.delivered) ? o.delivered : null; from = o.from || 'cup-after-changes'; if (o.aliquot) recovered = null; }
    const tastings = (session.tastings || []).filter((t) => t.cupId === cup.id && !t.fractionId)
      .map((t) => ({ id: t.id, round: t.round, liking: t.liking, intensity: { ...(t.intensity || {}) }, tempC: t.measuredTempC, blind,
        tds: o && o.tastingTds && t.id in o.tastingTds ? o.tastingTds[t.id] : tds }));
    const byRound = {};
    for (const t of tastings) (byRound[t.round] = byRound[t.round] || []).push(t);
    const liking = meanSd(tastings.map((t) => t.liking)).mean;
    return { sessionId: session.id, cupId: cup.id, at: cup.blendedAt || session.createdAt, bean: (session.bean && session.bean.name) || '',
      condition: cup.condition || null, code: cup.code || null, blind, settings, tds, delivered, recovered, from, tastings, byRound, liking, aliquot: !!(o && o.aliquot) };
  }
  function learningSummary(sessions, { bean = null, cupOverride = null } = {}) {
    const brewed = (sessions || []).filter((s) => (s.cups || []).some((c) => c.blendedAt));
    const latestFirst = brewed.slice().sort((a, b) => b.createdAt - a.createdAt);
    const beans = [];
    for (const s of latestFirst) { const k = beanKey(s); if (k && !beans.some((b) => b.key === k)) beans.push({ key: k, name: s.bean.name.trim(), brews: 0 }); }
    for (const b of beans) b.brews = brewed.filter((s) => beanKey(s) === b.key).length;
    const key = bean ? String(bean).trim().toLowerCase() : (beans[0] && beans[0].key);
    const mine = brewed.filter((s) => beanKey(s) === key).sort((a, b) => a.createdAt - b.createdAt);
    const all = mine.flatMap((s) => s.cups.filter((c) => c.blendedAt).map((c) => cupRecord(s, c, cupOverride))).sort((a, b) => a.at - b.at);
    const records = all.filter((r) => !r.aliquot);
    const out = { ok: records.length > 0, beans, bean: (beans.find((b) => b.key === key) || {}).name || bean || '', keys: LEARN_KEYS, records,
      groups: [], changes: null, findings: [], blind: [], points: [], next: null,
      counts: { brews: mine.length, cups: records.length, measured: records.filter((r) => isNum(r.tds)).length, tasted: records.filter((r) => isNum(r.liking)).length } };
    if (!out.ok) return out;
    // replicate groups: identical settings
    const sig = (r) => LEARN_KEYS.map(([k]) => String(r.settings[k])).join('|');
    const map = new Map();
    for (const r of records) { const k = sig(r); if (!map.has(k)) map.set(k, { sig: k, settings: r.settings, records: [] }); map.get(k).records.push(r); }
    out.groups = [...map.values()].map((g) => ({ ...g, n: g.records.length, brews: new Set(g.records.map((r) => r.sessionId)).size,
      tds: meanSd(g.records.map((r) => r.tds)), liking: meanSd(g.records.map((r) => r.liking)),
      attrs: Object.fromEntries(LEARN_ATTRS.map((a) => [a, meanSd(g.records.flatMap((r) => r.tastings.map((t) => t.intensity[a])))])) }));
    // what changed: the latest cup against the previous brew of this coffee
    const last = records[records.length - 1];
    const prev = records.slice(0, -1).reverse().find((r) => r.sessionId !== last.sessionId);
    if (prev) out.changes = { latest: last, previous: prev, keys: LEARN_KEYS.filter(([k]) => String(last.settings[k]) !== String(prev.settings[k])).map(([k, l]) => ({ key: k, label: l, from: prev.settings[k], to: last.settings[k] })) };
    // findings: two settings groups that differ in exactly one setting, both tasted
    const gs = out.groups.filter((g) => g.liking.n > 0);
    for (let i = 0; i < gs.length; i++) for (let j = i + 1; j < gs.length; j++) {
      const diff = LEARN_KEYS.filter(([k]) => String(gs[i].settings[k]) !== String(gs[j].settings[k]));
      if (diff.length !== 1) continue;
      const [k, label] = diff[0];
      const [a, b] = [gs[i], gs[j]].sort((x, y) => x.records[0].at - y.records[0].at);
      const nBrews = Math.min(a.brews, b.brews);
      const dLiking = b.liking.mean - a.liking.mean;
      const spread = Math.max(a.liking.sd || 0, b.liking.sd || 0);
      out.findings.push({ key: k, label, a: { value: a.settings[k], n: a.brews, liking: a.liking.mean, tds: a.tds.mean },
        b: { value: b.settings[k], n: b.brews, liking: b.liking.mean, tds: b.tds.mean }, dLiking,
        dTds: isNum(a.tds.mean) && isNum(b.tds.mean) ? b.tds.mean - a.tds.mean : null,
        level: nBrews >= 2 ? (Math.abs(dLiking) > spread ? 'repeated' : 'within the spread') : 'single observation' });
    }
    // blind pairs from one extraction: which cup won, at which temperature
    for (const s of mine) {
      if (!(s.cups.length > 1 && s.cups.every((c) => c.code))) continue;
      for (const p of s.preferences || []) {
        const win = s.cups.find((c) => c.id === p.preferredCupId);
        out.blind.push({ sessionId: s.id, at: p.at, round: p.round, variable: (s.experiment && s.experiment.variable) || 'blend',
          winner: win ? win.condition || win.label : null, others: s.cups.filter((c) => c !== win).map((c) => c.condition || c.label) });
      }
    }
    // the chart: liking against measured strength, one point per tasting
    out.points = all.flatMap((r) => r.tastings.filter((t) => isNum(t.liking) && isNum(t.tds)).map((t) => ({ tds: t.tds, liking: t.liking, round: t.round, blind: r.blind || r.aliquot, at: r.at, sessionId: r.sessionId, aliquot: r.aliquot })));
    out.counts.unplotted = all.filter((r) => isNum(r.liking) && !r.tastings.some((t) => isNum(t.liking) && isNum(t.tds))).length;
    out.counts.aliquots = all.length - records.length;
    // one next experiment, from rules
    const best = gs.slice().sort((x, y) => y.liking.mean - x.liking.mean)[0];
    const single = out.findings.find((f) => f.level === 'single observation' && Math.abs(f.dLiking) >= 1);
    const bypassStudied = out.blind.some((b) => /water/.test(b.variable));
    const name = out.bean || 'this coffee';
    if (!isNum(last.tds)) out.next = { kind: 'measure', text: `Read your next ${name} cup with the R2. Without a reading, strength and yield are estimates and can't be compared between brews.` };
    else if (!isNum(last.liking)) out.next = { kind: 'taste', text: `Taste the latest ${name} cup at 60 °C and 45 °C, blind if you can. Your scores are what this view learns from.` };
    else if (best && best.brews < 2) out.next = { kind: 'repeat', sessionId: best.records[best.records.length - 1].sessionId,
      text: `Repeat your best-liked ${name} brew exactly (liking ${best.liking.mean.toFixed(1)}). One brew is an observation; the same result twice is a finding.` };
    else if (single) out.next = { kind: 'confirm', text: `Check the ${single.label.toLowerCase()} change again: ${single.a.value} → ${single.b.value} moved liking by ${single.dLiking > 0 ? '+' : ''}${single.dLiking.toFixed(1)} in a single brew. Brew it again, or make both versions from one extraction with the Blend Designer and taste them blind.` };
    else if (!bypassStudied && last.settings.bypass >= 25) {
      const lo = Math.max(0, last.settings.bypass - 25);
      out.next = { kind: 'strength', from: last.settings.bypass, to: lo,
        text: `Test strength on its own: from one extraction, make two cups with the Blend Designer with the same blend and ${last.settings.bypass} g against ${lo} g of water (full-cup equivalent), then taste them blind at 60 °C and 45 °C. Water changes strength, not extraction.` };
    } else out.next = { kind: 'one-variable', text: `Change one setting at a time from your best ${name} brew, and repeat a change before trusting it.` };
    return out;
  }

  // ------------------------------------------------ randomness & blinding
  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  function shuffle(arr, rng) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  function blindCodes(n, rng) {
    const set = new Set();
    while (set.size < n) set.add(String(100 + Math.floor(rng() * 900)));
    return [...set];
  }

  // ------------------------------------------------------ simple stats
  function binomialTailAtLeast(k, n, p) {
    if (k <= 0) return 1;
    if (k > n) return 0;
    let total = 0;
    for (let i = k; i <= n; i++) total += choose(n, i) * Math.pow(p, i) * Math.pow(1 - p, n - i);
    return Math.min(1, total);
  }
  function choose(n, k) { let r = 1; for (let i = 1; i <= k; i++) r = r * (n - k + i) / i; return r; }

  /** Paired blind preferences → "B preferred in 3 of 4" with an exact sign-test p. */
  function preferenceSummary(trials) {
    const decided = trials.filter((t) => t.preferred === 'A' || t.preferred === 'B');
    const a = decided.filter((t) => t.preferred === 'A').length;
    const b = decided.length - a;
    const n = decided.length;
    const leader = a === b ? null : (a > b ? 'A' : 'B');
    const k = Math.max(a, b);
    return {
      total: trials.length, decided: n, noPreference: trials.length - n, A: a, B: b, leader,
      sentence: n === 0 ? 'No decided trials yet.'
        : leader ? `${leader} preferred in ${k} of ${n} decided trial${n === 1 ? '' : 's'}${trials.length > n ? ` (${trials.length - n} no preference)` : ''}.`
          : `Tied: ${a} vs ${b}.`,
      twoSidedSignTestP: n === 0 ? null : Math.min(1, 2 * binomialTailAtLeast(k, n, 0.5)),
      caution: 'Exploratory. Small numbers of trials cannot separate a real preference from day-to-day variation.'
    };
  }

  function triangleSummary(correct, total) {
    return { correct, total, chance: 1 / 3, pAtLeast: total ? binomialTailAtLeast(correct, total, 1 / 3) : null,
      note: 'ISO 4120-style triangle test tally; one-sided p versus guessing (1/3).' };
  }

  // --------------------------------------------- canonical JSON + export
  /**
   * Canonical JSON: object keys sorted by UTF-16 code unit, no whitespace,
   * numbers in ECMAScript Number#toString form, undefined members omitted.
   * Swift reproduces this exactly so checksums match across editions.
   */
  function canonicalJSON(value) {
    if (value === null) return 'null';
    const t = typeof value;
    if (t === 'number') {
      if (!Number.isFinite(value)) throw new Error('canonicalJSON: non-finite number');
      return Object.is(value, -0) ? '0' : String(value);
    }
    if (t === 'boolean') return value ? 'true' : 'false';
    if (t === 'string') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map((v) => (v === undefined ? 'null' : canonicalJSON(v))).join(',') + ']';
    if (t === 'object') {
      const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
      return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJSON(value[k])).join(',') + '}';
    }
    throw new Error(`canonicalJSON: unsupported type ${t}`);
  }

  async function sha256Hex(text) {
    const bytes = new TextEncoder().encode(text);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  }

  const DICTIONARY = Object.freeze({
    units: { mass: 'g', temperature: '°C', time: 'ms since Unix epoch (timestamps) / s (durations)', concentration: 'decimal mass fraction (0.015 = 1.5 % TDS)' },
    provenance: {
      observed_ble: 'Weight decoded from a verified Bluetooth scale stream',
      observed_manual: 'Weight read from the scale display and entered by the user',
      sensor_time: 'Timestamp captured by the app when the user tapped',
      measured_tds: 'Coffee-specific TDS measured with an instrument',
      nominal: 'Recipe target or device setting, not a measurement',
      assumed: 'User-declared assumption',
      derived: 'Computed only from measured inputs',
      scenario: 'Computed from at least one assumption — NOT MEASURED',
      model: 'Theoretical estimate from a published-parameter extraction model — NOT MEASURED',
      missing: 'Not recorded'
    },
    modes: { 'observed-mass-only': 'No coffee TDS known; masses only', scenario: 'Hypothetical solids allocation', measured: 'Every collected fraction has measured TDS' }
  });

  async function buildExport(payload, edition, appVersion) {
    const body = canonicalJSON(payload);
    return {
      format: 'aliquot-journal',
      schemaVersion: SCHEMA_VERSION,
      coreVersion: CORE_VERSION,
      edition, appVersion,
      exportedAt: new Date().toISOString(),
      dictionary: DICTIONARY,
      checksum: { algorithm: 'SHA-256', over: 'canonicalJSON(payload)', value: await sha256Hex(body) },
      payload
    };
  }

  /** Dry-run import: validate envelope, schema and checksum. Never mutates. */
  async function validateImport(obj) {
    const problems = [];
    if (!obj || typeof obj !== 'object') return { ok: false, problems: ['Not a JSON object'] };
    if (obj.format !== 'aliquot-journal') {
      return { ok: false, legacy: true, problems: ['Not an ALIQUOT export. It can be archived verbatim as a legacy record.'] };
    }
    if (!isNum(obj.schemaVersion)) problems.push('Missing schemaVersion');
    else if (obj.schemaVersion > SCHEMA_VERSION) problems.push(`Export uses schema ${obj.schemaVersion}; this app understands up to ${SCHEMA_VERSION}. Update the app first.`);
    if (!obj.payload || !Array.isArray(obj.payload.sessions)) problems.push('payload.sessions missing');
    if (!obj.checksum || obj.checksum.algorithm !== 'SHA-256') problems.push('Checksum missing');
    else if (obj.payload) {
      let actual;
      try { actual = await sha256Hex(canonicalJSON(obj.payload)); } catch (e) { problems.push('Payload contains invalid numbers'); }
      if (actual && actual !== obj.checksum.value) problems.push('Checksum mismatch — file was altered or damaged');
    }
    const sessions = obj.payload && Array.isArray(obj.payload.sessions) ? obj.payload.sessions : [];
    const ids = new Set();
    for (const s of sessions) {
      if (!s || typeof s.id !== 'string') { problems.push('A session has no id'); continue; }
      if (ids.has(s.id)) problems.push(`Duplicate session id ${s.id}`);
      ids.add(s.id);
      const sv = s.schemaVersion || 1;
      if (sv > SCHEMA_VERSION) problems.push(`Session ${s.id} uses newer schema ${sv}`);
    }
    return { ok: problems.length === 0, problems, sessionCount: sessions.length,
      legacyCount: obj.payload && Array.isArray(obj.payload.legacy) ? obj.payload.legacy.length : 0 };
  }

  /** Merge plan: new ids are added; same id + identical content skipped; same id + different content kept as a conflict copy. */
  function planMerge(existing, incoming) {
    const byId = new Map(existing.map((s) => [s.id, s]));
    const add = [], skip = [], conflicts = [];
    for (const s of incoming) {
      const cur = byId.get(s.id);
      if (!cur) add.push(s);
      else if (canonicalJSON(cur) === canonicalJSON(s)) skip.push(s.id);
      else conflicts.push({ id: s.id, incoming: s });
    }
    return { add, skip, conflicts };
  }

  /** Schema migration hook. v1 is the first ALIQUOT schema. */
  function migrateSession(s) {
    const out = JSON.parse(JSON.stringify(s));
    if (!out.schemaVersion) out.schemaVersion = 1;
    return out;
  }

  // --------------------------------------------------------------- CSV
  function csvCell(v) {
    if (v === null || v === undefined) return '';
    const s = typeof v === 'number' ? String(v) : String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  const CSV_COLUMNS = [
    ['session_id', 'Session identifier'], ['created_at', 'ISO time the brew started'], ['recipe', 'Recipe name and version'],
    ['bean', 'Bean'], ['dose_g', 'Dry coffee dose (g)'], ['dose_provenance', 'Provenance of dose'],
    ['fraction', 'Fraction id (E/M/L…)'], ['collected_g', 'Collected mass (g)'], ['collected_provenance', 'Provenance of collected mass'],
    ['sampled_g', 'Tasting samples removed (g)'], ['lost_g', 'Transfer/spill loss (g)'], ['selected_g', 'Grams of this fraction in cup 1'],
    ['actual_hold_s', 'Measured hold, pour end → valve open (s)'], ['drawdown_s', 'Valve open → flow stop (s)'],
    ['fraction_tds_percent', 'Fraction TDS (%) — measured or scenario'], ['fraction_tds_provenance', 'measured_tds / scenario / missing'],
    ['bypass_g', 'Bypass water in cup 1 (g)'], ['cup_model_mass_g', 'Cup 1 mass from logged streams (g)'],
    ['cup_measured_mass_g', 'Cup 1 weighed mass (g)'], ['cup_mass_status', 'Final mass reconciliation status'],
    ['cup_tds_percent', 'Cup 1 TDS (%) — blank unless measured or scenario'], ['served_yield_percent', 'Delivered solids ÷ dose (%)'],
    ['strength_provenance', 'derived (from measured) / scenario / blank'], ['liking_best', 'Highest overall liking (1–9) recorded for cup 1'],
    ['fraction_tds_instrument', 'Instrument for the fraction TDS'], ['fraction_tds_readings', 'Number of readings averaged for the fraction TDS'],
    ['fraction_tds_sd', 'Standard deviation of those readings (% TDS)'], ['fraction_sample_temp_c', 'Sample temperature reported or entered (°C)'],
    ['cup_measured_tds_percent', 'Cup 1 TDS read directly from the cup (%)'], ['cup_tds_instrument', 'Instrument for the cup reading'],
    ['cup_tds_readings', 'Number of readings averaged for the cup'], ['cup_tds_sd', 'Standard deviation of the cup readings (% TDS)'], ['cup_vs_fractions_pp', 'Cup reading minus the TDS its measured fractions predict (percentage points)']
  ];

  function readingCells(c, withTemp) {
    const r = c && c.reading;
    const sm = r ? refractometerSummary(r.tdsPercent) : null;
    const cells = [c ? c.instrument || '' : '', r ? r.tdsPercent.length : '', sm && isNum(sm.sd) ? sm.sd : ''];
    if (withTemp) cells.push(r && isNum(r.sampleTempC) ? r.sampleTempC : '');
    return cells;
  }
  function sessionsToCSV(sessions) {
    const header = CSV_COLUMNS.map((c) => c[0]).join(',');
    const lines = [header];
    for (const s of sessions) {
      const cup = (s.cups || [])[0];
      let ev = null;
      try { ev = cup ? evaluateSessionCup(s, cup.id) : null; } catch (e) { ev = null; }
      const inv = inventory(s);
      const liking = (s.tastings || []).filter((t) => !cup || t.cupId === cup.id).map((t) => t.liking).filter(isNum);
      for (const f of s.fractions || []) {
        const st = (s.stages || []).find((x) => x.id === f.stageId);
        const tm = st ? stageTiming(st, Date.now()) : {};
        const evF = ev && ev.solids ? ev.solids.perFraction.find((p) => p.id === f.id) : null;
        const fTds = f.concentration && f.concentration.provenance === PROV.MEASURED_TDS ? f.concentration.value * 100
          : (evF && ev.mode === MODE.SCENARIO && evF.concentration !== null ? evF.concentration * 100 : null);
        const row = [
          s.id, s.createdAt ? new Date(s.createdAt).toISOString() : '', `${s.recipe ? s.recipe.name : ''}`, s.bean ? s.bean.name : '',
          gramsOf(s.dose), s.dose && s.dose.provenance, f.id, gramsOf(f.collected), f.collected && f.collected.provenance,
          inv[f.id] ? inv[f.id].sampled : '', inv[f.id] ? inv[f.id].lost : '',
          cup ? sum((cup.allocations || []).filter((a) => a.fractionId === f.id).map((a) => a.grams)) : '',
          tm.actualHoldSec ?? '', tm.drawdownSec ?? '',
          fTds, f.concentration && f.concentration.provenance === PROV.MEASURED_TDS ? 'measured_tds' : (fTds !== null ? 'scenario' : 'missing'),
          ev ? ev.masses.bypassGrams : '', ev ? ev.masses.modelMass : '', ev ? ev.masses.measuredFinalMass : '', ev ? ev.masses.finalMassStatus : '',
          ev && ev.strength ? ev.strength.cupTdsPercent : '', ev && ev.strength ? ev.strength.servedYieldPercent : '',
          ev && ev.strength ? ev.strength.provenance : '', liking.length ? Math.max(...liking) : '',
          ...readingCells(f.concentration && f.concentration.provenance === PROV.MEASURED_TDS ? f.concentration : null, true),
          cup && cup.measuredCupTds ? cup.measuredCupTds.value * 100 : '',
          ...readingCells(cup ? cup.measuredCupTds : null, false),
          ev && ev.measuredCup && isNum(ev.measuredCup.residualPercentPoints) ? ev.measuredCup.residualPercentPoints : ''
        ];
        lines.push(row.map(csvCell).join(','));
      }
    }
    return lines.join('\r\n') + '\r\n';
  }

  function csvDictionary() {
    return ['column,description', ...CSV_COLUMNS.map((c) => `${c[0]},${csvCell(c[1])}`)].join('\r\n') + '\r\n';
  }

  // --------------------------------------------------------- recipes
  const RECIPES = Object.freeze([
    {
      id: 'v4.2', name: 'V4.2 three-stage fractionation', version: '4.2', primary: true,
      doseGrams: 15.0, grinder: { name: '1Zpresso ZP6 Special', setting: '4.2' },
      dripper: 'UFO V3 01 on Hario Switch base', filter: 'UFO Type A', kettleTempC: 94,
      stages: [
        { id: 'E', label: 'Early', kind: 'closed', waterGrams: 60, holdSec: 30, stir: 'none', fractions: [{ id: 'E', label: 'E — Early' }] },
        { id: 'M', label: 'Middle', kind: 'closed', waterGrams: 80, holdSec: 120, stir: 'standardized gentle stir', fractions: [{ id: 'M', label: 'M — Middle' }] },
        { id: 'L', label: 'Late', kind: 'closed', waterGrams: 40, holdSec: 30, stir: 'none', fractions: [{ id: 'L', label: 'L — Late' }] }
      ],
      blend: { E: { mode: 'percent', value: 65 }, M: { mode: 'percent', value: 100 }, L: { mode: 'percent', value: 100 } },
      blendOrder: ['M', 'L', 'E'],
      bypass: [{ id: 'room', label: 'Room-temperature water', grams: 15, nominalTempC: null }, { id: 'hot', label: 'Hot water (~90 °C)', grams: 30, nominalTempC: 90 }],
      tasteAtC: [60, 45],
      note: 'E 65 % is a trial setting, not a published optimum.'
    },
    {
      id: 'hytrac-p1', name: 'HyTrac P1 percolation fractionation', version: '1',
      doseGrams: 15.0, grinder: { name: '1Zpresso ZP6 Special', setting: '' }, dripper: 'MAVO HyTrac (no-bypass cone)', filter: 'V01 conical paper', kettleTempC: 94,
      stages: [
        { id: 'P', label: 'Percolation', kind: 'percolation', waterGrams: 210, holdSec: null, stir: 'none',
          pulses: [{ atSec: 0, toGrams: 45, label: 'Bloom' }, { atSec: 35, toGrams: 130, label: 'Second pour' }, { atSec: 65, toGrams: 210, label: 'Last pour', tare: true }],
          switchAtSec: [55, 105],
          fractions: [{ id: 'E', label: 'E — Early drips' }, { id: 'M', label: 'M — Middle' }, { id: 'L', label: 'L — Late drawdown' }] }
      ],
      blend: { E: { mode: 'percent', value: 65 }, M: { mode: 'percent', value: 100 }, L: { mode: 'percent', value: 100 } },
      blendOrder: ['M', 'L', 'E'],
      bypass: [{ id: 'room', label: 'Room-temperature water', grams: 15, nominalTempC: null }],
      tasteAtC: [60, 45],
      note: 'Pure percolation with the V4.2 idea: collect E, M and L by time, hold back 35 % of E, return M and L whole, add 15 g bypass. Designed with the percolation model (a hypothesis): E ≈ 3 %, M ≈ 0.7 %, L ≈ 1.0 % TDS; cup ≈ 176 g at ≈ 1.17 % TDS. Start at your usual pour-over grind and adjust so the flow stops near 2:35. A trial setting, not a tested optimum.'
    },
    {
      id: 'v3.2', name: 'V3.2 late-wash hybrid', version: '3.2',
      doseGrams: 15.0, grinder: { name: '1Zpresso ZP6 Special', setting: '' }, dripper: 'Hario Switch', filter: '', kettleTempC: 94,
      stages: [
        { id: 'S1', label: 'Closed immersion', kind: 'closed', waterGrams: 135, holdSec: null, holdUntilBrewClockSec: 120, stir: 'none',
          fractions: [{ id: 'E', label: 'Early (first ~20 g)' }, { id: 'N', label: 'Next (~55 g)' }, { id: 'R', label: 'Rest of drain' }] },
        { id: 'W', label: 'Late wash (valve OPEN)', kind: 'open', waterGrams: 45, holdSec: null, stir: 'none', fractions: [{ id: 'W', label: 'Late wash' }] }
      ],
      blend: { E: { mode: 'grams', value: 15 }, N: { mode: 'percent', value: 100 }, R: { mode: 'percent', value: 100 }, W: { mode: 'percent', value: 100 } },
      blendOrder: ['N', 'R', 'W', 'E'],
      bypass: [{ id: 'room', label: 'Room-temperature water', grams: 15, nominalTempC: null }, { id: 'hot', label: 'Hot water (~90 °C)', grams: 30, nominalTempC: 90 }],
      tasteAtC: [60],
      note: 'Single observational trial (Victrola Colombia Nohora Nelly): red apple / Italian plum. One brew, not causal proof. Which collected parts were returned besides 15 g early is not recorded in the dossier — edit before use.'
    },
    {
      id: 'v2.2', name: 'V2.2 heavy-bypass', version: '2.2',
      doseGrams: 15.0, grinder: { name: '1Zpresso ZP6 Special', setting: '' }, dripper: '', filter: '', kettleTempC: 94,
      stages: [
        { id: 'S1', label: 'Contact water', kind: 'closed', waterGrams: 135, holdSec: null, stir: 'none',
          fractions: [{ id: 'E', label: 'Early (~20 g)' }, { id: 'R', label: 'Rest' }] }
      ],
      blend: { E: { mode: 'grams', value: 15 }, R: { mode: 'percent', value: 100 } },
      blendOrder: ['R', 'E'],
      bypass: [{ id: 'room', label: 'Room-temperature water', grams: 30, nominalTempC: null }, { id: 'hot', label: 'Hot water (~90 °C)', grams: 60, nominalTempC: 90 }],
      tasteAtC: [60],
      note: 'Brew method differs from V4.2; hold time not recorded in the dossier — set yours.'
    },
    {
      id: 'two-pour', name: 'Two-pour 60/40', version: '1',
      doseGrams: 15.0, grinder: { name: '1Zpresso ZP6 Special', setting: '' }, dripper: 'Hario Switch', filter: '', kettleTempC: 93,
      stages: [
        { id: 'B', label: 'Bloom (closed)', kind: 'closed', waterGrams: 30, holdSec: null, stir: 'none', fractions: [] },
        { id: 'P1', label: 'Pour 1', kind: 'open', waterGrams: 117, holdSec: null, stir: 'none', fractions: [] },
        { id: 'P2', label: 'Pour 2', kind: 'open', waterGrams: 78, holdSec: null, stir: 'none', fractions: [{ id: 'C', label: 'Whole brew' }] }
      ],
      blend: { C: { mode: 'percent', value: 100 } }, blendOrder: ['C'], bypass: [], tasteAtC: [60],
      note: 'Bloom time not recorded in the dossier — the app waits for you rather than timing a guess.'
    },
    {
      id: 'fast', name: 'Fast brew 12 g / 180 g', version: '1',
      doseGrams: 12.0, grinder: { name: '1Zpresso ZP6 Special', setting: '' }, dripper: '', filter: '', kettleTempC: 93,
      stages: [{ id: 'P', label: 'Pour', kind: 'open', waterGrams: 180, holdSec: null, stir: 'none', fractions: [{ id: 'C', label: 'Whole brew' }] }],
      blend: { C: { mode: 'percent', value: 100 } }, blendOrder: ['C'], bypass: [], tasteAtC: [60],
      note: 'Do not generalise to other beans. Some trials use a cooler final pour.'
    }
  ]);

  return {
    CORE_VERSION, SCHEMA_VERSION, EPS, PROV, MODE, REFERENCE_REGION, DEFAULTS, DICTIONARY, RECIPES,
    TUTORIAL_PROFILES, TUTORIAL_YIELDS, CSV_COLUMNS,
    isNum, fractionInventory, inventory, resolveSelection, scenarioConcentrations,
    evaluateCup, cupInputFromSession, evaluateSessionCup, massBalance, stageTiming, mixTemperature,
    chartPoint, bypassPath, earlyReturnPath, sensitivityGrid, checkReservations, planEqualMassCups, planBlends, learningSummary, LEARN_KEYS,
    MODEL, modelInputFromSession, simulateStages, simulatePercolation, modelGrid, modelCupEstimate,
    SENSORY, sensoryIndex, expectedTaste, expectedTasteForEstimate, expectedTasteForSession, compareTasting, compareWithPrevious,
    mulberry32, shuffle, blindCodes, binomialTailAtLeast, preferenceSummary, triangleSummary,
    canonicalJSON, sha256Hex, buildExport, validateImport, planMerge, migrateSession,
    sessionsToCSV, csvDictionary,
    crc16Modbus, crc16Cms, timemoreParser, timemoreWeight,
    SCALE_DIVISORS, inferScaleDivisor, classifyBleDevice, BLE_KINDS, stableReading, POUR, pourAnalysis, pourVsPulses, pourByStage,
    brewResult, cupPositions, yieldLadder, CLASSIC_CHART, classicRatioSlope, classicRatioOf, classicZone,
    R2, R2_COMMANDS, r2Frame, r2Parser, r2Session, refractometerSummary, refractometerRecord, extractionUncertainty, refractometerCheck
  };
});
