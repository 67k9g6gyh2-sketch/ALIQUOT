/*
 * ALIQUOT — Coffee Lab · laboratory notebook layer (web edition)
 *
 * Pure functions built on core.js. No DOM, no storage.
 *  - Revisions: every edit after brewing is recorded (original → corrected), restorable.
 *  - Cup states: a cup can change after it is mixed (water added, a fraction returned, an aliquot
 *    removed). Each change is a new state; a reading belongs to the state it was taken in.
 *  - Dilution, temperature and aliquot planning; fraction ledger; calibration; recommendations.
 *
 * Conventions follow core.js: grams; concentrations inside the core are decimal mass fractions;
 * values named ...Percent are 0–100. Nothing is rounded here. Missing stays null — never 0.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./core.js'));
  else root.AliquotLab = factory(root.AliquotCore);
})(typeof self !== 'undefined' ? self : this, function (C) {
  'use strict';

  const LAB_VERSION = '1.12.0';
  const isNum = (x) => typeof x === 'number' && Number.isFinite(x);
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
  const gramsOf = (w) => (w && typeof w === 'object' ? (isNum(w.valueGrams) ? w.valueGrams : null) : (isNum(w) ? w : null));
  const same = (a, b) => C.canonicalJSON(a === undefined ? null : a) === C.canonicalJSON(b === undefined ? null : b);
  let seq = 0;
  const newId = (p) => `${p}-${Date.now().toString(36)}-${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

  /** Starting targets the person asked for. Experimental starting points, not ideal ranges. */
  const DEFAULT_TARGETS = Object.freeze({
    tdsPercent: [1.30, 1.45], deliveredYieldPercent: [18, 20], tasteTempC: 60,
    note: 'Experimental starting targets, not established ideal ranges. Change them freely.'
  });

  // ============================================================ revisions
  /** Path elements: a key string, an array index, or {id} selecting the array item with that id. */
  function step(container, key) {
    if (container === null || container === undefined) return undefined;
    if (key && typeof key === 'object') return Array.isArray(container) ? container.find((x) => x && x.id === key.id) : undefined;
    return container[key];
  }
  function getPath(obj, path) { return path.reduce((o, k) => step(o, k), obj); }
  function parentOf(obj, path, create) {
    let o = obj;
    for (let i = 0; i < path.length - 1; i++) {
      let next = step(o, path[i]);
      if ((next === undefined || next === null) && create && !(path[i] && typeof path[i] === 'object')) {
        const nx = path[i + 1];
        next = typeof nx === 'number' || (nx && typeof nx === 'object') ? [] : {}; o[path[i]] = next;
      }
      if (next === undefined || next === null) return null;
      o = next;
    }
    return o;
  }
  function pathLabel(path) { return path.map((k) => (k && typeof k === 'object' ? k.id : String(k))).join(' › '); }

  /** Raw set without a revision (used by apply/restore). Returns { from, op, index }. */
  function setRaw(obj, path, value, op) {
    const last = path[path.length - 1];
    const parent = parentOf(obj, path, op !== 'delete');
    if (!parent) throw new Error(`Path not found: ${pathLabel(path)}`);
    if (last && typeof last === 'object') {
      if (!Array.isArray(parent)) throw new Error(`Not a list: ${pathLabel(path)}`);
      const i = parent.findIndex((x) => x && x.id === last.id);
      if (op === 'delete') { if (i < 0) return { from: null, index: -1 }; const from = parent[i]; parent.splice(i, 1); return { from, index: i }; }
      if (op === 'insert' || i < 0) { const at = isNum(op === 'insert' && value && value.__index) ? value.__index : parent.length; const v = clone(value); if (v) delete v.__index; parent.splice(Math.min(at, parent.length), 0, v); return { from: null, index: at }; }
      const from = parent[i]; parent[i] = clone(value); return { from, index: i };
    }
    const from = parent[last];
    if (op === 'delete') { delete parent[last]; return { from, index: null }; }
    parent[last] = clone(value);
    return { from, index: null };
  }

  /**
   * Change one value of a brew and record it. op: 'set' (default), 'insert' (add a list item
   * selected by {id}), 'delete' (remove one). Returns the revision, or null when nothing changed.
   */
  function applyEdit(session, path, value, { at = Date.now(), reason = '', label = '', op = 'set', restores = null } = {}) {
    const before = clone(getPath(session, path));
    if (op === 'set' && same(before, value)) return null;
    if (op === 'delete' && before === undefined) return null;
    const r = setRaw(session, path, value, op);
    const rev = { id: newId('rev'), at, op, path: clone(path), from: before === undefined ? null : before,
      to: op === 'delete' ? null : clone(value), index: r.index, reason: reason || '', label: label || pathLabel(path) };
    if (restores) rev.restores = restores;
    session.revisions = Array.isArray(session.revisions) ? session.revisions : [];
    session.revisions.push(rev);
    return rev;
  }

  /** Put back the value a revision replaced (recorded as a new revision; history is never rewritten). */
  function restoreRevision(session, revId, { at = Date.now(), reason = '' } = {}) {
    const rev = (session.revisions || []).find((r) => r.id === revId);
    if (!rev) return null;
    const why = reason || `Restored the value from before ${new Date(rev.at).toISOString().slice(0, 16).replace('T', ' ')}`;
    if (rev.op === 'insert') return applyEdit(session, rev.path, null, { at, reason: why, label: rev.label, op: 'delete', restores: rev.id });
    if (rev.op === 'delete') return applyEdit(session, rev.path, { ...rev.from, __index: rev.index }, { at, reason: why, label: rev.label, op: 'insert', restores: rev.id });
    return applyEdit(session, rev.path, rev.from, { at, reason: why, label: rev.label, restores: rev.id });
  }

  const samePath = (a, b) => C.canonicalJSON(a) === C.canonicalJSON(b);
  function revisionsFor(session, path) { return (session.revisions || []).filter((r) => samePath(r.path, path)); }
  /** The value first recorded for a path, before any revision. */
  function originalValue(session, path) {
    const r = revisionsFor(session, path)[0];
    return r ? r.from : getPath(session, path);
  }

  // ======================================================== flexible brew
  /** Contact water for a stage. A recorded value is always the stage total (unplanned pours included). */
  function stageWaterGrams(st) {
    const extra = sum((st.extraPours || []).map((p) => (isNum(p.grams) ? p.grams : 0)));
    if (st.water && isNum(st.water.valueGrams)) return { grams: st.water.valueGrams, extraGrams: extra, nominal: !!st.water.baseNominal };
    return { grams: (isNum(st.waterTarget) ? st.waterTarget : 0) + extra, extraGrams: extra, nominal: true };
  }
  function setPourWater(session, st, total, baseNominal, at, note) {
    applyEdit(session, ['stages', { id: st.id }, 'water'], { valueGrams: total, provenance: baseNominal ? C.PROV.SCENARIO : C.PROV.OBSERVED_MANUAL,
      origin: 'pours', baseNominal, recordedAt: at, note }, { at, label: `${st.label}: water` });
  }
  /** Add an unplanned pour to a stage; the stage total grows by the same grams. */
  function addPour(session, stageId, grams, { at = Date.now(), note = '' } = {}) {
    const st = session.stages.find((x) => x.id === stageId);
    if (!st || !isNum(grams) || grams <= 0) return null;
    const w = stageWaterGrams(st);
    const pour = { id: newId('pour'), grams, at, note };
    applyEdit(session, ['stages', { id: stageId }, 'extraPours'], [...(st.extraPours || []), pour], { at, label: `${st.label}: extra pour ${grams} g` });
    setPourWater(session, st, w.grams + grams, w.nominal, at, `${w.nominal ? 'planned' : 'recorded'} ${w.grams} g + ${grams} g extra`);
    return pour;
  }
  /** Delete an accidental pour entry; the stage total shrinks by its grams. */
  function removePour(session, stageId, pourId, { at = Date.now() } = {}) {
    const st = session.stages.find((x) => x.id === stageId);
    const p = st && (st.extraPours || []).find((x) => x.id === pourId);
    if (!p) return null;
    const w = stageWaterGrams(st);
    const rev = applyEdit(session, ['stages', { id: stageId }, 'extraPours'], st.extraPours.filter((x) => x.id !== pourId), { at, label: `${st.label}: pour of ${p.grams} g deleted` });
    setPourWater(session, st, Math.max(0, w.grams - p.grams), w.nominal, at, `pour of ${p.grams} g deleted`);
    return rev;
  }
  /** Add a fraction (unplanned collection). Returns its id. */
  function addFraction(session, { label, stageId, collectedGrams = null, at = Date.now() } = {}) {
    const used = new Set(session.fractions.map((f) => f.id));
    let n = 1; while (used.has(`X${n}`)) n++;
    const id = `X${n}`;
    const st = session.stages.find((x) => x.id === stageId) || session.stages[session.stages.length - 1];
    const f = { id, label: label || `Extra fraction ${n}`, stageId: st ? st.id : null, transactions: [],
      collected: isNum(collectedGrams) ? { valueGrams: collectedGrams, recordedAt: at, origin: 'manual', provenance: C.PROV.OBSERVED_MANUAL } : null,
      concentration: { value: null, provenance: C.PROV.MISSING } };
    applyEdit(session, ['fractions', { id }], f, { at, op: 'insert', label: `Fraction ${id} added` });
    if (st && !st.fractionIds.includes(id)) applyEdit(session, ['stages', { id: st.id }, 'fractionIds'], [...st.fractionIds, id], { at, label: `${st.label}: fractions` });
    return id;
  }

  // ======================================================== ledger
  const LOSS_REASONS = Object.freeze({ tasting: 'Tasting sample', refractometer: 'Refractometer sample', spill: 'Spill',
    transfer: 'Transfer loss', discard: 'Discarded', other: 'Other loss' });
  function txnBucket(t) {
    const r = t.reason || (t.type === 'sample' ? (/r2|refract/i.test(t.note || t.id || '') ? 'refractometer' : 'tasting') : 'spill');
    if (t.type === 'sample') return 'sampled';
    return r === 'discard' ? 'discarded' : 'lost';
  }
  function concOf(f) {
    const c = f.concentration || {};
    if (isNum(c.value) && c.provenance === C.PROV.MEASURED_TDS) {
      const r = c.reading; const sm = r ? C.refractometerSummary(r.tdsPercent, { sampleTempC: r.sampleTempC }) : null;
      return { value: c.value, basis: 'measured', n: sm ? sm.n : 1, sd: sm && isNum(sm.sd) ? sm.sd : null, tempC: r ? r.sampleTempC ?? null : null,
        device: c.instrument || (r && r.model) || '', at: c.recordedAt || null };
    }
    return null;
  }

  /** Where every gram of every fraction went. Collected = cups + reserved + sampled + discarded + lost. */
  function fractionLedger(session) {
    const inv = C.inventory(session);
    const rows = []; let solidsKnown = 0;
    for (const f of session.fractions || []) {
      const v = inv[f.id];
      const buckets = { sampled: 0, discarded: 0, lost: 0 };
      for (const t of f.transactions || []) if (isNum(t.grams)) buckets[txnBucket(t)] += t.grams;
      const inCups = {};
      for (const a of v.allocations) inCups[a.cupId] = (inCups[a.cupId] || 0) + a.grams;
      const c = concOf(f);
      const collected = v.collected;
      const parts = v.allocated + buckets.sampled + buckets.discarded + buckets.lost + (isNum(v.remaining) ? v.remaining : 0);
      const row = { id: f.id, label: f.label, collected, inCups, used: v.allocated, reserved: v.remaining, ...buckets,
        overbooked: v.issues.some((i) => i.code === 'overbooked' || i.code === 'sample-exceeds-collected'),
        closureGrams: collected === null ? null : collected - parts, tds: c,
        solidsGrams: c && collected !== null ? collected * c.value : null, issues: v.issues };
      if (isNum(row.solidsGrams)) solidsKnown += row.solidsGrams;
      rows.push(row);
    }
    const measuredAll = rows.filter((r) => isNum(r.collected) && r.collected > 0).every((r) => r.tds);
    for (const r of rows) r.solidsSharePercent = isNum(r.solidsGrams) && solidsKnown > 0 ? 100 * r.solidsGrams / solidsKnown : null;
    const D = gramsOf(session.dose);
    const water = sum((session.stages || []).map((st) => stageWaterGrams(st).grams));
    const collectedTotal = sum(rows.map((r) => r.collected || 0));
    return {
      rows, measuredAll, solidsKnownGrams: solidsKnown,
      recoveredYieldPercent: measuredAll && D > 0 ? 100 * solidsKnown / D : null,
      partialRecoveredYieldPercent: !measuredAll && solidsKnown > 0 && D > 0 ? 100 * solidsKnown / D : null,
      waterInGrams: water, collectedGrams: collectedTotal, notCollectedGrams: water - collectedTotal,
      waterNominal: (session.stages || []).some((st) => stageWaterGrams(st).nominal)
    };
  }

  /**
   * One fraction in a cup lacks a reading but the cup and every other fraction in it were read:
   * mass balance gives the missing fraction's TDS. Inferred, never measured.
   */
  function inferMissingFraction(session, cupId) {
    const cup = session.cups.find((c) => c.id === cupId);
    if (!cup || !cup.measuredCupTds || !isNum(cup.measuredCupTds.value)) return { ok: false, reason: 'cup-not-measured' };
    const ev = C.evaluateSessionCup(session, cupId);
    if (!ev.measuredCup) return { ok: false, reason: 'cup-mass-unresolved' };
    const used = ev.masses.perFraction.filter((p) => p.selected > 0);
    const missing = used.filter((p) => !concOf(session.fractions.find((f) => f.id === p.id)));
    if (missing.length !== 1) return { ok: false, reason: missing.length ? 'several-missing' : 'none-missing', missing: missing.map((m) => m.id) };
    const x = missing[0];
    const others = used.filter((p) => p.id !== x.id);
    const otherSolids = sum(others.map((p) => p.selected * concOf(session.fractions.find((f) => f.id === p.id)).value));
    const extra = sum((cup.other || []).map((o) => o.solidsGrams || 0));
    const cupSolids = ev.measuredCup.solidsGrams;
    const value = (cupSolids - otherSolids - extra) / x.selected;
    // ± from the refractometer's stated accuracy (0.03 % TDS) on each reading involved
    const acc = (C.R2 && isNum(C.R2.accuracyPercent) ? C.R2.accuracyPercent : 0.03) / 100;
    const u = Math.sqrt((acc * ev.masses.finalMass) ** 2 + sum(others.map((p) => (acc * p.selected) ** 2))) / x.selected;
    const pct = value * 100;
    return { ok: true, fractionId: x.id, tdsPercent: pct, plusMinusPercent: u * 100, basis: 'inferred',
      plausible: pct > 0 && pct < C.DEFAULTS.implausibleFractionTdsPercent,
      note: `From the cup reading and the other fractions' readings by mass balance. Not a measurement of ${x.id}.` };
  }

  // ======================================================== cup states
  const BASIS_RANK = { measured: 0, derived: 1, scenario: 2, model: 3 };
  const worse = (a, b) => (a === null || b === null ? null : (BASIS_RANK[a] >= BASIS_RANK[b] ? a : b));

  function readingSummary(rec) {
    if (!rec || !isNum(rec.value)) return null;
    const r = rec.reading; const sm = r ? C.refractometerSummary(r.tdsPercent, { sampleTempC: r.sampleTempC }) : null;
    return { tdsPercent: rec.value * 100, n: sm ? sm.n : 1, sd: sm && isNum(sm.sd) ? sm.sd : null, tempC: r ? r.sampleTempC ?? null : null,
      at: rec.recordedAt || null, device: rec.instrument || (r && r.model) || '' };
  }

  /**
   * The cup as first mixed (state 0), then one state per change recorded in cup.mods.
   * mod = { id, at, label, water:[{grams,tempC,label}], fractions:[{fractionId,grams}], removeGrams,
   *         measuredMassGrams, reading (refractometer record), measuredTempC, note }
   */
  function cupStates(session, cupId, { model = true } = {}) {
    const cup = (session.cups || []).find((c) => c.id === cupId);
    if (!cup) return { ok: false, states: [], issues: ['no-cup'] };
    const D = gramsOf(session.dose);
    const ev = C.evaluateSessionCup(session, cupId);
    const warnings = [];
    const comp = { fractions: {}, waterGrams: ev.masses.bypassGrams, otherGrams: ev.masses.otherGrams };
    for (const p of ev.masses.perFraction) if (p.selected > 0) comp.fractions[p.id] = p.selected;
    const blocked = ev.masses.finalMassStatus === 'discrepancy';
    let mass = blocked ? null : ev.masses.finalMass;
    let solids = null; let basis = null; let range = null; let predicted = null; let bevYield = null;
    const aliquotOnly = !Object.keys(comp.fractions).length && (cup.other || []).length > 0 && (cup.other || []).every((o) => isNum(o.solidsGrams));
    if (ev.solids && ev.strength) predicted = { tdsPercent: ev.strength.cupTdsPercent, basis: ev.mode === C.MODE.MEASURED ? 'derived' : 'scenario', range: null };
    if (aliquotOnly && mass > 0) {
      const s = sum(cup.other.map((o) => o.solidsGrams));
      const b = cup.other.every((o) => o.solidsBasis === 'measured' || o.solidsBasis === 'derived') ? 'derived' : (cup.other[0].solidsBasis || 'model');
      predicted = { tdsPercent: 100 * s / mass, basis: b, range: null };
      const ys = cup.other.map((o) => o.beverageYieldPercent).filter(isNum);
      if (ys.length === cup.other.length && Math.max(...ys) - Math.min(...ys) < 1e-9) bevYield = ys[0];
    }
    const isAliquot = (cup.other || []).some((o) => o.sourceCupId);
    if (!predicted && mass > 0) {
      // only the fractions in THIS cup need readings (core asks for every collected fraction)
      const used = Object.entries(comp.fractions);
      const parts = used.map(([id, g]) => { const f = session.fractions.find((x) => x.id === id); const c = f && concOf(f); return c ? g * c.value : null; });
      if (used.length && parts.every(isNum) && (cup.other || []).every((o) => isNum(o.solidsGrams))) {
        const sol = sum(parts) + sum((cup.other || []).map((o) => o.solidsGrams));
        predicted = { tdsPercent: 100 * sol / mass, basis: 'derived', range: null };
      }
    }
    if (!predicted && model && mass > 0 && !isAliquot) {
      try {
        const est = C.modelCupEstimate(session, C.cupInputFromSession(session, cupId));
        if (est && est.ok && est.central && isNum(est.central.cupTdsPercent)) {
          predicted = { tdsPercent: est.central.cupTdsPercent * (ev.masses.modelMass > 0 ? ev.masses.modelMass / mass : 1), basis: 'model',
            range: est.range && est.range.cupTdsPercent ? est.range.cupTdsPercent.map((t) => t * (ev.masses.modelMass > 0 ? ev.masses.modelMass / mass : 1)) : null };
        }
      } catch (e) { /* model unavailable → no prediction */ }
    }
    const measured0 = ev.measuredCup ? readingSummary(cup.measuredCupTds) : null;
    if (ev.measuredCup) { solids = ev.measuredCup.solidsGrams; basis = 'measured'; }
    else if (predicted && mass > 0) { solids = predicted.tdsPercent * mass / 100; basis = predicted.basis; range = predicted.range; }
    if (blocked) warnings.push('The weighed cup and the logged pours disagree; reconcile them before strength is known.');
    let kept = 1;
    if (bevYield === null && isNum(solids) && D > 0 && !isAliquot) bevYield = 100 * solids / D;
    const temp0 = isNum(cup.measuredTempC) ? { value: cup.measuredTempC, basis: 'measured' } : null;
    const mk = (o) => ({ ...o, tdsPercent: isNum(o.solidsGrams) && o.massGrams > 0 ? 100 * o.solidsGrams / o.massGrams : null,
      deliveredYieldPercent: isNum(o.solidsGrams) && D > 0 ? 100 * o.solidsGrams / D : null });
    const states = [mk({ index: 0, id: 'base', at: cup.blendedAt || null, label: 'As mixed', massGrams: mass,
      massBasis: ev.masses.measuredFinalMass !== null && !blocked ? 'weighed' : 'logged', solidsGrams: solids, basis, range,
      measured: measured0, predicted, beverageYieldPercent: bevYield, temp: temp0, composition: clone(comp), change: null, warnings: [] })];
    let temp = temp0;
    for (const [i, m] of (cup.mods || []).entries()) {
      const prev = states[states.length - 1];
      const w = []; const water = sum((m.water || []).map((x) => (isNum(x.grams) ? x.grams : 0)));
      const fr = (m.fractions || []).filter((x) => isNum(x.grams) && x.grams > 0);
      const removed = isNum(m.removeGrams) && m.removeGrams > 0 ? m.removeGrams : 0;
      let massK = isNum(prev.massGrams) ? prev.massGrams : null;
      let solidsK = prev.solidsGrams; let b = prev.basis === 'measured' ? 'derived' : prev.basis;
      const compK = clone(prev.composition);
      if (removed > 0) {
        if (massK !== null && removed > massK + 1e-9) w.push(`Removed ${removed} g but the cup held ${massK.toFixed(1)} g.`);
        const keep = massK > 0 ? Math.max(0, 1 - removed / massK) : null;
        if (keep !== null) {
          kept *= keep; massK -= Math.min(removed, massK);
          if (isNum(solidsK)) solidsK *= keep;
          for (const k of Object.keys(compK.fractions)) compK.fractions[k] *= keep;
          compK.waterGrams *= keep; compK.otherGrams *= keep;
        }
      }
      if (massK !== null) massK += water + sum(fr.map((x) => x.grams));
      compK.waterGrams += water;
      for (const x of fr) {
        compK.fractions[x.fractionId] = (compK.fractions[x.fractionId] || 0) + x.grams;
        const f = session.fractions.find((y) => y.id === x.fractionId);
        const c = f && concOf(f);
        if (c && isNum(solidsK)) { solidsK += x.grams * c.value; b = worse(b, 'derived'); }
        else { solidsK = null; b = null; w.push(`${x.fractionId} has no TDS reading, so strength after adding it is unknown until the cup is read again.`); }
      }
      let massBasis = 'computed';
      if (isNum(m.measuredMassGrams)) {
        if (massK !== null && Math.abs(m.measuredMassGrams - massK) > Math.max(C.DEFAULTS.finalMassToleranceGrams, massK * C.DEFAULTS.finalMassTolerancePercent / 100)) {
          w.push(`Weighed ${m.measuredMassGrams} g; the recorded changes add up to ${massK.toFixed(1)} g (difference ${(m.measuredMassGrams - massK).toFixed(1)} g). Left unresolved.`);
        }
        massK = m.measuredMassGrams; massBasis = 'weighed';
      }
      const derivedTds = isNum(solidsK) && massK > 0 ? 100 * solidsK / massK : null;
      const meas = readingSummary(m.reading);
      const pred = derivedTds !== null ? { tdsPercent: derivedTds, basis: b, range: null } : null;
      if (meas && massK > 0) { solidsK = meas.tdsPercent * massK / 100; b = 'measured'; }
      // temperature: measured beats estimated; estimate needs every temperature (equal specific heat assumed)
      let tempK = null;
      if (isNum(m.measuredTempC)) tempK = { value: m.measuredTempC, basis: 'measured' };
      else if (temp && isNum(prev.massGrams) && (m.water || []).every((x) => isNum(x.tempC)) && !fr.length) {
        const keepMass = prev.massGrams - removed;
        const den = keepMass + water;
        if (den > 0) tempK = { value: (keepMass * temp.value + sum((m.water || []).map((x) => x.grams * x.tempC))) / den, basis: 'estimate' };
      }
      temp = tempK;
      let bev = prev.beverageYieldPercent;
      if (fr.length) bev = isNum(solidsK) && D > 0 && kept > 0 ? 100 * (solidsK / kept) / D : null;
      if (b === 'measured' && D > 0 && kept > 0 && !fr.length && isNum(solidsK)) bev = 100 * (solidsK / kept) / D;
      states.push(mk({ index: i + 1, id: m.id, at: m.at || null, label: m.label || describeMod(m), massGrams: massK, massBasis,
        solidsGrams: solidsK, basis: b, range: null, measured: meas, predicted: pred, beverageYieldPercent: bev, temp: tempK,
        composition: compK, change: { waterGrams: water, fractions: fr, removedGrams: removed, note: m.note || '' }, warnings: w }));
    }
    for (const s of states) {
      const total = sum(Object.values(s.composition.fractions)) + s.composition.waterGrams + s.composition.otherGrams;
      s.composition.totalGrams = total;
    }
    return { ok: true, cupId, states, current: states[states.length - 1], warnings, blocked };
  }
  function describeMod(m) {
    const w0 = sum((m.water || []).map((x) => x.grams || 0));
    if (m.kind === 'bloom') return `Bloom +${round1(sum((m.fractions || []).map((x) => x.grams || 0)))} g`;
    if (m.kind === 'sample') return `Tasting sample −${round1(m.removeGrams || 0)} g`;
    if (m.kind === 'final-water') return `Final water +${round1(w0)} g`;
    const parts = [];
    if (m.removeGrams > 0) parts.push(`removed ${round1(m.removeGrams)} g`);
    for (const x of m.fractions || []) if (x.grams > 0) parts.push(`+${round1(x.grams)} g ${x.fractionId}`);
    const w = sum((m.water || []).map((x) => x.grams || 0));
    if (w > 0) parts.push(`+${round1(w)} g water`);
    return parts.length ? parts.join(', ') : 'Reading only';
  }
  const round1 = (x) => Math.round(x * 10) / 10;

  /** The cup state a tasting refers to: the one it names, else the latest state at the tasting time. */
  function stateForTasting(statesResult, tasting) {
    const st = statesResult.states;
    if (tasting.stateId) { const s = st.find((x) => x.id === tasting.stateId); if (s) return s; }
    let cur = st[0];
    for (const s of st) if (s.index === 0 || !isNum(s.at) || !isNum(tasting.at) || s.at <= tasting.at) cur = s;
    return cur;
  }

  // ======================================================== dilution
  /**
   * Water needed to bring a beverage to a target TDS: W = M·(t − T) / (T − w), w = solids of the
   * added water (0 unless you know it; a conductivity ppm reading is not refractometric TDS).
   */
  function dilution({ massGrams, tdsPercent, targetTdsPercent, waterSolidsPercent = 0 }) {
    if (!(massGrams > 0) || !isNum(tdsPercent) || !isNum(targetTdsPercent)) return { ok: false, reason: 'missing-input' };
    if (targetTdsPercent <= 0) return { ok: false, reason: 'invalid-target' };
    if (Math.abs(targetTdsPercent - tdsPercent) < 1e-12) return { ok: true, waterGrams: 0, finalMassGrams: massGrams, targetTdsPercent };
    if (targetTdsPercent > tdsPercent) return { ok: false, reason: 'needs-concentration', message: `Water cannot raise strength: the cup is ${tdsPercent} % and ${targetTdsPercent} % needs more coffee, not more water.` };
    if (targetTdsPercent <= waterSolidsPercent) return { ok: false, reason: 'below-water', message: 'Target is at or below the solids of the water itself.' };
    const w = massGrams * (tdsPercent - targetTdsPercent) / (targetTdsPercent - waterSolidsPercent);
    return { ok: true, waterGrams: w, finalMassGrams: massGrams + w, targetTdsPercent };
  }
  const DILUTION_TARGETS = Object.freeze([1.60, 1.50, 1.45, 1.40, 1.35, 1.30, 1.25]);
  function dilutionTable({ massGrams, tdsPercent, targets = DILUTION_TARGETS, doseGrams = null, deliveredYieldPercent = null }) {
    return targets.map((t) => ({ ...dilution({ massGrams, tdsPercent, targetTdsPercent: t }), targetTdsPercent: t,
      deliveredYieldPercent: isNum(deliveredYieldPercent) ? deliveredYieldPercent : (doseGrams > 0 ? massGrams * tdsPercent / doseGrams : null) }));
  }
  /** Concentration falls as water is added; delivered yield stays where it is. */
  function dilutionCurve({ massGrams, tdsPercent, doseGrams, maxWaterGrams = 80, steps = 40 }) {
    const solids = massGrams * tdsPercent / 100;
    const pts = [];
    for (let i = 0; i <= steps; i++) {
      const w = maxWaterGrams * i / steps;
      pts.push({ waterGrams: w, massGrams: massGrams + w, tdsPercent: 100 * solids / (massGrams + w), deliveredYieldPercent: doseGrams > 0 ? 100 * solids / doseGrams : null });
    }
    return pts;
  }

  // ======================================================== temperature
  /**
   * Split a fixed amount of bypass water between hot and cool so the cup lands at a target temperature.
   * Energy balance with one specific heat for coffee and water (assumption, stated). Vessel heat
   * capacity is optional (J/K); lossC is your own estimate of cooling during pouring and waiting.
   */
  function thermalPlan({ concentrateGrams, concentrateTempC, waterGrams, hotTempC, coolTempC, targetTempC,
    vesselJK = 0, vesselTempC = null, lossC = 0, cpJPerGK = C.DEFAULTS.waterCpJPerGK, extras = [] }) {
    const ex = (extras || []).filter((x) => isNum(x.grams) && x.grams > 0);
    if (ex.some((x) => !isNum(x.tempC))) return { ok: false, reason: 'missing', missing: ['temperature of the planned addition'] };
    const exG = sum(ex.map((x) => x.grams)), exH = sum(ex.map((x) => x.grams * x.tempC));
    const need = [['concentrate mass', concentrateGrams], ['concentrate temperature', concentrateTempC], ['water', waterGrams],
      ['hot water temperature', hotTempC], ['cool water temperature', coolTempC], ['target', targetTempC]].filter(([, v]) => !isNum(v)).map(([k]) => k);
    if (need.length) return { ok: false, reason: 'missing', missing: need };
    if (vesselJK > 0 && !isNum(vesselTempC)) return { ok: false, reason: 'missing', missing: ['vessel temperature'] };
    const V = vesselJK > 0 ? vesselJK / cpJPerGK : 0; // grams of water with the same heat capacity
    const Tv = V > 0 ? vesselTempC : 0;
    const mix = (h) => (concentrateGrams * concentrateTempC + exH + h * hotTempC + (waterGrams - h) * coolTempC + V * Tv) / (concentrateGrams + exG + waterGrams + V) - (lossC || 0);
    const lo = Math.min(mix(0), mix(waterGrams)); const hi = Math.max(mix(0), mix(waterGrams));
    const assumptions = [`One specific heat (${cpJPerGK} J/g·K) for coffee and water`,
      vesselJK > 0 ? `Vessel ${vesselJK} J/K at ${vesselTempC} °C` : 'Vessel heat capacity ignored: a real cup or carafe takes heat',
      lossC ? `${lossC} °C of cooling you estimated` : 'No heat lost while pouring or waiting: real cups end cooler'];
    if (hotTempC === coolTempC) return { ok: false, reason: 'same-temperatures', range: [lo, hi], assumptions };
    let h = (((targetTempC + (lossC || 0)) * (concentrateGrams + exG + waterGrams + V)) - concentrateGrams * concentrateTempC - exH - waterGrams * coolTempC - V * Tv) / (hotTempC - coolTempC);
    let clamped = null;
    if (h < 0) { clamped = 'all-cool'; h = 0; } else if (h > waterGrams) { clamped = 'all-hot'; h = waterGrams; }
    return { ok: clamped === null, hotGrams: h, coolGrams: waterGrams - h, predictedTempC: mix(h), range: [lo, hi], clamped, assumptions,
      message: clamped === 'all-cool' ? `Even all cool water leaves the cup at about ${mix(0).toFixed(1)} °C` : clamped === 'all-hot' ? `Even all hot water only reaches about ${mix(waterGrams).toFixed(1)} °C` : null };
  }

  // ======================================================== aliquots (experiment A)
  /** Same beverage, several strengths: each aliquot gets its own water. Composition is identical by construction. */
  function aliquotPlan({ sourceMassGrams, sourceTdsPercent, aliquotGrams, targets }) {
    const rows = targets.map((t) => ({ ...dilution({ massGrams: aliquotGrams, tdsPercent: sourceTdsPercent, targetTdsPercent: t }), targetTdsPercent: t }));
    const needed = aliquotGrams * targets.length;
    return { ok: rows.every((r) => r.ok) && needed <= sourceMassGrams + 1e-9, rows, neededGrams: needed, leftGrams: sourceMassGrams - needed,
      problem: needed > sourceMassGrams + 1e-9 ? `${targets.length} × ${aliquotGrams} g needs ${needed} g; the cup holds ${round1(sourceMassGrams)} g` : null };
  }

  // ======================================================== blending lab
  /** Live numbers for a cup recipe built from fraction grams + water: mass, solids by fraction, TDS. */
  function blendPreview(session, { grams, waterGrams = 0, waterTempC = null }) {
    const inv = C.inventory(session); const D = gramsOf(session.dose);
    const rows = []; let solids = 0; let known = true; let mass = waterGrams;
    for (const [id, g] of Object.entries(grams)) {
      if (!(g > 0)) continue;
      const f = session.fractions.find((x) => x.id === id); const c = f && concOf(f);
      mass += g;
      if (c) solids += g * c.value; else known = false;
      rows.push({ id, grams: g, solidsGrams: c ? g * c.value : null, available: inv[id] ? inv[id].remaining : null });
    }
    const liquid = mass;
    for (const r of rows) { r.massSharePercent = liquid > 0 ? 100 * r.grams / liquid : null; r.solidsSharePercent = known && solids > 0 ? 100 * r.solidsGrams / solids : null; }
    return { rows, massGrams: mass, waterGrams, tdsPercent: known && mass > 0 ? 100 * solids / mass : null, basis: known ? 'derived' : null,
      deliveredYieldPercent: known && D > 0 ? 100 * solids / D : null, missing: rows.filter((r) => r.solidsGrams === null).map((r) => r.id) };
  }

  // ======================================================== calibration
  /** Every cup with a direct reading vs what the current model predicted for it. */
  function calibration(sessions, { bean = null, recipe = null } = {}) {
    const points = [];
    for (const s of sessions || []) {
      if (bean && (s.bean && s.bean.name) !== bean) continue;
      if (recipe && (s.recipe && s.recipe.id) !== recipe) continue;
      for (const cup of s.cups || []) {
        if (!cup.measuredCupTds || !isNum(cup.measuredCupTds.value)) continue;
        let ev; try { ev = C.evaluateSessionCup(s, cup.id); } catch (e) { continue; }
        if (!ev.measuredCup) continue;
        let est = null; try { est = C.modelCupEstimate(s, C.cupInputFromSession(s, cup.id)); } catch (e) { est = null; }
        if (!est || !est.ok || !est.central || !isNum(est.central.cupTdsPercent)) continue;
        const k = ev.masses.modelMass > 0 ? ev.masses.modelMass / ev.masses.finalMass : 1;
        const pred = est.central.cupTdsPercent * k; const meas = ev.measuredCup.cupTdsPercent;
        const range = est.range && est.range.cupTdsPercent ? est.range.cupTdsPercent.map((t) => t * k) : null;
        points.push({ sessionId: s.id, cupId: cup.id, at: s.createdAt, bean: (s.bean && s.bean.name) || '', recipe: (s.recipe && s.recipe.id) || '',
          predictedTdsPercent: pred, measuredTdsPercent: meas, errorPercentPoints: meas - pred, absErrorPercentPoints: Math.abs(meas - pred),
          percentError: pred > 0 ? 100 * (meas - pred) / pred : null, ratio: pred > 0 ? meas / pred : null,
          inRange: range ? meas >= range[0] - 1e-9 && meas <= range[1] + 1e-9 : null, range });
      }
    }
    const summarize = (pts) => {
      const n = pts.length;
      if (!n) return { n: 0 };
      const ratios = pts.map((p) => p.ratio).filter(isNum).sort((a, b) => a - b);
      const median = ratios.length ? (ratios.length % 2 ? ratios[(ratios.length - 1) / 2] : (ratios[ratios.length / 2 - 1] + ratios[ratios.length / 2]) / 2) : null;
      return { n, maePercentPoints: sum(pts.map((p) => p.absErrorPercentPoints)) / n, biasPercentPoints: sum(pts.map((p) => p.errorPercentPoints)) / n,
        meanPercentError: sum(pts.map((p) => p.percentError || 0)) / n, inRangeShare: pts.filter((p) => p.inRange).length / n, medianRatio: median,
        enough: n >= 5 };
    };
    const group = (key) => {
      const m = new Map(); for (const p of points) { const k = p[key]; if (!m.has(k)) m.set(k, []); m.get(k).push(p); }
      return [...m.entries()].map(([k, pts]) => ({ key: k, ...summarize(pts) }));
    };
    return { points, overall: summarize(points), byBean: group('bean'), byRecipe: group('recipe'),
      note: 'Compares readings with the current model version. It never changes the model; with five or more readings of one coffee the bias is worth acting on.' };
  }

  // ======================================================== preferences
  /** Tastings with a liking, paired with the strength of the cup state that was tasted. */
  function tastingPoints(sessions, { bean = null } = {}) {
    const out = [];
    for (const s of sessions || []) {
      if (bean && (s.bean && s.bean.name) !== bean) continue;
      const cache = {};
      for (const t of s.tastings || []) {
        if (!t.cupId || !isNum(t.liking)) continue;
        if (!cache[t.cupId]) { try { cache[t.cupId] = cupStates(s, t.cupId, { model: false }); } catch (e) { cache[t.cupId] = null; } }
        const sr = cache[t.cupId]; if (!sr || !sr.ok) continue;
        const st = stateForTasting(sr, t);
        const cup = s.cups.find((c) => c.id === t.cupId);
        const eShare = st.composition && st.composition.totalGrams > 0 && isNum(st.composition.fractions.E) ? 100 * st.composition.fractions.E / st.composition.totalGrams : null;
        const known = st.basis === 'measured' || st.basis === 'derived';
        out.push({ sessionId: s.id, cupId: t.cupId, tastingId: t.id, at: t.at, bean: (s.bean && s.bean.name) || '', roast: (s.bean && s.bean.roastLevel) || '',
          liking: t.liking, tdsPercent: known ? st.tdsPercent : null, deliveredYieldPercent: known ? st.beverageYieldPercent : null,
          basis: st.basis, tempC: isNum(t.measuredTempC) ? t.measuredTempC : isNum(t.nominalTempC) ? t.nominalTempC : null,
          eSharePercent: eShare, bypassSharePercent: st.composition && st.composition.totalGrams > 0 ? 100 * st.composition.waterGrams / st.composition.totalGrams : null,
          blind: !!(cup && cup.code), recipe: (s.recipe && s.recipe.id) || '', round: isNum(t.round) ? t.round : null, daysOffRoast: daysOffRoast(s) });
      }
    }
    return out;
  }
  function spearman(xs, ys) {
    const rank = (a) => { const idx = a.map((v, i) => [v, i]).sort((p, q) => p[0] - q[0]); const r = new Array(a.length);
      for (let i = 0; i < idx.length;) { let j = i; while (j + 1 < idx.length && idx[j + 1][0] === idx[i][0]) j++; const avg = (i + j) / 2 + 1; for (let k = i; k <= j; k++) r[idx[k][1]] = avg; i = j + 1; } return r; };
    const rx = rank(xs), ry = rank(ys); const n = xs.length; const mx = sum(rx) / n, my = sum(ry) / n;
    const num = sum(rx.map((v, i) => (v - mx) * (ry[i] - my))); const den = Math.sqrt(sum(rx.map((v) => (v - mx) ** 2)) * sum(ry.map((v) => (v - my) ** 2)));
    return den > 0 ? num / den : null;
  }
  const PREF_VARS = Object.freeze([['tdsPercent', 'Cup TDS (%)'], ['deliveredYieldPercent', 'Delivered yield (%)'], ['eSharePercent', 'E share of the cup (%)'],
    ['bypassSharePercent', 'Water share of the cup (%)'], ['tempC', 'Tasting temperature (°C)'], ['daysOffRoast', 'Days off roast']]);
  /** Descriptive only: counts, best-liked ranges, rank correlations. Associations, never causes. */
  function preferenceSummary(points, { minN = 8 } = {}) {
    const vars = PREF_VARS.map(([key, label]) => {
      const pts = points.filter((p) => isNum(p[key]));
      const n = pts.length;
      const rho = n >= 3 ? spearman(pts.map((p) => p[key]), pts.map((p) => p.liking)) : null;
      const top = [...pts].sort((a, b) => b.liking - a.liking).slice(0, Math.max(1, Math.ceil(n / 4)));
      const vals = top.map((p) => p[key]);
      return { key, label, n, rho, enough: n >= minN, bestRange: vals.length ? [Math.min(...vals), Math.max(...vals)] : null, bestN: top.length,
        message: n < 3 ? 'Not enough tastings to say anything yet.' : n < minN ? `Only ${n} tastings: shown for orientation, too few to trust.` : null };
    });
    const beans = [...new Set(points.map((p) => p.bean))];
    return { n: points.length, vars, beans, blindShare: points.length ? points.filter((p) => p.blind).length / points.length : null,
      note: 'Rank correlation (Spearman) between each variable and your liking. Association is not cause: variables moved together in your brews.' };
  }

  // ======================================================== recommendations
  const BITTER_WORDS = ['bitter', 'bitter orange', 'orange pith', 'astringent', 'drying', 'harsh'];
  /**
   * Reason from the data in a fixed order: measurement → concentration → dilution → fraction
   * composition → matched strength → extraction → water → bean. Later steps wait for earlier ones.
   */
  function recommend(session, cupId, { targets = DEFAULT_TARGETS, history = [] } = {}) {
    const cup = (session.cups || []).find((c) => c.id === cupId);
    if (!cup) return [];
    const sr = cupStates(session, cupId);
    const cur = sr.current; const base = sr.states[0];
    const ev = C.evaluateSessionCup(session, cupId);
    const D = gramsOf(session.dose);
    const tastes = (session.tastings || []).filter((t) => t.cupId === cupId);
    const words = tastes.flatMap((t) => t.descriptors || []).map((w) => w.toLowerCase());
    const intensity = (k) => Math.max(-1, ...tastes.map((t) => (t.intensity && isNum(t.intensity[k]) ? t.intensity[k] : -1)));
    const harsh = words.some((w) => BITTER_WORDS.includes(w)) || intensity('bitterness') >= 4 || intensity('astringency') >= 4;
    const tooIntense = words.includes('intense') || intensity('intensity') >= 4;
    const recs = [];
    const [lo, hi] = targets.tdsPercent;
    const fmt = (x, d = 2) => (isNum(x) ? x.toFixed(d) : '—');

    // 1. measurement
    const reading = readingSummary(cup.measuredCupTds);
    const obs1 = []; let ok1 = true;
    if (!reading) { ok1 = false; obs1.push('No direct cup reading yet.'); }
    else {
      obs1.push(`${fmt(reading.tdsPercent)} % from ${reading.n} reading${reading.n > 1 ? 's' : ''}${isNum(reading.sd) ? `, SD ${fmt(reading.sd)} %` : ''}${isNum(reading.tempC) ? `, sample ${reading.tempC} °C` : ''}.`);
      if (reading.n < 2) { ok1 = false; obs1.push('A single reading cannot show repeatability.'); }
      if (!isNum(reading.tempC)) obs1.push('Sample temperature not recorded.');
    }
    if (ev.masses.measuredFinalMass === null) { ok1 = false; obs1.push('Cup not weighed; mass comes from the logged pours.'); }
    else obs1.push(`Weighed ${fmt(ev.masses.measuredFinalMass, 1)} g vs ${fmt(ev.masses.modelMass, 1)} g logged (${ev.masses.finalMassStatus}).`);
    if (ev.masses.finalMassStatus === 'discrepancy') ok1 = false;
    const prior = history.filter((h) => h.id !== session.id && h.bean && session.bean && h.bean.name === session.bean.name)
      .map((h) => { const c = (h.cups || []).find((x) => x.measuredCupTds); if (!c) return null; try { const e = C.evaluateSessionCup(h, c.id); return e.measuredCup ? { at: h.createdAt, y: e.measuredCup.servedYieldPercent } : null; } catch (e) { return null; } })
      .filter(Boolean).sort((a, b) => b.at - a.at)[0];
    if (prior && isNum(base.deliveredYieldPercent) && Math.abs(base.deliveredYieldPercent - prior.y) > 3) {
      ok1 = false; obs1.push(`Delivered yield ${fmt(base.deliveredYieldPercent, 1)} % vs ${fmt(prior.y, 1)} % in your previous read brew of this coffee: a jump worth re-checking before acting on it.`);
    }
    if (base.predicted && base.predicted.basis === 'model' && base.predicted.range && reading && (reading.tdsPercent < base.predicted.range[0] || reading.tdsPercent > base.predicted.range[1])) {
      obs1.push('The reading is outside the model range, which is a model miss as often as a measurement error.');
    }
    recs.push({ id: 'verify', step: 1, status: ok1 ? 'done' : 'do-first', title: ok1 ? 'Measurements look consistent' : 'Verify the measurement first',
      observations: obs1, mechanism: 'Every later step builds on the cup reading and its mass. An error here moves every number.',
      intervention: ok1 ? 'Nothing to change.' : 'Stir the cup, take a syringe sample, cap it while it cools, zero with your brewing water, and take two or three readings. Weigh the cup.',
      keepConstant: ['The cup itself (no water added between readings)'], mathEffect: 'None. It changes how far you can trust the numbers, not the coffee.',
      sensoryHypothesis: 'None.', limitations: 'Refractometer accuracy is about ±0.03 % TDS; evaporation from an open cooling sample reads high.',
      verify: 'Repeat readings agree within 0.02–0.03 % and the weighed cup matches the logged pours.' });

    // 2–3. concentration and dilution
    if (isNum(cur.tdsPercent) && (cur.basis === 'measured' || cur.basis === 'derived')) {
      const t = cur.tdsPercent;
      const above = t > hi + 1e-9; const below = t < lo - 1e-9;
      recs.push({ id: 'concentration', step: 2, status: above || below ? 'do-first' : 'done',
        title: above ? `Strength ${fmt(t)} % is above your ${fmt(lo)}–${fmt(hi)} % starting range` : below ? `Strength ${fmt(t)} % is below your starting range` : `Strength ${fmt(t)} % is inside your starting range`,
        observations: [`Cup ${fmt(t)} % TDS (${cur.basis}), delivered yield ${fmt(cur.beverageYieldPercent, 1)} %.`, ...(tooIntense || harsh ? ['Your tasting notes mention intensity or bitterness.'] : [])],
        mechanism: 'Concentration scales how strongly every soluble is perceived, bitterness and acidity included. It can be changed without touching extraction.',
        intervention: above ? 'Test dilution next (step 3) before changing grind, temperature or time.' : below ? 'Dilution cannot raise strength. Use less bypass next brew or return more reserved fraction.' : 'Keep strength; move on to composition.',
        keepConstant: ['Recipe', 'Grind', 'Fraction composition'], mathEffect: 'None yet; this is the diagnosis.', sensoryHypothesis: above ? 'Part of the intensity and bitterness is concentration.' : 'n/a',
        limitations: 'Your range is a starting point, not a known optimum.', verify: 'Step 3.' });
      if (above) {
        const rows = dilutionTable({ massGrams: cur.massGrams, tdsPercent: t, targets: [hi, Math.round((lo + hi) * 10) / 20, lo] });
        const ap = aliquotPlan({ sourceMassGrams: cur.massGrams, sourceTdsPercent: t, aliquotGrams: 30, targets: [t, ...rows.filter((r) => r.ok).map((r) => r.targetTdsPercent)] });
        recs.push({ id: 'dilution', step: 3, status: 'do-first', title: 'Test dilution on the same coffee',
          observations: rows.filter((r) => r.ok).map((r) => `${fmt(r.targetTdsPercent)} %: add ${fmt(r.waterGrams, 1)} g → ${fmt(r.finalMassGrams, 1)} g`),
          mechanism: 'Water lowers concentration and leaves extraction and fraction composition exactly as they are.',
          intervention: ap.ok ? `Split ${ap.rows.length} aliquots of 30 g: ${ap.rows.map((r) => `${fmt(r.targetTdsPercent)} % (+${fmt(r.waterGrams, 1)} g)`).join(', ')}. Code them and taste blind at the same temperature.` : 'Add water to the whole cup in steps and taste after each.',
          keepConstant: ['Same beverage', 'Same tasting temperature', 'Same cup type'],
          mathEffect: `Delivered yield stays ${fmt(cur.beverageYieldPercent, 1)} %; only TDS changes.`,
          sensoryHypothesis: 'If concentration drives the intensity and bitter finish, they fade as strength falls; sweetness and clarity may hold or improve.',
          limitations: 'Diluting a finished cup is not the same as brewing to that strength. Water also cools the cup unless it is hot.',
          verify: 'Rank the coded aliquots blind; repeat on another day before changing the recipe.' });
      }
    } else {
      recs.push({ id: 'concentration', step: 2, status: 'do-first', title: 'Strength unknown', observations: ['No measured or derived cup strength.'],
        mechanism: 'Without strength, concentration and extraction cannot be told apart.', intervention: 'Read the cup (step 1).', keepConstant: [],
        mathEffect: 'n/a', sensoryHypothesis: 'n/a', limitations: 'The model estimate is not a substitute: it missed your last cup by about 50 %.', verify: 'A reading.' });
    }

    // 4. composition
    const eUsed = base.composition.fractions.E; const fE = session.fractions.find((f) => f.id === 'E');
    if (isNum(eUsed) && fE) {
      const eRead = concOf(fE); const inf = inferMissingFraction(session, cupId);
      const obs = [`E is ${fmt(eUsed, 1)} g of ${fmt(base.composition.totalGrams, 1)} g in the cup (${fmt(100 * eUsed / base.composition.totalGrams, 1)} % by mass).`];
      if (eRead) obs.push(`E measured ${fmt(eRead.value * 100)} % TDS.`);
      else if (inf.ok && inf.fractionId === 'E') obs.push(`E inferred at ${fmt(inf.tdsPercent)} ± ${fmt(inf.plusMinusPercent)} % from the cup and the other readings (not measured).`);
      else obs.push('E has no reading, so its share of the solids is unknown.');
      if (harsh) obs.push('Bitter, pith or drying notes recorded.');
      recs.push({ id: 'composition', step: 4, status: eRead ? 'next' : 'do-first', title: eRead ? 'Look at E\'s share of the solids' : 'Measure E once',
        observations: obs, mechanism: 'In drip studies early fractions were more bitter and sour. Whether that holds for your Switch immersion is untested.',
        intervention: eRead ? 'Use the Blend Designer at equal strength with less and more E.' : 'Take one or two readings of the reserved E (a few grams is enough) before it is used or discarded.',
        keepConstant: ['Dose, grind and stages'], mathEffect: 'A reading turns E\'s solids share from unknown into a number; with M and L read too, every cup can be designed.',
        sensoryHypothesis: 'More E → more intensity, bitterness and body; less E → cleaner finish. A hypothesis to test.',
        limitations: 'Drip-brewer findings are not validated for manual fractionation.', verify: 'Step 5.' });
      recs.push({ id: 'matched', step: 5, status: eRead ? 'next' : 'later', title: 'Compare E shares at the same strength',
        observations: [eRead ? 'Fraction readings available.' : 'Needs E, M and L readings.'],
        mechanism: 'Changing E changes both composition and strength. Matching TDS removes strength as a confounder.',
        intervention: 'Blend Designer → equal strength, 2–3 cups with different E, blind codes.', keepConstant: ['Cup TDS', 'Tasting temperature', 'Total mass'],
        mathEffect: 'Same TDS by construction; E share differs.', sensoryHypothesis: 'Differences then come from composition, not strength.',
        limitations: 'Same TDS does not mean the same body, acidity or chemistry.', verify: 'Blind preference across at least two sessions.' });
    }

    // 6–8. upstream variables: deliberately last
    const strengthDone = recs.some((r) => r.id === 'concentration' && r.status === 'done');
    recs.push({ id: 'extraction', step: 6, status: strengthDone && harsh ? 'next' : 'later', title: strengthDone && harsh ? 'Consider extraction variables' : 'Hold grind, temperature and time for now',
      observations: [strengthDone ? 'Strength is in range.' : 'Concentration and composition are not settled yet.', `Delivered yield ${fmt(cur.beverageYieldPercent, 1)} %.`],
      mechanism: 'Grind, temperature, agitation and time change extraction, and with it strength and composition at once.',
      intervention: strengthDone && harsh ? 'Change one variable a small step (e.g. one grind click), keep the blend and bypass identical, and re-read.' : 'Do not change grind because served yield is below a conventional number, nor because the cup tastes bitter: test strength and composition first.',
      keepConstant: ['Everything except the one variable'], mathEffect: 'Unknown in advance; read the cup after.',
      sensoryHypothesis: 'Depends on which variable; at fixed TDS and extraction, 87–93 °C brew temperature changed little in drip studies.',
      limitations: 'One brew per setting cannot separate the change from day-to-day variation.', verify: 'Two brews per setting, measured and tasted blind.' });
    recs.push({ id: 'water', step: 7, status: 'later', title: 'Water chemistry', observations: [session.equipment && session.equipment.water ? `Water: ${session.equipment.water}.` : 'Water not recorded.'],
      mechanism: 'Minerals change extraction and taste.', intervention: 'Only after steps 1–6 are stable.', keepConstant: ['Recipe and blend'], mathEffect: 'n/a',
      sensoryHypothesis: 'n/a', limitations: 'A conductivity (ppm) number is not refractometric TDS and describes the water, not the coffee.', verify: 'Side-by-side brews.' });
    recs.push({ id: 'bean', step: 8, status: 'later', title: 'The bean and roast themselves', observations: [session.bean && session.bean.roastLevel ? `Roast: ${session.bean.roastLevel}.` : 'Roast level not recorded.'],
      mechanism: 'Some bitterness or citrus-peel character may be intrinsic to the coffee.', intervention: 'Consider only when brewing changes stop helping.',
      keepConstant: [], mathEffect: 'n/a', sensoryHypothesis: 'n/a', limitations: 'Descriptors do not identify compounds.', verify: 'Compare with a second coffee on the same recipe.' });
    return recs;
  }

  // ======================================================== experiments
  const EXPERIMENTS = Object.freeze([
    { id: 'concentration', name: 'A. Concentration', independent: 'Cup TDS, by diluting aliquots of one beverage',
      hypothesis: 'At lower strength the cup is less intense and the bitter finish fades, while sweetness holds.',
      dependents: ['Overall preference', 'Sweetness', 'Bitterness', 'Aftertaste', 'Intensity'], controls: ['Same beverage', 'Same fraction composition', 'Same tasting temperature', 'Same cup type'],
      confounders: ['Temperature drop from added water', 'Order of tasting', 'Palate fatigue'] },
    { id: 'early', name: 'B. Early-fraction titration', independent: 'Grams of E in the cup', hypothesis: 'Less E gives a cleaner finish at the same strength.',
      dependents: ['Overall preference', 'Bitterness', 'Body', 'Clarity'], controls: ['Cup TDS (matched)', 'Total mass', 'Tasting temperature'], confounders: ['Strength if not matched', 'Reading accuracy'] },
    { id: 'late', name: 'C. Late-fraction contribution', independent: 'Grams of L in the cup', hypothesis: 'More L adds sweetness and florality at the same strength.',
      dependents: ['Sweetness', 'Floral aroma', 'Body', 'Overall preference'], controls: ['Cup TDS (matched)', 'Total mass', 'Tasting temperature'], confounders: ['Strength if not matched'] },
    { id: 'extraction', name: 'D. Extraction variable', independent: 'One of grind, temperature, agitation, water or contact time', hypothesis: '',
      dependents: ['Delivered yield', 'Cup TDS', 'Overall preference'], controls: ['Everything else', 'Blend and bypass'], confounders: ['Day-to-day variation', 'Bean age'] },
    { id: 'temperature', name: 'E. Serving temperature', independent: 'Tasting temperature', hypothesis: 'Preference changes as the cup cools.',
      dependents: ['Sweetness', 'Acidity quality', 'Bitterness', 'Overall preference'], controls: ['Same beverage'], confounders: ['Time since brewing', 'Order'] },
    { id: 'custom', name: 'Custom', independent: '', hypothesis: '', dependents: [], controls: [], confounders: [] }
  ]);

  // ======================================================== journal
  function cupSummary(s) {
    const cup = (s.cups || []).find((c) => c.blendedAt) || (s.cups || [])[0];
    if (!cup) return { tdsPercent: null, deliveredYieldPercent: null, basis: null };
    try {
      const sr = cupStates(s, cup.id, { model: false });
      const st = sr.current; const known = st.basis === 'measured' || st.basis === 'derived';
      return { cupId: cup.id, tdsPercent: known ? st.tdsPercent : null, deliveredYieldPercent: known ? st.beverageYieldPercent : null, basis: st.basis, massGrams: st.massGrams, states: sr.states.length };
    } catch (e) { return { tdsPercent: null, deliveredYieldPercent: null, basis: null }; }
  }
  const lc = (x) => String(x || '').toLowerCase();
  /** Search and filters for the journal. Every criterion is optional. */
  function journalFilter(sessions, q = {}) {
    const text = lc(q.text).trim();
    return (sessions || []).filter((s) => {
      const b = s.bean || {}; const e = s.equipment || {};
      if (q.starred && !s.starred) return false;
      if (q.status && s.status !== q.status) return false;
      if (q.bean && b.name !== q.bean) return false;
      if (q.tag && !(s.tags || []).includes(q.tag)) return false;
      if (q.dripper && !lc(e.dripper).includes(lc(q.dripper))) return false;
      if (q.grinder && !lc(`${(e.grinder || {}).name} ${(e.grinder || {}).setting}`).includes(lc(q.grinder))) return false;
      if (q.water && !lc(e.water).includes(lc(q.water))) return false;
      if (isNum(q.tdsMin) || isNum(q.tdsMax)) {
        const t = cupSummary(s).tdsPercent;
        if (!isNum(t)) return false;
        if (isNum(q.tdsMin) && t < q.tdsMin) return false;
        if (isNum(q.tdsMax) && t > q.tdsMax) return false;
      }
      if (isNum(q.likingMin)) {
        const l = (s.tastings || []).map((t) => t.liking).filter(isNum);
        if (!l.length || Math.max(...l) < q.likingMin) return false;
      }
      if (text) {
        const hay = lc([b.name, b.origin, b.variety, b.process, b.roastLevel, s.notes, s.conclusion, (s.tags || []).join(' '), s.recipe && s.recipe.name,
          e.dripper, e.filter, e.water, (e.grinder || {}).name, (e.grinder || {}).setting, ...(s.tastings || []).flatMap((t) => [t.note, ...(t.descriptors || [])])].join(' '));
        if (!text.split(/\s+/).every((w) => hay.includes(w))) return false;
      }
      return true;
    });
  }
  function journalFacets(sessions) {
    const uniq = (xs) => [...new Set(xs.filter(Boolean))].sort();
    return { beans: uniq((sessions || []).map((s) => s.bean && s.bean.name)), tags: uniq((sessions || []).flatMap((s) => s.tags || [])),
      drippers: uniq((sessions || []).map((s) => s.equipment && s.equipment.dripper)), waters: uniq((sessions || []).map((s) => s.equipment && s.equipment.water)) };
  }

  /** One row per cup with its latest state: a tidy table for spreadsheets. */
  const CUP_CSV = [['session_id', 'Brew id'], ['brewed_at', 'ISO date and time'], ['bean', 'Bean'], ['origin', 'Origin'], ['species', 'Species'], ['variety', 'Variety'],
    ['process', 'Processing'], ['roast_level', 'Roast level'], ['roast_date', 'Roast date'], ['recipe', 'Recipe'], ['dose_g', 'Dose (g)'], ['grinder', 'Grinder and setting'],
    ['dripper', 'Dripper'], ['filter', 'Filter'], ['water', 'Water'], ['water_tds_ppm', 'Water TDS (ppm, conductivity meter)'], ['kettle_c', 'Kettle (°C)'],
    ['cup', 'Cup'], ['code', 'Blind code'], ['changes', 'Changes after mixing'], ['mass_g', 'Current cup mass (g)'], ['tds_percent', 'Current cup TDS (%)'],
    ['tds_basis', 'measured / derived / scenario / model'], ['delivered_yield_percent', 'Delivered yield of the beverage (%)'], ['first_tds_percent', 'TDS as first mixed (%)'],
    ['e_g', 'E in cup (g)'], ['m_g', 'M in cup (g)'], ['l_g', 'L in cup (g)'], ['water_g', 'Bypass water in cup (g)'], ['liking_best', 'Best liking (1–9)'],
    ['tastings', 'Number of tastings'], ['tags', 'Tags'], ['experiment', 'Experiment'], ['conclusion', 'Conclusion'], ['revisions', 'Number of edits after brewing']];
  function cupsToCSV(sessions) {
    const cell = (v) => { if (v === null || v === undefined) return ''; const s = String(v); return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const lines = [CUP_CSV.map((c) => c[0]).join(',')];
    for (const s of sessions || []) {
      const b = s.bean || {}; const e = s.equipment || {};
      for (const cup of s.cups || []) {
        let sr = null; try { sr = cupStates(s, cup.id, { model: false }); } catch (err) { sr = null; }
        const cur = sr && sr.current; const base = sr && sr.states[0];
        const known = (st) => st && (st.basis === 'measured' || st.basis === 'derived' || st.basis === 'scenario');
        const lik = (s.tastings || []).filter((t) => t.cupId === cup.id).map((t) => t.liking).filter(isNum);
        const row = [s.id, s.createdAt ? new Date(s.createdAt).toISOString() : '', b.name, b.origin, b.species, b.variety, b.process, b.roastLevel, b.roastDate,
          s.recipe && s.recipe.name, gramsOf(s.dose), `${(e.grinder || {}).name || ''} ${(e.grinder || {}).setting || ''}`.trim(), e.dripper, e.filter, e.water, e.waterTdsPpm,
          e.kettleTempC && e.kettleTempC.value, cup.label, cup.code, sr ? sr.states.length - 1 : '', cur ? cur.massGrams : '',
          known(cur) ? cur.tdsPercent : '', cur ? cur.basis : '', known(cur) ? cur.beverageYieldPercent : '', known(base) ? base.tdsPercent : '',
          cur ? cur.composition.fractions.E ?? '' : '', cur ? cur.composition.fractions.M ?? '' : '', cur ? cur.composition.fractions.L ?? '' : '', cur ? cur.composition.waterGrams : '',
          lik.length ? Math.max(...lik) : '', (s.tastings || []).filter((t) => t.cupId === cup.id).length, (s.tags || []).join('; '),
          s.experiment ? (s.experiment.template || s.experiment.type || '') : '', s.conclusion || '', (s.revisions || []).length];
        lines.push(row.map(cell).join(','));
      }
    }
    return lines.join('\r\n') + '\r\n';
  }

  /** A readable report of one brew (Markdown). */
  function brewReport(s, { attrLabels = {} } = {}) {
    const f1 = (x) => (isNum(x) ? x.toFixed(1) : '—'); const f2 = (x) => (isNum(x) ? x.toFixed(2) : '—');
    const b = s.bean || {}; const e = s.equipment || {};
    const L = [];
    L.push(`# ${b.name || 'Unnamed bean'}, ${s.createdAt ? new Date(s.createdAt).toISOString().slice(0, 16).replace('T', ' ') : ''}`);
    L.push('');
    const meta = [['Origin', b.origin], ['Species', b.species], ['Variety', b.variety], ['Process', b.process], ['Roast', b.roastLevel], ['Roast date', b.roastDate]].filter(([, v]) => v);
    if (meta.length) L.push(meta.map(([k, v]) => `${k}: ${v}`).join(' · '), '');
    L.push(`Recipe: ${s.recipe ? s.recipe.name : ''}. Dose ${f2(gramsOf(s.dose))} g (${s.dose && s.dose.provenance}). Grinder ${(e.grinder || {}).name || ''} ${(e.grinder || {}).setting || ''}. ${e.dripper || ''} / ${e.filter || ''}. Water ${e.water || '—'}${isNum(e.waterTdsPpm) ? ` (${e.waterTdsPpm} ppm)` : ''}. Kettle ${e.kettleTempC && isNum(e.kettleTempC.value) ? e.kettleTempC.value + ' °C' : '—'}.`, '');
    L.push('## Stages', '', '| Stage | Water g | Hold s | Drain s |', '| --- | --- | --- | --- |');
    for (const st of s.stages || []) { const t = C.stageTiming(st, Date.now(), s.brewStartAt); const w = stageWaterGrams(st); L.push(`| ${st.label}${st.skipped ? ' (skipped)' : ''} | ${f1(w.grams)}${w.nominal ? ' (target)' : ''} | ${isNum(t.actualHoldSec) ? Math.round(t.actualHoldSec) : '—'} | ${isNum(t.drawdownSec) ? Math.round(t.drawdownSec) : '—'} |`); }
    const led = fractionLedger(s);
    L.push('', '## Fractions', '', '| Fraction | Collected g | In cups g | Reserved g | Sampled g | Discarded g | Lost g | TDS % |', '| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const r of led.rows) L.push(`| ${r.label} | ${f1(r.collected)} | ${f1(r.used)} | ${f1(r.reserved)} | ${f1(r.sampled)} | ${f1(r.discarded)} | ${f1(r.lost)} | ${r.tds ? `${f2(r.tds.value * 100)} measured${r.tds.n > 1 ? ` (n ${r.tds.n})` : ''}` : 'not measured'} |`);
    for (const cup of s.cups || []) {
      let sr; try { sr = cupStates(s, cup.id); } catch (err) { continue; }
      L.push('', `## ${cup.label}${cup.code ? ` (code ${cup.code})` : ''}${cup.condition ? `, ${cup.condition}` : ''}`, '', '| State | Mass g | TDS % | Basis | Delivered yield % |', '| --- | --- | --- | --- | --- |');
      for (const st of sr.states) L.push(`| ${st.label} | ${f1(st.massGrams)} | ${f2(st.tdsPercent)}${st.measured ? ` (read ${f2(st.measured.tdsPercent)})` : ''} | ${st.basis || 'unknown'} | ${f1(st.beverageYieldPercent)} |`);
      const ts = (s.tastings || []).filter((t) => t.cupId === cup.id);
      if (ts.length) {
        L.push('', 'Tastings:');
        for (const t of ts) {
          const ints = Object.entries(t.intensity || {}).filter(([, v]) => isNum(v)).map(([k, v]) => `${attrLabels[k] || k} ${v}`).join(', ');
          L.push(`- ${t.roundLabel || (isNum(t.nominalTempC) ? `~${t.nominalTempC} °C` : 'tasting')}${isNum(t.measuredTempC) ? ` (measured ${t.measuredTempC} °C)` : ''}: liking ${isNum(t.liking) ? t.liking : '—'}/9. ${ints}${(t.descriptors || []).length ? `. ${t.descriptors.join(', ')}` : ''}${t.note ? `. ${t.note}` : ''}`);
        }
      }
    }
    if (s.experiment) {
      const x = s.experiment;
      L.push('', '## Experiment', '', `${x.name || x.template || x.type || ''}`);
      for (const [k, v] of [['Hypothesis', x.hypothesis], ['Independent variable', x.independent || x.variable], ['Dependent variables', (x.dependents || []).join(', ')],
        ['Controlled', (x.controls || []).join(', ')], ['Possible confounders', (x.confounders || []).join(', ')], ['Result', x.result], ['Conclusion', x.conclusion]]) if (v) L.push(`- ${k}: ${v}`);
    }
    if (s.conclusion) L.push('', '## Conclusion', '', s.conclusion);
    if (s.notes) L.push('', '## Notes', '', s.notes);
    if ((s.revisions || []).length) L.push('', `Edited ${s.revisions.length} time${s.revisions.length > 1 ? 's' : ''} after brewing; the revision history is in the JSON backup.`);
    L.push('', `Measured values are labelled measured; everything else is derived from them or from the model. Exported from ALIQUOT ${LAB_VERSION}.`);
    return L.join('\n') + '\n';
  }

  // ======================================================== 1.11: phases, target yield, bloom titration
  /**
   * Triple Immersion Bloom Titration. Three closed-Switch immersions; only the bloom is kept apart.
   * Main immersion and late wash drain into the same server (fraction S, shared by two phases).
   * Fixed-output mode: bypass is worked out from what was actually recovered so the cup lands on the target.
   */
  const RECIPES_EXTRA = Object.freeze([
    {
      id: 'tibt', name: 'Triple Immersion Bloom Titration', short: 'bloom titration', version: '1', primary: false,
      doseGrams: 15.0, grinder: { name: '1Zpresso ZP6 Special', setting: '4.2' },
      dripper: 'UFO V3 01 on Hario Switch', filter: 'UFO Type A', kettleTempC: 93, waterTdsPpm: 51,
      stages: [
        { id: 'BL', label: 'Bloom immersion', kind: 'closed', waterGrams: 45, holdSec: 45, stir: 'none', fractions: [{ id: 'B', label: 'B — Bloom (reserved)' }] },
        { id: 'MN', label: 'Main immersion', kind: 'closed', waterGrams: 75, holdSec: 90, stir: 'none', fractions: [{ id: 'S', label: 'S — Server (main + late wash)', shared: true, directToCup: true }] },
        { id: 'LW', label: 'Late-wash immersion', kind: 'closed', waterGrams: 45, holdSec: 30, stir: 'none', fractions: [{ id: 'S', label: 'S — Server (main + late wash)', shared: true, directToCup: true }] }
      ],
      blend: { S: { mode: 'percent', value: 100 } },
      blendOrder: ['S'],
      bypass: [{ id: 'room', label: 'Room-temperature water', grams: 15, nominalTempC: null }, { id: 'hot', label: 'Hot water (~90 °C)', grams: 30, nominalTempC: 90 }],
      output: { mode: 'output', targetGrams: 185, bloomFractionId: 'B', bloomRoomGrams: 15, bloomFirstGrams: 5, bloomSteps: [1, 2.5, 5], serveTempC: 58 },
      tasteAtC: [58],
      targets: { tdsPercent: [1.35, 1.50], tasteTempC: [55, 60] },
      note: 'Bloom isolated and returned to taste; main immersion and late wash share one server; bypass brings the cup to a fixed 185 g. A working recipe, not a published optimum.'
    }
  ]);

  /** Remaining = target − current − planned additions + planned removals. Never counts past bypass twice: it starts from the cup as it is now. */
  function yieldPlan({ targetGrams, currentGrams, plannedBloomGrams = 0, plannedRemovalGrams = 0 }) {
    if (!isNum(targetGrams) || !isNum(currentGrams)) return { ok: false, reason: 'missing' };
    const remaining = targetGrams - currentGrams - (plannedBloomGrams || 0) + (plannedRemovalGrams || 0);
    return { ok: true, remainingGrams: remaining, over: remaining < -1e-9 };
  }
  /** Total bypass for each possible bloom return when the cup must end at the target. */
  function bypassTable({ serverGrams, bloomAvailableGrams = null, targetGrams, bloomSteps = [0, 5, 10, 15, 20], otherGrams = 0 }) {
    return bloomSteps.map((b) => {
      const total = targetGrams - serverGrams - b - otherGrams;
      return { bloomGrams: b, totalBypassGrams: total, finalGrams: targetGrams, feasible: total >= -1e-9 && (!isNum(bloomAvailableGrams) || b <= bloomAvailableGrams + 1e-9) };
    });
  }
  /** Delivered yield at each strength for a fixed beverage mass: EY = mass × TDS ÷ dose. */
  function yieldTargets(doseGrams, targetGrams, tdsList = [1.25, 1.30, 1.35, 1.40, 1.45, 1.50, 1.55]) {
    return tdsList.map((t) => ({ tdsPercent: t, solidsGrams: targetGrams * t / 100, deliveredYieldPercent: doseGrams > 0 ? targetGrams * t / doseGrams : null }));
  }
  /** Scale the planned first bypass so there is room left for the bloom you intend to return. */
  function initialBypassSuggestion({ plan = [], serverGrams, targetGrams, bloomRoomGrams = 15 }) {
    const total = sum(plan.map((b) => b.grams || 0));
    const allowance = targetGrams - serverGrams - bloomRoomGrams;
    const k = total > 0 ? Math.max(0, Math.min(1, allowance / total)) : 0;
    return { allowanceGrams: allowance, scaled: k < 1, rows: plan.map((b) => ({ ...b, grams: (b.grams || 0) * k })), totalGrams: total * k,
      note: k < 1 ? `Reduced so ${bloomRoomGrams} g of room stays for the bloom.` : `Leaves ${(allowance - total).toFixed(1)} g beyond the ${bloomRoomGrams} g kept for the bloom.` };
  }
  /** Where a fixed-output cup stands now: what is in it, how much bloom is left, and how much water is still needed. */
  function outputStatus(session, cupId, { plannedBloomGrams = 0 } = {}) {
    const cup = (session.cups || []).find((c) => c.id === cupId);
    const out = cup && cup.output;
    if (!out || out.mode !== 'output') return { ok: false, mode: out ? out.mode : 'input' };
    const bid = out.bloomFractionId || 'B';
    const bf = session.fractions.find((f) => f.id === bid);
    const inv = C.inventory(session);
    const sr = cupStates(session, cupId, { model: false });
    const cur = sr.current;
    const allocOf = (id) => sum(cup.allocations.filter((a) => a.fractionId === id).map((a) => a.grams));
    const modsOf = (id) => sum((cup.mods || []).flatMap((m) => (m.fractions || []).filter((x) => x.fractionId === id)).map((x) => x.grams));
    const bloomReturned = allocOf(bid) + modsOf(bid);
    const extractIds = [...new Set(cup.allocations.map((a) => a.fractionId))].filter((id) => id !== bid);
    const serverGrams = sum(extractIds.map((id) => allocOf(id) + modsOf(id)));
    const bypassAdded = sum(cup.bypass.map((b) => b.grams || 0)) + sum((cup.mods || []).flatMap((m) => (m.water || []).map((w) => w.grams || 0)));
    const removed = sum((cup.mods || []).map((m) => m.removeGrams || 0));
    const target = out.targetGrams;
    const plan = yieldPlan({ targetGrams: target, currentGrams: cur.massGrams, plannedBloomGrams });
    return {
      ok: true, mode: 'output', targetGrams: target, bloomId: bid,
      bloomCollectedGrams: bf ? gramsOf(bf.collected) : null, bloomReturnedGrams: bloomReturned, bloomLeftGrams: inv[bid] ? inv[bid].remaining : null,
      serverGrams, bypassAddedGrams: bypassAdded, removedGrams: removed,
      currentGrams: cur.massGrams, currentBasis: cur.massBasis, currentTdsPercent: cur.tdsPercent, currentTdsBasis: cur.basis,
      totalBypassRequiredGrams: target - serverGrams - bloomReturned - plannedBloomGrams + removed,
      additionalBypassGrams: plan.ok ? plan.remainingGrams : null, over: plan.ok ? plan.over : false,
      state: cur
    };
  }
  /** Each step of the titration: bloom returned so far against the cup's strength and the tastings at that step. */
  function titrationSeries(session, cupId) {
    const cup = (session.cups || []).find((c) => c.id === cupId);
    if (!cup) return [];
    const bid = (cup.output && cup.output.bloomFractionId) || 'B';
    const sr = cupStates(session, cupId, { model: false });
    let returned = sum(cup.allocations.filter((a) => a.fractionId === bid).map((a) => a.grams));
    return sr.states.map((st) => {
      if (st.change) returned += sum((st.change.fractions || []).filter((x) => x.fractionId === bid).map((x) => x.grams));
      const known = st.basis === 'measured' || st.basis === 'derived';
      const tastings = (session.tastings || []).filter((t) => t.cupId === cupId && stateForTasting(sr, t).id === st.id);
      return { stateId: st.id, label: st.label, bloomReturnedGrams: returned, massGrams: st.massGrams, tdsPercent: known ? st.tdsPercent : null, basis: known ? st.basis : null,
        measured: !!st.measured, tastings };
    });
  }
  /**
   * Controlled comparison: equal portions of the server, different bloom returns, each diluted to the same strength.
   * Needs measured TDS for the server and the bloom; without them nothing is calculated.
   */
  function bloomComparisonPlan({ baseGrams, baseTdsPercent, bloomTdsPercent, bloomGrams = [0, 5, 10], targetTdsPercent }) {
    if (!isNum(baseTdsPercent) || !isNum(bloomTdsPercent)) return { ok: false, reason: 'needs-readings', rows: [] };
    const rows = bloomGrams.map((x) => {
      const solids = baseGrams * baseTdsPercent / 100 + x * bloomTdsPercent / 100;
      const undiluted = 100 * solids / (baseGrams + x);
      const need = isNum(targetTdsPercent) && targetTdsPercent > 0 ? 100 * solids / targetTdsPercent : null;
      const water = need === null ? null : need - baseGrams - x;
      return { bloomGrams: x, solidsGrams: solids, undilutedTdsPercent: undiluted, waterGrams: water, finalGrams: need, feasible: water !== null && water >= -1e-9 };
    });
    return { ok: rows.every((r) => r.feasible), rows, reason: rows.some((r) => !r.feasible) ? 'target-above-a-cup' : null };
  }

  // ---- phases: add, delete, reorder, merge, split; a fraction can be shared by several phases
  function syncFractionStages(stages, fractions) {
    return fractions.map((f) => {
      const ids = stages.filter((st) => (st.fractionIds || []).includes(f.id)).map((st) => st.id);
      const g = { ...f, stageId: ids[0] || f.stageId };
      if (ids.length > 1) { g.stageIds = ids; g.shared = true; } else { delete g.stageIds; if (g.shared) g.shared = false; }
      return g;
    });
  }
  function commitStages(session, stages, label, at) {
    const r = applyEdit(session, ['stages'], stages, { at, label });
    const fr = syncFractionStages(stages, session.fractions);
    if (!same(fr, session.fractions)) applyEdit(session, ['fractions'], fr, { at, label: `${label}: fraction assignments` });
    if (isNum(session.stageIndex) && session.stageIndex > stages.length) session.stageIndex = stages.length;
    return r;
  }
  function addStage(session, { afterId = null, label = '', kind = 'closed', waterGrams = 0, holdSec = null, drainsInto = null, at = Date.now() } = {}) {
    const stages = clone(session.stages);
    const used = new Set(stages.map((x) => x.id)); let n = 1; while (used.has(`P${n}`)) n++;
    const id = `P${n}`;
    const st = { id, label: label || `Extra phase ${n}`, kind, waterTarget: waterGrams, holdSec, holdUntilBrewClockSec: null, stir: 'none', water: null, events: {}, vesselSwitches: [],
      fractionIds: drainsInto ? [drainsInto] : [], added: true };
    const i = afterId ? stages.findIndex((x) => x.id === afterId) : stages.length - 1;
    stages.splice(i + 1, 0, st);
    commitStages(session, stages, `Phase "${st.label}" added`, at);
    return id;
  }
  function deleteStage(session, id, { at = Date.now() } = {}) {
    const i = session.stages.findIndex((x) => x.id === id);
    if (i < 0 || session.stages.length < 2) return null;
    const stages = clone(session.stages);
    const [gone] = stages.splice(i, 1);
    // its fractions still exist as liquid: hand them to the phase before (or after) so no gram disappears
    const heir = stages[Math.max(0, i - 1)];
    for (const fid of gone.fractionIds || []) if (!heir.fractionIds.includes(fid)) heir.fractionIds.push(fid);
    return commitStages(session, stages, `Phase "${gone.label}" deleted`, at);
  }
  function moveStage(session, id, dir, { at = Date.now() } = {}) {
    const i = session.stages.findIndex((x) => x.id === id); const j = i + (dir < 0 ? -1 : 1);
    if (i < 0 || j < 0 || j >= session.stages.length) return null;
    const stages = clone(session.stages); [stages[i], stages[j]] = [stages[j], stages[i]];
    return commitStages(session, stages, `Phase "${session.stages[i].label}" moved ${dir < 0 ? 'up' : 'down'}`, at);
  }
  function mergeStages(session, id, { at = Date.now() } = {}) {
    const i = session.stages.findIndex((x) => x.id === id);
    if (i < 0 || i + 1 >= session.stages.length) return null;
    const stages = clone(session.stages); const a = stages[i], b = stages[i + 1];
    const wa = stageWaterGrams(a), wb = stageWaterGrams(b);
    const m = { ...a, label: `${a.label} + ${b.label}`, waterTarget: (a.waterTarget || 0) + (b.waterTarget || 0),
      water: a.water || b.water ? { valueGrams: wa.grams + wb.grams, provenance: wa.nominal || wb.nominal ? C.PROV.SCENARIO : C.PROV.OBSERVED_MANUAL, origin: 'merge', baseNominal: wa.nominal || wb.nominal, recordedAt: at } : null,
      extraPours: [...(a.extraPours || []), ...(b.extraPours || [])],
      events: { ...a.events, pourEndAt: b.events.pourEndAt ?? a.events.pourEndAt, valveOpenAt: b.events.valveOpenAt ?? a.events.valveOpenAt, flowStopAt: b.events.flowStopAt ?? a.events.flowStopAt },
      fractionIds: [...new Set([...(a.fractionIds || []), ...(b.fractionIds || [])])], mergedFrom: [a.id, b.id] };
    stages.splice(i, 2, m);
    return commitStages(session, stages, `Phases "${a.label}" and "${b.label}" merged`, at);
  }
  function splitStage(session, id, grams, { at = Date.now() } = {}) {
    const i = session.stages.findIndex((x) => x.id === id);
    if (i < 0 || !isNum(grams) || grams <= 0) return null;
    const stages = clone(session.stages); const a = stages[i]; const w = stageWaterGrams(a);
    if (grams >= w.grams) return null;
    const used = new Set(stages.map((x) => x.id)); let n = 1; while (used.has(`${a.id}${n}`)) n++;
    const b = { ...clone(a), id: `${a.id}${n}`, label: `${a.label} (part 2)`, waterTarget: Math.max(0, (a.waterTarget || 0) - grams), events: {}, extraPours: [], fractionIds: [], splitFrom: a.id,
      water: a.water ? { valueGrams: w.grams - grams, provenance: a.water.provenance, origin: 'split', recordedAt: at } : null };
    a.waterTarget = Math.min(a.waterTarget || grams, grams);
    if (a.water) a.water = { ...a.water, valueGrams: grams, origin: 'split', recordedAt: at };
    stages.splice(i + 1, 0, b);
    return commitStages(session, stages, `Phase "${a.label}" split at ${grams} g`, at);
  }
  /** Which fraction(s) a phase drains into. */
  function setStageDrain(session, id, fractionIds, { at = Date.now() } = {}) {
    const stages = clone(session.stages); const st = stages.find((x) => x.id === id); if (!st) return null;
    st.fractionIds = fractionIds.filter(Boolean);
    return commitStages(session, stages, `${st.label}: drains into ${st.fractionIds.join(', ') || 'nothing kept'}`, at);
  }

  // ---- discrimination: can three cups be told apart?
  function comb(n, k) { let r = 1; for (let i = 1; i <= k; i++) r = r * (n - k + i) / i; return r; }
  function binomTail(k, n, p) { let t = 0; for (let i = k; i <= n; i++) t += comb(n, i) * p ** i * (1 - p) ** (n - i); return t; }
  /** Triangle test (ISO 4120 logic): chance of picking the odd cup is 1/3. */
  function triangleResult(correct, trials, alpha = 0.05) {
    if (!(trials > 0) || !isNum(correct)) return { ok: false };
    let critical = null; for (let k = 0; k <= trials; k++) if (binomTail(k, trials, 1 / 3) <= alpha) { critical = k; break; }
    const p = binomTail(correct, trials, 1 / 3);
    return { ok: true, correct, trials, pValue: p, critical, significant: p <= alpha,
      message: critical === null ? `${trials} trials can never reach significance; do at least 5.` : p <= alpha ? 'You can tell these cups apart (p ≤ 0.05).' : `Not distinguishable yet: ${critical} of ${trials} correct are needed.` };
  }

  // ---- competition practice: rules as data, every number editable
  const COMPETE_PRESETS = Object.freeze([
    { id: 'pcbl', name: 'PCBL leg (fill in from your rulebook)', verified: false, setupSec: null, runSec: null, warningsSec: [60, 30], penaltyPerSec: null, maxPenalty: null, dqOverSec: null,
      cups: null, minMl: null, maxTdsPercent: null, judging: '', note: 'PCBL rules are not published online. Enter the organiser’s numbers; until then the timer uses yours.' },
    { id: 'wbrc-open', name: 'World Brewers Cup 2026 · Open Service', verified: true, setupSec: 480, runSec: 600, warningsSec: [300, 180, 60, 30], penaltyPerSec: 0.5, maxPenalty: 30, dqOverSec: 60,
      cups: 3, minMl: 120, maxTdsPercent: 2.0, judging: 'Three sensory judges, scoresheet out of 411', note: 'One separate brew per judge. Sponsored grinder (Option-O Lagom 01).' },
    { id: 'wbrc-comp', name: 'World Brewers Cup 2026 · Compulsory', verified: true, setupSec: 480, runSec: 420, warningsSec: [300, 180, 60, 30], penaltyPerSec: 0.5, maxPenalty: 30, dqOverSec: 60,
      cups: 3, minMl: 180, maxTdsPercent: 2.0, judging: 'Three sensory judges plus sensory uniformity, out of 213', note: 'Provided coffee, water and grinder.' },
    { id: 'blind-heat', name: 'Heat with a blind vote (Hario V60 Brewers Cup 2025)', verified: true, setupSec: 600, runSec: 360, warningsSec: [60, 30], penaltyPerSec: null, maxPenalty: null, dqOverSec: 0,
      cups: 1, minMl: 250, maxTdsPercent: null, judging: 'Three judges taste blind and vote', note: 'An example of a heat format, not the PCBL rules.' }
  ]);
  /** Penalties and problems for one rehearsal under a rule set. */
  function rehearsalResult(rules, { elapsedSec, cups = [] }) {
    const over = isNum(rules.runSec) && isNum(elapsedSec) ? Math.max(0, elapsedSec - rules.runSec) : 0;
    const penalty = isNum(rules.penaltyPerSec) ? Math.min(rules.maxPenalty ?? Infinity, over * rules.penaltyPerSec) : 0;
    const dq = isNum(rules.dqOverSec) && over > rules.dqOverSec + 1e-9;
    const issues = [];
    if (isNum(rules.cups) && cups.length < rules.cups) issues.push(`${rules.cups - cups.length} cup${rules.cups - cups.length > 1 ? 's' : ''} not served`);
    cups.forEach((c, i) => {
      if (isNum(rules.minMl) && isNum(c.grams) && c.grams < rules.minMl) issues.push(`Cup ${i + 1}: ${c.grams.toFixed(0)} g is under ${rules.minMl} ml (about ${rules.minMl} g)`);
      if (isNum(rules.maxTdsPercent) && isNum(c.tdsPercent) && c.tdsPercent > rules.maxTdsPercent) issues.push(`Cup ${i + 1}: ${c.tdsPercent.toFixed(2)} % is over the ${rules.maxTdsPercent.toFixed(2)} % limit`);
      else if (isNum(rules.maxTdsPercent) && isNum(c.tdsPercent) && c.tdsPercent > rules.maxTdsPercent - 0.03) issues.push(`Cup ${i + 1}: ${c.tdsPercent.toFixed(2)} % is within the R2's ±0.03 % of the limit`);
    });
    const masses = cups.map((c) => c.grams).filter(isNum); const tds = cups.map((c) => c.tdsPercent).filter(isNum);
    return { overSec: over, penalty, dq, issues, spread: { grams: masses.length > 1 ? Math.max(...masses) - Math.min(...masses) : null, tdsPercent: tds.length > 1 ? Math.max(...tds) - Math.min(...tds) : null } };
  }
  /** Days between roast and brew, from the bean record. */
  function daysOffRoast(session) {
    const d = session.bean && session.bean.roastDate; if (!d || !isNum(session.createdAt)) return null;
    const t = Date.parse(d); if (!isNum(t)) return null;
    return Math.floor((session.createdAt - t) / 86400000);
  }

  // ============================================================ standards check (1.12)
  // The classic brewing chart's centre, as the SCA states it (TDS 1.15–1.35 %, extraction 18–22 %).
  const STANDARDS = Object.freeze({
    sca: Object.freeze({ id: 'sca', name: 'SCA Golden Cup', tdsPercent: [1.15, 1.35], eyPercent: [18, 22] })
  });
  const allRecipes = () => [...((C && C.RECIPES) || []), ...RECIPES_EXTRA];
  /** Which standard applies: a recipe's own target (automatic, when the recipe has one), the SCA range, or your targets. */
  function standardFor(session, cup, choice = 'auto', mine = null) {
    const r = allRecipes().find((x) => x.id === (session.recipe && session.recipe.id));
    const out = cup && cup.output && cup.output.mode === 'output' && isNum(cup.output.targetGrams) ? cup.output.targetGrams : null;
    if (choice === 'mine' && mine && (mine.tdsPercent || mine.deliveredYieldPercent)) {
      return { id: 'mine', name: 'Your targets', tdsPercent: mine.tdsPercent || null, eyPercent: mine.deliveredYieldPercent || null, massGrams: out };
    }
    if ((choice === 'auto' || choice === 'recipe') && r && r.targets && r.targets.tdsPercent) {
      const nm = r.short ? r.short[0].toUpperCase() + r.short.slice(1) : r.name;
      return { id: 'recipe', name: `${nm} target`, tdsPercent: r.targets.tdsPercent, eyPercent: r.targets.eyPercent || null, massGrams: out };
    }
    return { ...STANDARDS.sca, massGrams: null };
  }
  /**
   * Is this cup within the standard? Judged only on a strength that was read (or worked out from readings and
   * weights), on the cup as it is now. Values are compared as shown: TDS to 0.01 %, extraction to 0.1 %, mass within 1 g.
   */
  function standardsCheck(session, cupId = null, { choice = 'auto', mine = null } = {}) {
    const cups = (session.cups || []).filter((c) => !(c.other || []).some((o) => o.sourceCupId));
    const cup = cupId ? cups.find((c) => c.id === cupId) : (cups.find((c) => c.blendedAt) || cups[0]);
    if (!cup) return { ok: false, reason: 'no-cup' };
    const std = standardFor(session, cup, choice, mine);
    let st = null; try { st = cupStates(session, cup.id, { model: false }).current; } catch (e) { st = null; }
    const known = !!(st && (st.basis === 'measured' || st.basis === 'derived') && isNum(st.tdsPercent));
    const judge = (v, [lo, hi]) => (v < lo - 1e-9 ? 'low' : v > hi + 1e-9 ? 'high' : 'ok');
    const rows = [];
    const tds = known ? Math.round(st.tdsPercent * 100) / 100 : null;
    if (std.tdsPercent) rows.push({ key: 'tds', label: 'Strength', value: tds, unit: '% TDS', range: std.tdsPercent, status: isNum(tds) ? judge(tds, std.tdsPercent) : 'unknown', basis: known ? st.basis : null });
    const eyRaw = known ? st.beverageYieldPercent : null; const ey = isNum(eyRaw) ? Math.round(eyRaw * 10) / 10 : null;
    if (std.eyPercent) rows.push({ key: 'ey', label: 'Extraction', value: ey, unit: '%', range: std.eyPercent, status: isNum(ey) ? judge(ey, std.eyPercent) : 'unknown', basis: known ? st.basis : null });
    if (isNum(std.massGrams)) {
      const m = st && isNum(st.massGrams) ? Math.round(st.massGrams * 10) / 10 : null;
      rows.push({ key: 'mass', label: 'Beverage', value: m, unit: 'g', range: [std.massGrams - 1, std.massGrams + 1], target: std.massGrams,
        status: !isNum(m) ? 'unknown' : m < std.massGrams - 1 ? 'low' : m > std.massGrams + 1 ? 'high' : 'ok', basis: st ? st.massBasis || null : null });
    }
    const t = rows.find((r) => r.key === 'tds'); const e = rows.find((r) => r.key === 'ey'); const mr = rows.find((r) => r.key === 'mass');
    const verdict = !t || t.status === 'unknown' ? 'unchecked' : rows.every((r) => r.status === 'ok' || (r.key === 'ey' && r.status === 'unknown')) ? 'within' : 'outside';
    // one line: what to do now, or next time
    let advice = '';
    if (verdict === 'unchecked') advice = 'Read the cup with your refractometer to check it.';
    else if (mr && mr.status === 'low' && t.status !== 'low') advice = `${round1(mr.target - mr.value)} g short of ${round1(mr.target)} g: add water to reach it.`;
    else if (t.status === 'high') {
      const add = st.massGrams * (st.tdsPercent / t.range[1] - 1);
      advice = mr ? `Stronger than ${t.range[1].toFixed(2)} % at ${round1(mr.target)} g. Now: about ${round1(add)} g more water brings it into range (above the target weight). Next time: return less bloom, or grind a little coarser.`
        : `Stronger than ${t.range[1].toFixed(2)} %: about ${round1(add)} g of water brings it into range now. Next time, use more water for the same coffee.`;
    } else if (t.status === 'low') {
      advice = mr ? `Weaker than ${t.range[0].toFixed(2)} % at ${round1(mr.target)} g. Next time: return more bloom, grind a little finer, or lower the target weight.`
        : `Weaker than ${t.range[0].toFixed(2)} %: next time, use less water for the same coffee${e && e.status === 'low' ? ', and grind finer' : ''}.`;
    }
    else if (e && e.status === 'low') advice = 'Strength is right but less was extracted than the standard: next time grind finer or steep longer, and keep the ratio.';
    else if (e && e.status === 'high') advice = 'Strength is right but more was extracted than the standard: next time grind coarser or steep shorter, and keep the ratio.';
    else if (mr && mr.status === 'high') advice = `${round1(mr.value - mr.target)} g over the ${round1(mr.target)} g target.`;
    return { ok: true, cupId: cup.id, standard: std, rows, verdict, advice, basis: known ? st.basis : null, stateId: st ? st.id : null, stateIndex: st ? st.index : null };
  }

  /**
   * Non-blocking notices: unusual but physically possible values. Nothing here stops saving.
   */
  function softChecks(session) {
    const out = []; const D = gramsOf(session.dose);
    const add = (level, text, where) => out.push({ level, text, where });
    if (!(D > 0)) add('block', 'Dose is missing or zero: yields cannot be calculated until it is set.', 'dose');
    for (const st of session.stages || []) {
      const w = stageWaterGrams(st);
      if (!w.nominal && isNum(st.waterTarget) && w.grams < st.waterTarget - 5) add('info', `${st.label}: ${w.grams.toFixed(1)} g water, below the ${st.waterTarget} g plan.`, 'stages');
      const fr = (session.fractions || []).filter((f) => f.stageId === st.id && f.collected);
      const got = sum(fr.map((f) => gramsOf(f.collected) || 0));
      if (fr.length && w.grams > 0 && got > w.grams + 1) add('warn', `${st.label}: collected ${got.toFixed(1)} g from ${w.grams.toFixed(1)} g of water${w.nominal ? ' (planned)' : ''}. Check both.`, 'fractions');
    }
    const led = fractionLedger(session);
    for (const r of led.rows) if (r.overbooked) add('warn', `${r.label}: more is used, sampled or lost than was collected.`, 'fractions');
    for (const cup of session.cups || []) {
      let ev; try { ev = C.evaluateSessionCup(session, cup.id); } catch (e) { continue; }
      if (ev.masses.finalMassStatus === 'discrepancy') add('warn', `${cup.label}: weighed ${ev.masses.measuredFinalMass} g vs ${ev.masses.modelMass.toFixed(1)} g logged. Reconcile or leave it open; strength waits for it.`, 'cups');
      if (ev.measuredCup) {
        if (ev.measuredCup.servedYieldPercent > 26) add('info', `${cup.label}: delivered yield ${ev.measuredCup.servedYieldPercent.toFixed(1)} % is unusually high. Possible, but worth a second reading.`, 'cups');
        const t = ev.measuredCup.cupTdsPercent;
        if (t < 0.8 || t > 2.2) add('info', `${cup.label}: ${t.toFixed(2)} % TDS is outside the usual filter range. Fine if intended.`, 'cups');
      } else if (cup.blendedAt) add('info', `${cup.label}: no cup reading; strength rests on fraction readings or the model.`, 'cups');
      if (cup.blendedAt && !(session.tastings || []).some((t) => t.cupId === cup.id)) add('info', `${cup.label}: not tasted yet.`, 'tastings');
    }
    if (session.status === 'complete' && !(session.tastings || []).length) add('info', 'Completed without a tasting.', 'tastings');
    return out;
  }

  /** Backward-compatible defaults for 1.10 fields. Never removes or rewrites existing values. */
  function migrateLab(session) {
    const s = session;
    if (!Array.isArray(s.revisions)) s.revisions = [];
    if (!Array.isArray(s.tags)) s.tags = [];
    if (typeof s.conclusion !== 'string') s.conclusion = '';
    return s;
  }

  return {
    LAB_VERSION, DEFAULT_TARGETS, STANDARDS, standardFor, standardsCheck, LOSS_REASONS, DILUTION_TARGETS, EXPERIMENTS, PREF_VARS, CUP_CSV,
    getPath, applyEdit, restoreRevision, revisionsFor, originalValue, pathLabel,
    stageWaterGrams, addPour, removePour, addFraction,
    fractionLedger, inferMissingFraction, cupStates, stateForTasting, describeMod,
    dilution, dilutionTable, dilutionCurve, thermalPlan, aliquotPlan, blendPreview,
    calibration, tastingPoints, preferenceSummary, spearman, recommend,
    cupSummary, journalFilter, journalFacets, cupsToCSV, brewReport, migrateLab, softChecks,
    RECIPES_EXTRA, yieldPlan, bypassTable, yieldTargets, initialBypassSuggestion, outputStatus, titrationSeries, bloomComparisonPlan,
    syncFractionStages, addStage, deleteStage, moveStage, mergeStages, splitStage, setStageDrain, triangleResult, COMPETE_PRESETS, rehearsalResult, daysOffRoast
  };
});
