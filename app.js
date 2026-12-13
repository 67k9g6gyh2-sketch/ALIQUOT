/* ALIQUOT — Coffee Lab · web edition (manual scale)
 * Brew → Mix → Taste → Journal. Offline, no account, nothing leaves the phone.
 * All arithmetic lives in core.js (window.AliquotCore).
 */
(function () {
  'use strict';
  const C = window.AliquotCore;
  const PROV = C.PROV;
  const APP_VERSION = '1.12.0';
  const root = document.getElementById('app');
  const announcer = document.getElementById('announce');

  // ============================================================ utilities
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const uid = () => (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now().toString(36) + Math.random().toString(36).slice(2));
  const now = () => Date.now();
  const isNum = C.isNum;
  const gramsOf = (rec) => (rec && typeof rec === 'object' ? rec.valueGrams : rec);
  const g1 = (x) => (isNum(x) ? x.toFixed(1) : '—');
  const g2 = (x) => (isNum(x) ? x.toFixed(2) : '—');
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  const pct = (x, d = 2) => (isNum(x) ? x.toFixed(d) + ' %' : '—');
  const mmss = (sec) => { if (!isNum(sec)) return '--:--'; const s = Math.max(0, Math.round(sec)); return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`; };
  const when = (t) => (isNum(t) ? new Date(t).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—');
  const clockTime = (t) => (isNum(t) ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—');
  function parseNum(v) {
    if (v === null || v === undefined) return null;
    const s = String(v).trim().replace(',', '.');
    if (s === '') return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : NaN;
  }
  function announce(msg) { announcer.textContent = ''; setTimeout(() => { announcer.textContent = msg; }, 30); }
  let toastTimer = null;
  function toast(msg) { state.toast = msg; clearTimeout(toastTimer); toastTimer = setTimeout(() => { state.toast = null; render(); }, 2600); render(); }
  const provTag = (p) => {
    const map = { model: ['model', 'theoretical'], observed_manual: ['measured', 'weighed'], observed_ble: ['measured', 'weighed by Bluetooth'], measured_tds: ['measured', 'measured TDS'],
      nominal: ['nominal', 'recipe target'], assumed: ['scenario', 'assumed'], derived: ['measured', 'from measured TDS'], scenario: ['scenario', 'scenario'], missing: ['missing', 'not recorded'], sensor_time: ['measured', 'tapped'] };
    const [cls, txt] = map[p] || ['missing', p || 'unknown'];
    return `<span class="tag ${cls}">${esc(txt)}</span>`;
  };

  // --- audio cue + wake lock (best effort, never required)
  let audioCtx = null;
  function unlockAudio() { try { if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)(); if (audioCtx.state === 'suspended') audioCtx.resume(); } catch (e) { /* no audio */ } }
  function beep() {
    if (!audioCtx || !state.settings.sound) return;
    try {
      const t = audioCtx.currentTime;
      [0, 0.22, 0.44].forEach((d) => {
        const o = audioCtx.createOscillator(); const g = audioCtx.createGain();
        o.frequency.value = 880; g.gain.setValueAtTime(0.0001, t + d); g.gain.exponentialRampToValueAtTime(0.25, t + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.16);
        o.connect(g).connect(audioCtx.destination); o.start(t + d); o.stop(t + d + 0.18);
      });
    } catch (e) { /* ignore */ }
  }
  let wakeLock = null;
  async function keepAwake(on) {
    try {
      if (on && !wakeLock && 'wakeLock' in navigator && document.visibilityState === 'visible') {
        wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; });
      } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
    } catch (e) { wakeLock = null; }
  }

  // ============================================================== storage
  const DB_NAME = 'aliquot';
  let db = null;
  let storageMode = 'indexeddb';
  function openDB() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) { reject(new Error('no indexedDB')); return; }
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const d = req.result;
        if (!d.objectStoreNames.contains('sessions')) d.createObjectStore('sessions', { keyPath: 'id' });
        if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv', { keyPath: 'k' });
        if (!d.objectStoreNames.contains('legacy')) d.createObjectStore('legacy', { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  function idb(store, mode, fn) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode); const st = tx.objectStore(store); const r = fn(st);
      tx.oncomplete = () => resolve(r && 'result' in r ? r.result : undefined);
      tx.onerror = () => reject(tx.error); tx.onabort = () => reject(tx.error);
    });
  }
  const LS = 'aliquot-fallback-v1';
  function lsRead() { try { return JSON.parse(localStorage.getItem(LS)) || { sessions: {}, kv: {}, legacy: {} }; } catch (e) { return { sessions: {}, kv: {}, legacy: {} }; } }
  function lsWrite(o) { localStorage.setItem(LS, JSON.stringify(o)); }
  const store = {
    async all(name) {
      if (db) return idb(name, 'readonly', (s) => s.getAll());
      return Object.values(lsRead()[name] || {});
    },
    async put(name, obj) {
      if (db) return idb(name, 'readwrite', (s) => s.put(obj));
      const o = lsRead(); o[name] = o[name] || {}; o[name][obj.id || obj.k] = obj; lsWrite(o);
    },
    async del(name, key) {
      if (db) return idb(name, 'readwrite', (s) => s.delete(key));
      const o = lsRead(); delete (o[name] || {})[key]; lsWrite(o);
    }
  };
  async function kvGet(k, dflt) { const all = await store.all('kv'); const r = all.find((x) => x.k === k); return r ? r.v : dflt; }
  const kvSet = (k, v) => store.put('kv', { k, v });

  // ================================================================ state
  const state = {
    tab: 'brew', sessions: [], legacy: [], activeId: null, journalId: null, compare: false,
    sheet: null, toast: null, walkthrough: false, cupId: null, importPreview: null,
    settings: { sound: true, lastBackupAt: null, seenWalkthrough: false, waters: [], beans: [] },
    taste: {}, brewSetup: null, saveError: null, persisted: null, bibliography: null, tutorial: false,
    chart: null, fault: null, updateReady: false
  };
  const undoStack = []; const redoStack = [];
  const active = () => state.sessions.find((s) => s.id === state.activeId) || null;
  const byId = (id) => state.sessions.find((s) => s.id === id) || null;
  // core recipes plus the web-only ones from lab.js (Triple Immersion Bloom Titration)
  const ALL_RECIPES = [...C.RECIPES, ...((window.AliquotLab && window.AliquotLab.RECIPES_EXTRA) || [])];
  const recipeById = (id) => ALL_RECIPES.find((r) => r.id === id);
  // the method chooser at the top of Brew: short names, the main method first and the newest next to it
  const METHOD_ORDER = ['v4.2', 'tibt', 'hytrac-p1', 'v3.2', 'v2.2', 'two-pour', 'fast'];
  const METHOD_SHORT = { 'v4.2': 'V4.2 E/M/L', tibt: 'Bloom titration', 'hytrac-p1': 'HyTrac P1', 'v3.2': 'V3.2', 'v2.2': 'V2.2', 'two-pour': 'Two-pour', fast: 'Fast' };
  const METHOD_NEW = { tibt: '1.11' };
  const METHOD_MAIN = ['v4.2', 'tibt'];
  const methodList = () => [...METHOD_ORDER.map(recipeById).filter(Boolean), ...ALL_RECIPES.filter((r) => !METHOD_ORDER.includes(r.id))];

  async function save(s) {
    s.updatedAt = now();
    try { await store.put('sessions', clone(s)); state.saveError = null; } catch (e) { state.saveError = String(e && e.message || e); }
  }
  async function saveSettings() { try { await kvSet('settings', clone(state.settings)); } catch (e) { state.saveError = String(e); } }
  function snapshot(s) { undoStack.push({ id: s.id, data: clone(s) }); if (undoStack.length > 40) undoStack.shift(); for (let i = redoStack.length - 1; i >= 0; i--) if (redoStack[i].id === s.id) redoStack.splice(i, 1); }
  async function mutate(s, fn, { undoable = true } = {}) {
    if (undoable) snapshot(s);
    fn(s);
    s.log = s.log || [];
    await save(s);
    render();
  }
  function logEvent(s, type, detail) { s.log.push({ at: now(), type, detail: detail || null }); }

  // ====================================================== session factory
  function newCup(id, label, r, code = null) {
    return { id, label, code, plan: clone(r.blend), order: r.blendOrder.slice(), bypassPlan: r.bypass.map((b) => ({ ...b })),
      steps: [], allocations: [], bypass: [], other: [], measuredFinalMass: null, reconciliation: null, measuredCupTds: null,
      blendedAt: null, fixedTargets: null, compensation: null };
  }
  function sessionFromRecipe(r, setup) {
    const t = now();
    const stages = r.stages.map((s) => ({ id: s.id, label: s.label, kind: s.kind, waterTarget: s.waterGrams,
      holdSec: s.holdSec ?? null, holdUntilBrewClockSec: s.holdUntilBrewClockSec ?? null, stir: s.stir || 'none',
      water: null, events: {}, vesselSwitches: [], fractionIds: s.fractions.map((f) => f.id),
      ...(s.pulses ? { pulses: s.pulses.map((p) => ({ ...p })), switchAtSec: (s.switchAtSec || []).slice() } : {}) }));
    const fractions = [];
    for (const st of r.stages) for (const f of st.fractions) {
      const ex = fractions.find((x) => x.id === f.id);
      if (ex) { ex.stageIds = [...(ex.stageIds || [ex.stageId]), st.id]; ex.shared = true; continue; }
      fractions.push({ id: f.id, label: f.label, stageId: st.id, collected: null, transactions: [], concentration: { value: null, provenance: PROV.MISSING },
        ...(f.directToCup ? { directToCup: 'cup1' } : {}) });
    }
    const dose = parseNum(setup.dose);
    return {
      id: uid(), schemaVersion: C.SCHEMA_VERSION, edition: 'web', appVersion: APP_VERSION, coreVersion: C.CORE_VERSION,
      createdAt: t, updatedAt: t, status: 'brewing', starred: false,
      recipe: { id: r.id, name: r.name, version: r.version, note: r.note || '' },
      bean: { name: setup.bean || '' },
      dose: { valueGrams: isNum(dose) ? dose : r.doseGrams, provenance: setup.doseWeighed ? PROV.OBSERVED_MANUAL : PROV.NOMINAL, recordedAt: t },
      equipment: { grinder: { name: setup.grinder, setting: setup.setting }, dripper: setup.dripper, filter: setup.filter,
        kettleTempC: { value: parseNum(setup.kettle), provenance: PROV.NOMINAL }, water: setup.water || '',
        ...(isNum(parseNum(setup.waterPpm)) ? { waterTdsPpm: parseNum(setup.waterPpm) } : {}) },
      brewStartAt: null, stages, stageIndex: 0, fractions,
      cups: [withOutput(newCup('cup1', 'Cup', r), r, setup)],
      scenario: { enabled: false, yieldPercent: null, weights: {}, label: '' },
      tastings: [], preferences: [], temps: {}, log: [], notes: ''
    };
  }
  function defaultSetup(recipeId) {
    const r = recipeById(recipeId) || ALL_RECIPES[0];
    const last = [...state.sessions].sort((a, b) => b.createdAt - a.createdAt).find((s) => s.recipe && s.recipe.id === r.id);
    return {
      recipeId: r.id, bean: last ? last.bean.name : (state.settings.beans[0] || ''),
      dose: String(r.doseGrams), doseWeighed: false,
      grinder: last ? last.equipment.grinder.name : r.grinder.name, setting: last ? last.equipment.grinder.setting : r.grinder.setting,
      dripper: last ? last.equipment.dripper : r.dripper, filter: last ? last.equipment.filter : r.filter,
      kettle: String(last && last.equipment.kettleTempC && isNum(last.equipment.kettleTempC.value) ? last.equipment.kettleTempC.value : r.kettleTempC),
      water: last ? last.equipment.water : '',
      ...(r.output ? { targetYield: String(r.output.targetGrams), waterPpm: last && isNum(last.equipment.waterTdsPpm) ? String(last.equipment.waterTdsPpm) : String(r.waterTdsPpm ?? '') } : {})
    };
  }
  /** Another method: its own recipe defaults, but the bean you typed stays. */
  function switchMethod(id) {
    const prev = state.brewSetup || {};
    state.brewSetup = defaultSetup(id);
    if (prev.bean) state.brewSetup.bean = prev.bean;
  }
  /** Fixed-output cups carry their target beverage mass; every number stays editable later. */
  function withOutput(cup, r, setup) {
    if (r.output) cup.output = { ...clone(r.output), targetGrams: isNum(parseNum(setup && setup.targetYield)) ? parseNum(setup.targetYield) : r.output.targetGrams };
    return cup;
  }

  // ================================================================ brew
  const stageFractions = (s, st) => st.fractionIds.map((id) => s.fractions.find((f) => f.id === id));
  const curStage = (s) => s.stages[s.stageIndex] || null;
  // a server collected straight into the cup is logged automatically; the mix starts with the first pour you make
  const mixStarted = (cup) => (cup.steps || []).some((x) => x && !x.direct);
  const isShared = (f) => !!(f && (f.shared || (f.stageIds && f.stageIds.length > 1)));
  /** A fraction collected straight into a cup (the server) is in that cup in full; keep the allocation and mix log in step. */
  function syncDirect(s, f) {
    if (!f || !f.directToCup) return;
    const cup = s.cups.find((c) => c.id === f.directToCup); if (!cup) return;
    const g = f.collected && isNum(f.collected.valueGrams) ? f.collected.valueGrams : null;
    cup.allocations = cup.allocations.filter((a) => !(a.fractionId === f.id && a.direct));
    if (g > 0) cup.allocations.push({ fractionId: f.id, grams: g, at: now(), direct: true });
    const i = (cup.order || []).indexOf(f.id);
    if (i >= 0 && cup.plan && cup.plan[f.id]) {
      if (g > 0) cup.steps[i] = { kind: 'fraction', ref: f.id, targetGrams: g, reading: g, actualGrams: g, at: now(), provenance: f.collected.provenance || PROV.OBSERVED_MANUAL, direct: true };
      else if (cup.steps[i] && cup.steps[i].direct) cup.steps.splice(i, 1);
    }
  }
  function stageComplete(s, st) {
    const e = st.events;
    if (st.skipped) return true;
    if (!isNum(e.pourEndAt)) return false;
    if (st.kind === 'closed' && !isNum(e.valveOpenAt)) return false;
    if (st.fractionIds.length === 0) return true;
    return stageFractions(s, st).every((f) => f && (isShared(f) ? !!(st.vesselReading && isNum(st.vesselReading.grams)) : f.collected));
  }
  function advanceIfComplete(s) {
    while (s.stageIndex < s.stages.length && stageComplete(s, s.stages[s.stageIndex])) s.stageIndex++;
    if (s.stageIndex >= s.stages.length && s.status === 'brewing') {
      s.status = 'mixing'; logEvent(s, 'brew-complete');
      keepAwake(false);
    }
  }
  const brewActions = {
    async setup(d, el) { state.brewSetup = state.brewSetup || defaultSetup(ALL_RECIPES[0].id); state.brewSetup[d.key] = el.type === 'checkbox' ? el.checked : el.value; if (d.key === 'recipeId') switchMethod(el.value); render(); },
    allMethods() { state.allMethods = !state.allMethods; render(); },
    async method(d) {
      if (!recipeById(d.v)) return; switchMethod(d.v);
      if (d.v === 'tibt' && !seenVersionAtLeast('1.12', 2)) { state.settings.seenVersion = APP_VERSION; await saveSettings(); }
      render();
    },
    async start() {
      const setup = state.brewSetup || defaultSetup(ALL_RECIPES[0].id);
      const r = recipeById(setup.recipeId);
      const dose = parseNum(setup.dose);
      if (!isNum(dose) || dose <= 0) { toast('Dose must be a number above 0 g'); return; }
      const s = sessionFromRecipe(r, setup);
      // the bean's details (origin, variety, roast…) carry over from its last brew; edit them any time
      const prevBean = [...state.sessions].sort((a, b) => b.createdAt - a.createdAt).find((x) => x.bean && x.bean.name && x.bean.name === s.bean.name);
      if (prevBean) for (const k of ['origin', 'species', 'variety', 'process', 'roastLevel', 'roastDate']) if (prevBean.bean[k]) s.bean[k] = prevBean.bean[k];
      if (Array.isArray(setup.stages) && setup.stages.length && r.stages[0].kind !== 'percolation') applyStructure(s, setup);
      if (setup.output && s.cups[0]) s.cups[0].output = { ...clone(setup.output), targetGrams: isNum(parseNum(setup.targetYield)) ? parseNum(setup.targetYield) : setup.output.targetGrams };
      if (setup.blend && s.cups[0]) {
        const known = new Set(s.fractions.map((f) => f.id));
        for (const [id, spec] of Object.entries(setup.blend.plan || {})) if (known.has(id)) s.cups[0].plan[id] = { ...spec };
        if (Array.isArray(setup.blend.bypassPlan)) s.cups[0].bypassPlan = setup.blend.bypassPlan.map((b) => ({ ...b }));
        s.repeatOf = setup.repeatOf;
      }
      if (setup.bean && !state.settings.beans.includes(setup.bean)) { state.settings.beans.unshift(setup.bean); state.settings.beans = state.settings.beans.slice(0, 12); saveSettings(); }
      state.sessions.push(s); state.activeId = s.id; state.cupId = 'cup1'; state.brewSetup = null;
      logEvent(s, 'start', r.id);
      await save(s); keepAwake(true); render();
      announce(`${r.name} started. ${s.stages[0].label}: add ${s.stages[0].waterTarget} grams.`);
    },
    async pourStart() {
      const s = active(); const st = curStage(s); unlockAudio();
      await mutate(s, () => { st.events.pourStartAt = now(); if (!isNum(s.brewStartAt)) s.brewStartAt = st.events.pourStartAt; logEvent(s, 'pour-start', st.id); });
    },
    async pourDone() {
      const s = active(); const st = curStage(s); unlockAudio();
      const an = scaleLive() && scaleVerified() ? liveAnalysis() : null;
      const from = isNum(st.events.pourStartAt) ? st.events.pourStartAt : scale.armed ? scale.armed.at : null;
      const water = an && isNum(from) ? stageWater(an, from, now()) : null;
      await finishPour(s, st, now(), water > 0 ? water : null, null);
    },
    async valveOpen() {
      const s = active(); const st = curStage(s);
      await mutate(s, () => { st.events.valveOpenAt = now(); logEvent(s, 'valve-open', st.id); advanceIfComplete(s); });
      announce('Valve open. Tap Flow stopped when the drain ends.');
    },
    async vesselSwitch() {
      const s = active(); const st = curStage(s);
      await mutate(s, () => { st.vesselSwitches.push(now()); logEvent(s, 'vessel-switch', st.id); });
    },
    async flowStop() {
      const s = active(); const st = curStage(s);
      await mutate(s, () => { st.events.flowStopAt = now(); logEvent(s, 'flow-stop', st.id); });
      announce('Flow stopped. Weigh the fraction.');
    },
    async water(d, el) {
      const s = active(); const st = s.stages.find((x) => x.id === d.stage); const v = parseNum(el.value);
      if (v === null) { await mutate(s, () => { st.water = null; }); return; }
      if (!isNum(v) || v < 0) { toast('Water must be 0 g or more'); render(); return; }
      await mutate(s, () => { st.water = { valueGrams: v, provenance: PROV.OBSERVED_MANUAL, origin: 'manual', recordedAt: now(), sensorChannel: 'unknown', confirmationStatus: 'confirmed' }; });
    },
    async saveFraction(d) {
      const s = active() || byId(state.journalId);
      const input = document.getElementById('w-' + d.frac);
      const v = parseNum(input && input.value);
      if (!isNum(v) || v < 0) { toast('Enter the grams shown on the scale'); input && input.focus(); return; }
      const f = s.fractions.find((x) => x.id === d.frac);
      await mutate(s, () => {
        const cst = s.status === 'brewing' ? curStage(s) : null;
        const nextPhase = isShared(f) && cst && cst.fractionIds.includes(f.id) && !cst.vesselReading;
        const prev = f.collected && !nextPhase ? { valueGrams: f.collected.valueGrams, recordedAt: f.collected.recordedAt } : null;
        const c = scale.candidate;
        const ble = !!(c && c.target === 'w-' + d.frac && c.grams === v && now() - c.at < 120000);
        f.collected = ble ? { valueGrams: v, recordedAt: now(), origin: 'ble', provenance: PROV.OBSERVED_BLE, deviceIdentifier: c.device || null,
          sensorChannel: 'weight', streamSequence: null, stabilityQuality: 'steady 1 s window (provisional)', confirmationStatus: 'confirmed', correctedFrom: prev }
          : { valueGrams: v, recordedAt: now(), origin: 'manual', provenance: PROV.OBSERVED_MANUAL, deviceIdentifier: null,
            sensorChannel: 'unknown', streamSequence: null, stabilityQuality: 'user-read', confirmationStatus: 'confirmed', correctedFrom: prev };
        logEvent(s, prev ? 'fraction-corrected' : nextPhase && f.collected ? 'server-reading' : 'fraction-saved', { id: f.id, grams: v, from: prev && prev.valueGrams });
        if (isShared(f)) {
          // the server sits on the scale: each phase's reading is cumulative; the phase's own yield is the difference
          const st = s.status === 'brewing' && curStage(s) && curStage(s).fractionIds.includes(f.id) ? curStage(s) : s.stages.filter((x) => x.fractionIds.includes(f.id) && isNum(x.events.flowStopAt)).slice(-1)[0];
          if (st) {
            const before = s.stages.slice(0, s.stages.indexOf(st)).filter((x) => x.fractionIds.includes(f.id) && x.vesselReading).slice(-1)[0];
            st.vesselReading = { grams: v, at: now(), fractionId: f.id, phaseGrams: v - (before ? before.vesselReading.grams : 0), provenance: f.collected.provenance };
          }
        }
        syncDirect(s, f);
        if (s.status === 'brewing') advanceIfComplete(s);
      });
      announce(`${f.label} saved: ${v.toFixed(1)} grams.`);
      if (s.status === 'mixing' && state.tab === 'brew') { state.tab = 'mix'; render(); }
    },
    async undo() {
      const s = active(); if (!s) return;
      const i = undoStack.map((u) => u.id).lastIndexOf(s.id);
      if (i < 0) { toast('Nothing to undo'); return; }
      const snap = undoStack.splice(i, 1)[0];
      const idx = state.sessions.findIndex((x) => x.id === s.id);
      redoStack.push({ id: s.id, data: clone(s) });
      state.sessions[idx] = snap.data; snap.data.log.push({ at: now(), type: 'undo' });
      await save(snap.data); render(); toast('Undone');
    },
    async redo() {
      const s = active(); if (!s) return;
      const i = redoStack.map((u) => u.id).lastIndexOf(s.id);
      if (i < 0) { toast('Nothing to redo'); return; }
      const snap = redoStack.splice(i, 1)[0];
      const idx = state.sessions.findIndex((x) => x.id === s.id);
      undoStack.push({ id: s.id, data: clone(s) });
      state.sessions[idx] = snap.data; snap.data.log.push({ at: now(), type: 'redo' });
      await save(snap.data); render(); toast('Redone');
    },
    async stagePour(d) {
      const s = active(); const g = parseNum((document.getElementById('xp-g') || {}).value);
      if (!isNum(g) || g <= 0) { toast('Enter the grams poured'); return; }
      await mutate(s, () => { LB.addPour(s, d.stage, g, { at: now(), note: 'during the brew' }); logEvent(s, 'extra-pour', { stage: d.stage, grams: g }); });
      toast(`Extra ${g1(g)} g recorded`);
    },
    async stageFrac(d) {
      const s = active(); const label = ((document.getElementById('xf-label') || {}).value || '').trim(); const g = parseNum((document.getElementById('xf-g') || {}).value);
      if (g !== null && (!isNum(g) || g < 0)) { toast('Grams must be a number'); return; }
      let id; await mutate(s, () => { id = LB.addFraction(s, { label, stageId: d.stage, collectedGrams: isNum(g) ? g : null, at: now() }); logEvent(s, 'extra-fraction', { id, grams: g }); });
      toast(`Fraction ${id} added`);
    },
    async stageSkip(d) {
      const s = active(); const st = s.stages.find((x) => x.id === d.stage);
      await mutate(s, () => { LB.applyEdit(s, ['stages', { id: st.id }, 'skipped'], true, { at: now(), label: `${st.label} skipped` }); logEvent(s, 'stage-skipped', st.id); advanceIfComplete(s); });
      toast(`${st.label} skipped`);
    },
    async discard() {
      const s = active(); if (!s) return;
      if (!confirm('Discard this brew? It will be removed from the journal.')) return;
      await store.del('sessions', s.id); state.sessions = state.sessions.filter((x) => x.id !== s.id); state.activeId = null; keepAwake(false); render();
    },
    async pause() { state.activeId = null; keepAwake(false); render(); toast('Saved as a draft — resume from Journal'); }
  };

  // ================================================================= mix
  function cupOf(s) { return s.cups.find((c) => c.id === state.cupId) || s.cups[0]; }
  function availableForCup(s, cup, fractionId) {
    const inv = C.inventory(s)[fractionId];
    if (!inv || inv.availableAfterLosses === null) return null;
    const mine = cup.allocations.filter((a) => a.fractionId === fractionId).reduce((a, b) => a + b.grams, 0);
    return Math.max(0, inv.availableAfterLosses - (inv.allocated - mine));
  }
  function mixSteps(s, cup) {
    const steps = [];
    for (const id of cup.order) {
      const f = s.fractions.find((x) => x.id === id);
      if (!f || !cup.plan[id]) continue;
      const avail = availableForCup(s, cup, id);
      let target = null;
      if (cup.fixedTargets && isNum(cup.fixedTargets[id])) target = Math.min(cup.fixedTargets[id], avail ?? 0);
      else if (avail !== null) target = C.resolveSelection(cup.plan[id], avail).grams;
      steps.push({ kind: 'fraction', ref: id, label: f.label, target, available: avail, spec: cup.plan[id] });
    }
    let bp = cup.bypassPlan;
    if (cup.output && cup.output.mode === 'output') {
      const srv = sum(cup.allocations.filter((a) => a.direct).map((a) => a.grams));
      bp = LB.initialBypassSuggestion({ plan: cup.bypassPlan, serverGrams: srv, targetGrams: cup.output.targetGrams, bloomRoomGrams: cup.output.bloomRoomGrams ?? 15 }).rows;
    }
    for (const b of bp) steps.push({ kind: 'bypass', ref: b.id, label: b.label, target: b.grams, nominalTempC: b.nominalTempC ?? null });
    let cum = 0;
    steps.forEach((st, i) => {
      const logged = cup.steps[i];
      st.done = !!logged; st.logged = logged || null;
      cum += logged ? logged.actualGrams : (st.target || 0);
      st.cumulative = cum;
    });
    return steps;
  }
  const mixActions = {
    async cup(d) { state.cupId = d.cup; state.overpour = null; render(); },
    async plan(d, el) {
      const s = active() || byId(state.journalId); const cup = cupOf(s);
      if (mixStarted(cup)) { toast('Restart the mix to change the plan'); render(); return; }
      const v = parseNum(el.value);
      await mutate(s, () => {
        if (d.kind === 'fraction') {
          if (!isNum(v)) return;
          cup.plan[d.ref] = d.mode === 'grams' ? { mode: 'grams', value: Math.max(0, v) } : { mode: 'percent', value: Math.min(100, Math.max(0, v)) };
        } else {
          const b = cup.bypassPlan.find((x) => x.id === d.ref); if (b && isNum(v) && v >= 0) b.grams = v;
        }
      });
    },
    async planMode(d) {
      const s = active() || byId(state.journalId); const cup = cupOf(s);
      if (mixStarted(cup)) return;
      await mutate(s, () => {
        const avail = availableForCup(s, cup, d.ref) || 0; const cur = cup.plan[d.ref];
        const g = C.resolveSelection(cur, avail).grams || 0;
        cup.plan[d.ref] = cur.mode === 'percent' ? { mode: 'grams', value: Math.round(g * 10) / 10 } : { mode: 'percent', value: avail > 0 ? Math.min(100, Math.round(100 * cur.value / avail)) : 100 };
      });
    },
    async record(d) {
      const s = active() || byId(state.journalId); const cup = cupOf(s);
      const steps = mixSteps(s, cup); const i = Number(d.i); const st = steps[i];
      const input = document.getElementById('mix-reading');
      const reading = parseNum(input && input.value);
      if (!isNum(reading) || reading < 0) { toast('Enter the scale reading in grams'); return; }
      const prev = i > 0 ? cup.steps[i - 1].reading : 0;
      const actual = reading - prev;
      if (actual < -1e-9) { toast(`Reading is below the previous ${g1(prev)} g — check the scale`); return; }
      if (st.kind === 'fraction' && st.available !== null && actual > st.available + 1e-9) {
        state.overpour = { i, available: st.available, reading, prev };
        render(); return;
      }
      const c = scale.candidate;
      await logMixStep(s, cup, st, i, reading, actual, c && c.target === 'mix-reading' && c.grams === reading && now() - c.at < 120000 ? { provenance: PROV.OBSERVED_BLE } : {});
    },
    async allOf(d) {
      const s = active() || byId(state.journalId); const cup = cupOf(s);
      const steps = mixSteps(s, cup); const o = state.overpour; const st = steps[o.i];
      state.overpour = null;
      await logMixStep(s, cup, st, o.i, o.prev + o.available, o.available, { readingDiscrepancyGrams: o.reading - (o.prev + o.available) });
    },
    async dismissOver() { state.overpour = null; render(); },
    async bypassTemp(d, el) {
      const s = active() || byId(state.journalId); const cup = cupOf(s); const v = parseNum(el.value);
      const b = cup.bypass.find((x) => x.id === d.id); if (!b) return;
      await mutate(s, () => { b.tempC = isNum(v) ? v : null; b.tempProvenance = isNum(v) ? PROV.OBSERVED_MANUAL : PROV.MISSING; });
    },
    async restart() {
      const s = active() || byId(state.journalId); const cup = cupOf(s);
      if (!confirm('Restart this cup\'s mix? Logged pours for this cup are cleared (fractions return to inventory).')) return;
      await mutate(s, () => { cup.steps = []; cup.allocations = []; cup.bypass = []; cup.blendedAt = null; cup.measuredFinalMass = null; cup.reconciliation = null; for (const f of s.fractions) if (f.directToCup === cup.id) syncDirect(s, f); logEvent(s, 'mix-restart', cup.id); });
    },
    async finalMass(d, el) {
      const s = active() || byId(state.journalId); const cup = cupOf(s); const v = parseNum(el.value);
      await mutate(s, () => {
        cup.measuredFinalMass = isNum(v) && v >= 0 ? { valueGrams: v, provenance: PROV.OBSERVED_MANUAL, recordedAt: now(), origin: 'manual' } : null;
        cup.reconciliation = null;
      });
    },
    async reconcile(d) {
      const s = active() || byId(state.journalId); const cup = cupOf(s);
      await mutate(s, () => { cup.reconciliation = d.type ? { type: d.type, at: now() } : null; logEvent(s, 'reconcile', { cup: cup.id, type: d.type }); });
    },
    async txn(d) {
      const s = active() || byId(state.journalId);
      const g = parseNum(document.getElementById('tx-g-' + d.frac).value);
      if (!isNum(g) || g <= 0) { toast('Enter grams removed'); return; }
      const f = s.fractions.find((x) => x.id === d.frac);
      const inv = C.inventory(s)[f.id];
      if (inv.remaining !== null && g > inv.remaining + 1e-9) { toast(`Only ${g1(inv.remaining)} g of ${f.id} is unallocated`); return; }
      const reason = d.type === 'sample' ? 'tasting' : (d.reason || 'spill');
      await mutate(s, () => { f.transactions.push({ id: uid(), type: d.type, reason, grams: g, at: now(), note: LB.LOSS_REASONS[reason] }); logEvent(s, d.type, { id: f.id, grams: g, reason }); });
      toast(`${d.type === 'sample' ? 'Sample' : 'Loss'} logged: ${g1(g)} g of ${f.id}`);
    },
    async toTaste() { state.tab = 'taste'; render(); }
  };
  async function logMixStep(s, cup, st, i, reading, actual, extra = {}) {
    await mutate(s, () => {
      const at = now();
      cup.steps[i] = { kind: st.kind, ref: st.ref, targetGrams: st.target, reading, actualGrams: actual, at, provenance: PROV.OBSERVED_MANUAL, ...extra };
      if (st.kind === 'fraction') {
        cup.allocations = cup.allocations.filter((a) => a.fractionId !== st.ref);
        cup.allocations.push({ fractionId: st.ref, grams: actual, spec: st.spec, at });
      } else {
        cup.bypass = cup.bypass.filter((b) => b.id !== st.ref);
        const plan = cup.bypassPlan.find((b) => b.id === st.ref) || {};
        cup.bypass.push({ id: st.ref, label: st.label, grams: actual, tempC: null, nominalTempC: plan.nominalTempC ?? null, tempProvenance: PROV.MISSING, at });
      }
      const all = mixSteps(s, cup);
      if (all.every((x) => x.done)) {
        cup.blendedAt = at; logEvent(s, 'blended', cup.id);
        if (s.cups.every((c) => c.blendedAt) && s.status === 'mixing') s.status = 'tasting';
      }
    });
    announce(`${st.label}: ${actual.toFixed(1)} grams recorded.`);
  }

  // =============================================================== taste
  // intensity (how much), quality (how pleasant) and liking (how much you like the cup) are kept apart:
  // a higher intensity is never read as better
  const ATTRS = [
    ['fruit', 'Fruit'], ['sweetness', 'Sweetness'], ['juiciness', 'Juiciness'], ['clarity', 'Clarity'],
    ['body', 'Body'], ['finish', 'Clean finish']
  ];
  const ATTRS_ADV = [['intensity', 'Overall intensity'], ['aroma', 'Aroma'], ['floral', 'Floral aroma'], ['fruitySweetness', 'Fruity sweetness'], ['acidity', 'Acidity'],
    ['bitterness', 'Bitterness'], ['separation', 'Flavour separation'], ['astringency', 'Astringency'], ['aftertaste', 'Aftertaste intensity'], ['aftertasteLength', 'Aftertaste length']];
  const QUALITY = [['sweetness', 'Sweetness quality'], ['acidity', 'Acidity quality'], ['bitterness', 'Bitterness quality'], ['mouthfeel', 'Mouthfeel'], ['finish', 'Finish'], ['balance', 'Overall balance']];
  const DESC_GROUPS = [
    ['Fruit', ['red apple', 'plum', 'citrus', 'berry', 'stone fruit', 'tropical', 'grape']],
    ['Orange', ['sweet orange', 'orange juice', 'orange marmalade', 'orange zest', 'orange pith', 'bitter orange']],
    ['Sweet and aromatic', ['floral', 'tea-like', 'honey', 'brown sugar', 'caramel', 'cocoa', 'nutty', 'spice', 'winey']],
    ['Structure', ['juicy', 'syrupy', 'thin', 'intense', 'drying']],
    ['Off-notes', ['sour', 'bitter', 'astringent', 'papery', 'flat', 'watery']]];
  const DESCRIPTORS = DESC_GROUPS.flatMap(([, d]) => d);
  const LIKING = ['dislike extremely', 'dislike very much', 'dislike moderately', 'dislike slightly', 'neither', 'like slightly', 'like moderately', 'like very much', 'like extremely'];
  function tasteDraft(key) { if (!state.taste[key]) state.taste[key] = { intensity: {}, quality: {}, liking: null, descriptors: [], note: '', measuredTempC: '' }; if (!state.taste[key].quality) state.taste[key].quality = {}; return state.taste[key]; }
  const tasteActions = {
    async int(d) { const t = tasteDraft(d.key); t.intensity[d.attr] = t.intensity[d.attr] === Number(d.v) ? null : Number(d.v); render(); },
    async qual(d) { const t = tasteDraft(d.key); t.quality[d.attr] = t.quality[d.attr] === Number(d.v) ? null : Number(d.v); render(); },
    async smode() { state.settings.sensory = state.settings.sensory === 'advanced' ? 'quick' : 'advanced'; await saveSettings(); render(); },
    async addRound(d) {
      const s = active() || byId(state.journalId); if (!s) return;
      let r = d.v; if (r === 'custom') { const v = parseNum((document.getElementById('round-c') || {}).value); if (!isNum(v) || v < 5 || v > 95) { toast('Enter a temperature between 5 and 95 °C'); return; } r = v; }
      else if (r !== 'room') r = Number(r);
      state.extraRounds = state.extraRounds || {}; state.extraRounds[s.id] = [...new Set([...(state.extraRounds[s.id] || []), r])]; render();
    },
    async like(d) { const t = tasteDraft(d.key); t.liking = Number(d.v); render(); },
    async desc(d) { const t = tasteDraft(d.key); const i = t.descriptors.indexOf(d.v); if (i >= 0) t.descriptors.splice(i, 1); else t.descriptors.push(d.v); render(); },
    async field(d, el) { const t = tasteDraft(d.key); t[d.f] = el.value; },
    async save(d) {
      const s = (d.sid && byId(d.sid)) || active() || byId(state.journalId); const t = tasteDraft(d.key);
      const extra = (document.getElementById('desc-' + d.key) || {}).value || '';
      const custom = extra.split(',').map((x) => x.trim()).filter(Boolean).slice(0, 4);
      const temp = parseNum(t.measuredTempC);
      if (temp !== null && !isNum(temp)) { toast('Temperature must be a number'); return; }
      const clean = (o) => Object.fromEntries(Object.entries(o || {}).filter(([, v]) => isNum(v)));
      if (d.edit) {
        const old = s.tastings.find((x) => x.id === d.edit); if (!old) return;
        const upd = { ...old, intensity: clean(t.intensity), quality: clean(t.quality), liking: t.liking, descriptors: [...new Set([...t.descriptors, ...custom])], note: t.note || '', measuredTempC: isNum(temp) ? temp : null };
        await editS(s, ['tastings', { id: old.id }], upd, 'Tasting');
        delete state.taste[d.key]; state.tasteEdit = null; toast('Tasting updated'); render(); return;
      }
      const cup = s.cups.find((c) => c.id === d.cup);
      let stateId = null;
      if (cup) { try { stateId = LB.cupStates(s, cup.id, { model: false }).current.id; } catch (e) { stateId = null; } }
      const room = d.round === 'room';
      await mutate(s, () => {
        s.tastings.push({ id: uid(), cupId: d.cup || null, fractionId: d.frac || null, at: now(), round: d.round && !room ? Number(d.round) : null,
          nominalTempC: d.round && !room ? Number(d.round) : null, measuredTempC: isNum(temp) ? temp : null, ...(room ? { roundLabel: 'room' } : {}),
          minutesSinceBlend: cup && cup.blendedAt ? (now() - cup.blendedAt) / 60000 : null, ...(stateId ? { stateId } : {}),
          blindCode: cup ? cup.code : null, intensity: clean(t.intensity), ...(Object.keys(clean(t.quality)).length ? { quality: clean(t.quality) } : {}),
          mode: state.settings.sensory === 'advanced' ? 'advanced' : 'quick', liking: t.liking, descriptors: [...new Set([...t.descriptors, ...custom])], note: t.note || '' });
        logEvent(s, 'tasting', { cup: d.cup, round: d.round, frac: d.frac });
      });
      delete state.taste[d.key]; toast('Tasting saved'); render();
    },
    async prefer(d) {
      const s = active() || byId(state.journalId);
      await mutate(s, () => { s.preferences.push({ id: uid(), at: now(), round: d.round === 'room' ? null : Number(d.round), ...(d.round === 'room' ? { roundLabel: 'room' } : {}), preferredCupId: d.cup || null, codes: s.cups.filter((c) => c.code).map((c) => ({ cupId: c.id, code: c.code })) }); });
      toast(d.cup ? 'Preference saved' : 'No preference saved');
    },
    async sampleFrac(d) {
      const s = active() || byId(state.journalId);
      const g = parseNum(document.getElementById('fs-g-' + d.frac).value);
      const f = s.fractions.find((x) => x.id === d.frac); const inv = C.inventory(s)[f.id];
      if (!isNum(g) || g <= 0) { toast('Enter the grams you removed to taste'); return; }
      if (inv.remaining !== null && g > inv.remaining + 1e-9) { toast(`Only ${g1(inv.remaining)} g of ${f.id} is unallocated`); return; }
      await mutate(s, () => { f.transactions.push({ id: uid(), type: 'sample', reason: 'tasting', grams: g, at: now(), note: 'fraction tasting' }); });
      toast(`${g1(g)} g of ${f.id} logged as a sample`);
    },
    async finish() {
      const s = active() || byId(state.journalId);
      await mutate(s, () => { s.status = 'complete'; logEvent(s, 'complete'); });
      state.activeId = null; state.journalId = s.id; state.tab = 'journal'; render();
    }
  };

  // ============================================================= journal
  async function download(name, text, type) {
    const blob = new Blob([text], { type });
    const file = typeof File === 'function' ? new File([blob], name, { type }) : null;
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); return true; } catch (e) { if (e && e.name === 'AbortError') return false; }
    }
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500); return true;
  }
  const stamp = () => new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  const journalActions = {
    async open(d) { if (!state.journalId) state.journalScroll = state.tab === 'journal' ? window.scrollY : 0; state.tab = 'journal'; state.journalId = d.id; state.compare = false; render(); window.scrollTo(0, 0); },
    async back() { state.journalId = null; state.compare = false; render(); window.scrollTo(0, state.journalScroll || 0); },
    async compare() { state.compare = !state.compare; state.journalId = null; render(); },
    async resume(d) { const s = byId(d.id); state.activeId = s.id; state.cupId = s.cups[0].id; state.tab = s.status === 'brewing' ? 'brew' : s.status === 'mixing' ? 'mix' : 'taste'; if (s.status === 'brewing') keepAwake(true); render(); },
    async star(d) { const s = byId(d.id); await mutate(s, () => { s.starred = !s.starred; }, { undoable: false }); },
    async notes(d, el) { const s = byId(d.id); await mutate(s, () => { s.notes = el.value; }, { undoable: false }); },
    async del(d) {
      if (!confirm('Delete this brew permanently? Export a backup first if unsure.')) return;
      await store.del('sessions', d.id); state.sessions = state.sessions.filter((x) => x.id !== d.id);
      if (state.activeId === d.id) state.activeId = null; state.journalId = null; render();
    },
    async exportJSON() {
      const lab = { targets: state.settings.targets || null, presets: state.settings.presets || [], beans: state.settings.beans || [],
        competeRules: state.settings.competeRules || null, rehearsals: state.settings.rehearsals || [], triangles: state.settings.triangles || [] };
      const exp = await C.buildExport({ sessions: state.sessions.map(clone), legacy: state.legacy.map(clone), waters: clone(state.settings.waters), labSettings: clone(lab) }, 'web', APP_VERSION);
      const ok = await download(`aliquot-backup-${stamp()}.json`, JSON.stringify(exp, null, 2), 'application/json');
      if (ok) { state.settings.lastBackupAt = now(); await saveSettings(); toast('Backup exported'); }
    },
    async exportCSV() { await download(`aliquot-brews-${stamp()}.csv`, C.sessionsToCSV(state.sessions), 'text/csv'); },
    async exportDict() { await download('aliquot-csv-dictionary.csv', C.csvDictionary(), 'text/csv'); },
    async importPick() { document.getElementById('import-file').click(); },
    async importApply() {
      const p = state.importPreview; if (!p) return;
      for (const s of p.merge.add) { const m = C.migrateSession(s); state.sessions.push(m); await store.put('sessions', m); }
      for (const c of p.merge.conflicts) {
        const copy = C.migrateSession(c.incoming); copy.id = uid(); copy.notes = `[Imported conflict copy of ${c.id}] ` + (copy.notes || '');
        state.sessions.push(copy); await store.put('sessions', copy);
      }
      for (const l of p.legacy) { state.legacy.push(l); await store.put('legacy', l); }
      if (p.waters) { for (const w of p.waters) if (!state.settings.waters.some((x) => x.id === w.id)) state.settings.waters.push(w); await saveSettings(); }
      if (p.labSettings) {
        const ls = p.labSettings;
        if (ls.targets && !state.settings.targets) state.settings.targets = ls.targets;
        if (Array.isArray(ls.presets)) for (const x of ls.presets) if (!(state.settings.presets || []).some((y) => y.id === x.id)) state.settings.presets = [...(state.settings.presets || []), x];
        if (Array.isArray(ls.beans)) state.settings.beans = [...new Set([...(state.settings.beans || []), ...ls.beans])].slice(0, 24);
        for (const k of ['rehearsals', 'triangles']) if (Array.isArray(ls[k])) state.settings[k] = [...(state.settings[k] || []), ...ls[k].filter((x) => !(state.settings[k] || []).some((y) => y.id === x.id))].sort((a, b) => b.at - a.at);
        if (ls.competeRules && !state.settings.competeRules) state.settings.competeRules = ls.competeRules;
        await saveSettings();
      }
      toast(`Imported ${p.merge.add.length + p.merge.conflicts.length} brews${p.legacy.length ? `, archived ${p.legacy.length} legacy record(s)` : ''}`);
      state.importPreview = null; render();
    },
    async importCancel() { state.importPreview = null; render(); },
    async help() { state.walkthrough = true; render(); }
  };
  async function handleImportFile(file) {
    let text; try { text = await file.text(); } catch (e) { toast('Could not read the file'); return; }
    let obj; try { obj = JSON.parse(text); } catch (e) { toast('Not valid JSON'); return; }
    const v = await C.validateImport(obj);
    if (v.legacy) {
      state.importPreview = { ok: true, legacyOnly: true, problems: [], merge: { add: [], skip: [], conflicts: [] },
        legacy: [{ id: uid(), importedAt: now(), fileName: file.name, note: 'Archived verbatim; not converted. A field mapping can be added once the old format is known.', raw: obj }] };
    } else if (!v.ok) {
      state.importPreview = { ok: false, problems: v.problems, merge: { add: [], skip: [], conflicts: [] }, legacy: [] };
    } else {
      const merge = C.planMerge(state.sessions, obj.payload.sessions);
      const legacy = (obj.payload.legacy || []).filter((l) => !state.legacy.some((x) => x.id === l.id));
      state.importPreview = { ok: true, problems: [], merge, legacy, waters: obj.payload.waters || null, labSettings: obj.payload.labSettings || null, edition: obj.edition, exportedAt: obj.exportedAt };
    }
    render();
  }

  // ============================================================= explore
  const exploreSession = () => active() || byId(state.journalId) || [...state.sessions].sort((a, b) => b.createdAt - a.createdAt)[0] || null;
  const exploreActions = {
    async open() { state.sheet = 'explore'; render(); if (!state.bibliography) loadBibliography(); },
    async close() { state.sheet = null; render(); },
    async scale() { state.sheet = 'scale'; render(); btCheckAvailability(); },
    async tutorial() { state.tutorial = !state.tutorial; render(); },
    async scnToggle() {
      const s = exploreSession(); if (!s) return;
      await mutate(s, () => {
        s.scenario.enabled = !s.scenario.enabled;
        if (s.scenario.enabled && !isNum(s.scenario.yieldPercent)) { s.scenario.yieldPercent = null; }
      }, { undoable: false });
    },
    async scnField(d, el) {
      const s = exploreSession(); const v = parseNum(el.value);
      await mutate(s, () => {
        if (d.f === 'yield') s.scenario.yieldPercent = isNum(v) ? v : null;
        else s.scenario.weights[d.f] = isNum(v) ? v : null;
        s.scenario.label = 'custom';
      }, { undoable: false });
    },
    async scnPreset(d) {
      const s = exploreSession(); const p = C.TUTORIAL_PROFILES.find((x) => x.id === d.p);
      await mutate(s, () => {
        const ids = s.fractions.map((f) => f.id);
        s.scenario.weights = Object.fromEntries(ids.map((id) => [id, p.weights[id] ?? 1]));
        if (!isNum(s.scenario.yieldPercent)) s.scenario.yieldPercent = 15;
        s.scenario.label = p.label;
      }, { undoable: false });
    },
    async tds(d, el) {
      const s = exploreSession(); const v = parseNum(el.value);
      if (v !== null && (!isNum(v) || v < 0 || v > 30)) { toast('TDS must be a percentage between 0 and 30'); render(); return; }
      await mutate(s, () => {
        const instrument = (document.getElementById('tds-instrument') || {}).value || '';
        if (d.cup) {
          const cup = s.cups.find((c) => c.id === d.cup);
          cup.measuredCupTds = v === null ? null : { value: v / 100, provenance: PROV.MEASURED_TDS, instrument, recordedAt: now() };
        } else {
          const f = s.fractions.find((x) => x.id === d.frac);
          f.concentration = v === null ? { value: null, provenance: PROV.MISSING } : { value: v / 100, provenance: PROV.MEASURED_TDS, instrument, recordedAt: now() };
        }
      });
    },
    async temp(d, el) { const s = exploreSession(); const v = parseNum(el.value); await mutate(s, () => { s.temps[d.k] = isNum(v) ? v : null; }, { undoable: false }); },
    async planAB() {
      const s = exploreSession(); if (!s) return;
      if (s.cups.some((c) => c.steps.length)) { toast('A cup is already mixed — plan A/B before mixing'); return; }
      const ePct = parseNum(document.getElementById('ab-a').value); const ePctB = parseNum(document.getElementById('ab-b').value);
      const fid = document.getElementById('ab-frac').value;
      if (!isNum(ePct) || !isNum(ePctB)) { toast('Enter both return percentages'); return; }
      const inv = C.inventory(s);
      const available = Object.fromEntries(s.fractions.filter((f) => inv[f.id].availableAfterLosses !== null).map((f) => [f.id, inv[f.id].availableAfterLosses]));
      const r = recipeById(s.recipe.id) || ALL_RECIPES[0];
      const bypassTotal = r.bypass.reduce((a, b) => a + b.grams, 0);
      const plan = C.planEqualMassCups({ available, cups: [{ label: 'A', returnPercent: { [fid]: ePct } }, { label: 'B', returnPercent: { [fid]: ePctB } }], bypassTotal,
        bypassStreams: r.bypass.map((b) => ({ label: b.id, share: bypassTotal ? b.grams / bypassTotal : 0 })) });
      if (!plan.ok) { toast('Plan not feasible with this inventory'); return; }
      const rng = Math.random; const codes = C.blindCodes(2, rng); const order = C.shuffle([0, 1], rng);
      await mutate(s, () => {
        s.cups = plan.plan.map((p, i) => {
          const c = newCup(`cup${p.label}`, `Cup ${p.label}`, r, codes[i]);
          c.fixedTargets = { ...p.grams };
          c.plan = Object.fromEntries(Object.keys(p.grams).map((id) => [id, { mode: 'grams', value: p.grams[id] }]));
          c.order = r.blendOrder.filter((id) => id in p.grams);
          c.bypassPlan = r.bypass.map((b, k) => ({ ...b, grams: p.bypass[k] ? p.bypass[k].grams : 0 }));
          if (p.compensationWater > 1e-9) c.bypassPlan.push({ id: 'comp', label: 'Compensation water (replaces withheld fraction)', grams: p.compensationWater, nominalTempC: null });
          c.compensation = { grams: p.compensationWater, note: plan.note };
          c.condition = `${fid} ${i === 0 ? ePct : ePctB} %`;
          return c;
        });
        s.experiment = { type: 'paired-preference', variable: `${fid} return`, conditions: s.cups.map((c) => ({ cupId: c.id, code: c.code, condition: c.condition })),
          tastingOrder: order.map((k) => s.cups[k].id), primaryMetric: 'overall preference', createdAt: now() };
        logEvent(s, 'ab-planned', s.experiment);
      });
      state.cupId = s.cups[0].id; toast('A/B cups planned. Mix guides each cup; tasting is blind by code.');
    },
    async water(d) {
      const name = (document.getElementById('wp-name').value || '').trim(); if (!name) { toast('Name the water'); return; }
      const w = { id: uid(), name, conductivityPpm: parseNum(document.getElementById('wp-ppm').value), gh: (document.getElementById('wp-gh').value || '').trim(),
        kh: (document.getElementById('wp-kh').value || '').trim(), recipe: (document.getElementById('wp-recipe').value || '').trim(), createdAt: now() };
      if (w.conductivityPpm !== null && !isNum(w.conductivityPpm)) w.conductivityPpm = null;
      state.settings.waters.push(w); await saveSettings(); render();
    },
    async waterDel(d) { state.settings.waters = state.settings.waters.filter((w) => w.id !== d.id); await saveSettings(); render(); },
    async persist() { if (navigator.storage && navigator.storage.persist) { state.persisted = await navigator.storage.persist(); render(); } },
    async sound() { state.settings.sound = !state.settings.sound; await saveSettings(); render(); },
    async diag() {
      const t = diagnosticsText(); try { await navigator.clipboard.writeText(t); toast('Diagnostics copied'); } catch (e) { download('aliquot-diagnostics.txt', t, 'text/plain'); }
    }
  };
  async function loadBibliography() {
    try { const r = await fetch('bibliography.json', { cache: 'no-cache' }); state.bibliography = await r.json(); } catch (e) { state.bibliography = { error: true, sources: [] }; }
    render();
  }
  function diagnosticsText() {
    return [`ALIQUOT web ${APP_VERSION} · core ${C.CORE_VERSION} · schema ${C.SCHEMA_VERSION}`, `storage: ${storageMode}; persisted: ${state.persisted}`,
      `sessions: ${state.sessions.length}; legacy: ${state.legacy.length}`, `UA: ${navigator.userAgent}`, `standalone: ${matchMedia('(display-mode: standalone)').matches || navigator.standalone === true}`,
      `bluetooth: ${btAvailable() ? 'available' : 'not available (Safari has no Web Bluetooth; use Bluefy)'}`, `last backup: ${state.settings.lastBackupAt ? new Date(state.settings.lastBackupAt).toISOString() : 'never'}`,
      `save error: ${state.saveError || 'none'}`].join('\n');
  }

  // ========================================================== DiFluid R2
  /*
   * Web Bluetooth client for the R2's documented cleartext channel. Safari on iPhone has no Web
   * Bluetooth; it works in browsers that do (Bluefy on iPhone, Chrome on Android/desktop). Typed
   * readings work everywhere. Nothing here changes the R2's settings: it only asks for device
   * info, starts tests and listens.
   */
  const r2bt = { status: 'idle', device: null, ch: null, parser: null, session: null, info: {}, error: null, log: [], attempt: 0, suggestAll: false };
  const btAvailable = () => !!(navigator.bluetooth && navigator.bluetooth.requestDevice);

  // ------------------------------------------- Bluetooth, shared by the scale, the R2 and the trace recorder
  /*
   * Bluefy (like Chrome) shows its own device list on requestDevice. If that list closes without an answer, or a
   * connection hangs, the promise may never settle, and a screen that waits on it is stuck. So every attempt has a
   * number and a newer tap replaces it; Cancel and Try again stay on screen; each Bluetooth step has a time limit;
   * every step goes into a log that can be copied and sent.
   */
  const bt = { log: [], available: null, checkedAt: -1e9 };
  function btlog(line) { bt.log.push(`${new Date(now()).toISOString().slice(11, 19)} ${line}`); if (bt.log.length > 150) bt.log.shift(); }
  const BT_LIMIT = { connectMs: 20000, stepMs: 15000 };
  function timed(promise, ms, what) {
    let t;
    const limit = new Promise((resolve, reject) => { t = setTimeout(() => reject(Object.assign(new Error(`${what} took longer than ${Math.round(ms / 1000)} s`), { name: 'TimeoutError' })), ms); });
    return Promise.race([promise, limit]).finally(() => clearTimeout(t));
  }
  const uuid16 = (u) => { const m = /^0000([0-9a-f]{4})-/i.exec(String(u)); return m ? m[1] : String(u); };
  /** What went wrong, in plain words, with what to try. null when the list was simply closed. */
  function btProblem(e, who) {
    const name = (e && e.name) || ''; const msg = String((e && e.message) || e || '');
    const app = who === 'R2' ? 'DiFluid' : 'TIMEMORE';
    if (/cancel/i.test(msg)) return null;
    if (name === 'NotFoundError') return `Nothing was picked. If the ${who} wasn't in the list: wake it, keep it near the phone, and close the ${app} app — it can hold the ${who} while it runs.`;
    if (name === 'SecurityError' || name === 'NotAllowedError') return 'Bluefy isn’t allowed to use Bluetooth. On the iPhone: Settings › Bluefy › Bluetooth on, and Bluetooth on in Control Center.';
    if (name === 'TimeoutError') return `${msg}. The ${who} may be asleep or still connected to the ${app} app: close that app, wake the ${who} and try again.`;
    if (name === 'NetworkError' || /gatt|disconnect|connection/i.test(msg)) return `The ${who} dropped the connection (${msg}). Close the ${app} app, turn the ${who} off and on, and try again.`;
    return msg || 'Unknown Bluetooth error';
  }
  async function btCheckAvailability() {
    if (!btAvailable() || !navigator.bluetooth.getAvailability || now() - bt.checkedAt < 5000) return;
    bt.checkedAt = now();
    try {
      const a = await navigator.bluetooth.getAvailability();
      if (a !== bt.available) { bt.available = a; btlog(`Bluetooth: ${a ? 'available' : 'off, or not allowed for this browser'}`); render(); }
    } catch (e) { bt.available = null; }
  }
  // If the page's security policy ever blocks part of the browser's Bluetooth bridge, it shows up in the log.
  document.addEventListener('securitypolicyviolation', (e) => btlog(`page policy blocked ${e.violatedDirective}${e.blockedURI ? ` (${e.blockedURI})` : ''}`));
  /** Checklist, radio state and the copyable log, under every Connect button. */
  function btCheckCard(who) {
    const app = who === 'R2' ? 'DiFluid' : 'TIMEMORE';
    const radio = bt.available === false ? '<span class="tag warn">off or not allowed</span>' : bt.available ? '<span class="tag measured">on</span>' : '<span class="tag missing">not reported</span>';
    return `<details class="sec mini btcheck"${bt.available === false ? ' open' : ''}><summary>${bt.available === false ? 'Bluetooth is off or not allowed' : 'Bluetooth check'} <span class="small muted">${bt.available === false ? 'see below' : 'if it won’t connect'}</span></summary><div class="body">
      <p class="small">This browser: ${btAvailable() ? '<b>can use Bluetooth</b>' : '<b>has no Web Bluetooth</b> (Safari); open the app in Bluefy'}. Bluetooth: ${radio}</p>
      <ol class="small howto"><li>Close the ${app} app (swipe it away). The ${who} talks to one app at a time and may not be listed while that app holds it.</li>
        <li>Wake the ${who} and keep it close to the phone.</li>
        <li>iPhone Settings › Bluefy › Bluetooth: on.</li>
        <li>In the list, pick the ${who} by its name.${who === 'scale' ? ' If several devices have no name, turn the scale off and on and see which one comes back.' : ''}</li></ol>
      <pre class="btlog">${bt.log.length ? esc(bt.log.slice(-40).join('\n')) : 'Nothing logged yet.'}</pre>
      <button class="btn small ghost" data-act="btCopyLog">Copy the Bluetooth log</button></div></details>`;
  }
  const hexOf = (b) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(' ');
  function r2log(line) { r2bt.log.push(`${new Date().toISOString().slice(11, 19)} ${line}`); if (r2bt.log.length > 60) r2bt.log.shift(); btlog(`R2: ${line}`); }
  function r2Device() { return state.settings.refractometer && state.settings.refractometer.device; }
  async function r2Write(bytes) {
    if (!r2bt.ch) throw new Error('R2 not connected');
    r2log(`→ ${hexOf(bytes)}`);
    const v = new Uint8Array(bytes);
    if (r2bt.ch.properties && r2bt.ch.properties.write && r2bt.ch.writeValueWithResponse) await r2bt.ch.writeValueWithResponse(v);
    else if (r2bt.ch.writeValueWithoutResponse) await r2bt.ch.writeValueWithoutResponse(v);
    else await r2bt.ch.writeValue(v);
  }
  function r2Bytes(bytes) {
    r2log(`← ${hexOf(bytes)}`);
    for (const f of r2bt.parser.push(bytes)) {
      if (!f.ok) { r2log(`frame rejected: ${f.error}`); continue; }
      for (const e of r2bt.session.frame(f)) r2Event(e);
    }
  }
  function r2Event(e) {
    const d = state.r2;
    if (e.type === 'info') { r2bt.info[e.key] = e.value; render(); return; }
    if (e.type === 'error') { r2bt.error = e.message; if (d) d.busy = null; toast(e.message); render(); return; }
    if (e.type === 'started' && d) { d.busy = e.mode === 'calibration' ? 'Zeroing…' : 'Reading…'; render(); return; }
    if (e.type === 'progress' && d) { d.busy = `Reading ${e.count} of ${e.total}…`; render(); return; }
    if (e.type === 'calibrated') {
      if (e.ok) { state.settings.refractometer = { ...(state.settings.refractometer || {}), lastZeroAt: now() }; saveSettings(); toast('R2 zeroed with distilled water'); }
      else toast('Zeroing did not read 0.00 %. Clean the prism and use fresh distilled water.');
      if (d) d.busy = null; render(); return;
    }
    if (e.type === 'reading' && d) {
      d.values.push(Math.round(e.tdsPercent * 100) / 100);
      d.origin = 'bluetooth'; d.mode = e.mode;
      if (isNum(e.sampleTempC)) d.sampleTempC = Math.round(e.sampleTempC * 10) / 10;
      if (isNum(e.prismTempC)) d.prismTempC = Math.round(e.prismTempC * 10) / 10;
      if (e.refractiveIndex > 1 && e.refractiveIndex < 2) d.refractiveIndex = e.refractiveIndex;
      render(); return;
    }
    if (e.type === 'done' && d) { d.busy = null; render(); }
  }
  async function r2Connect(all) {
    // requestDevice must run first, inside the tap that asked for it.
    const token = ++r2bt.attempt;
    let req;
    try {
      req = navigator.bluetooth.requestDevice(all
        ? { acceptAllDevices: true, optionalServices: [C.R2.advertisedService, C.R2.cleartext, C.R2.encrypted] }
        : { filters: [{ services: [C.R2.advertisedService] }], optionalServices: [C.R2.cleartext, C.R2.encrypted] });
    } catch (e) { r2log(`the device list did not open (${e.name}: ${e.message})`); Object.assign(r2bt, { status: 'idle', error: btProblem(e, 'R2') }); render(); return; }
    r2log(all ? 'device list opened (every nearby device)' : 'device list opened (R2 service)');
    Object.assign(r2bt, { status: 'choosing', error: null, suggestAll: false }); render();
    let dev;
    try { dev = await req; } catch (e) {
      if (token !== r2bt.attempt) return;
      r2log(`no device (${e.name || 'Error'}: ${e.message})`);
      Object.assign(r2bt, { status: 'idle', error: btProblem(e, 'R2'), suggestAll: !all }); render(); return;
    }
    if (token !== r2bt.attempt) { r2log(`"${dev.name || 'unnamed'}" picked after Cancel; ignored`); return; }
    r2bt.device = dev; r2log(`picked ${dev.name || '(no name)'}`);
    r2bt.status = 'connecting'; render();
    if (!dev.__aliquotR2) {
      dev.__aliquotR2 = true;
      dev.addEventListener('gattserverdisconnected', () => { if (r2bt.device !== dev || r2bt.status !== 'connected') return; r2bt.status = 'disconnected'; r2bt.ch = null; r2log('disconnected'); render(); });
    }
    try {
      const server = await timed(dev.gatt.connect(), BT_LIMIT.connectMs, 'Connecting to the R2');
      if (token !== r2bt.attempt) { try { dev.gatt.disconnect(); } catch (e) { /* gone */ } return; }
      let ch = null;
      for (const svcId of [C.R2.advertisedService, C.R2.cleartext]) {
        let svc = null;
        try { svc = await timed(server.getPrimaryService(svcId), BT_LIMIT.stepMs, 'Finding the R2 service'); } catch (e) { r2log(`no service ${svcId.toString(16)}`); continue; }
        const chars = await timed(svc.getCharacteristics(), BT_LIMIT.stepMs, 'Reading the R2 channels');
        r2log(`service ${svc.uuid}: ${chars.map((c) => c.uuid.slice(4, 8)).join(', ')}`);
        ch = chars.find((c) => c.uuid.startsWith('0000aa01')) || (svcId === C.R2.cleartext ? chars.find((c) => c.properties.notify) : null)
          || (chars.length >= 2 ? chars[1] : null);   // DiFluid's demo uses the second characteristic for cleartext
        if (ch) break;
      }
      if (!ch) {
        const k = C.classifyBleDevice(dev.name);
        throw Object.assign(new Error(k.kind === 'timemore' || k.kind === 'scale'
          ? `“${dev.name}” is your scale, not the R2. Connect the scale from the scale button at the top of the screen, and pick the R2 here`
          : `“${dev.name || 'That device'}” doesn't offer the R2's reading channel, so it isn't the R2. Try again and pick the R2 by its name`), { name: 'WrongDevice' });
      }
      r2bt.parser = C.r2Parser(); r2bt.session = C.r2Session(); r2bt.info = {};
      if (!ch.__aliquot) { ch.__aliquot = true; ch.addEventListener('characteristicvaluechanged', (ev) => r2Bytes(new Uint8Array(ev.target.value.buffer.slice(ev.target.value.byteOffset, ev.target.value.byteOffset + ev.target.value.byteLength)))); }
      await timed(ch.startNotifications(), BT_LIMIT.stepMs, 'Starting the R2 channel');
      if (token !== r2bt.attempt) { try { dev.gatt.disconnect(); } catch (e) { /* gone */ } return; }
      r2bt.ch = ch; r2bt.status = 'connected'; r2log(`listening on ${ch.uuid}`);
      render();
      for (const cmd of [C.R2_COMMANDS.serial(), C.R2_COMMANDS.model(), C.R2_COMMANDS.firmware()]) { await r2Write(cmd); await new Promise((r) => setTimeout(r, 150)); }
    } catch (e) {
      if (token !== r2bt.attempt) return;
      r2log(`error: ${e.name || 'Error'}: ${e.message}`);
      Object.assign(r2bt, { status: 'idle', ch: null, error: e.name === 'WrongDevice' ? `${e.message}.` : btProblem(e, 'R2') });
      try { dev.gatt.disconnect(); } catch (x) { /* gone */ }
      render();
    }
  }

  /*
   * Scale trace recorder (Web Bluetooth browsers such as Bluefy). Read-only: it subscribes to every
   * notifying characteristic it is allowed to see and records the raw bytes with your weight marks,
   * so the Black Mirror 2's format can be decoded. It never writes to the scale.
   */
  const SCALE_SERVICES = [0xfff0, 0xffe0, 0xffb0, 0xff00, 0xfee7, 0x181d, 0x181b, 0x180a, 0x180f, '49535343-fe7d-4ae5-8fa9-9fafd205e455'];
  const trace = { status: 'idle', device: null, chars: [], frames: [], marks: [], info: {}, tm: null, tmFrames: 0, lastRaw: null, error: null, startedAt: null, attempt: 0 };
  async function traceConnect() {
    const token = ++trace.attempt;
    let req;
    try { req = navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: SCALE_SERVICES }); }
    catch (e) { btlog(`trace: the device list did not open (${e.name}: ${e.message})`); Object.assign(trace, { status: 'idle', error: btProblem(e, 'scale') }); render(); return; }
    btlog('trace: device list opened');
    Object.assign(trace, { status: 'choosing', error: null }); render();
    let dev;
    try { dev = await req; } catch (e) {
      if (token !== trace.attempt) return;
      btlog(`trace: no device (${e.name || 'Error'}: ${e.message})`);
      Object.assign(trace, { status: 'idle', error: btProblem(e, 'scale') }); render(); return;
    }
    if (token !== trace.attempt) return;
    await traceAttach(dev, token);
  }
  /** Record from a device already picked: from the list, or the scale that didn't speak the published format. */
  async function traceAttach(dev, token) {
    Object.assign(trace, { status: 'connecting', error: null, device: dev, chars: [], frames: [], marks: [], info: { name: dev.name || '' }, tm: C.timemoreParser(), tmFrames: 0, lastRaw: null, startedAt: now() });
    btlog(`trace: connecting to "${dev.name || '(no name)'}"`); render();
    if (!dev.__aliquotTrace) {
      dev.__aliquotTrace = true;
      dev.addEventListener('gattserverdisconnected', () => { if (trace.device !== dev || trace.status !== 'recording') return; trace.status = 'disconnected'; btlog('trace: disconnected'); render(); });
    }
    try {
      const server = await timed(dev.gatt.connect(), BT_LIMIT.connectMs, 'Connecting to the scale');
      if (token !== trace.attempt) { try { dev.gatt.disconnect(); } catch (e) { /* gone */ } return; }
      const services = await timed(server.getPrimaryServices(), BT_LIMIT.stepMs, 'Listing the scale’s services');
      btlog(`trace: services ${services.map((x) => uuid16(x.uuid)).join(', ') || 'none'}`);
      for (const svc of services) {
        let chars = [];
        try { chars = await timed(svc.getCharacteristics(), BT_LIMIT.stepMs, 'Reading the scale’s channels'); } catch (e) { continue; }
        for (const ch of chars) {
          const pr = ch.properties;
          trace.chars.push({ service: svc.uuid, uuid: ch.uuid, props: ['read', 'write', 'writeWithoutResponse', 'notify', 'indicate'].filter((k) => pr[k]) });
          if (svc.uuid.startsWith('0000180a') && pr.read) {
            try { const v = await timed(ch.readValue(), BT_LIMIT.stepMs, 'Reading the device name'); trace.info[ch.uuid.slice(4, 8)] = new TextDecoder().decode(v); } catch (e) { /* not readable */ }
          }
          if (pr.notify || pr.indicate) {
            if (!ch.__aliquotTrace) {
              ch.__aliquotTrace = true;
              ch.addEventListener('characteristicvaluechanged', (ev) => {
                if (trace.device !== dev) return;
                const v = ev.target.value; const bytes = new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
                if (trace.frames.length < 5000) trace.frames.push({ at: now(), char: ch.uuid, hex: hexOf(bytes) });
                for (const f of trace.tm.push(bytes)) { trace.tmFrames++; const w = C.timemoreWeight(f); if (w) trace.lastRaw = w.weightRaw; }
                if (trace.frames.length % 10 === 1 && state.sheet === 'scale') render();
              });
            }
            try { await timed(ch.startNotifications(), BT_LIMIT.stepMs, 'Starting a channel'); } catch (e) { trace.chars[trace.chars.length - 1].error = e.message; }
          }
        }
      }
      if (token !== trace.attempt) { try { dev.gatt.disconnect(); } catch (e) { /* gone */ } return; }
      trace.status = 'recording';
      btlog(`trace: recording, ${trace.chars.filter((c) => c.props.includes('notify') || c.props.includes('indicate')).length} channels sending`); render();
    } catch (e) {
      if (token !== trace.attempt) return;
      btlog(`trace: ${e.name || 'Error'}: ${e.message}`);
      try { dev.gatt.disconnect(); } catch (x) { /* gone */ }
      Object.assign(trace, { status: 'idle', error: btProblem(e, 'scale') }); render();
    }
  }

  /*
   * Live TIMEMORE scale (Web Bluetooth browsers such as Bluefy). Reads TIMEMORE's published open
   * protocol (service FFF0, notify FFF1) and never writes to the scale. Raw counts become grams only
   * after you check them against the scale's own display; two checks at least 10 g apart verify it.
   * While a brew runs every reading is kept with the brew (scaleTrace), so pours can be detected,
   * drawn and used by the percolation model. A dropped connection is retried three times.
   */
  const scale = { status: 'idle', device: null, key: null, name: '', parser: null, frames: 0, lastRaw: null, lastAt: null, overload: false,
    error: null, services: [], recent: [], rec: null, lastFlush: 0, an: null, anLen: -1, anAt: 0, uiAt: 0, armed: null, candidate: null,
    attempt: 0, retries: 0, kind: null, packets: 0, noFrameLogged: false };
  const scaleCal = () => (scale.key && (state.settings.scaleCal || {})[scale.key]) || null;
  const scaleDivisor = () => { const c = scaleCal(); return c ? c.divisor : null; };
  const scaleVerified = () => { const c = scaleCal(); return !!(c && c.confirmations.length >= 2 && Math.max(...c.confirmations) - Math.min(...c.confirmations) >= 10); };
  const scaleLive = () => scale.status === 'connected' && isNum(scaleDivisor());
  const scaleAuto = () => state.settings.scaleAuto !== false;
  // your own target: set here, else the middle of your starting range (never a fixed 1.25 %)
  const targetTds = () => { if (isNum(state.settings.targetTds)) return state.settings.targetTds; const t = state.settings.targets && state.settings.targets.tdsPercent; const r = Array.isArray(t) ? t : [1.30, 1.45]; return Math.round((r[0] + r[1]) * 10) / 20; };
  const scaleGrams = () => (scaleLive() && isNum(scale.lastRaw) ? scale.lastRaw / scaleDivisor() : null);
  const scaleStable = () => C.stableReading(scale.recent, now());
  const scaleBusy = () => ['choosing', 'connecting', 'reconnecting'].includes(scale.status);
  async function scaleConnect() {
    // requestDevice must run first, inside the tap that asked for it.
    const token = ++scale.attempt;
    let req;
    try { req = navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: SCALE_SERVICES }); }
    catch (e) { btlog(`scale: the device list did not open (${e.name}: ${e.message})`); Object.assign(scale, { status: 'idle', error: btProblem(e, 'scale') }); render(); return; }
    btlog('scale: device list opened');
    Object.assign(scale, { status: 'choosing', error: null }); render();
    let dev;
    try { dev = await req; } catch (e) {
      if (token !== scale.attempt) return;
      btlog(`scale: no device (${e.name || 'Error'}: ${e.message})`);
      Object.assign(scale, { status: 'idle', error: btProblem(e, 'scale') }); render(); return;
    }
    if (token !== scale.attempt) { btlog(`scale: "${dev.name || 'unnamed'}" picked after Cancel; ignored`); return; }
    btlog(`scale: picked "${dev.name || '(no name)'}"`);
    await scaleAttach(dev, token);
  }
  /** Connect to a picked or remembered device and listen to its weight. True when listening. */
  async function scaleAttach(dev, token, reconnecting = false) {
    const fresh = scale.device !== dev || !reconnecting;
    Object.assign(scale, { status: reconnecting ? 'reconnecting' : 'connecting', device: dev, key: dev.id || dev.name || 'scale', name: dev.name || 'Scale', error: null });
    if (fresh) Object.assign(scale, { parser: C.timemoreParser(), frames: 0, packets: 0, noFrameLogged: false, lastRaw: null, lastAt: null, recent: [], services: [], kind: C.classifyBleDevice(dev.name) });
    if (!dev.__aliquotScale) { dev.__aliquotScale = true; dev.addEventListener('gattserverdisconnected', () => onScaleDropped(dev)); }
    render();
    try {
      const server = await timed(dev.gatt.connect(), BT_LIMIT.connectMs, 'Connecting to the scale');
      if (token !== scale.attempt) { btlog('scale: connected after Cancel; letting go'); try { dev.gatt.disconnect(); } catch (e) { /* gone */ } return false; }
      btlog('scale: connected');
      const services = await timed(server.getPrimaryServices(), BT_LIMIT.stepMs, 'Listing the scale’s services');
      scale.services = services.map((x) => x.uuid);
      scale.kind = C.classifyBleDevice(dev.name, scale.services);
      btlog(`scale: services ${scale.services.map(uuid16).join(', ') || 'none'}: ${scale.kind.label}${scale.kind.protocol === 'timemore-open' ? ', published TIMEMORE format' : ''}`);
      if (scale.kind.kind === 'r2') { scale.status = 'wrong-device'; try { dev.gatt.disconnect(); } catch (e) { /* gone */ } render(); return false; }
      const svc = services.find((x) => /^0000fff0/i.test(x.uuid));
      const chars = svc ? await timed(svc.getCharacteristics(), BT_LIMIT.stepMs, 'Reading the scale’s channels') : [];
      const ch = chars.find((c) => /^0000fff1/i.test(c.uuid) && (c.properties.notify || c.properties.indicate));
      if (!ch) { btlog('scale: no FFF1 weight channel'); scale.status = 'no-protocol'; try { dev.gatt.disconnect(); } catch (e) { /* gone */ } render(); return false; }
      if (!ch.__aliquotScale) { ch.__aliquotScale = true; ch.addEventListener('characteristicvaluechanged', onScalePacket); }
      await timed(ch.startNotifications(), BT_LIMIT.stepMs, 'Starting the weight stream');
      if (token !== scale.attempt) { try { dev.gatt.disconnect(); } catch (e) { /* gone */ } return false; }
      scale.status = 'connected'; scale.retries = 0;
      state.settings.lastScale = { name: scale.name, at: now() }; saveSettings();
      btlog('scale: listening for weight (FFF1)'); render();
      return true;
    } catch (e) {
      if (token !== scale.attempt) return false;
      btlog(`scale: ${e.name || 'Error'}: ${e.message}`);
      try { dev.gatt.disconnect(); } catch (x) { /* gone */ }
      if (!reconnecting) Object.assign(scale, { status: 'idle', error: btProblem(e, 'scale') });
      render();
      return false;
    }
  }
  /** A drop while listening (the scale slept, or walked out of range): try three times, then offer Reconnect. */
  function onScaleDropped(dev) {
    if (scale.device !== dev) return;
    flushTrace(true);
    if (scale.status !== 'connected') return;
    btlog('scale: connection lost');
    scale.retries = 0;
    reconnectScale(dev, ++scale.attempt);
  }
  async function reconnectScale(dev, token) {
    for (const wait of [800, 3000, 8000]) {
      scale.status = 'reconnecting'; scale.retries += 1; render();
      await new Promise((r) => setTimeout(r, wait));
      if (token !== scale.attempt) return;
      btlog(`scale: reconnecting (try ${scale.retries} of 3)`);
      if (await scaleAttach(dev, token, true)) { toast('Scale reconnected'); return; }
      if (token !== scale.attempt) return;
    }
    Object.assign(scale, { status: 'disconnected', error: 'The scale stopped answering; it may have gone to sleep. Wake it and tap Reconnect.' });
    btlog('scale: gave up reconnecting'); render();
  }
  function onScalePacket(ev) {
    const v = ev.target.value; const bytes = new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
    const t = now(); const first = !isNum(scale.lastRaw);
    scale.packets += 1;
    if (scale.packets === 50 && !scale.frames && !scale.noFrameLogged) { scale.noFrameLogged = true; btlog('scale: data arriving, but not in the published TIMEMORE framing'); }
    for (const f of scale.parser.push(bytes)) {
      scale.frames++;
      const w = C.timemoreWeight(f); if (!w) continue;
      scale.lastRaw = w.weightRaw; scale.lastAt = t; scale.overload = !!w.overload;
      const d = scaleDivisor(); if (!isNum(d)) continue;
      const g = w.weightRaw / d;
      scale.recent.push([t, g]); while (scale.recent.length && scale.recent[0][0] < t - 3000) scale.recent.shift();
      recordSample(t, g);
    }
    if (first && isNum(scale.lastRaw)) { btlog(`scale: first weight reading (raw ${scale.lastRaw})`); render(); }
    scaleTick();
  }
  function recordSample(t, g) {
    const s = active();
    if (!s || s.status !== 'brewing') { if (scale.rec) finishTrace(); return; }
    if (!scale.rec || scale.rec.sessionId !== s.id) startTrace(s);
    const r = scale.rec; const tMs = Math.round(t - r.startedAt);
    const last = r.samples[r.samples.length - 1];
    if ((last && tMs <= last[0]) || r.samples.length >= 12000) return;     // 12,000 readings ≈ 20 min at 10 Hz
    r.samples.push([tMs, Math.round(g * 100) / 100]);
  }
  function startTrace(s) {
    const old = s.scaleTrace;
    scale.rec = old && Array.isArray(old.samples) ? { sessionId: s.id, startedAt: old.startedAt, samples: old.samples.slice() }
      : { sessionId: s.id, startedAt: Math.round(now()), samples: [] };
    scale.an = null; scale.anLen = -1;
  }
  async function flushTrace(force) {
    const r = scale.rec; if (!r || !r.samples.length) return;
    if (!force && now() - scale.lastFlush < 3000) return;
    const s = byId(r.sessionId); if (!s) { scale.rec = null; return; }
    scale.lastFlush = now();
    s.scaleTrace = { startedAt: r.startedAt, source: 'ble', device: scale.name || null, protocol: 'timemore-open', divisor: scaleDivisor(),
      verified: scaleVerified(), samples: r.samples.slice() };
    await save(s);
  }
  function finishTrace() { flushTrace(true); scale.rec = null; scale.armed = null; scale.an = null; }
  function liveAnalysis() {
    const r = scale.rec; if (!r || r.samples.length < 5) return null;
    if (scale.an && (scale.anLen === r.samples.length || now() - scale.anAt < 250)) return scale.an;
    scale.an = C.pourAnalysis({ startedAt: r.startedAt, samples: r.samples }); scale.anLen = r.samples.length; scale.anAt = now();
    return scale.an;
  }
  /** Grams poured in pours that began after `from` (1 s grace) and by `to`. */
  const stageWater = (an, from, to) => sum(an.pours.filter((p) => p.startAt >= from - 1000 && p.startAt <= to).map((p) => p.grams));
  function scaleWaterRecord(g) {
    return { valueGrams: Math.round(g * 10) / 10, provenance: PROV.OBSERVED_BLE, origin: 'ble', recordedAt: now(), deviceIdentifier: scale.name || null,
      sensorChannel: 'pour-trace', stabilityQuality: 'sum of detected pours', confirmationStatus: 'auto-detected' };
  }
  function scaleTick() {
    const t = now(); if (t - scale.uiAt < 200) return; scale.uiAt = t;
    flushTrace(false);
    const an = liveAnalysis();
    const s = active();
    if (an && s && s.status === 'brewing') autoDetect(s, an);
    paintScale(an);
  }
  /** Pour start and end from the scale, so the clock and the hold timer start without a tap. */
  function autoDetect(s, an) {
    const st = curStage(s); if (!st) return;
    const key = `${s.id}:${st.id}`;
    if (!scale.armed || scale.armed.key !== key) scale.armed = { key, at: now() - 1500 };
    if (!scaleAuto() || !scaleVerified()) return;
    const e = st.events;
    const tm = C.stageTiming(st, now(), s.brewStartAt);
    if (tm.phase !== 'pour') return;
    const mine = an.pours.filter((p) => p.startAt >= scale.armed.at);
    if (!mine.length) return;
    if (!isNum(e.pourStartAt)) {
      const p = mine[0];
      mutate(s, () => { e.pourStartAt = p.startAt; if (!isNum(s.brewStartAt)) s.brewStartAt = p.startAt; logEvent(s, 'pour-start', st.id); logEvent(s, 'scale-auto', 'pour-start'); });
      announce(st.kind === 'percolation' ? 'Pour detected. Clock started.' : 'Pour detected.');
      toast(st.kind === 'percolation' ? 'Pour detected — clock started' : 'Pour start detected by the scale');
      return;
    }
    const last = an.pours[an.pours.length - 1];
    if (!last || last.ongoing || last.endAt < e.pourStartAt || now() - last.endAt < 2000) return;
    if (st.kind === 'percolation' && percState(st, (now() - e.pourStartAt) / 1000).next) return;
    const water = stageWater(an, e.pourStartAt, last.endAt);
    if (water < 0.9 * st.waterTarget) return;
    finishPour(s, st, last.endAt, water, 'scale');
  }
  async function finishPour(s, st, at, water, source) {
    await mutate(s, () => {
      st.events.pourEndAt = at;
      if (!isNum(s.brewStartAt)) s.brewStartAt = isNum(st.events.pourStartAt) ? st.events.pourStartAt : at;
      if (st.kind === 'open') st.events.valveOpenAt = at;
      if (isNum(water) && water > 0 && !(st.water && st.water.provenance === PROV.OBSERVED_MANUAL)) st.water = scaleWaterRecord(water);
      logEvent(s, 'pour-end', st.id); if (source) logEvent(s, 'scale-auto', 'pour-end');
      advanceIfComplete(s);
    });
    const tm = C.stageTiming(st, now(), s.brewStartAt);
    if (source) { beep(); toast(`Pour end detected: ${g1(water)} g. Tap Undo if you were still pouring.`); }
    if (tm.phase === 'hold') announce(`Pour ended${source ? ` at ${Math.round(water)} grams` : ''}. Holding ${Math.round(tm.holdRemainingSec)} seconds.`);
    else if (source) announce(`Pour end detected: ${Math.round(water)} grams.`);
  }
  function paintScale(an) {
    const g = scaleGrams();
    const txt = isNum(g) ? `${g1(g)} g` : isNum(scale.lastRaw) ? String(scale.lastRaw) : '—';
    root.querySelectorAll('[data-tick="scale-g"]').forEach((el) => { el.textContent = txt; });
    const stab = scaleStable(); const ok = scaleVerified() && stab.state === 'stable';
    root.querySelectorAll('[data-scale-fill]').forEach((el) => {
      el.disabled = !ok; el.textContent = ok ? `Use scale: ${g1(stab.grams)} g` : scaleVerified() ? 'Scale settling…' : 'Check the scale first';
    });
    const panel = root.querySelector('[data-tick="pourlive"]');
    const s = active();
    if (panel && s && s.status === 'brewing') panel.innerHTML = pourLiveInner(s, an);
    const row = root.querySelector('[data-tick="pourrow"]');
    if (row && s && s.status === 'brewing') row.innerHTML = pourRow(s, an);
  }

  // ============================================================== views
  function header() {
    return `<header class="top">
      <div class="wordmark" aria-label="ALIQUOT Coffee Lab"><svg class="mark" viewBox="0 0 26 22" aria-hidden="true"><rect class="fe" x="1" y="7" width="6" height="14" rx="1.5"/><rect class="fm" x="10" y="2" width="6" height="19" rx="1.5"/><rect class="fl" x="19" y="11.5" width="6" height="9.5" rx="1.5"/></svg><span>Aliquot</span></div>
      <div class="spacer"></div>
      ${scale.status === 'connected'
        ? `<button class="pill live" data-act="scale" aria-label="Scale connected. Tap for details."><span class="dot on" aria-hidden="true"></span><span data-tick="scale-g">${isNum(scaleGrams()) ? `${g1(scaleGrams())} g` : 'Check scale'}</span></button>`
        : scaleBusy() ? `<button class="pill" data-act="scale" aria-label="Scale: ${scale.status === 'reconnecting' ? 'reconnecting' : 'connecting'}. Tap for details."><span class="dot" aria-hidden="true"></span>${scale.status === 'reconnecting' ? 'Reconnecting…' : 'Connecting…'}</button>`
        : '<button class="pill" data-act="scale" aria-label="Scale connection: Manual. Tap for details."><span class="dot" aria-hidden="true"></span>Manual<span class="pfx"> scale</span></button>'}
      <button class="pill" data-act="open" aria-label="Explore: fraction data, charts, research">Explore</button>
    </header>`;
  }
  function tabs() {
    const icon = {
      brew: '<path d="M12 3c3 4.2 6 7.6 6 11a6 6 0 0 1-12 0c0-3.4 3-6.8 6-11z"/>',
      mix: '<path d="M8 3h8M9 3v6l-4.5 8.5A2.5 2.5 0 0 0 6.7 21h10.6a2.5 2.5 0 0 0 2.2-3.5L15 9V3"/><path d="M7 15h10"/>',
      taste: '<path d="M4 8h13v5a6 6 0 0 1-6 6h-1a6 6 0 0 1-6-6z"/><path d="M17 10h1.5a2.5 2.5 0 0 1 0 5H17"/><path d="M8 3c0 1.5 1 1.5 1 3M12 3c0 1.5 1 1.5 1 3"/>',
      journal: '<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11M9 8h6"/>'
    };
    icon.compete = '<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 4M16 6h3a3 3 0 0 1-3 4M12 13v4M8 21h8M10 17h4v4h-4z"/>';
    const t = [['brew', 'Brew'], ['mix', 'Mix'], ['taste', 'Taste'], ['journal', 'Journal'], ...(state.settings.compete ? [['compete', 'Compete']] : [])];
    return `<nav class="tabs" aria-label="Main">${t.map(([id, label]) => `<button data-act="tab" data-v="${id}" ${state.tab === id ? 'aria-current="page"' : ''}><svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${icon[id]}</svg>${label}</button>`).join('')}</nav>`;
  }
  /** "M — Middle" reads as "Middle (M)"; other labels pass through. */
  const fracName = (label) => { const m = /^(\S{1,3}) — (.+)$/.exec(label || ''); return m ? `${m[2]} (${m[1]})` : (label || ''); };
  /** Coffee colour of a fraction by collection order: first (strongest) dark, last pale. */
  function fracColor(s, id) {
    const i = s.fractions.findIndex((f) => f.id === id); const n = s.fractions.length;
    if (i < 0) return 'var(--pencil)';
    if (n === 1) return 'var(--m)';
    const t = i / (n - 1);
    if (t === 0) return 'var(--e)'; if (t === 1) return 'var(--l)'; if (Math.abs(t - 0.5) < 1e-9) return 'var(--m)';
    return t < 0.5 ? `color-mix(in srgb, var(--e) ${Math.round((1 - 2 * t) * 100)}%, var(--m))` : `color-mix(in srgb, var(--m) ${Math.round((2 - 2 * t) * 100)}%, var(--l))`;
  }
  let vid = 0;
  /** A small beaker; layers = [{ frac: 0..1, color, water }] stacked from the bottom. */
  function beaker(layers, { wide = false } = {}) {
    const w = wide ? 64 : 48, x0 = 8, x1 = w - 8, top = 6, bot = 58, H = bot - top, id = `bk${++vid}`;
    const inner = `M${x0} ${top} V${bot - 4} Q${x0} ${bot} ${x0 + 4} ${bot} H${x1 - 4} Q${x1} ${bot} ${x1} ${bot - 4} V${top} Z`;
    let y = bot; const liq = [];
    for (const l of layers) {
      const h = Math.max(0, Math.min(1, l.frac)) * H; if (h <= 0.01) continue;
      y -= h; liq.push(`<rect class="liq${l.water ? ' water' : ''}" x="${x0}" y="${y.toFixed(2)}" width="${x1 - x0}" height="${(h + 0.4).toFixed(2)}"${l.water ? '' : ` style="fill:${l.color}"`}/>`);
    }
    const ticks = [0.25, 0.5, 0.75].map((f, k) => `M${x1} ${(bot - f * H).toFixed(1)} h-${k === 1 ? 7 : 4}`).join(' ');
    return `<svg class="beaker" viewBox="0 0 ${w} 62" aria-hidden="true"><defs><clipPath id="${id}"><path d="${inner}"/></clipPath></defs>
      <path class="glass-in" d="${inner}"/><g clip-path="url(#${id})">${liq.join('')}</g>
      <path class="ticks" d="${ticks}"/><path class="glass" d="M${x0 - 4} ${top - 1} H${x0} V${bot - 4} Q${x0} ${bot} ${x0 + 4} ${bot} H${x1 - 4} Q${x1} ${bot} ${x1} ${bot - 4} V${top - 1} H${x1 + 4}"/></svg>`;
  }
  /** The fraction rack: brew mode shows what each vessel holds; mix mode shows what is left and the cup filling in layers. */
  function rack(s, mode, cup) {
    const inv = C.inventory(s);
    const cap = Math.max(40, ...s.stages.map((st) => (st.waterTarget || 0) / Math.max(1, stageFractions(s, st).length)),
      ...s.fractions.map((f) => (f.collected ? f.collected.valueGrams : 0)));
    const cur = mode === 'brew' ? curStage(s) : null;
    const said = [];
    const items = s.fractions.map((f) => {
      const g = mode === 'brew' ? (f.collected ? f.collected.valueGrams : null) : (inv[f.id] && isNum(inv[f.id].remaining) ? inv[f.id].remaining : null);
      const sameStage = cur ? stageFractions(s, cur) : [];
      const isNow = cur && f.stageId === cur.id && (sameStage.length < 2 || sameStage[Math.min(cur.vesselSwitches.length, sameStage.length - 1)] === f);
      const fresh = mode === 'brew' && f.collected && now() - f.collected.recordedAt < 1500;
      said.push(`${f.id} ${isNum(g) ? g1(g) + ' grams' + (mode === 'mix' ? ' left' : '') : 'empty'}`);
      return `<figure class="vessel${isNow ? ' now' : ''}${isNum(g) ? '' : ' empty'}${fresh ? ' fresh' : ''}">${beaker([{ frac: isNum(g) ? g / cap : 0, color: fracColor(s, f.id) }])}
        <figcaption><b>${esc(f.id)}</b><span>${isNum(g) ? `${g1(g)}<small> g${mode === 'mix' ? ' left' : ''}</small>` : '<small>empty</small>'}</span></figcaption></figure>`;
    });
    if (mode === 'mix' && cup) {
      const steps = mixSteps(s, cup);
      const total = Math.max(1, steps.length ? steps[steps.length - 1].cumulative : 0);
      const layers = steps.filter((x) => x.done).map((x) => ({ frac: x.logged.actualGrams / total, color: x.kind === 'fraction' ? fracColor(s, x.ref) : null, water: x.kind !== 'fraction' }));
      let inCup = steps.filter((x) => x.done).reduce((a, x) => a + x.logged.actualGrams, 0);
      let goal = total;
      // after mixing, the cup is what it holds now (changes included), and a fixed-output cup aims at its target
      if (cup.blendedAt && ((cup.mods || []).length || outputCup(cup))) { try { const m = LB.cupStates(s, cup.id, { model: false }).current.massGrams; if (isNum(m)) inCup = m; } catch (e) { /* keep logged */ } }
      if (outputCup(cup)) goal = cup.output.targetGrams;
      said.push(`cup ${g1(inCup)} of ${g1(goal)} grams`);
      items.push(`<figure class="vessel cup">${beaker(layers, { wide: true })}<figcaption><b>Cup</b><span>${g1(inCup)}<small> of ${g1(goal)} g</small></span></figcaption></figure>`);
    }
    return `<div class="rack ${mode}" role="img" aria-label="${esc(said.join(', '))}">${items.join('')}</div>`;
  }
  function stepsBar(s) {
    return `<div class="steps" aria-hidden="true">${s.stages.map((st, i) => `<span class="${i < s.stageIndex ? 'done' : i === s.stageIndex ? 'now' : ''}"></span>`).join('')}</div>`;
  }

  // ---- Brew
  function viewBrew() {
    const s = active();
    if (s && s.status === 'brewing') return viewStage(s);
    const drafts = state.sessions.filter((x) => x.status !== 'complete' && x.id !== (s && s.id));
    const setup = state.brewSetup || (state.brewSetup = defaultSetup(ALL_RECIPES[0].id));
    const r = recipeById(setup.recipeId);
    const field = (key, label, attrs = '') => `<label class="field"><span>${label}</span><input data-field="setup" data-key="${key}" value="${esc(setup[key])}" ${attrs}></label>`;
    return `
      ${s && s.status !== 'brewing' ? `<div class="banner">Brew from ${when(s.createdAt)} is at <b>${esc(s.status)}</b>. <button class="btn small" data-act="tab" data-v="${s.status === 'mixing' ? 'mix' : 'taste'}">Continue</button></div>` : ''}
      ${drafts.length ? `<div class="banner">${drafts.length} unfinished brew${drafts.length > 1 ? 's' : ''} saved. <button class="btn small" data-act="resume" data-id="${drafts.sort((a, b) => b.updatedAt - a.updatedAt)[0].id}">Resume latest</button></div>` : ''}
      <h1>Brew</h1>
      ${whatsNewCard()}
      <div class="methods" role="radiogroup" aria-label="Method"><span class="mlabel">Method</span>${methodList().filter((x) => state.allMethods || METHOD_MAIN.includes(x.id) || x.id === setup.recipeId).map((x) => `<button class="chip method${x.id === setup.recipeId ? ' on' : ''}" role="radio" aria-checked="${x.id === setup.recipeId}" data-act="method" data-v="${esc(x.id)}">${esc(METHOD_SHORT[x.id] || x.name)}${METHOD_NEW[x.id] && !seenVersionAtLeast(METHOD_NEW[x.id], 2) ? ' <span class="newtag">new</span>' : ''}</button>`).join('')}<button class="chip ghost" data-act="allMethods" aria-expanded="${!!state.allMethods}">${state.allMethods ? 'Fewer' : 'Other methods'}</button></div>
      ${setup.repeatOf ? `<div class="banner repeating"><span>Repeating <b>${esc(setup.bean || 'your brew')}</b> from ${when(setup.repeatAt)}: same recipe, equipment and blend. Every measurement starts empty.</span> <button class="btn small ghost" data-act="repeatClear">Start fresh instead</button></div>` : ''}
      <button class="btn primary giant" data-act="start" aria-describedby="startdesc">Start ${esc(r.short || (METHOD_SHORT[r.id] || r.name.split(' ')[0]))}</button>
      <p id="startdesc" class="muted small">${esc(r.name)}: ${g1(parseNum(setup.dose))} g of coffee, ${r.stages[0].pulses ? `pours to ${r.stages[0].pulses.map((x) => x.toGrams).join(', ').replace(/, (\d+)$/, ' and $1')} g without a valve` : `pours of ${r.stages.map((x) => x.waterGrams).join(', ').replace(/, (\d+)$/, ' and $1')} g`}${r.bypass.length ? `, then ${r.bypass.map((b) => b.grams + ' g').join(' + ')} bypass water` : ''}.</p>
      ${lastBrewCard()}
      ${(state.settings.presets || []).length ? `<details class="sec"><summary>Your saved recipes <span class="small muted">${state.settings.presets.length}</span></summary><div class="body">${state.settings.presets.map((p) => `<div class="row"><button class="btn small grow" data-act="presetUse" data-id="${p.id}">${esc(p.name)}</button><button class="btn small ghost" data-act="presetDel" data-id="${p.id}" aria-label="Remove ${esc(p.name)}">Remove</button></div>`).join('')}</div></details>` : ''}
      <label class="field"><span>Bean</span><input data-field="setup" data-key="bean" value="${esc(setup.bean)}" list="beans" placeholder="e.g. Victrola Colombia Nohora Nelly" autocomplete="off"></label>
      <datalist id="beans">${state.settings.beans.map((b) => `<option value="${esc(b)}">`).join('')}</datalist>
      <details class="sec"><summary>Dose, equipment and water</summary><div class="body">
        ${r.note ? `<p class="small muted">${esc(r.note)}</p>` : ''}
        <div class="grid2">${field('dose', 'Dose (g)', 'inputmode="decimal"')}${field('kettle', 'Kettle setting (°C)', 'inputmode="decimal"')}</div>
        <label class="field row"><input type="checkbox" data-field="setup" data-key="doseWeighed" ${setup.doseWeighed ? 'checked' : ''} style="width:24px;height:24px"> <span style="margin:0">I weighed this dose (stored as a scale reading, not the recipe target)</span></label>
        <div class="grid2">${field('grinder', 'Grinder')}${field('setting', 'Setting')}</div>
        ${field('dripper', 'Dripper')}${field('filter', 'Filter')}
        <label class="field"><span>Water</span><input data-field="setup" data-key="water" value="${esc(setup.water)}" list="waters" placeholder="e.g. 52 ppm mineralised (drops)"></label>
        ${recipeById(setup.recipeId) && recipeById(setup.recipeId).output ? `<div class="grid2"><label class="field"><span>Target beverage (g)</span><input inputmode="decimal" data-field="setup" data-key="targetYield" value="${esc(setup.targetYield || '')}"></label>
          <label class="field"><span>Water TDS (ppm)</span><input inputmode="decimal" data-field="setup" data-key="waterPpm" value="${esc(setup.waterPpm || '')}"></label></div>
          <p class="small muted">Fixed output: bypass is worked out from what you actually recover, so the cup ends at the target. Change it any time, also after brewing.</p>` : ''}
        <label class="field"><span>Refractometer</span><select data-field="refr"><option value="">None</option><option value="${C.R2.device}" ${r2Device() === C.R2.device ? 'selected' : ''}>${C.R2.device}</option></select></label>
        ${r2Device() ? '<p class="small muted">After the brew, Mix offers R2 readings for each fraction and for the cup.</p>' : ''}
        <datalist id="waters">${state.settings.waters.map((w) => `<option value="${esc(w.name)}">`).join('')}</datalist>
      </div></details>
      <p class="small muted">${scaleLive() ? `Scale connected: ${scaleAuto() && scaleVerified() ? 'the clock starts and each pour ends when the scale sees it, and ' : ''}every pour is drawn${scaleVerified() ? '; steady weights can be taken from it' : ''}. You can always type weights instead.` : 'Holds are timed from the end of each pour. Every weight is what you read on the scale; the app never fills one in for you.'}</p>`;
  }
  /** Recipe, equipment and blend of a brew, with every measurement left empty: for "Repeat this brew". */
  function setupFromSession(s) {
    const eq = s.equipment || {}; const cup = s.cups.find((c) => c.blendedAt) || s.cups[0];
    const ev = C.evaluateSessionCup(s, cup.id);
    const plan = {};
    for (const f of ev.masses.perFraction) {
      const spec = cup.plan && cup.plan[f.id];
      // grams planned for one particular brew become a share of what the new brew collects
      plan[f.id] = spec && spec.mode === 'percent' ? { mode: 'percent', value: spec.value }
        : { mode: 'percent', value: f.available > 0 ? Math.min(100, Math.round(100 * f.selected / f.available)) : 100 };
    }
    return { recipeId: s.recipe.id, bean: (s.bean && s.bean.name) || '', dose: String(gramsOf(s.dose)), doseWeighed: false,
      grinder: (eq.grinder && eq.grinder.name) || '', setting: (eq.grinder && eq.grinder.setting) || '', dripper: eq.dripper || '', filter: eq.filter || '',
      kettle: String(eq.kettleTempC && isNum(eq.kettleTempC.value) ? eq.kettleTempC.value : ''), water: eq.water || '',
      repeatOf: s.id, repeatAt: s.createdAt, blend: { plan, order: (cup.order || []).slice(), bypassPlan: (cup.bypassPlan || []).filter((b) => b.id !== 'comp').map((b) => ({ ...b })) },
      ...(isNum(eq.waterTdsPpm) ? { waterPpm: String(eq.waterTdsPpm) } : {}),
      ...(cup.output ? { output: clone(cup.output), targetYield: String(cup.output.targetGrams) } : {}),
      // the phase plan travels only when it differs from the recipe's (added, removed, merged or re-planned phases)
      ...(structureChanged(s) ? { stages: s.stages.map((st) => ({ id: st.id, label: st.label, kind: st.kind, waterTarget: st.waterTarget, holdSec: st.holdSec ?? null, stir: st.stir || 'none', fractionIds: (st.fractionIds || []).slice() })),
        fractions: s.fractions.map((f) => ({ id: f.id, label: f.label, ...(f.directToCup ? { directToCup: 'cup1' } : {}) })) } : {}) };
  }
  function structureChanged(s) {
    const r = recipeById(s.recipe && s.recipe.id); if (!r) return true;
    if (r.stages.length !== s.stages.length) return true;
    return r.stages.some((rs, i) => { const st = s.stages[i];
      return st.id !== rs.id || st.label !== rs.label || st.kind !== rs.kind || st.waterTarget !== rs.waterGrams || (st.holdSec ?? null) !== (rs.holdSec ?? null)
        || (st.fractionIds || []).join() !== rs.fractions.map((f) => f.id).join(); });
  }
  function lastBrewCard() {
    const last = [...state.sessions].filter((x) => x.cups.some((c) => c.blendedAt)).sort((a, b) => b.createdAt - a.createdAt)[0];
    if (!last) return '';
    const e = sessionEstimate(last); const l = bestLiking(last);
    return `<button class="entry lastbrew" data-act="openEntry" data-id="${last.id}" aria-label="Open last brew">
      <span class="t"><small>Last brew</small>${esc(last.bean.name || 'Unnamed bean')}</span><span class="like">${isNum(l) ? `♥ ${l}` : ''}</span>
      <span class="s">${when(last.createdAt)}${isNum(l) ? '' : ', not tasted yet'}</span>
      <span class="stdline">${stdLine(last)}</span></button>
      ${state.brewSetup && state.brewSetup.repeatOf ? '' : `<button class="btn small repeat" data-act="repeatBrew" data-id="${last.id}">Repeat last brew</button>`}`;
  }
  /** Pure percolation (HyTrac): water and drip overlap, fractions are switched by time, no hold and no valve. */
  function percState(st, elapsed) {
    const pulses = st.pulses || [];
    let pi = 0; while (pi < pulses.length && pulses[pi].atSec <= elapsed + 1e-9) pi++;
    const sw = st.switchAtSec || [];
    return { pulses, due: pi, next: pulses[pi] || null, switchDue: st.vesselSwitches.length < sw.length && elapsed >= sw[st.vesselSwitches.length] };
  }
  const clockText = (sec) => { const r = Math.round(Math.max(0, sec)); return `${Math.floor(r / 60)}:${String(r % 60).padStart(2, '0')}`; };
  function pulseText(p, prev) {
    return p.tare ? `Tare, then pour ${p.toGrams - prev} g (${p.toGrams} g in total)` : p.atSec === 0 ? `${p.label || 'Bloom'} to ${p.toGrams} g` : `Pour to ${p.toGrams} g`;
  }
  function viewPercolation(s, st) {
    const tm = C.stageTiming(st, now(), s.brewStartAt);
    const fracs = stageFractions(s, st);
    const k = Math.min(st.vesselSwitches.length, fracs.length - 1);
    const col = fracColor(s, fracs[k].id);
    const ps = percState(st, tm.elapsedSec || 0);
    const kettle = isNum(s.equipment.kettleTempC.value) ? `Kettle ${s.equipment.kettleTempC.value} °C <span class="tag nominal">setting</span>` : '';
    const sched = ps.pulses.map((p, j) => `<li class="${tm.started && j < ps.due ? 'done' : tm.started && j === ps.due ? 'upcoming' : ''}"><b>${clockText(p.atSec)}</b> ${esc(pulseText(p, j ? ps.pulses[j - 1].toGrams : 0))}</li>`).join('');
    const hints = (st.switchAtSec || []).map((t, j) => `<li class="${j < st.vesselSwitches.length ? 'done' : ''}"><b>${clockText(t)}</b> Switch to ${esc(fracs[j + 1] ? fracs[j + 1].id : '')}${ps.pulses.some((p) => p.tare && p.atSec > t && (j === 0)) ? ', then tare' : ''}</li>`).join('');
    const switchBtn = st.vesselSwitches.length < fracs.length - 1 ? `<button class="btn block ${ps.switchDue ? 'primary due' : ''}" data-act="vesselSwitch">Switch to ${esc(fracName(fracs[st.vesselSwitches.length + 1].label))}${ps.switchDue ? ' now' : ''}</button>` : '';
    let phase = 'perc-ready', body = '';
    if (tm.phase === 'pour' && !tm.started) {
      body = `<div class="target"><span class="lab">Pour</span><span class="val">${g1(st.waterTarget)} g</span></div>
        ${kettle ? `<p class="kettle">${kettle}</p>` : ''}
        <ol class="pulses">${sched}</ol>
        <p class="phase">Put vessel ${esc(fracs[0].id)} under the dripper and tare.</p>
        <button class="btn primary giant" data-act="pourStart">Start: first water</button>`;
    } else if (tm.phase === 'pour') {
      phase = 'perc-pour';
      body = `<div class="clock" data-tick="clock">${mmss(tm.elapsedSec)}</div>
        <p class="phase">${ps.next ? `Next at <b>${clockText(ps.next.atSec)}</b>: ${esc(pulseText(ps.next, ps.pulses[ps.due - 1] ? ps.pulses[ps.due - 1].toGrams : 0))}` : scaleLive() && scaleAuto() && scaleVerified() ? 'All pours are due. The scale ends the pour when the flow stops.' : 'All water is in. Tap when the last pour ends.'}</p>
        ${pourRowSlot(s)}
        <ol class="pulses">${sched}</ol>
        <p class="collect"><span class="sw" style="background:${col}" aria-hidden="true"></span>Collecting <b>${esc(fracName(fracs[k].label))}</b>.</p>
        ${switchBtn}
        <button class="btn ${ps.next ? '' : 'primary'} giant" data-act="pourDone" style="margin-top:10px">Last pour done</button>`;
    } else if (tm.phase === 'draining') {
      phase = 'drain';
      body = `<div class="clock" data-tick="clock">${mmss(tm.elapsedSec)}</div>
        <p class="phase">Draining into <b>${esc(fracs[k].id)}</b>. ${(st.switchAtSec || []).length > st.vesselSwitches.length ? `Switch at about ${clockText(st.switchAtSec[st.vesselSwitches.length])}.` : 'Tap when the drip stops.'}</p>
        <p class="collect"><span class="sw" style="background:${col}" aria-hidden="true"></span>Collecting <b>${esc(fracName(fracs[k].label))}</b>.</p>
        ${switchBtn}
        <button class="btn primary giant" data-act="flowStop" style="margin-top:10px">Flow stopped</button>`;
    } else {
      phase = 'weigh';
      body = `<p class="phase">The brew took ${clockText(tm.brewSec)}; the drawdown after the last pour took ${Math.round(tm.drawdownSec)} s.</p>
        ${fracs.map((f) => `<div class="weigh"><label class="field"><span>Weigh ${esc(fracName(f.label))} in its tared vessel</span>
          <div class="row"><input id="w-${esc(f.id)}" class="bignum grow" inputmode="decimal" placeholder="0.0" value="${f.collected ? f.collected.valueGrams : ''}" aria-label="${esc(f.label)} grams"><span class="unit">g</span></div></label>
          ${scaleFill('w-' + f.id)}<button class="btn primary block" data-act="saveFraction" data-frac="${esc(f.id)}">${f.collected ? 'Update' : 'Save'} ${esc(f.id)} weight</button></div>`).join('')}`;
    }
    return `
      ${rack(s, 'brew')}
      <div class="stagehead"><h1><span class="sw" style="background:${col}" aria-hidden="true"></span>${esc(st.label)}</h1><span class="count">${esc(s.recipe.name.split(' ')[0])}, no valve</span></div>
      <section class="now" data-phase="${phase}" style="--frac:${col}">${body}</section>
      ${phase !== 'weigh' ? pourLivePanel(s) : ''}
      ${hints && phase !== 'weigh' ? `<p class="next">Switch vessels by time: ${(st.switchAtSec || []).map((t, j) => `${esc(fracs[j + 1].id)} at ${clockText(t)}`).join(', ')}. The model uses the times you actually tap.</p>` : ''}
      <div class="row tools"><button class="btn small ghost" data-act="undo">Undo</button><button class="btn small ghost" data-act="redo">Redo</button><button class="btn small ghost" data-act="pause">Save &amp; leave</button><span class="grow"></span><button class="btn small ghost danger" data-act="discard">Discard</button></div>
      <details class="sec"><summary>Brewing differently?</summary><div class="body">
        <div class="row"><input id="xp-g" inputmode="decimal" placeholder="g" aria-label="Unplanned pour grams" style="max-width:90px"><button class="btn small" data-act="stagePour" data-stage="${esc(st.id)}">Add an unplanned pour to ${esc(st.label)}</button></div>
        ${(st.extraPours || []).map((p) => `<p class="small">Extra pour ${g1(p.grams)} g <button class="btn small ghost" data-act="edPourDel" data-sid="${s.id}" data-stage="${esc(st.id)}" data-pid="${esc(p.id)}">Delete</button></p>`).join('')}
        <div class="row"><input id="xf-label" placeholder="Fraction name" style="max-width:150px"><input id="xf-g" inputmode="decimal" placeholder="g" style="max-width:70px" aria-label="Fraction grams"><button class="btn small" data-act="stageFrac" data-stage="${esc(st.id)}">Collect an extra fraction</button></div>
        <div class="row"><button class="btn small" data-act="stageSkip" data-stage="${esc(st.id)}">Skip ${esc(st.label)}</button><button class="btn small" data-act="editOpen" data-id="${s.id}" data-sec="stages">Correct an earlier stage</button></div>
        <div class="row addphase"><input id="ap-label" placeholder="New phase name" style="max-width:150px"><input id="ap-g" inputmode="decimal" placeholder="g" style="max-width:64px" aria-label="Water for the new phase"><input id="ap-s" inputmode="decimal" placeholder="hold s" style="max-width:70px" aria-label="Hold seconds">
          <select id="ap-into" aria-label="Drains into">${s.fractions.map((f) => `<option value="${esc(f.id)}">into ${esc(f.id)}</option>`).join('')}<option value="__new">into a new vessel</option><option value="">nothing kept</option></select>
          <button class="btn small" data-act="stageAddPhase" data-stage="${esc(st.id)}">Add a phase after this</button></div>
        <button class="btn small" data-act="finishBrew">Finish brewing now</button>
        <p class="small muted">The recipe is a plan. What you record here is what counts, and everything stays editable after the brew.</p>
      </div></details>
      <details class="sec"><summary>Water actually poured <span class="small muted">${st.water ? (st.water.provenance === PROV.OBSERVED_BLE ? `${g1(st.water.valueGrams)} g from the scale` : 'entered') : `using the ${st.waterTarget} g target`}</span></summary><div class="body">
        <label class="field"><span>Total grams poured. Leave blank to keep the ${st.waterTarget} g recipe target.</span>
        <input inputmode="decimal" data-field="water" data-stage="${esc(st.id)}" value="${st.water ? st.water.valueGrams : ''}" placeholder="${st.waterTarget}"></label>
      </div></details>
      ${phase === 'perc-ready' ? '<p class="small muted">With the HyTrac you can see the drip and slide the next vessel in while it runs. Keep each vessel on the scale only while you pour; weigh each fraction at the end.</p>' : ''}`;
  }
  function viewStage(s) {
    if (curStage(s).kind === 'percolation') return viewPercolation(s, curStage(s));
    const st = curStage(s); const i = s.stageIndex; const n = s.stages.length;
    const tm = C.stageTiming(st, now(), s.brewStartAt);
    const fracs = stageFractions(s, st);
    const nextSt = s.stages[i + 1];
    const col = fracs.length ? fracColor(s, fracs[0].id) : 'var(--m)';
    const kettle = isNum(s.equipment.kettleTempC.value) ? `Kettle ${s.equipment.kettleTempC.value} °C <span class="tag nominal">setting</span>` : '';
    let phase = 'pour', body = '';
    if (tm.phase === 'pour') {
      const needStart = isNum(st.holdUntilBrewClockSec) && !isNum(st.events.pourStartAt);
      body = `
        ${isNum(st.events.pourStartAt) ? `<div class="clock small-clock" data-tick="clock">${mmss((now() - st.events.pourStartAt) / 1000)}</div>` : ''}
        <p class="phase">${st.kind === 'closed' ? 'Valve closed. ' : 'Valve open. '}Tare, then pour ${st.waterTarget} g.</p>
        ${pourRowSlot(s)}
        ${needStart ? `<button class="btn primary giant" data-act="pourStart">Start pouring</button>` :
          `<button class="btn primary giant" data-act="pourDone">I finished pouring</button>
           ${isNum(st.events.pourStartAt) ? '' : `<button class="btn ghost block small" data-act="pourStart">Tap when you start pouring (optional)</button>`}`}`;
    } else if (tm.phase === 'hold' || tm.phase === 'open-now' || tm.phase === 'ready-to-open') {
      const alert = tm.phase === 'open-now';
      phase = tm.phase === 'hold' ? 'hold' : alert ? 'open-now' : 'ready';
      const p = tm.phase === 'hold' && isNum(st.holdSec) && st.holdSec > 0 ? Math.min(1, 1 - tm.holdRemainingSec / st.holdSec) : 1;
      body = `
        <div class="clock ${alert ? 'alert' : ''}" data-tick="clock" aria-hidden="true">${tm.phase === 'hold' ? mmss(tm.holdRemainingSec) : alert ? '+' + mmss(tm.overrunSec) : mmss(tm.holdElapsedSec)}</div>
        ${isNum(st.holdSec) && st.holdSec > 0 ? `<div class="level" aria-hidden="true"><span data-tick="level" style="--p:${p.toFixed(3)}"></span></div>` : ''}
        <p class="phase" data-tick="phase">${tm.phase === 'hold' ? `Holding ${st.holdSec ?? ''} s after the pour` : alert ? 'Hold done. Open the valve now.' : 'No timed hold. Open the valve when ready.'}</p>
        ${st.stir !== 'none' ? `<p class="stir">Stir: ${esc(st.stir)}</p>` : ''}
        <button class="btn ${alert || tm.phase === 'ready-to-open' ? 'primary' : ''} giant" data-act="valveOpen">Open valve</button>`;
    } else if (tm.phase === 'draining') {
      phase = 'drain';
      const switches = st.vesselSwitches.length;
      body = `
        <div class="clock" data-tick="clock">${mmss(tm.drainElapsedSec)}</div>
        <p class="phase">Draining${fracs.length ? ` into <b>${esc(fracs[Math.min(switches, fracs.length - 1)].id)}</b>` : ''}. The hold was ${Math.round(tm.actualHoldSec)} s.</p>
        ${fracs.length > 1 && switches < fracs.length - 1 ? `<button class="btn block" data-act="vesselSwitch">Switch to the next vessel (${esc(fracName(fracs[switches + 1].label))})</button><div style="height:10px"></div>` : ''}
        <button class="btn primary giant" data-act="flowStop">Flow stopped</button>`;
    } else if (tm.phase === 'drained') {
      phase = 'weigh';
      body = `<p class="phase">Drawdown took ${Math.round(tm.drawdownSec)} s; the hold was ${Math.round(tm.actualHoldSec)} s.</p>
        ${fracs.map((f) => `<div class="weigh"><label class="field"><span>${isShared(f) ? `Server on the scale now: everything in ${esc(fracName(f.label))} so far` : `Weigh ${esc(fracName(f.label))} in its tared vessel`}</span>
          <div class="row"><input id="w-${esc(f.id)}" class="bignum grow" inputmode="decimal" placeholder="0.0" value="${isShared(f) ? (st.vesselReading ? st.vesselReading.grams : '') : f.collected ? f.collected.valueGrams : ''}" aria-label="${esc(f.label)} grams"><span class="unit">g</span></div></label>
          ${scaleFill('w-' + f.id)}<button class="btn primary block" data-act="saveFraction" data-frac="${esc(f.id)}">${(isShared(f) ? st.vesselReading : f.collected) ? 'Update' : 'Save'} ${esc(f.id)} ${isShared(f) ? 'reading' : 'weight'}</button></div>`).join('')}`;
    }
    return `
      ${rack(s, 'brew')}
      <div class="stagehead"><h1><span class="sw" style="background:${col}" aria-hidden="true"></span>${esc(st.label)}</h1><span class="count">Stage ${i + 1} of ${n}</span></div>
      ${brewDash(s, st, tm)}
      <section class="now" data-phase="${phase}" style="--frac:${col}">
        <div class="target"><span class="lab">${phase === 'pour' ? 'Pour to' : 'Poured'}</span><span class="val">${g1(st.waterTarget)} g</span></div>
        ${phase === 'pour' && kettle ? `<p class="kettle">${kettle}</p>` : ''}
        ${body}
      </section>
      ${phase !== 'weigh' ? pourLivePanel(s) : ''}
      <p class="next">Next: ${nextSt ? `${nextSt.kind === 'closed' ? 'close the valve, then ' : ''}add ${nextSt.waterTarget} g for ${esc(nextSt.label)}` : 'mix the cup'}.</p>
      <div class="row tools"><button class="btn small ghost" data-act="undo">Undo</button><button class="btn small ghost" data-act="redo">Redo</button><button class="btn small ghost" data-act="pause">Save &amp; leave</button><span class="grow"></span><button class="btn small ghost danger" data-act="discard">Discard</button></div>
      <details class="sec"><summary>Brewing differently?</summary><div class="body">
        <div class="row"><input id="xp-g" inputmode="decimal" placeholder="g" aria-label="Unplanned pour grams" style="max-width:90px"><button class="btn small" data-act="stagePour" data-stage="${esc(st.id)}">Add an unplanned pour to ${esc(st.label)}</button></div>
        ${(st.extraPours || []).map((p) => `<p class="small">Extra pour ${g1(p.grams)} g <button class="btn small ghost" data-act="edPourDel" data-sid="${s.id}" data-stage="${esc(st.id)}" data-pid="${esc(p.id)}">Delete</button></p>`).join('')}
        <div class="row"><input id="xf-label" placeholder="Fraction name" style="max-width:150px"><input id="xf-g" inputmode="decimal" placeholder="g" style="max-width:70px" aria-label="Fraction grams"><button class="btn small" data-act="stageFrac" data-stage="${esc(st.id)}">Collect an extra fraction</button></div>
        <div class="row"><button class="btn small" data-act="stageSkip" data-stage="${esc(st.id)}">Skip ${esc(st.label)}</button><button class="btn small" data-act="editOpen" data-id="${s.id}" data-sec="stages">Correct an earlier stage</button></div>
        <div class="row addphase"><input id="ap-label" placeholder="New phase name" style="max-width:150px"><input id="ap-g" inputmode="decimal" placeholder="g" style="max-width:64px" aria-label="Water for the new phase"><input id="ap-s" inputmode="decimal" placeholder="hold s" style="max-width:70px" aria-label="Hold seconds">
          <select id="ap-into" aria-label="Drains into">${s.fractions.map((f) => `<option value="${esc(f.id)}">into ${esc(f.id)}</option>`).join('')}<option value="__new">into a new vessel</option><option value="">nothing kept</option></select>
          <button class="btn small" data-act="stageAddPhase" data-stage="${esc(st.id)}">Add a phase after this</button></div>
        <button class="btn small" data-act="finishBrew">Finish brewing now</button>
        <p class="small muted">The recipe is a plan. What you record here is what counts, and everything stays editable after the brew.</p>
      </div></details>
      <details class="sec"><summary>Water actually added <span class="small muted">${st.water ? (st.water.provenance === PROV.OBSERVED_BLE ? `${g1(st.water.valueGrams)} g from the scale` : 'entered') : `using the ${st.waterTarget} g target`}</span></summary><div class="body">
        <label class="field"><span>Grams added in ${esc(st.label)}. Leave blank to keep the ${st.waterTarget} g recipe target.</span>
        <input inputmode="decimal" data-field="water" data-stage="${esc(st.id)}" value="${st.water ? st.water.valueGrams : ''}" placeholder="${st.waterTarget}"></label>
      </div></details>
      ${i === 0 && phase === 'pour' ? '<p class="small muted">If you switch apps, the clock keeps time from your taps. The beep can only play while Aliquot is open.</p>' : ''}`;
  }

  // ---- Mix
  // ---- Blend Designer: several cups from one extraction
  const DZ_LETTERS = ['A', 'B', 'C', 'D'];
  function designerState(s) {
    const r = recipeById(s.recipe.id) || ALL_RECIPES[0];
    const bypassTotal = r.bypass.reduce((a, b) => a + b.grams, 0);
    if (!state.designer || state.designer.sid !== s.id) {
      state.designer = { sid: s.id, n: 2, mode: 'equal-mass', targetTds: null, baseWater: Math.round(10 * bypassTotal / 2) / 10,
        pct: [{ E: 100, M: 100, L: 100 }, { E: 70, M: 100, L: 100 }, { E: 40, M: 100, L: 100 }, { E: 100, M: 70, L: 100 }],
        water: [Math.round(10 * bypassTotal / 2) / 10, 10, 10, 10] };
    }
    return state.designer;
  }
  function designerPlan(s) {
    const d = designerState(s); const inv = C.inventory(s);
    const fr = s.fractions.filter((f) => f.collected && inv[f.id] && isNum(inv[f.id].remaining));
    const available = Object.fromEntries(fr.map((f) => [f.id, inv[f.id].remaining]));
    const concentrations = Object.fromEntries(fr.filter((f) => f.concentration && f.concentration.provenance === PROV.MEASURED_TDS && isNum(f.concentration.value)).map((f) => [f.id, f.concentration.value]));
    const cups = Array.from({ length: d.n }, (_, k) => ({ label: `Cup ${DZ_LETTERS[k]}`, percent: Object.fromEntries(fr.map((f) => [f.id, isNum(d.pct[k][f.id]) ? d.pct[k][f.id] : 100])) }));
    const plan = C.planBlends({ available, concentrations, cups, mode: d.mode, targetTds: d.targetTds, baseWater: d.baseWater, waterGrams: d.water.slice(0, d.n), doseGrams: gramsOf(s.dose) / d.n });
    return { d, fr, available, concentrations, plan, allRead: fr.length > 0 && fr.every((f) => isNum(concentrations[f.id])) };
  }
  function designerCard(s) {
    const { d, fr, available, plan, allRead } = designerPlan(s);
    if (!fr.length) return '';
    const r = recipeById(s.recipe.id) || ALL_RECIPES[0];
    const bypassTotal = r.bypass.reduce((a, b) => a + b.grams, 0);
    const modeBtn = (v, l, dis) => `<button data-act="dzMode" data-v="${v}" aria-pressed="${d.mode === v}"${dis ? ' disabled' : ''}>${l}</button>`;
    const pctRows = plan.plan.map((p, k) => `<tr><th scope="row">${esc(p.label)}</th>${fr.map((f) => `<td><input class="num" inputmode="decimal" data-field="dz" data-k="pct" data-i="${k}" data-f="${esc(f.id)}" value="${p.percent[f.id]}" aria-label="${esc(p.label)} ${esc(f.id)} percent"></td>`).join('')}${d.mode === 'water' ? `<td><input class="num" inputmode="decimal" data-field="dz" data-k="water" data-i="${k}" value="${d.water[k]}" aria-label="${esc(p.label)} water grams"></td>` : ''}</tr>`).join('');
    const prev = plan.plan.map((p) => `<tr><th scope="row">${esc(p.label)}</th><td>${g1(p.fractionMass)}</td><td>${g1(p.water)}</td><td>${g1(p.finalMass)}</td><td>${isNum(p.tdsPercent) ? `<b>${p.tdsPercent.toFixed(2)} %</b>` : '<span class="muted">read E/M/L</span>'}</td><td>${isNum(p.deliveredYieldPercent) ? `${p.deliveredYieldPercent.toFixed(1)} %` : '—'}</td></tr>`).join('');
    const used = Object.keys(available).map((id) => `${esc(id)} ${g1(sum(plan.plan.map((p) => p.grams[id] || 0)))} of ${g1(available[id])} g`).join(', ');
    return `<details class="sec designer"${state.designerOpen ? ' open' : ''}><summary>Design tasting cups from this brew</summary><div class="body">
      <p class="small">Cups made from one extraction differ only in how they are blended, so a difference you taste comes from the blend, not from a different brew. Each cup gets a share of what is left of every fraction; 100 % is an equal share. Codes are blind and the key shows after you taste.</p>
      <div class="row dzrow"><div class="seg" role="group" aria-label="Number of cups">${[2, 3].map((n) => `<button data-act="dzN" data-v="${n}" aria-pressed="${d.n === n}">${n} cups</button>`).join('')}</div></div>
      <div class="seg dzmodes" role="group" aria-label="Compare the cups at">${modeBtn('equal-mass', 'Equal mass')}${modeBtn('equal-tds', 'Equal strength', !allRead)}${modeBtn('water', 'Water per cup')}</div>
      ${!allRead ? '<p class="small muted">Equal strength needs an R2 reading of E, M and L; it predicts each cup from those readings.</p>' : ''}
      ${d.mode === 'equal-mass' ? `<label class="field"><span>Water on top of the heaviest cup (g)</span><input inputmode="decimal" data-field="dz" data-k="baseWater" value="${d.baseWater}"></label>` : ''}
      ${d.mode === 'equal-tds' ? `<label class="field"><span>Strength for every cup (% TDS)</span><input inputmode="decimal" data-field="dz" data-k="targetTds" value="${isNum(plan.target) ? plan.target.toFixed(2) : ''}"></label>` : ''}
      ${d.mode === 'water' ? `<p class="small muted">A full cup's ${g1(bypassTotal)} g of bypass is about ${g1(bypassTotal / d.n)} g per cup here. For your bypass study, 45 g against 20 g in a full cup is ${g1(45 / d.n)} g against ${g1(20 / d.n)} g.</p>` : ''}
      <table class="cmp dz"><thead><tr><th></th>${fr.map((f) => `<th>${esc(f.id)} %</th>`).join('')}${d.mode === 'water' ? '<th>Water g</th>' : ''}</tr></thead><tbody>${pctRows}</tbody></table>
      <table class="cmp dzprev"><thead><tr><th></th><th>Coffee g</th><th>Water g</th><th>Cup g</th><th>Strength</th><th>Delivered*</th></tr></thead><tbody>${prev}</tbody></table>
      <p class="small muted">* Delivered yield against each cup's share of the dose (${g1(gramsOf(s.dose))} g ÷ ${d.n}), so it compares with a full cup.</p>
      <p class="small">Uses ${used}. Liquid already in other cups, samples and spills are left out first.</p>
      ${plan.issues.map((i) => `<p class="small bt-error" role="alert">${esc(i.message)}.</p>`).join('')}
      <p class="small muted">${esc(plan.note)}${Object.values(plan.plan).some((p) => p.measured) ? ' Predicted from your readings; read each cup to confirm.' : ''}</p>
      <button class="btn primary block" data-act="dzApply"${plan.ok ? '' : ' disabled'}>Make these ${d.n} cups</button>
    </div></details>`;
  }
  function viewMix() {
    const s = active() || (state.journalId && byId(state.journalId));
    if (!s) return `<h1>Mix</h1><div class="empty-state"><p>Nothing to mix yet. Start a brew, or open one from the journal.</p><button class="btn" data-act="tab" data-v="brew">Go to Brew</button></div>`;
    if (s.status === 'brewing') return `<h1>Mix</h1>${rack(s, 'brew')}<div class="empty-state"><p>Collect all the fractions first. You're on stage ${s.stageIndex + 1} of ${s.stages.length}.</p><button class="btn" data-act="tab" data-v="brew">Back to Brew</button></div>`;
    const cup = cupOf(s);
    const steps = mixSteps(s, cup);
    const inv = C.inventory(s);
    const cur = steps.findIndex((x) => !x.done);
    const started = mixStarted(cup);
    const ev = C.evaluateSessionCup(s, cup.id);
    const cupSel = s.cups.length > 1 ? `<div class="seg" role="group" aria-label="Cup">${s.cups.map((c) => `<button data-act="cup" data-cup="${c.id}" aria-pressed="${c.id === cup.id}">${esc(c.label)}${c.blendedAt ? ' ✓' : ''}</button>`).join('')}</div>` : '';
    const fractionRows = s.fractions.filter((f) => f.collected).map((f) => {
      const v = inv[f.id];
      return `<tr><td>${esc(f.id)}</td><td>${g1(v.collected)}</td><td>${g1(v.sampled + v.lost)}</td><td>${g1(v.allocated)}</td><td><b>${g1(v.remaining)}</b></td></tr>`;
    }).join('');
    const hasReads = s.fractions.some((f) => f.concentration && f.concentration.reading) || s.cups.some((c) => c.measuredCupTds);
    const r2Card = (r2Device() || hasReads) && !started ? `<div class="card r2card"><h3 style="margin-top:0">Refractometer <span class="small muted">optional</span></h3>
        <p class="small muted">Read each fraction before you mix: swirl the vessel, take a few drops, and log the grams you took.</p>
        <div class="r2row">${s.fractions.filter((f) => f.collected).map((f) => { const c = f.concentration; const has = c && isNum(c.value) && c.provenance === PROV.MEASURED_TDS;
          return `<button class="r2chip${has ? ' done' : ''}" data-act="r2Open" data-kind="fraction" data-id="${esc(f.id)}" style="--frac:${fracColor(s, f.id)}"><span class="sw" aria-hidden="true"></span><b>${esc(f.id)}</b><span>${has ? `${(c.value * 100).toFixed(2)} %` : 'Read'}</span></button>`; }).join('')}</div>
      </div>` : '';
    const planEditor = !started ? `<details class="sec"><summary>Blend plan</summary><div class="body">
        ${steps.filter((x) => x.kind === 'fraction' && !(x.logged && x.logged.direct)).map((x) => x.spec.mode === 'percent' ? `
          <div class="attr"><div class="name"><span>${esc(fracName(x.label))}</span><span class="mono">${x.spec.value} % = ${g1(x.target)} g</span></div>
          <input type="range" min="0" max="100" step="5" value="${x.spec.value}" data-field="plan" data-kind="fraction" data-ref="${esc(x.ref)}" aria-label="${esc(x.label)} return percent">
          <button class="btn small ghost" data-act="planMode" data-ref="${esc(x.ref)}">Use grams instead</button></div>` : `
          <div class="attr"><div class="name"><span>${esc(fracName(x.label))}</span><span class="mono">${g1(x.target)} g of ${g1(x.available)} g</span></div>
          <input inputmode="decimal" value="${x.spec.value}" data-field="plan" data-kind="fraction" data-mode="grams" data-ref="${esc(x.ref)}" aria-label="${esc(x.label)} grams">
          ${cup.fixedTargets ? '' : `<button class="btn small ghost" data-act="planMode" data-ref="${esc(x.ref)}">Use percent instead</button>`}</div>`).join('')}
        ${cup.bypassPlan.map((b) => `<label class="field"><span>${esc(b.label)} (g)</span><input inputmode="decimal" value="${b.grams}" data-field="plan" data-kind="bypass" data-ref="${esc(b.id)}"></label>`).join('')}
        <p class="small muted">Percent means percent of what is left after logged samples and losses${s.cups.length > 1 ? ' and other cups' : ''}. Changing pour order does not create new chemistry.</p>
      </div></details>` : '';
    const reserved = ev.masses.perFraction.filter((p) => p.reserved > 0.05 && cup.blendedAt);
    let current = ''; let simpleDone = false; let moreBody = '';
    if (state.overpour) {
      const o = state.overpour;
      current = `<div class="banner error" role="alert">That reading means ${g1(o.reading - o.prev)} g poured, but only ${g1(o.available)} g of this fraction exists. A fraction cannot be used twice.
        <div class="row" style="margin-top:8px"><button class="btn small" data-act="allOf">I poured all of it — record ${g1(o.available)} g</button><button class="btn small ghost" data-act="dismissOver">Re-check reading</button></div></div>`;
    } else if (cur >= 0) {
      const st = steps[cur];
      const prev = cur > 0 ? cup.steps[cur - 1].reading : 0;
      const target = (prev + (st.target || 0));
      const all = st.kind === 'fraction' && st.spec.mode === 'percent' && st.spec.value === 100;
      const col = st.kind === 'fraction' ? fracColor(s, st.ref) : 'var(--water)';
      current = `<div class="card now mixnow" style="--frac:${col}">
        <div class="stagehead"><span class="count">Step ${cur + 1} of ${steps.length}</span>${cup.code ? `<span class="count">Code ${esc(cup.code)}</span>` : ''}</div>
        <h2><span class="sw${st.kind === 'fraction' ? '' : ' water'}" style="background:${col}" aria-hidden="true"></span>${st.kind === 'fraction' ? `Pour ${all ? 'all of ' : ''}${esc(fracName(st.label))}` : `Add ${esc(st.label.charAt(0).toLowerCase() + st.label.slice(1))}`}</h2>
        ${cur === 0 ? (isAliquotCup(cup) ? `<p class="small">Put the cup holding its ${g1(((cup.other || []).find((o) => o.sourceCupId) || {}).grams)} g portion on the scale and tare it to 0.0 g.</p>` : '<p class="small">Put the empty mixing carafe on the scale and tare it to 0.0 g.</p>')
          : cup.steps[cur - 1] && cup.steps[cur - 1].direct ? '<p class="small">Keep the server on the scale: it already holds the coffee.</p>' : ''}
        <div class="target"><span class="lab">Scale should read</span><span class="val">${g1(target)} g</span>
        <span class="lab sub">This pour</span><span class="val pour">${g1(st.target)} g</span></div>
        ${st.kind === 'fraction' && st.ref === 'E' && st.target > 0 ? '<p class="small muted">E is the most concentrated part. Pour slowly near the end.</p>' : ''}
        <label class="field"><span>The scale now reads</span><div class="row"><input id="mix-reading" class="bignum grow" inputmode="decimal" value="${g1(target)}" aria-label="Scale reading after this pour, grams"><span class="unit">g</span></div></label>
        ${scaleFill('mix-reading')}
        <button class="btn primary giant" data-act="record" data-i="${cur}">Record</button>
      </div>`;
    } else if (isAliquotCup(cup)) {
      current = `${aliquotCard(s, cup)}<div class="card done-card">${cupReadingBlockLite(s, cup)}
        <div class="row"><button class="btn primary grow" data-act="toTaste">Taste</button><button class="btn small ghost" data-act="restart">Restart mix</button></div></div>${cupChangesCard(s, cup)}`;
    } else {
      const m = ev.masses;
      const oc = outputCup(cup);
      simpleDone = true;
      current = `${oc ? titrationCard(s, cup) : ''}${standardsCard(s, cup)}
        <div class="row mixnext"><button class="btn primary grow" data-act="toTaste">Taste</button></div>`;
      moreBody = `${oc ? `<div class="card"><h3 style="margin-top:0">Where the liquid went</h3>${flowSVG(s, cup)}</div>` : ''}${resultCard(s, cup)}<div class="card done-card">
        <h2 style="margin-top:0">${esc(cup.label)} is mixed</h2>
        <dl class="kv"><dt>Cup mass from logged pours</dt><dd>${g1(m.modelMass)} g</dd>
        ${m.perFraction.filter((p) => p.selected > 0).map((p) => `<dt>${esc(p.id)} in cup</dt><dd>${g2(p.selected)} g</dd>`).join('')}
        <dt>Bypass water</dt><dd>${g1(m.bypassGrams)} g</dd></dl>
        ${reserved.length ? `<p style="margin-top:10px">${reserved.map((p) => `<span class="reserve" style="--frac:${fracColor(s, p.id)}"><span class="sw" aria-hidden="true"></span>${esc(p.id)} reserved ${g2(p.reserved)} g</span>`).join(' ')}</p>` : ''}
        <label class="field"><span>Weighed the served cup separately? (optional)</span><input inputmode="decimal" data-field="finalMass" value="${cup.measuredFinalMass ? cup.measuredFinalMass.valueGrams : ''}" placeholder="grams"></label>
        ${m.finalMassStatus === 'discrepancy' || (m.finalMassStatus || '').startsWith('reconciled') ? reconcileBox(m, cup) : ''}
        ${m.finalMassStatus === 'consistent' ? '<p class="small"><span class="tag measured">consistent</span> The weighed cup matches the logged pours.</p>' : ''}
        ${cupReadingBlock(s, cup, ev)}
        <div class="row"><button class="btn primary grow" data-act="toTaste">Taste</button><button class="btn small ghost" data-act="restart">Restart mix</button></div>
      </div>${cupChangesCard(s, cup)}${oc ? titrationNumbers(s, cup) + titrationLab(s, cup) : ''}${labMode() ? dilutionLab(s, cup) : `<details class="sec"><summary>Dilution lab</summary><div class="body nopad">${dilutionLab(s, cup)}</div></details>`}${recsCard(s, cup)}${positionCard(s, cup, C.cupInputFromSession(s, cup.id), { compact: true })}${pourCard(s)}`;
    }
    const head = simpleDone ? `<h1>Mix</h1>${cupSel}${current}<details class="sec more"><summary>More detail</summary><div class="body nopad">${rack(s, 'mix', cup)}${r2Card}${moreBody}`
      : `<h1>Mix</h1>${cupSel}${rack(s, 'mix', cup)}${r2Card}${current}`;
    return `${head}
      <div class="card"><h3 style="margin-top:0">Pour order</h3>${steps.map((x, k) => `<div class="mixstep ${x.done ? 'done' : k === cur ? 'now' : ''}">
        <span class="i"><span class="sw${x.kind === 'fraction' ? '' : ' water'}" style="background:${x.kind === 'fraction' ? fracColor(s, x.ref) : 'var(--water)'}" aria-hidden="true"></span>${x.done ? '✓' : k + 1}</span><span>${esc(fracName(x.label))}${x.done && x.logged.readingDiscrepancyGrams ? ` <span class="tag warn">reading off by ${g1(x.logged.readingDiscrepancyGrams)} g</span>` : ''}</span>
        <span class="t">${x.done ? g1(x.logged.actualGrams) + ' g' : g1(x.target) + ' g'}<small>${(() => { if (!x.done || x.kind !== 'fraction') return `scale ${g1(x.cumulative)}`; const a = sum(cup.allocations.filter((q) => q.fractionId === x.ref).map((q) => q.grams)); return Math.abs(a - x.logged.actualGrams) > 0.05 ? `edited to ${g1(a)} g` : `scale ${g1(x.cumulative)}`; })()}</small></span></div>`).join('')}
        ${cup.bypass.length && cup.blendedAt ? `<details class="sec"><summary>Bypass temperatures (optional)</summary><div class="body">${cup.bypass.map((b) => `<label class="field"><span>${esc(b.label)} measured °C</span><input inputmode="decimal" data-field="bypassTemp" data-id="${esc(b.id)}" value="${isNum(b.tempC) ? b.tempC : ''}"></label>`).join('')}</div></details>` : ''}
      </div>
      ${planEditor}
      ${!s.cups.some((c) => c.steps.length) ? designerCard(s) : ''}
      <div class="card"><h3 style="margin-top:0">Fractions (g)</h3>
        <table class="cmp"><thead><tr><th></th><th>Collected</th><th>Taken out</th><th>In cups</th><th>Left</th></tr></thead><tbody>${fractionRows}</tbody></table>
        <details class="sec"><summary>Log a sample, spill or discard</summary><div class="body">
          ${s.fractions.filter((f) => f.collected).map((f) => `<div class="row" style="margin:6px 0"><span style="width:28px"><b>${esc(f.id)}</b></span><input id="tx-g-${esc(f.id)}" class="grow" inputmode="decimal" placeholder="g" aria-label="${esc(f.id)} grams removed" style="max-width:110px">
            <button class="btn small" data-act="txn" data-type="sample" data-frac="${esc(f.id)}">Sample</button><button class="btn small" data-act="txn" data-type="loss" data-frac="${esc(f.id)}">Spill</button><button class="btn small" data-act="txn" data-type="loss" data-reason="discard" data-frac="${esc(f.id)}">Discard</button></div>`).join('')}
        </div></details>
      </div>${simpleDone ? '</div></details>' : ''}
      `;
  }
  /** Measured strength on the mixed card: the R2 reading if there is one, an offer to take one, or "unknown". */
  function cupReadingBlock(s, cup, ev) {
    const mc = ev.measuredCup;
    const check = C.refractometerCheck(ev);
    if (mc) {
      const u = cup.measuredCupTds.reading ? C.refractometerSummary(cup.measuredCupTds.reading.tdsPercent).uncertaintyPercent : C.R2.accuracyPercent;
      const dEy = C.extractionUncertainty(u, ev.masses.finalMass, gramsOf(s.dose));
      return `<div class="measured-line"><p><span class="tag measured">measured</span> <b>${mc.cupTdsPercent.toFixed(2)} % TDS</b> at <b>${mc.servedYieldPercent.toFixed(1)} %</b> extraction${isNum(dEy) ? ` <span class="muted">± ${dEy.toFixed(1)}</span>` : ''}</p>
        <p class="small muted">${readingText(cup.measuredCupTds)}${cup.measuredCupTds.instrument ? `, ${esc(cup.measuredCupTds.instrument)}` : ''}. <button class="linkish" data-act="r2Open" data-kind="cup" data-id="${cup.id}">Edit</button></p>
        ${check ? `<p class="small">${esc(check.message)}</p>` : ''}</div>`;
    }
    if (ev.mode === 'measured' && ev.strength) {
      const dEy = C.extractionUncertainty(C.R2.accuracyPercent, ev.masses.finalMass, gramsOf(s.dose));
      return `<div class="measured-line"><p><span class="tag measured">from fraction readings</span> <b>${ev.strength.cupTdsPercent.toFixed(2)} % TDS</b> at <b>${ev.strength.servedYieldPercent.toFixed(1)} %</b> extraction${isNum(dEy) ? ` <span class="muted">± ${dEy.toFixed(1)}</span>` : ''}</p>
        ${r2Device() ? `<button class="btn block" data-act="r2Open" data-kind="cup" data-id="${cup.id}" style="margin:6px 0 10px">Read the cup too (checks the fractions)</button>` : ''}</div>`;
    }
    return `<p class="small muted">Measured strength: <b>unknown</b> until you read the cup (see above).</p>`;
  }
  function reconcileBox(m, cup) {
    const heavier = m.discrepancyGrams > 0;
    const opts = heavier ? [['unlogged-water', 'Water I didn’t log']] : [['cup-loss', 'Coffee spilled from the cup'], ['evaporation', 'Evaporation (water only)']];
    opts.push(['scale-error', 'Scale / tare error — trust the logged pours']);
    return `<div class="banner ${m.finalMassStatus === 'discrepancy' ? 'error' : 'warn'}" role="alert">Weighed ${g1(m.measuredFinalMass)} g vs logged ${g1(m.modelMass)} g (${m.discrepancyGrams > 0 ? '+' : ''}${g1(m.discrepancyGrams)} g).
      ${m.finalMassStatus === 'discrepancy' ? 'Strength stays blocked until you say why.' : `Reconciled as: <b>${esc(cup.reconciliation.type)}</b>.`}
      <div class="chips" style="margin-top:8px">${opts.map(([t, l]) => `<button class="chip" data-act="reconcile" data-type="${t}" aria-pressed="${cup.reconciliation && cup.reconciliation.type === t}">${l}</button>`).join('')}</div></div>`;
  }

  // ---- Taste
  function tasteCard(key, opts) {
    const t = tasteDraft(key);
    const nDesc = t.descriptors.length;
    const adv = !opts.attrs && state.settings.sensory === 'advanced';
    const scale = (list, kind, vals, store) => list.map(([a, l]) => `<div class="attr"><div class="name"><span>${l}</span><span class="num">${isNum(store[a]) ? store[a] : ''}</span></div>
        <div class="scale5${vals.length === 5 ? ' q' : ''}" role="group" aria-label="${l} ${kind === 'qual' ? 'quality' : 'intensity'}">${vals.map((v) => `<button data-act="${kind}" data-key="${key}" data-attr="${a}" data-v="${v}" aria-pressed="${store[a] === v}" aria-label="${l} ${v}">${v}</button>`).join('')}</div></div>`).join('');
    return `<div class="card taste now"><div class="tastehead"><h3>${opts.title}</h3>${opts.sub ? `<span class="small muted">${opts.sub}</span>` : ''}</div>
      <div class="row smode"><span class="small muted grow">How strong is each? 0 is none, 5 is very strong. Tap again to clear.</span>${opts.attrs ? '' : `<button class="btn small ghost" data-act="smode">${adv ? 'Quick' : 'More attributes'}</button>`}</div>
      ${scale(opts.attrs || ATTRS, 'int', [0, 1, 2, 3, 4, 5], t.intensity)}
      ${adv ? `${scale(ATTRS_ADV, 'int', [0, 1, 2, 3, 4, 5], t.intensity)}<p class="small muted">How pleasant is it? 1 unpleasant, 3 neutral, 5 very pleasant. This is separate from how strong it is.</p>${scale(QUALITY, 'qual', [1, 2, 3, 4, 5], t.quality)}` : ''}
      <div class="liking"><p class="name"><span>How much do you like it?</span><span class="num">${isNum(t.liking) ? `${t.liking}, ${LIKING[t.liking - 1]}` : ''}</span></p>
      <div class="scale9" role="group" aria-label="Overall liking 1 to 9">${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((v) => `<button data-act="like" data-key="${key}" data-v="${v}" aria-pressed="${t.liking === v}" aria-label="${v}, ${LIKING[v - 1]}">${v}</button>`).join('')}</div>
      <div class="ends" aria-hidden="true"><span>dislike extremely</span><span>like extremely</span></div></div>
      <details class="sec mini"><summary>Descriptors, notes and temperature <span class="small muted">${nDesc ? `${nDesc} chosen` : 'optional'}</span></summary><div class="body">
        ${(opts.quick ? DESC_GROUPS.filter(([g]) => g === 'Orange' || g === 'Off-notes') : DESC_GROUPS).map(([g, ds]) => `<p class="small muted dgroup">${g}</p><div class="chips">${ds.map((d) => `<button class="chip" data-act="desc" data-key="${key}" data-v="${esc(d)}" aria-pressed="${t.descriptors.includes(d)}">${esc(d)}</button>`).join('')}</div>`).join('')}
        <p class="small muted">Words describe what you taste; they do not identify compounds.</p>
        ${t.descriptors.filter((d) => !DESCRIPTORS.includes(d)).length ? `<div class="chips">${t.descriptors.filter((d) => !DESCRIPTORS.includes(d)).map((d) => `<button class="chip" data-act="desc" data-key="${key}" data-v="${esc(d)}" aria-pressed="true">${esc(d)}</button>`).join('')}</div>` : ''}
        <label class="field"><span>Your own words (comma separated)</span><input id="desc-${key}" placeholder="e.g. Italian plum, cola"></label>
        <label class="field"><span>Notes</span><textarea data-field="taste" data-key="${key}" data-f="note">${esc(t.note || '')}</textarea></label>
        <label class="field"><span>Measured cup temperature (°C)</span><input inputmode="decimal" data-field="taste" data-key="${key}" data-f="measuredTempC" value="${esc(t.measuredTempC)}"></label>
      </div></details>
      <div class="row"><button class="btn primary grow" data-act="saveTaste" data-key="${key}" ${opts.data}>${opts.data.includes('data-edit') ? 'Save changes' : 'Save tasting'}</button>${opts.data.includes('data-edit') ? '<button class="btn ghost" data-act="tasteEditCancel">Cancel</button>' : ''}</div></div>`;
  }
  /** One-line tasted-vs-expected summary under a saved tasting (hidden in blind trials until the key is revealed). */
  /** After saving: the same coffee's previous tasting at the same temperature — your own observation, not a prediction. */
  function vsLastTastingLine(s, c, t) {
    const bean = (s.bean && s.bean.name || '').trim().toLowerCase();
    if (!bean) return '';
    const prev = state.sessions.filter((x) => x.id !== s.id && x.createdAt < s.createdAt && (x.bean && x.bean.name || '').trim().toLowerCase() === bean)
      .sort((a, b) => b.createdAt - a.createdAt)
      .map((x) => ({ x, tt: x.tastings.filter((q) => q.cupId && !q.fractionId && q.round === t.round).sort((a, b) => b.at - a.at)[0] }))
      .find((o) => o.tt);
    if (!prev) return `<p class="small muted">First tasting of ${esc(s.bean.name)} at ~${t.round} °C in your journal.</p>`;
    const q = prev.tt; const diffs = [];
    if (isNum(t.liking) && isNum(q.liking)) diffs.push(`liking ${q.liking} → <b>${t.liking}</b>`);
    for (const [k, l] of ATTRS) if (isNum(t.intensity[k]) && isNum(q.intensity[k]) && t.intensity[k] !== q.intensity[k]) diffs.push(`${l.split(' ')[0].toLowerCase()} ${q.intensity[k]} → ${t.intensity[k]}`);
    return `<p class="small">Your last ${esc(s.bean.name)} at ~${t.round} °C (${when(prev.x.createdAt)}): ${diffs.length ? diffs.join(', ') : 'same scores'}. One comparison is an observation, not yet a finding.</p>`;
  }
  function viewTaste() {
    const s = active() || (state.journalId && byId(state.journalId));
    if (!s) return `<h1>Taste</h1><div class="empty-state"><p>Nothing to taste yet. Mix a cup first, or open a brew from the journal.</p><button class="btn" data-act="tab" data-v="brew">Go to Brew</button></div>`;
    const blind = s.cups.filter((c) => c.code).length > 1;
    const baseRounds = (recipeById(s.recipe.id) || {}).tasteAtC || [60, 45];
    const had = s.tastings.filter((t) => t.cupId).map((t) => (t.roundLabel === 'room' ? 'room' : t.round)).filter((x) => x !== null && x !== undefined);
    const rounds = [...new Set([...baseRounds, ...had, ...((state.extraRounds || {})[s.id] || [])])].sort((a, b) => (a === 'room' ? 1 : b === 'room' ? -1 : b - a));
    const done = (cupId, r) => s.tastings.filter((t) => t.cupId === cupId && (r === 'room' ? t.roundLabel === 'room' : t.round === r && t.roundLabel !== 'room'));
    const curState = (c) => { try { return LB.cupStates(s, c.id, { model: false }).current; } catch (e) { return null; } };
    const cupName = (c) => (blind && c.code ? `Cup ${c.code}` : c.label);
    const orderIds = s.experiment && s.experiment.tastingOrder ? s.experiment.tastingOrder : s.cups.map((c) => c.id);
    const cups = [...orderIds.map((id) => s.cups.find((c) => c.id === id)).filter(Boolean), ...s.cups.filter((c) => !orderIds.includes(c.id))];
    const coded = cups.filter((c) => c.code);
    let html = `<h1>Taste</h1>${blind ? '<div class="banner">Blind trial: cups are shown by code only, in a randomised order. The key is revealed after you record a preference.</div>' : ''}`;
    for (const r of rounds) {
      const rl = r === 'room' ? 'room temperature' : `~${r} °C`;
      html += `<h2>${r === 'room' ? 'At room temperature' : `Around ${r} °C`}</h2>`;
      for (const c of cups) {
        const d = done(c.id, r);
        if (!c.blendedAt) { html += `<p class="muted">${esc(cupName(c))} is not mixed yet.</p>`; continue; }
        const cs = curState(c); const changed = cs && cs.index > 0 && d.length && d[d.length - 1].stateId !== cs.id;
        const card = (k, title) => tasteCard(k, { title, sub: c.blendedAt ? `<span data-tick="since" data-t="${c.blendedAt}">${Math.round((now() - c.blendedAt) / 60000)}</span> min since blending` : '', data: `data-cup="${c.id}" data-round="${r}"` });
        html += d.length ? `<div class="card saved"><p class="savedhead"><b>${esc(cupName(c))}</b> <span class="tag measured">saved</span></p><p>${d.map((t) => `liking ${t.liking ?? '–'}${isNum(t.measuredTempC) ? ` at ${t.measuredTempC} °C` : ''}${t.descriptors.length ? `, ${esc(t.descriptors.join(', '))}` : ''} <button class="btn small ghost" data-act="tasteEdit" data-tid="${t.id}" data-sid="${s.id}">Edit</button>`).join('; ')}</p>${blind ? '' : vsLastTastingLine(s, c, d[d.length - 1])}</div>`
          + (state.tasteEdit && d.some((t) => t.id === state.tasteEdit) ? tasteCard(`edit-${state.tasteEdit}`, { title: 'Edit tasting', sub: '', data: `data-edit="${state.tasteEdit}" data-sid="${s.id}"` }) : '')
          + (changed ? card(`${c.id}-${r}-${cs.id}`, `${esc(cupName(c))} at ${rl}, after ${esc(cs.label.toLowerCase())}`) : '')
          : card(`${c.id}-${r}`, `${esc(cupName(c))} at ${rl}`);
      }
      if (blind && coded.every((c) => done(c.id, r).length)) {
        const p = s.preferences.find((x) => (r === 'room' ? x.roundLabel === 'room' : x.round === r) && (!x.codes || x.codes.some((k) => coded.some((c) => c.id === k.cupId))));
        html += p ? `<div class="card">Preferred at ${r === 'room' ? 'room temperature' : `~${r} °C`}: <b>${p.preferredCupId ? esc(cupName(s.cups.find((c) => c.id === p.preferredCupId))) : 'no preference'}</b><br><span class="small muted">Key: ${coded.map((c) => `${esc(c.code)} = ${esc(c.condition || c.label)}`).join(' · ')}</span></div>`
          : `<div class="card"><h3 style="margin-top:0">Which did you prefer at ${r === 'room' ? 'room temperature' : `~${r} °C`}?</h3><div class="row">${coded.map((c) => `<button class="btn grow" data-act="prefer" data-round="${r}" data-cup="${c.id}">${esc(cupName(c))}</button>`).join('')}<button class="btn ghost" data-act="prefer" data-round="${r}" data-cup="">No preference</button></div></div>`;
      }
    }
    html += `<div class="row rounds"><span class="small muted">Taste at another temperature:</span>${[60, 50, 40].filter((r) => !rounds.includes(r)).map((r) => `<button class="btn small" data-act="addRound" data-v="${r}">${r} °C</button>`).join('')}${rounds.includes('room') ? '' : '<button class="btn small" data-act="addRound" data-v="room">Room</button>'}
      <input id="round-c" inputmode="decimal" placeholder="°C" aria-label="Other temperature" style="max-width:64px"><button class="btn small" data-act="addRound" data-v="custom">Add</button></div>`;
    html += `<details class="sec"><summary>Taste a single fraction</summary><div class="body"><p class="small muted">Removing a sample changes the inventory, so log the grams.</p>
      ${s.fractions.filter((f) => f.collected).map((f) => `<div class="row" style="margin:6px 0"><span style="width:28px"><b>${esc(f.id)}</b></span><input id="fs-g-${esc(f.id)}" inputmode="decimal" placeholder="g removed" style="max-width:120px"><button class="btn small" data-act="sampleFrac" data-frac="${esc(f.id)}">Log sample</button></div>`).join('')}
      ${s.fractions.filter((f) => f.collected).map((f) => {
        const d = s.tastings.filter((t) => t.fractionId === f.id);
        return d.length ? `<p class="small">${esc(fracName(f.label))}: ${d.map((t) => `liking ${t.liking ?? '–'}${t.descriptors.length ? ', ' + esc(t.descriptors.join(', ')) : ''}`).join(' | ')}</p>`
          : tasteCard(`frac-${f.id}`, { title: esc(fracName(f.label)), sub: 'Taste at a matched, measured temperature where safe.', data: `data-frac="${esc(f.id)}"` });
      }).join('')}
    </div></details>
    <button class="btn block" data-act="finish" style="margin-top:12px">Finish and file in Journal</button>
    <p class="small muted">Everything saves as you go. Finishing only marks the brew complete.</p>`;
    return html;
  }

  // ---- Journal
  function bestLiking(s) { const l = s.tastings.map((t) => t.liking).filter(isNum); return l.length ? Math.max(...l) : null; }
  // ---- Learn: what your own brews show, organised, without predictions
  function learnChart(L) {
    const pts = L.points;
    if (!pts.length) return '<p class="small muted">No tasted cup with an R2 reading yet: this chart only uses measured strength.</p>';
    const W = 360, H = 240, Lm = 40, Rm = 12, T = 14, B = 40;
    let lo = Math.min(...pts.map((p) => p.tds)), hi = Math.max(...pts.map((p) => p.tds));
    const pad = Math.max(0.05, (0.3 - (hi - lo)) / 2); lo = Math.floor((lo - pad) * 20) / 20; hi = Math.ceil((hi + pad) * 20) / 20;
    const X = (v) => Lm + (v - lo) / (hi - lo) * (W - Lm - Rm), Y = (v) => H - B - (v - 1) / 8 * (H - B - T);
    let grid = '';
    for (let v = 1; v <= 9; v += 2) grid += `<line class="lg" x1="${Lm}" x2="${W - Rm}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}"/><text class="lt" x="${Lm - 6}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${v}</text>`;
    const step = hi - lo > 0.6 ? 0.2 : 0.1;
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) grid += `<line class="lg" y1="${T}" y2="${H - B}" x1="${X(v).toFixed(1)}" x2="${X(v).toFixed(1)}"/><text class="lt" x="${X(v).toFixed(1)}" y="${H - B + 15}" text-anchor="middle">${v.toFixed(2)}</text>`;
    // jitter identical points a little so repeats stay visible
    const seen = {};
    const marks = pts.map((p) => {
      const k = `${p.tds.toFixed(2)}|${p.liking}|${p.round}`; const j = (seen[k] = (seen[k] || 0) + 1) - 1;
      const x = X(p.tds) + (p.round === 45 ? 5 : -5) + j * 4, y = Y(p.liking);
      const title = `<title>${p.tds.toFixed(2)} % TDS, liking ${p.liking} at ~${p.round} °C${p.blind ? ', blind' : ''}, ${when(p.at)}</title>`;
      return p.round === 45 ? `<rect class="lp${p.blind ? ' blind' : ''}" x="${(x - 5).toFixed(1)}" y="${(y - 5).toFixed(1)}" width="10" height="10">${title}</rect>`
        : `<circle class="lp${p.blind ? ' blind' : ''}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="5.5">${title}</circle>`;
    }).join('');
    return `<svg class="chart learnchart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Your liking against measured cup strength, ${pts.length} tastings">
      ${grid}<line class="la" x1="${Lm}" x2="${W - Rm}" y1="${H - B}" y2="${H - B}"/><line class="la" x1="${Lm}" x2="${Lm}" y1="${T}" y2="${H - B}"/>${marks}
      <text class="lx" x="${(W + Lm) / 2}" y="${H - 6}" text-anchor="middle">Cup strength, % TDS (R2)</text>
      <text class="lx" x="11" y="${(H - B + T) / 2}" text-anchor="middle" transform="rotate(-90 11 ${(H - B + T) / 2})">Your liking, 1–9</text></svg>
      <p class="small legend"><span><span class="key k-l60"></span>~60 °C</span><span><span class="key k-l45"></span>~45 °C</span><span><span class="key k-lblind"></span>filled = tasted blind</span></p>`;
  }
  /** Strength of the cup as served (after water or bloom was added) and at each tasting; aliquot cups charted on their own terms. */
  function learnOverride(s, cup) {
    let sr; try { sr = LB.cupStates(s, cup.id, { model: false }); } catch (e) { return null; }
    if (!sr || !sr.ok) return null;
    const known = (st) => st && (st.basis === 'measured' || st.basis === 'derived') && isNum(st.tdsPercent);
    const tastingTds = {};
    for (const t of s.tastings || []) if (t.cupId === cup.id && !t.fractionId) { const st = LB.stateForTasting(sr, t); tastingTds[t.id] = known(st) ? st.tdsPercent : null; }
    const aliquot = isAliquotCup(cup); const changed = (cup.mods || []).length > 0;
    if (!changed && !aliquot) return { tastingTds };
    const cur = sr.current;
    return { tds: known(cur) ? cur.tdsPercent : null, delivered: known(cur) && !aliquot ? cur.beverageYieldPercent : null, changed, aliquot, tastingTds, from: aliquot ? 'aliquot' : 'cup-after-changes' };
  }
  function viewLearn() {
    const L = C.learningSummary(state.sessions, { bean: state.learnBean, cupOverride: learnOverride });
    const seg = journalSeg();
    if (!L.ok) return `<h1>Journal</h1>${seg}<div class="empty-state"><p>Nothing to learn from yet. Brew a coffee, read the cup with the R2 and taste it; brews of the same coffee are compared here.</p></div>${targetsCard()}`;
    const f1 = (v, d = 1) => (isNum(v) ? v.toFixed(d) : '—');
    const n = L.next;
    const nextBtn = n.kind === 'repeat' ? `<button class="btn primary" data-act="repeatBrew" data-id="${esc(n.sessionId)}">Repeat that brew</button>`
      : (n.kind === 'strength' || n.kind === 'confirm') ? `<button class="btn" data-act="repeatBrew" data-id="${esc(L.records.at(-1).sessionId)}">Repeat the latest brew</button><p class="small muted">Then, before mixing, open <b>Design tasting cups from this brew</b> on Mix.</p>` : '';
    const ch = L.changes;
    const outRows = ch ? [['Strength, % TDS', ch.previous.tds, ch.latest.tds, 2], ['Delivered yield, %', ch.previous.delivered, ch.latest.delivered, 1], ['Recovered yield, %', ch.previous.recovered, ch.latest.recovered, 1],
      ['Liking ~60 °C', avgRound(ch.previous, 60), avgRound(ch.latest, 60), 1], ['Liking ~45 °C', avgRound(ch.previous, 45), avgRound(ch.latest, 45), 1],
      ...[['sweetness', 'Sweetness'], ['clarity', 'Clarity'], ['juiciness', 'Juicy acidity'], ['body', 'Body']].map(([k, l]) => [l, avgAttr(ch.previous, k), avgAttr(ch.latest, k), 1])]
      .filter((r) => isNum(r[1]) || isNum(r[2])) : [];
    const same = ch ? L.keys.filter(([k]) => !ch.keys.some((c) => c.key === k)).map(([, l]) => l.replace(/ \(.*\)/, '').toLowerCase()) : [];
    const evidence = L.findings.map((f) => `<tr><td>${esc(f.label)}: ${esc(String(f.a.value))} → ${esc(String(f.b.value))}</td><td>${f.a.n} / ${f.b.n}</td><td>${f1(f.a.liking)} → <b>${f1(f.b.liking)}</b></td><td>${f1(f.a.tds, 2)} → ${f1(f.b.tds, 2)}</td><td><span class="tag ${f.level === 'repeated' ? 'measured' : f.level === 'single observation' ? 'warn' : 'missing'}">${esc(f.level)}</span></td></tr>`).join('');
    const blindByVar = {};
    for (const b of L.blind) { const k = b.variable; (blindByVar[k] = blindByVar[k] || []).push(b); }
    const blindLines = Object.entries(blindByVar).map(([v, bs]) => {
      const wins = {}; for (const b of bs) if (b.winner) wins[b.winner] = (wins[b.winner] || 0) + 1;
      const top = Object.entries(wins).sort((a, b) => b[1] - a[1])[0];
      return `<li><b>${esc(v)}</b>: ${top ? `${esc(top[0])} chosen ${top[1]} of ${bs.length} times` : 'no preference given'} (${[...new Set(bs.map((b) => `~${b.round} °C`))].join(', ')}). ${bs.length >= 4 && top && top[1] / bs.length >= 0.75 ? 'Consistent across blind trials.' : 'Too few blind trials to call it a finding.'}</li>`;
    }).join('');
    const reps = L.groups.filter((g) => g.brews >= 2).map((g) => `<tr><td>${esc(groupLabel(g, L))}</td><td>${g.brews}</td><td>${f1(g.tds.mean, 2)}${isNum(g.tds.sd) ? ` ± ${g.tds.sd.toFixed(2)}` : ''}</td><td>${f1(g.liking.mean)}${isNum(g.liking.sd) ? ` ± ${g.liking.sd.toFixed(1)}` : ''}</td></tr>`).join('');
    return `<h1>Journal</h1>${seg}
      <label class="field"><span>Coffee</span><select data-field="learnBean">${L.beans.map((b) => `<option value="${esc(b.name)}"${b.name === L.bean ? ' selected' : ''}>${esc(b.name)} (${b.brews} brew${b.brews === 1 ? '' : 's'})</option>`).join('')}</select></label>
      <p class="small muted">${L.counts.brews} brew${L.counts.brews === 1 ? '' : 's'}, ${L.counts.cups} cup${L.counts.cups === 1 ? '' : 's'}: ${L.counts.measured} read with the R2, ${L.counts.tasted} tasted. Strength and yields here come from R2 readings only, never from the model.</p>
      <div class="card next-exp"><h3 style="margin-top:0">Next experiment</h3><p>${esc(n.text)}</p>${nextBtn}</div>
      <div class="card"><h3 style="margin-top:0">Your liking against measured strength</h3>${learnChart(L)}
        ${L.counts.unplotted ? `<p class="small muted">${L.counts.unplotted} tasted cup${L.counts.unplotted === 1 ? ' has' : 's have'} no known strength and ${L.counts.unplotted === 1 ? 'is' : 'are'} not plotted.</p>` : ''}
        <p class="small muted">Each tasting is placed at the strength of the cup when you tasted it, including water or bloom added after mixing.${L.counts.aliquots ? ` ${L.counts.aliquots} test portion${L.counts.aliquots === 1 ? ' is' : 's are'} charted but kept out of the brew comparisons.` : ''}</p>
        <p class="small muted">Higher strength is not assumed to be better: where your liking peaks is what this shows, once there are enough cups.</p></div>
      ${ch ? `<div class="card"><h3 style="margin-top:0">What changed since the previous brew</h3>
        <table class="cmp"><thead><tr><th></th><th>${when(ch.previous.at)}</th><th>${when(ch.latest.at)}</th></tr></thead><tbody>
        ${ch.keys.map((k) => `<tr class="changed"><td>${esc(k.label)}</td><td>${esc(String(k.from ?? '—'))}</td><td><b>${esc(String(k.to ?? '—'))}</b></td></tr>`).join('') || '<tr><td colspan="3" class="small">No setting changed: a repeat.</td></tr>'}
        ${outRows.map((r) => `<tr><td>${r[0]}</td><td>${f1(r[1], r[3])}</td><td>${f1(r[2], r[3])}</td></tr>`).join('')}</tbody></table>
        ${same.length ? `<p class="small muted">Unchanged: ${esc(same.join(', '))}.</p>` : ''}
        ${ch.keys.length > 1 ? '<p class="small">More than one setting changed, so a difference can’t be put down to any one of them.</p>' : ''}</div>` : ''}
      <div class="card"><h3 style="margin-top:0">Evidence so far</h3>
        ${evidence ? `<table class="cmp evid"><thead><tr><th>One change</th><th>Brews</th><th>Liking</th><th>TDS</th><th>Status</th></tr></thead><tbody>${evidence}</tbody></table>
          <p class="small muted">Only pairs of settings that differ in exactly one way are compared. <b>Single observation</b>: one brew on a side. <b>Repeated</b>: both sides brewed at least twice and the difference is larger than their spread.</p>`
          : '<p class="small">No two brews of this coffee differ in exactly one setting yet.</p>'}
        ${blindLines ? `<h3>Blind pairs from one extraction</h3><ul class="small">${blindLines}</ul>` : ''}
        ${reps ? `<h3>Repeated brews</h3><table class="cmp"><thead><tr><th>Settings</th><th>Brews</th><th>TDS</th><th>Liking</th></tr></thead><tbody>${reps}</tbody></table><p class="small muted">Mean ± SD across brews of the same settings: how consistent your brewing is.</p>` : ''}
      </div>
      ${preferencesCard(L.bean)}${calibrationCard(L.bean)}${targetsCard()}`;
  }
  function avgRound(rec, round) { const v = (rec.byRound[round] || []).map((t) => t.liking).filter(isNum); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; }
  function avgAttr(rec, k) { const v = rec.tastings.map((t) => t.intensity[k]).filter(isNum); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; }
  function groupLabel(g, L) {
    // what sets this group apart from the others of the same coffee
    const diffKeys = L.keys.filter(([k]) => L.groups.some((o) => String(o.settings[k]) !== String(g.settings[k])));
    return diffKeys.length ? diffKeys.map(([k, l]) => `${l.replace(/ \(.*\)/, '')} ${g.settings[k]}`).join(', ') : 'Your usual settings';
  }
  function journalSeg() {
    return `<div class="seg jseg" role="group" aria-label="Journal view"><button data-act="jview" data-v="brews" aria-pressed="${state.journalView !== 'learn'}">Brews</button><button data-act="jview" data-v="learn" aria-pressed="${state.journalView === 'learn'}">Learn</button></div>`;
  }
  function viewJournal() {
    if (state.importPreview) return viewImport();
    if (state.compare) return viewCompare();
    if (state.edit) return viewEdit(byId(state.edit.sid));
    if (state.journalId) return viewEntry(byId(state.journalId));
    if (state.journalView === 'learn') return viewLearn();
    const all = [...state.sessions].sort((a, b) => b.createdAt - a.createdAt);
    const q = state.jq || {};
    const fq = { text: q.text || '', bean: q.bean || '', tag: q.tag || '', starred: !!q.starred, dripper: q.dripper || '', grinder: q.grinder || '', water: q.water || '',
      tdsMin: parseNum(q.tdsMin), tdsMax: parseNum(q.tdsMax), likingMin: parseNum(q.likingMin) };
    const filtering = Object.entries(fq).some(([k, v]) => (typeof v === 'string' ? v.trim() : v === true || isNum(v)));
    const list = filtering ? LB.journalFilter(all, fq) : all;
    const fac = LB.journalFacets(all);
    const sel = (k, label, opts) => `<label class="field"><span>${label}</span><select data-field="jq" data-k="${k}"><option value="">any</option>${opts.map((o) => `<option${o === q[k] ? ' selected' : ''}>${esc(o)}</option>`).join('')}</select></label>`;
    const inp = (k, label, ph = '') => `<label class="field"><span>${label}</span><input inputmode="decimal" data-field="jq" data-k="${k}" value="${esc(q[k] || '')}" placeholder="${ph}"></label>`;
    const search = all.length ? `<div class="jsearch"><input type="search" data-field="jq" data-k="text" value="${esc(q.text || '')}" placeholder="Search beans, notes, tags, descriptors" aria-label="Search the journal">
      <details class="sec mini"><summary>Filters${filtering ? ` <span class="small muted">${list.length} of ${all.length}</span>` : ''}</summary><div class="body">
        <div class="grid2">${sel('bean', 'Bean', fac.beans)}${sel('tag', 'Tag', fac.tags)}</div>
        <div class="grid2"><label class="field"><span>Dripper</span><input data-field="jq" data-k="dripper" value="${esc(q.dripper || '')}"></label><label class="field"><span>Grinder or setting</span><input data-field="jq" data-k="grinder" value="${esc(q.grinder || '')}"></label></div>
        <div class="grid3">${inp('tdsMin', 'TDS from %')}${inp('tdsMax', 'to %')}${inp('likingMin', 'Liking ≥')}</div>
        <div class="grid2"><label class="field"><span>Water</span><input data-field="jq" data-k="water" value="${esc(q.water || '')}"></label><label class="field check"><span>Starred only</span><input type="checkbox" data-field="jq" data-k="starred" ${q.starred ? 'checked' : ''}></label></div>
        </div></details>${filtering ? `<p class="small">${list.length} of ${all.length} brews shown <button class="btn small ghost" data-act="jqClear">Clear search and filters</button></p>` : ''}</div>` : '';
    const stale = !state.settings.lastBackupAt || (now() - state.settings.lastBackupAt > 7 * 864e5 && list.some((s) => s.updatedAt > state.settings.lastBackupAt));
    return `<div class="jhead"><h1>Journal</h1><span class="jtoggles"><button class="btn small ${state.settings.compete ? 'primary' : 'ghost'} labtoggle" data-act="competeToggle" aria-pressed="${!!state.settings.compete}">Compete</button><button class="btn small ${labMode() ? 'primary' : 'ghost'} labtoggle" data-act="labToggle" aria-pressed="${labMode()}">Lab mode</button></span></div>${all.length ? journalSeg() : ''}${search}
      ${state.saveError ? `<div class="banner error">Saving failed: ${esc(state.saveError)}. Export a backup now.</div>` : ''}
      ${list.length && stale ? `<div class="banner warn"><span>Your journal lives only on this phone.</span> <button class="btn small" data-act="exportJSON">Export backup</button></div>` : ''}
      ${all.length >= 2 && !filtering ? '<div class="row listtools"><button class="btn small ghost" data-act="compare">Compare the last two</button></div>' : ''}
      <input type="file" id="import-file" accept="application/json,.json" class="sr" aria-hidden="true" tabindex="-1">
      <div class="entries">${list.length ? list.map((s) => { const e = sessionEstimate(s); const l = bestLiking(s); return `<button class="entry" data-act="openEntry" data-id="${s.id}">
        <span class="t">${s.starred ? '★ ' : ''}${esc(s.bean.name || 'Unnamed bean')}</span><span class="like">${isNum(l) ? `♥ ${l}` : ''}</span>
        <span class="s">${when(s.createdAt)}, ${esc(s.recipe.name.split(' ')[0])}${s.experiment ? ', experiment' : ''}${(s.tags || []).length ? `, ${esc(s.tags.join(', '))}` : ''}${s.status !== 'complete' ? ` <span class="status">${esc(s.status)}</span>` : ''}</span>
        <span class="stdline">${stdLine(s)}</span></button>`; }).join('') : filtering ? '<div class="empty-state"><p>No brews match these filters.</p></div>' : '<div class="empty-state"><p>No brews yet. Your first one will appear here as soon as you start it.</p></div>'}</div>
      <details class="sec"><summary>Backup and files</summary><div class="body">
        <p class="small muted">A backup is one JSON file with every brew, its edit history, your targets and saved recipes, and a checksum. CSV is for spreadsheets: one row per fraction, or one row per cup.</p>
        <div class="row"><button class="btn small" data-act="exportJSON">Export JSON</button><button class="btn small" data-act="exportCSV">Export CSV</button><button class="btn small" data-act="exportCups">Cups CSV</button><button class="btn small" data-act="importPick">Import</button><button class="btn small ghost" data-act="exportDict">CSV column guide</button><button class="btn small ghost" data-act="help">How it works</button></div>
      </div></details>
      ${state.legacy.length ? `<details class="sec"><summary>Archived legacy records (${state.legacy.length})</summary><div class="body"><p class="small muted">Imported verbatim from a non-ALIQUOT file (e.g. FRACT Lab). Nothing was converted or dropped; they are included in every backup.</p>
        ${state.legacy.map((l) => `<p class="small">${esc(l.fileName || 'file')}, ${when(l.importedAt)}</p>`).join('')}</div></details>` : ''}
      <p class="small muted">Saved ${storageMode === 'indexeddb' ? 'in this phone’s app database' : 'in browser fallback storage, which is less durable'}${state.persisted ? ', protected from automatic clearing' : ''}.</p>
      <p class="small muted version">This is ALIQUOT ${esc(APP_VERSION)}.</p>`;
  }
  function viewImport() {
    const p = state.importPreview;
    if (!p.ok) return `<h1>Import</h1><div class="banner error"><b>Nothing was imported.</b><ul>${p.problems.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div><button class="btn" data-act="importCancel">Back</button>`;
    return `<h1>Import — dry run</h1><div class="card"><dl class="kv">
      ${p.legacyOnly ? '<dt>Format</dt><dd>not ALIQUOT</dd>' : `<dt>From</dt><dd>${esc(p.edition || '')} ${esc((p.exportedAt || '').slice(0, 10))}</dd>`}
      <dt>New brews</dt><dd>${p.merge.add.length}</dd><dt>Already here (identical)</dt><dd>${p.merge.skip.length}</dd>
      <dt>Same id, different content</dt><dd>${p.merge.conflicts.length}</dd><dt>Legacy records to archive</dt><dd>${p.legacy.length}</dd></dl>
      ${p.merge.conflicts.length ? '<p class="small">Conflicts are imported as separate copies; nothing existing is overwritten.</p>' : ''}
      ${p.legacyOnly ? '<p class="small">This file is not an ALIQUOT export. It will be stored verbatim as an archived legacy record so nothing is lost.</p>' : ''}
      <div class="row"><button class="btn primary grow" data-act="importApply">Import</button><button class="btn" data-act="importCancel">Cancel</button></div></div>`;
  }
  function stageSummary(s) {
    return `<table class="cmp"><thead><tr><th>Stage</th><th>Water g</th><th>Hold s</th><th>Drain s</th></tr></thead><tbody>${s.stages.map((st) => { const t = C.stageTiming(st, now(), s.brewStartAt);
      return `<tr><td>${esc(st.label)}</td><td>${st.water ? g1(st.water.valueGrams) : g1(st.waterTarget) + '*'}</td><td>${isNum(t.actualHoldSec) ? Math.round(t.actualHoldSec) : '—'}</td><td>${isNum(t.drawdownSec) ? Math.round(t.drawdownSec) : '—'}</td></tr>`; }).join('')}</tbody></table>`;
  }
  function viewEntry(s) {
    if (!s) { state.journalId = null; return viewJournal(); }
    const inv = C.inventory(s);
    const cups = s.cups.map((c) => ({ c, ev: C.evaluateSessionCup(s, c.id) }));
    return `<button class="btn small ghost back" data-act="back">‹ Journal</button>
      <h1>${s.starred ? '★ ' : ''}${esc(s.bean.name || 'Unnamed bean')}</h1>
      <p class="muted small">${when(s.createdAt)}, ${esc(s.recipe.name)}${s.status !== 'complete' ? ` <span class="status">${esc(s.status)}</span>` : ''}</p>
      ${s.cups.filter((c) => c.blendedAt && !isAliquotCup(c)).map((c) => standardsCard(s, c)).join('')}
      ${(() => { const b = bestLiking(s); return isNum(b) ? `<p class="likeline">You liked it <b>${b}</b> of 9${s.tastings.length > 1 ? ` <span class="small muted">best of ${s.tastings.length} tastings</span>` : ''}</p>` : ''; })()}
      <div class="row entrytools"><button class="btn small primary" data-act="editOpen" data-id="${s.id}">Edit brew</button><button class="btn small" data-act="repeatBrew" data-id="${s.id}">Repeat this brew</button>
        ${s.status !== 'complete' ? `<button class="btn small primary" data-act="resume" data-id="${s.id}">Resume</button>` : `<button class="btn small" data-act="reopen" data-id="${s.id}">Reopen</button>`}
</div>
      <label class="field"><span>Notes</span><textarea data-field="notes" data-id="${s.id}">${esc(s.notes)}</textarea></label>
      <details class="sec more"><summary>Full record</summary><div class="body nopad">
      <div class="row entrytools"><button class="btn small" data-act="star" data-id="${s.id}">${s.starred ? 'Unstar' : 'Star recipe'}</button><button class="btn small" data-act="report" data-id="${s.id}">Report</button>
        <button class="btn small" data-act="open">Explore this brew</button><span class="grow"></span><button class="btn small ghost danger" data-act="del" data-id="${s.id}">Delete</button></div>
      ${s.fractions.some((f) => f.collected) ? rack(s, 'brew') : ''}
      ${(s.tags || []).length || s.conclusion ? `<div class="card"><p class="small">${(s.tags || []).map((t) => `<span class="tag nominal">${esc(t)}</span>`).join(' ')}</p>${s.conclusion ? `<p><b>Conclusion:</b> ${esc(s.conclusion)}</p>` : ''}</div>` : ''}
      ${(s.revisions || []).length ? `<p class="small muted">Edited ${s.revisions.length} time${s.revisions.length > 1 ? 's' : ''} after brewing. <button class="btn small ghost" data-act="editOpen" data-id="${s.id}" data-sec="history">History</button></p>` : ''}
      <div class="card"><h3 style="margin-top:0">Setup</h3><dl class="kv">${[['Origin', s.bean.origin], ['Variety', [s.bean.species, s.bean.variety].filter(Boolean).join(', ')], ['Process', s.bean.process], ['Roast', [s.bean.roastLevel, s.bean.roastDate ? `roasted ${s.bean.roastDate}` : ''].filter(Boolean).join(', ')]].filter(([, v]) => v).map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}<dt>Dose</dt><dd>${g2(s.dose.valueGrams)} g ${provTag(s.dose.provenance)}</dd>
        <dt>Grinder</dt><dd>${esc(s.equipment.grinder.name)} ${esc(s.equipment.grinder.setting)}</dd><dt>Dripper / filter</dt><dd>${esc(s.equipment.dripper)} / ${esc(s.equipment.filter)}</dd>
        <dt>Kettle</dt><dd>${isNum(s.equipment.kettleTempC.value) ? s.equipment.kettleTempC.value + ' °C' : '—'} ${provTag('nominal')}</dd><dt>Water</dt><dd>${esc([s.equipment.water, isNum(s.equipment.waterTdsPpm) ? `${s.equipment.waterTdsPpm} ppm` : ''].filter(Boolean).join(', ') || '—')}</dd>
        ${isNum(LB.daysOffRoast(s)) ? `<dt>Days off roast</dt><dd>${LB.daysOffRoast(s)}</dd>` : ''}</dl></div>
      <div class="card"><h3 style="margin-top:0">Stages</h3>${stageSummary(s)}<p class="small muted">* Recipe target; the actual water wasn't entered.</p>
        ${s.stages.every((x) => x.kind !== 'percolation') && s.fractions.some((f) => f.collected) ? `<details class="sec mini"${s.cups.some(outputCup) ? ' open' : ''}><summary>Where the liquid went</summary><div class="body">${flowSVG(s, s.cups.find(outputCup) || s.cups.find((c) => !isAliquotCup(c)) || s.cups[0])}</div></details>` : ''}</div>
      ${s.fractions.some((f) => f.collected) ? '' : '<p class="small muted">No fractions collected.</p>'}
      ${cups.map(({ c, ev }) => isAliquotCup(c) ? aliquotCard(s, c) : `<div class="card"><h3 style="margin-top:0">${esc(c.label)}${c.code ? `, code ${esc(c.code)}` : ''}${c.condition ? `, ${esc(c.condition)}` : ''}</h3><dl class="kv">
        <dt>Cup mass (logged)</dt><dd>${g1(ev.masses.modelMass)} g</dd>${ev.masses.measuredFinalMass !== null ? `<dt>Weighed</dt><dd>${g1(ev.masses.measuredFinalMass)} g · ${esc(ev.masses.finalMassStatus)}</dd>` : ''}
        <dt>Measured strength</dt><dd>${ev.measuredCup ? `${ev.measuredCup.cupTdsPercent.toFixed(2)} % ${provTag(PROV.MEASURED_TDS)}` : ev.strength && ev.mode === 'measured' ? `${pct(ev.strength.cupTdsPercent, 3)} ${provTag(ev.strength.provenance)}` : 'unknown'}</dd>
        ${c.measuredCupTds && c.measuredCupTds.reading ? `<dt>Cup reading</dt><dd class="txt">${readingText(c.measuredCupTds)}</dd>` : ''}
        ${(c.mods || []).length ? (() => { const cs = LB.cupStates(s, c.id, { model: false }).current; const k = cs.basis === 'measured' || cs.basis === 'derived'; return `<dt>As served</dt><dd>${g1(cs.massGrams)} g${k ? `, ${r2(cs.tdsPercent)} % ${basisTag(cs.basis)}` : ''} <span class="small muted">after ${c.mods.length} change${c.mods.length > 1 ? 's' : ''}</span></dd>`; })() : ''}
        ${outputCup(c) ? `<dt>Target</dt><dd>${g1(c.output.targetGrams)} g</dd>` : ''}</dl></div>`).join('')}
      ${labMode() ? ledgerCard(s) : `<details class="sec"><summary>Where every gram went</summary><div class="body nopad">${ledgerCard(s)}</div></details>`}
      ${pourCard(s)}
      ${s.cups.filter((c) => c.blendedAt && !isAliquotCup(c)).map((c) => resultCard(s, c) + ((c.mods || []).length || labMode() ? cupChangesCard(s, c, { title: `${s.cups.length > 1 ? c.label : 'The cup'} over time` }) : '')
        + (outputCup(c) ? titrationLab(s, c) : '') + (labMode() ? dilutionLab(s, c) : '') + recsCard(s, c) + positionCard(s, c, C.cupInputFromSession(s, c.id), { compact: true, research: true })).join('')}
      <div class="card"><h3 style="margin-top:0">Tasting</h3>${s.tastings.length ? s.tastings.map((t) => `<div class="tasting"><p><b>${t.fractionId ? 'Fraction ' + esc(t.fractionId) : esc((s.cups.find((c) => c.id === t.cupId) || {}).label || '')}${t.round ? ` at ~${t.round} °C` : ''}</b>${isNum(t.measuredTempC) ? ` <span class="muted">(measured ${t.measuredTempC} °C)</span>` : ''}<span class="like">${isNum(t.liking) ? `♥ ${t.liking}` : ''}</span></p>
          <p class="small muted">${[...ATTRS, ...ATTRS_ADV].map(([a, l]) => isNum(t.intensity[a]) ? `${l.toLowerCase()} ${t.intensity[a]}` : '').filter(Boolean).join(', ')}${t.quality ? `${Object.keys(t.quality).length ? '; pleasantness ' : ''}${QUALITY.filter(([q]) => isNum(t.quality[q])).map(([q, l]) => `${l.replace(' quality', '').toLowerCase()} ${t.quality[q]}/5`).join(', ')}` : ''}${t.descriptors.length ? `. ${esc(t.descriptors.join(', '))}` : ''}${t.note ? `. ${esc(t.note)}` : ''}</p>
          ${state.tasteEdit === t.id ? tasteCard(`edit-${t.id}`, { title: 'Edit tasting', sub: '', data: `data-edit="${t.id}" data-sid="${s.id}"` }) : `<p><button class="btn small ghost" data-act="tasteEdit" data-tid="${t.id}" data-sid="${s.id}">Edit</button><button class="btn small ghost" data-act="edDel" data-sid="${s.id}" data-path="${P(['tastings', { id: t.id }])}" data-label="Tasting">Delete</button></p>`}</div>`).join('') : '<p class="muted small">None recorded.</p>'}
        ${s.preferences.length ? `<p class="small">Preferences: ${s.preferences.map((p) => `~${p.round} °C → ${p.preferredCupId ? esc((s.cups.find((c) => c.id === p.preferredCupId) || {}).condition || p.preferredCupId) : 'none'}`).join('; ')}</p>` : ''}</div>
      </div></details>`;
  }
  function viewCompare() {
    const [a, b] = [...state.sessions].sort((x, y) => y.createdAt - x.createdAt).slice(0, 2);
    const row = (label, fa, fb) => `<tr><td>${label}</td><td>${fa}</td><td>${fb}</td></tr>`;
    const inv = (s, id) => { const v = C.inventory(s)[id]; return v ? g1(v.collected) : '—'; };
    const ids = [...new Set([...a.fractions, ...b.fractions].map((f) => f.id))];
    const ev = (s) => C.evaluateSessionCup(s, s.cups[0].id);
    const hold = (s, i) => { const st = s.stages[i]; if (!st) return '—'; const t = C.stageTiming(st, now(), s.brewStartAt); return isNum(t.actualHoldSec) ? Math.round(t.actualHoldSec) + ' s' : '—'; };
    return `<button class="btn small ghost back" data-act="compare">‹ Journal</button><h1>Last two brews</h1>
      <div class="card"><table class="cmp"><thead><tr><th></th><th>${when(a.createdAt)}</th><th>${when(b.createdAt)}</th></tr></thead><tbody>
      ${row('Bean', esc(a.bean.name), esc(b.bean.name))}${row('Recipe', esc(a.recipe.id), esc(b.recipe.id))}${row('Dose', g2(a.dose.valueGrams), g2(b.dose.valueGrams))}
      ${row('Grind', esc(a.equipment.grinder.setting), esc(b.equipment.grinder.setting))}
      ${ids.map((id) => row(`${id} collected`, inv(a, id), inv(b, id))).join('')}
      ${[0, 1, 2].map((i) => row(`Hold ${i + 1}`, hold(a, i), hold(b, i))).join('')}
      ${row('Cup mass', g1(ev(a).masses.modelMass), g1(ev(b).masses.modelMass))}${row('Best liking', bestLiking(a) ?? '—', bestLiking(b) ?? '—')}
      </tbody></table></div>`;
  }

  // ---- Explore sheet
  function chartSVG({ points = [], envelope = null, paths = [], xMax, yMax, xLabel, yLabel }) {
    const W = 340, H = 250, L = 48, B = 32, T = 10, R = 10;
    const X = (x) => L + (x / xMax) * (W - L - R); const Y = (y) => H - B - (y / yMax) * (H - B - T);
    const ticksX = []; for (let v = 0; v <= xMax + 1e-9; v += xMax > 20 ? 5 : 2) ticksX.push(v);
    const ticksY = []; const sy = yMax > 2 ? 0.5 : 0.25; for (let v = 0; v <= yMax + 1e-9; v += sy) ticksY.push(v);
    const rr = C.REFERENCE_REGION;
    const ref = `<rect class="ref" x="${X(rr.extractionPercent[0])}" y="${Y(rr.tdsPercent[1])}" width="${X(rr.extractionPercent[1]) - X(rr.extractionPercent[0])}" height="${Y(rr.tdsPercent[0]) - Y(rr.tdsPercent[1])}"><title>${esc(rr.label)}</title></rect>`;
    return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(yLabel)} against ${esc(xLabel)}">
      <defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="var(--scenario)" stroke-width="1" opacity=".45"/></pattern></defs>
      ${ticksX.map((v) => `<line class="grid" x1="${X(v)}" x2="${X(v)}" y1="${T}" y2="${H - B}"/><text x="${X(v)}" y="${H - B + 12}" text-anchor="middle">${v}</text>`).join('')}
      ${ticksY.map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${L - 4}" y="${Y(v) + 3}" text-anchor="end">${v.toFixed(2)}</text>`).join('')}
      <line class="axis" x1="${L}" y1="${H - B}" x2="${W - R}" y2="${H - B}"/><line class="axis" x1="${L}" y1="${T}" x2="${L}" y2="${H - B}"/>
      ${ref}
      ${envelope && envelope.length > 2 ? `<polygon class="env" points="${envelope.map((p) => `${X(p.x)},${Y(p.y)}`).join(' ')}"/>` : ''}
      ${paths.map((p) => `<polyline class="${p.cls}" points="${p.pts.map((q) => `${X(q.x)},${Y(q.y)}`).join(' ')}"><title>${esc(p.label)}</title></polyline>`).join('')}
      ${points.map((p) => `<circle class="${p.kind === 'scenario' ? 'pt-scn' : 'pt-meas'}" cx="${X(p.x)}" cy="${Y(p.y)}" r="${p.r || 5}"><title>${esc(p.label)}</title></circle>`).join('')}
      <text x="${(W + L) / 2}" y="${H - 4}" text-anchor="middle">${esc(xLabel)}</text>
      <text x="9" y="${(H - B) / 2}" text-anchor="middle" transform="rotate(-90 9 ${(H - B) / 2})">${esc(yLabel)}</text></svg>`;
  }
  // ---- how you poured (scale trace)
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
  const pourMemo = new Map();
  function pourOf(s) {
    const tr = s.scaleTrace; if (!tr || !Array.isArray(tr.samples)) return null;
    if (scale.rec && scale.rec.sessionId === s.id && scale.an) return scale.an;
    const key = `${tr.startedAt}:${tr.samples.length}`;
    const hit = pourMemo.get(s.id); if (hit && hit.key === key) return hit.an;
    const an = C.pourAnalysis(tr); pourMemo.set(s.id, { key, an }); return an;
  }
  /** Time zero, baseline, recipe plan, vessel bands and marks for the pour chart. */
  function pourChartOpts(s, an, live) {
    const st0 = s.stages[0];
    const perc = s.stages.length === 1 && st0.kind === 'percolation';
    const zeroAt = isNum(s.brewStartAt) ? s.brewStartAt : an.pours.length ? an.pours[0].startAt : an.live.at;
    const baseline = an.pouredAt(zeroAt - 500);
    const plan = []; let planEnd = 0; const rate = C.MODEL.percolation.pourRateGPerS;
    if (perc && st0.pulses) {
      const off = ((isNum(st0.events.pourStartAt) ? st0.events.pourStartAt : zeroAt) - zeroAt) / 1000;
      let prev = 0; plan.push([off, 0]);
      for (const pu of st0.pulses) { const x0 = off + pu.atSec; plan.push([x0, prev], [x0 + (pu.toGrams - prev) / rate, pu.toGrams]); prev = pu.toGrams; }
      planEnd = plan[plan.length - 1][0] + 20; plan.push([Math.max(planEnd, (st0.switchAtSec || [0]).slice(-1)[0] + 50), prev]);
    } else {
      let cum = 0; plan.push([0, 0]);
      for (const st of s.stages) {
        if (!isNum(st.events.pourStartAt) && !isNum(st.events.pourEndAt)) break;
        const x0 = ((isNum(st.events.pourStartAt) ? st.events.pourStartAt : st.events.pourEndAt) - zeroAt) / 1000;
        plan.push([x0, cum], [x0 + st.waterTarget / rate, cum + st.waterTarget]); cum += st.waterTarget; planEnd = x0 + st.waterTarget / rate + 20;
      }
    }
    const lastEv = Math.max(...s.stages.map((st) => Math.max(...[st.events.flowStopAt, st.events.valveOpenAt, st.events.pourEndAt].filter(isNum), -Infinity)));
    const lastPour = an.pours.length ? an.pours[an.pours.length - 1].endAt : zeroAt;
    const endAt = live ? Math.max(now() + 10000, zeroAt + planEnd * 1000) : Math.max(isFinite(lastEv) ? lastEv : lastPour + 15000, lastPour + 5000) + 5000;
    if (plan.length) plan.push([(endAt - zeroAt) / 1000, plan[plan.length - 1][1]]);
    const bands = [];
    if (perc) {
      const fr = stageFractions(s, st0); const sw = st0.vesselSwitches || [];
      const start = isNum(st0.events.pourStartAt) ? st0.events.pourStartAt : null;
      if (start) {
        const stop = isNum(st0.events.flowStopAt) ? st0.events.flowStopAt : live ? now() : endAt;
        const edges = [start, ...sw.slice(0, fr.length - 1), stop];
        for (let i = 0; i + 1 < edges.length; i++) bands.push({ from: edges[i], to: edges[i + 1], color: fracColor(s, fr[i].id), label: fr[i].id });
      }
    } else {
      for (const st of s.stages) {
        const fr = stageFractions(s, st); const a = isNum(st.events.pourStartAt) ? st.events.pourStartAt : st.events.pourEndAt;
        if (!isNum(a) || !fr.length) continue;
        const b = isNum(st.events.flowStopAt) ? st.events.flowStopAt : live ? now() : endAt;
        bands.push({ from: a, to: b, color: fracColor(s, fr[0].id), label: st.id });
      }
    }
    return { zeroAt, endAt, baseline, plan, bands, live };
  }
  function pourChart(an, o) {
    const W = 340, L = 38, R = 10, T = 14, H1 = 120, GAP = 12, H2 = 40, B = 22;
    const top2 = T + H1 + GAP, H = top2 + H2 + B + 4;
    const xs = (at) => (at - o.zeroAt) / 1000;
    const pts = an.series.filter((p) => p.at >= o.zeroAt - 1000 && p.at <= o.endAt);
    const xMax0 = Math.max(30, xs(o.endAt));
    const xStep = xMax0 > 240 ? 60 : xMax0 > 90 ? 30 : 15;
    const xMax = Math.ceil(xMax0 / xStep) * xStep;
    const ys = pts.map((p) => p.waterIn - o.baseline);
    const yTop0 = Math.max(20, ...ys, ...o.plan.map((q) => q[1]));
    const yStep = yTop0 > 160 ? 50 : yTop0 > 60 ? 25 : 10;
    const yMax = Math.ceil(yTop0 * 1.04 / yStep) * yStep;
    const rMax = Math.max(6, Math.ceil(Math.max(0, ...pts.map((p) => p.rate)) / 2) * 2);
    const X = (x) => (L + (Math.max(0, Math.min(xMax, x)) / xMax) * (W - L - R)).toFixed(1);
    const Y = (y) => (T + H1 - (Math.max(0, Math.min(yMax, y)) / yMax) * H1).toFixed(1);
    const Yr = (r) => (top2 + H2 - (Math.max(0, Math.min(rMax, r)) / rMax) * H2).toFixed(1);
    let gx = ''; for (let x = 0; x <= xMax + 1e-9; x += xStep) gx += `<line class="grid" x1="${X(x)}" x2="${X(x)}" y1="${T}" y2="${T + H1}"/><line class="grid" x1="${X(x)}" x2="${X(x)}" y1="${top2}" y2="${top2 + H2}"/><text x="${X(x)}" y="${top2 + H2 + 15}" text-anchor="middle">${clockText(x)}</text>`;
    let gy = ''; for (let y = 0; y <= yMax + 1e-9; y += yStep) gy += `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(y)}" y2="${Y(y)}"/><text x="${L - 4}" y="${+Y(y) + 3}" text-anchor="end">${y}</text>`;
    const bands = o.bands.map((b) => { const x0 = +X(xs(b.from)), x1 = +X(xs(b.to)); return x1 - x0 < 1 ? '' : `<rect class="pc-band" x="${x0}" y="${T}" width="${(x1 - x0).toFixed(1)}" height="${H1}" style="fill:${b.color}"/><text class="pc-bl" x="${(x0 + 4).toFixed(1)}" y="${T + 11}">${esc(b.label)}</text>`; }).join('');
    const plan = o.plan.length > 1 ? `<polyline class="pc-plan" points="${o.plan.map(([x, y]) => `${X(x)},${Y(y)}`).join(' ')}"><title>Recipe schedule at ${C.MODEL.percolation.pourRateGPerS} g/s</title></polyline>` : '';
    const water = pts.length > 1 ? `<polyline class="pc-water" points="${pts.map((p) => `${X(xs(p.at))},${Y(p.waterIn - o.baseline)}`).join(' ')}"><title>Water in, from the scale</title></polyline>` : '';
    const area = pts.length > 1 ? `<path class="pc-rate" d="M${X(xs(pts[0].at))},${Yr(0)} ${pts.map((p) => `L${X(xs(p.at))},${Yr(p.rate)}`).join(' ')} L${X(xs(pts[pts.length - 1].at))},${Yr(0)} Z"><title>Flow rate (g/s)</title></path>` : '';
    const bars = an.pours.filter((p) => p.endAt >= o.zeroAt - 1000 && p.startAt <= o.endAt).map((p) => `<rect class="pc-pour" x="${X(xs(p.startAt))}" y="${top2 + H2 + 1}" width="${Math.max(1.5, +X(xs(p.endAt)) - +X(xs(p.startAt))).toFixed(1)}" height="3"><title>Pour: ${g1(p.grams)} g at ${p.meanRate.toFixed(1)} g/s</title></rect>`).join('');
    const steps = an.steps.filter((x) => x.at >= o.zeroAt && x.at <= o.endAt).map((x) => `<g class="pc-step"><line x1="${X(xs(x.at))}" x2="${X(xs(x.at))}" y1="${T - 4}" y2="${T + H1}"/><title>${x.kind === 'tare' ? 'Tare' : x.kind === 'lifted' ? 'Vessel lifted' : 'Vessel set down'} (${x.delta > 0 ? '+' : ''}${g1(x.delta)} g on the display) — left out of the water count</title></g>`).join('');
    const lastP = pts[pts.length - 1];
    const dot = o.live && lastP ? `<circle class="pc-now" cx="${X(xs(lastP.at))}" cy="${Y(lastP.waterIn - o.baseline)}" r="3.5"/>` : '';
    return `<svg class="chart pourchart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Water poured and flow rate against time from first water">
      ${bands}${gx}${gy}
      <line class="axis" x1="${L}" y1="${T + H1}" x2="${W - R}" y2="${T + H1}"/><line class="axis" x1="${L}" y1="${T}" x2="${L}" y2="${T + H1}"/>
      <line class="axis" x1="${L}" y1="${top2 + H2}" x2="${W - R}" y2="${top2 + H2}"/>
      <text x="${L - 4}" y="${top2 + 8}" text-anchor="end">${rMax}</text><text x="${L - 4}" y="${top2 + H2}" text-anchor="end">0</text>
      <text x="${L - 4}" y="${top2 + H2 / 2 + 3}" text-anchor="end">g/s</text>
      ${plan}${water}${area}${bars}${steps}${dot}
      <text x="9" y="${T + H1 / 2}" text-anchor="middle" transform="rotate(-90 9 ${T + H1 / 2})">water in (g)</text></svg>`;
  }
  const pourLegend = '<p class="pc-legend small muted"><span class="k water"></span>water in, from the scale <span class="k plan"></span>recipe schedule <span class="k pour"></span>pour detected</p>';
  /** One line for the brew card: water in, pouring or not, grams to the current target. */
  function pourRow(s, an) {
    const st = curStage(s); if (!st) return '';
    if (!an || !an.ok) return '<div class="pl-row"><span class="pl-r">Scale ready — start pouring</span></div>';
    const e = st.events; const lv = an.live;
    const from = isNum(e.pourStartAt) ? e.pourStartAt : scale.armed ? scale.armed.at : lv.at;
    const inStage = stageWater(an, from, now());
    let target = `${g1(inStage)} of ${st.waterTarget} g`;
    if (st.kind === 'percolation' && isNum(e.pourStartAt) && st.pulses) {
      const ps = percState(st, (now() - e.pourStartAt) / 1000);
      const goal = ps.pulses[Math.max(0, ps.due - 1)].toGrams;
      target = inStage < goal - 0.5 ? `${g1(goal - inStage)} g to ${goal} g` : `at ${goal} g`;
    }
    const rate = lv.settling ? 'Scale settling' : lv.pouring ? `Pouring ${Math.max(0, lv.rate).toFixed(1)} g/s` : 'Not pouring';
    return `<div class="pl-row"><span class="pl-w"><b>${g1(inStage)}</b> g in</span><span class="pl-r${lv.pouring ? ' on' : ''}">${rate}</span><span class="pl-t">${target}</span></div>`;
  }
  function pourLiveInner(s, an) {
    if (!an || !an.ok) return '<p class="small muted">Scale connected. Pour and the graph starts here.</p>';
    return pourChart(an, pourChartOpts(s, an, true));
  }
  const pourRowSlot = (s) => (scaleLive() && s.status === 'brewing' ? `<div class="pl-inline" data-tick="pourrow">${pourRow(s, liveAnalysis())}</div>` : '');
  /** "Use scale: 49.6 g" next to a grams field, once the scale is checked and steady (kept current by paintScale). */
  function scaleFill(target) {
    if (!scaleLive()) return '';
    const st = scaleStable(); const ok = scaleVerified() && st.state === 'stable';
    return `<button class="btn small block scalefill" data-act="useScale" data-target="${esc(target)}" data-scale-fill ${ok ? '' : 'disabled'}>${ok ? `Use scale: ${g1(st.grams)} g` : scaleVerified() ? 'Scale settling…' : 'Check the scale first'}</button>`;
  }
  function pourLivePanel(s) {
    if (!scaleLive() || s.status !== 'brewing') return '';
    return `<section class="pourlive" aria-label="Live pour from the scale"><div data-tick="pourlive">${pourLiveInner(s, liveAnalysis())}</div>${pourLegend}</section>`;
  }
  function pourCard(s) {
    if (!s.scaleTrace) return '';
    const an = pourOf(s);
    if (!an || !an.ok || !an.pours.length) return '<div class="card"><h3 style="margin-top:0">How you poured</h3><p class="small muted">The scale was connected, but no pour shows in its readings.</p></div>';
    const o = pourChartOpts(s, an, false);
    const st0 = s.stages[0];
    let rows = '';
    if (s.stages.length === 1 && st0.kind === 'percolation' && st0.pulses && isNum(st0.events.pourStartAt)) {
      const vs = C.pourVsPulses(an, { startAt: st0.events.pourStartAt, pulses: st0.pulses });
      rows = vs.rows.map((r, j) => {
        const plan = `<b>${clockText(r.plannedAtSec)}</b> ${esc(r.label || (j ? 'Pour' : 'Bloom'))} to ${r.plannedToGrams} g`;
        if (!r.matched) return `<li>${plan}<span class="pv miss">no matching pour</span></li>`;
        const late = Math.abs(r.lateSec) >= 2 ? `${Math.round(Math.abs(r.lateSec))} s ${r.lateSec > 0 ? 'late' : 'early'}` : 'on time';
        const off = r.actualToGrams - r.plannedToGrams;
        return `<li>${plan}<span class="pv">reached ${g1(r.actualToGrams)} g at ${r.meanRate.toFixed(1)} g/s · ${late}${Math.abs(off) >= 3 ? ` · ${g1(Math.abs(off))} g ${off > 0 ? 'over' : 'short'}` : ''}</span></li>`;
      }).join('') + (vs.unmatchedPours ? `<li><span class="pv">${plural(vs.unmatchedPours, 'extra pour')} outside the schedule</span></li>` : '');
    } else {
      rows = C.pourByStage(an, s).map((x) => `<li><b>${esc(x.stageId)}</b> ${esc(x.label)}<span class="pv">${x.pours ? `${g1(x.grams)} g of ${x.targetGrams} g in ${clockText((x.endAt - x.startAt) / 1000)} at ${x.meanRate.toFixed(1)} g/s${x.pours > 1 ? `, ${x.pours} pours` : ''}` : 'no pour found'}</span></li>`).join('');
    }
    const sm = an.summary;
    const steady = an.pours.map((p) => p.steadinessPercent).filter(isNum);
    const facts = [`${plural(sm.pours, 'pour')}, ${g1(sm.pouredGrams)} g in all`, `${sm.meanRate.toFixed(1)} g/s on average while pouring, fastest ${sm.peakRate.toFixed(1)} g/s`];
    if (steady.length) facts.push(`flow stayed within ±${Math.max(1, Math.round(Math.max(...steady)))} % inside each pour`);
    if (sm.pausesSec.length) facts.push(`pauses of ${sm.pausesSec.map((p) => Math.round(p) + ' s').join(', ')}`);
    const jumps = an.steps.filter((x) => x.at >= o.zeroAt - 5000 && x.at <= o.endAt).length;
    return `<div class="card pourcard"><h3 style="margin-top:0">How you poured</h3>
      ${pourChart(an, o)}${pourLegend}
      <ul class="pourlist">${rows}</ul>
      <p class="small">${facts.join(' · ')}.</p>
      ${jumps ? `<p class="small muted">${jumps === 1 ? 'One jump' : `${jumps} jumps`} in the reading (tare, vessel lifted or set down) recognised and left out of the water count.</p>` : ''}
      <details class="sec"><summary>How this is read</summary><div class="body small">
        <p>The scale sits under the dripper and its vessel, so water you pour can only add weight. A rise faster than about 30 g/s, or any fall, is a tare or a vessel being moved; it is taken out of the count. A pour starts when the weight climbs at 1 g/s or more for 0.3 s and ends when the climb drops below 0.4 g/s for 0.6 s; flow rate is the slope over 1 s. These thresholds are first settings, to be tuned on your own traces.</p>
        <p>Why it matters: in pour-over, the falling stream stirs the bed. In Park et al. (Physics of Fluids, 2025) higher, smooth pours and slower flow gave stronger brews. ${s.stages[0].kind === 'percolation' ? 'The percolation estimate on this brew uses these measured pours instead of an assumed 5 g/s schedule.' : 'Your pour-end times set the start of each hold.'}</p></div></details>
    </div>`;
  }
  // ---- end-of-brew result: where the cup sits on the brewing chart
  const LEVER_KEYS = 'ABCDE';
  const signed = (x, d = 2) => `${x >= 0 ? '+' : '−'}${Math.abs(x).toFixed(d)}`;
  /**
   * The classic Coffee Brewing Control Chart, drawn as printed (14–26 % extraction, 0.80–1.60 % TDS, nine named
   * cells, the 18–22 % column and 1.15–1.35 % row shaded, ratio lines in g/L), with the cup on it: the reading and
   * its uncertainty along the cup's own line, the model, earlier cups and the blend levers. The window grows only
   * when something lies outside the printed range.
   */
  function resultChart(r, { whole = null, clip = 'rc-clip' } = {}) {
    const p = r.point, R = C.REFERENCE_REGION, K = C.CLASSIC_CHART;
    const W = 360, H = 440, L = 52, Rr = 38, T = 22, B = 46;
    // the printed window, widened only so the cup itself is on it; anything else outside is pinned to the edge
    const xMin = Math.max(8, Math.min(K.extractionPercent[0], Math.floor(p.ey - 0.8)));
    const xMax = Math.min(30, Math.max(K.extractionPercent[1], Math.ceil(p.ey + 0.8)));
    const yMin = Math.max(0.5, Math.min(K.tdsPercent[0], Math.floor((p.tds - 0.05) * 10) / 10));
    const yMax = Math.min(2.0, Math.max(K.tdsPercent[1], Math.ceil((p.tds + 0.05) * 10) / 10));
    const X = (x) => L + ((x - xMin) / (xMax - xMin)) * (W - L - Rr);
    const Y = (y) => H - B - ((y - yMin) / (yMax - yMin)) * (H - B - T);
    const inside = (x, y) => x >= xMin && x <= xMax && y >= yMin && y <= yMax;
    const pin = (x, y, inset = 9) => [Math.max(L + inset, Math.min(W - Rr - inset, X(x))), Math.max(T + inset, Math.min(H - B - inset, Y(y)))];
    const f1 = (v) => v.toFixed(1);
    const cx = X(p.ey), cy = Y(p.tds);
    const ex = R.extractionPercent, tx = R.tdsPercent;
    // shaded column, row and centre, as printed
    const bands = `<rect class="bcc-ext" x="${f1(X(ex[0]))}" y="${T}" width="${f1(X(ex[1]) - X(ex[0]))}" height="${H - B - T}"/>
      <rect class="bcc-str" x="${L}" y="${f1(Y(tx[1]))}" width="${W - L - Rr}" height="${f1(Y(tx[0]) - Y(tx[1]))}"/>
      <rect class="bcc-mid" x="${f1(X(ex[0]))}" y="${f1(Y(tx[1]))}" width="${f1(X(ex[1]) - X(ex[0]))}" height="${f1(Y(tx[0]) - Y(tx[1]))}"/>
      <rect class="bcc-edge" x="${f1(X(ex[0]))}" y="${f1(Y(tx[1]))}" width="${f1(X(ex[1]) - X(ex[0]))}" height="${f1(Y(tx[0]) - Y(tx[1]))}"/>`;
    let grid = '';
    // a label every 1 % as printed when there is room, every 2 % (even values) when they would touch
    const xStep = X(xMin + 1) - X(xMin) >= 27 ? 1 : 2;
    for (let v = xMin; v <= xMax + 1e-9; v += 1) grid += `<line class="bcc-grid" x1="${f1(X(v))}" x2="${f1(X(v))}" y1="${T}" y2="${H - B}"/>${Math.abs(X(v) - cx) < 26 || v % xStep ? '' : `<text class="bcc-tick" x="${f1(X(v))}" y="${H - B + 14}" text-anchor="middle">${v}%</text>`}`;
    for (let k = Math.round(yMin * 20); k <= Math.round(yMax * 20); k++) {
      const v = k / 20, major = k % 2 === 0;
      grid += `<line class="bcc-grid${major ? '' : ' minor'}" x1="${L}" x2="${W - Rr}" y1="${f1(Y(v))}" y2="${f1(Y(v))}"/>`;
      if (major && Math.abs(Y(v) - cy) >= 12) grid += `<text class="bcc-tick" x="${L - 5}" y="${f1(Y(v) + 3)}" text-anchor="end">${v < 1 ? v.toFixed(2).slice(1) : v.toFixed(2)}%</text>`;
    }
    // ratio lines (g of coffee per litre of brew water), labelled where they leave the chart
    const ratioLine = (slope, cls, label, title) => {
      const xa = Math.max(xMin, yMin / slope), xb = Math.min(xMax, yMax / slope);
      if (!(xb > xa)) return '';
      const top = slope * xMax > yMax;
      const lx = top ? X(yMax / slope) : W - Rr + 3, ly = top ? T - 5 : Y(slope * xMax) + 3;
      return `<line class="${cls}" x1="${f1(X(xa))}" y1="${f1(Y(xa * slope))}" x2="${f1(X(xb))}" y2="${f1(Y(xb * slope))}"><title>${esc(title)}</title></line>
        ${label ? `<text class="${cls}-l" x="${f1(lx)}" y="${f1(ly)}" text-anchor="${top ? 'middle' : 'start'}">${esc(label)}</text>` : ''}`;
    };
    const ratios = K.ratioLinesGPerL.map((g) => ratioLine(C.classicRatioSlope(g), 'bcc-ratio', `${g}g`, `${g} g of coffee per litre of brew water`)).join('');
    // the nine printed cells
    const colX = [(xMin + ex[0]) / 2, (ex[0] + ex[1]) / 2, (ex[1] + xMax) / 2];
    const rowY = [(tx[1] + yMax) / 2, (tx[0] + tx[1]) / 2, (yMin + tx[0]) / 2];
    // descriptive, not judgmental: a cup outside the classic centre is not worse by definition
    const words = [[['STRONG', 'LOWER', 'YIELD'], ['STRONG'], ['STRONG', 'HIGHER', 'YIELD']], [['LOWER', 'YIELD'], ['CLASSIC', 'CENTRE'], ['HIGHER', 'YIELD']],
      [['LIGHT', 'LOWER', 'YIELD'], ['LIGHT'], ['LIGHT', 'HIGHER', 'YIELD']]];
    const z = r.classicZone;
    let cells = '';
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
      const lines = words[i][j], x = X(colX[j]), y0 = Y(rowY[i]) - (lines.length - 1) * 6.5 + 4;
      const here = z && z.row === i && z.col === j;
      cells += `<text class="bcc-cell${i === 1 && j === 1 ? ' ideal' : ''}${here ? ' here' : ''}" x="${f1(x)}" text-anchor="middle">${lines.map((w, k) => `<tspan x="${f1(x)}" y="${f1(y0 + k * 13)}">${w}</tspan>`).join('')}</text>`;
    }
    // overlays: the cup's own line, model, history, levers, reading
    const sl = r.line.slope;
    const own = ratioLine(sl, 'rc-line', '', `Every cup of this size: ${g1(r.line.doseGrams)} g of coffee ÷ ${g1(r.line.cupGrams)} g in the cup — the same line as ${r.line.classicGramsPerLiter.toFixed(0)} g/L on this chart`);
    const [mx, my] = r.model ? pin(r.model.ey, r.model.tds) : [0, 0];
    const mrange = r.model ? `<line x1="${f1(X(r.model.eyRange[0]))}" y1="${f1(Y(r.model.tdsRange[0]))}" x2="${f1(X(r.model.eyRange[1]))}" y2="${f1(Y(r.model.tdsRange[1]))}" class="rc-mrange"><title>Model range across plausible physics</title></line>` : '';
    const model = r.model && p.source !== 'model' ? `<g class="rc-model${inside(r.model.ey, r.model.tds) ? '' : ' out'}"><polygon points="${[[0, -6], [6, 0], [0, 6], [-6, 0]].map(([dx, dy]) => `${f1(mx + dx)},${f1(my + dy)}`).join(' ')}"/><title>Model estimate ${r.model.tds.toFixed(2)} % (range ${r.model.tdsRange[0].toFixed(2)}–${r.model.tdsRange[1].toFixed(2)})</title></g>`
      : '';
    const hp = r.history.map((h) => pin(h.ey, h.tds, 4));
    const hist = r.history.length ? `<polyline class="rc-hist-l" points="${hp.map(([x, y]) => `${f1(x)},${f1(y)}`).join(' ')} ${f1(cx)},${f1(cy)}"/>${r.history.map((h, i) => `<circle class="rc-hist${inside(h.ey, h.tds) ? '' : ' out'}" cx="${f1(hp[i][0])}" cy="${f1(hp[i][1])}" r="3.2" style="opacity:${(0.35 + 0.65 * (i + 1) / r.history.length).toFixed(2)}"><title>${when(h.at)}: ${h.tds.toFixed(2)} % at ${h.ey.toFixed(1)} %</title></circle>`).join('')}` : '';
    const levers = r.levers.map((l, i) => {
      const [lx, ly] = pin(l.ey, l.tds); const out = !inside(l.ey, l.tds);
      return `<g class="rc-lever${out ? ' out' : ''}"><line x1="${f1(cx)}" y1="${f1(cy)}" x2="${f1(lx)}" y2="${f1(ly)}"/><circle cx="${f1(lx)}" cy="${f1(ly)}" r="8"/><text x="${f1(lx)}" y="${f1(ly + 3.5)}" text-anchor="middle">${LEVER_KEYS[i]}</text><title>${esc(l.label)}: ${l.tds.toFixed(2)} % at ${l.ey.toFixed(1)} %${out ? ' (off the chart; pinned to its edge)' : ''}</title></g>`;
    }).join('');
    const meas = p.source !== 'model';
    // whole brew: everything collected ÷ dose, at the cup's strength — where expected taste reads the cup
    let wholeMark = '';
    if (whole) {
      const [wx, wy] = pin(whole.ey, whole.tds); const out = !inside(whole.ey, whole.tds);
      wholeMark = `<g class="rc-whole${out ? ' out' : ''}${whole.measured ? '' : ' model'}"><line class="rc-whole-l" x1="${f1(cx)}" y1="${f1(cy)}" x2="${f1(wx)}" y2="${f1(wy)}"/><circle cx="${f1(wx)}" cy="${f1(wy)}" r="6"/><title>Whole brew: ${whole.measured ? '' : 'about '}${whole.ey.toFixed(1)} % extracted, counting what you held back${whole.measured ? ' (from your fraction readings)' : ' (model: the held-back strength is estimated, not measured)'}${out ? '; off the chart, pinned to its edge' : ''}</title></g>`;
    }
    const err = meas && isNum(p.uTds) ? `<line class="rc-err" x1="${f1(X(p.ey - p.uEy))}" y1="${f1(Y(p.tds - p.uTds))}" x2="${f1(X(p.ey + p.uEy))}" y2="${f1(Y(p.tds + p.uTds))}"><title>±${p.uTds.toFixed(2)} % reading uncertainty — it moves the point along your line</title></line>` : '';
    const cross = `<line class="rc-cross" x1="${f1(cx)}" y1="${f1(cy)}" x2="${f1(cx)}" y2="${H - B}"/><line class="rc-cross" x1="${L}" y1="${f1(cy)}" x2="${f1(cx)}" y2="${f1(cy)}"/>
      <rect class="rc-tag" x="${f1(cx - 22)}" y="${H - B + 3}" width="44" height="17" rx="4"/><text class="rc-tagt" x="${f1(cx)}" y="${H - B + 15.5}" text-anchor="middle">${p.ey.toFixed(1)}%</text>
      <rect class="rc-tag" x="18" y="${f1(cy - 8.5)}" width="${L - 21}" height="17" rx="4"/><text class="rc-tagt" x="${18 + (L - 21) / 2}" y="${f1(cy + 4)}" text-anchor="middle">${p.tds.toFixed(2)}</text>`;
    const dot = meas ? `<circle class="rc-halo" cx="${f1(cx)}" cy="${f1(cy)}" r="12"/><circle class="rc-pt" cx="${f1(cx)}" cy="${f1(cy)}" r="6.5"><title>Your cup: ${p.tds.toFixed(2)} % TDS at ${p.ey.toFixed(1)} %</title></circle>`
      : `<polygon class="rc-pt-model" points="${[[0, -8], [8, 0], [0, 8], [-8, 0]].map(([dx, dy]) => `${f1(cx + dx)},${f1(cy + dy)}`).join(' ')}"><title>Model estimate — not measured</title></polygon>`;
    return `<svg class="chart resultchart bcc" viewBox="0 0 ${W} ${H}" role="img" aria-label="Classic coffee brewing control chart with your cup at ${p.tds.toFixed(2)} percent TDS and ${p.ey.toFixed(1)} percent extraction${z ? `, in the ${z.name.toLowerCase()} cell` : ''}${meas ? ', measured' : ', model estimate'}">
      <defs><clipPath id="${clip}"><rect x="${L}" y="${T}" width="${W - L - Rr}" height="${H - B - T}"/></clipPath></defs>
      <rect class="bcc-paper" x="${L}" y="${T}" width="${W - L - Rr}" height="${H - B - T}"/>
      ${bands}${grid}
      <g clip-path="url(#${clip})">${cells}</g>
      ${ratios}
      <rect class="bcc-frame" x="${L}" y="${T}" width="${W - L - Rr}" height="${H - B - T}"/>
      <g clip-path="url(#${clip})">${own}${mrange}${err}</g>${model}${hist}${wholeMark}${levers}${cross}${dot}
      <text class="bcc-axis" x="${(W + L - Rr) / 2}" y="${H - 8}" text-anchor="middle">EXTRACTION: Solubles Yield</text>
      <text class="bcc-axis" x="9" y="${(H - B + T) / 2}" text-anchor="middle" transform="rotate(-90 9 ${(H - B + T) / 2})">STRENGTH: Solubles Concentration</text>
      <text class="bcc-axis" x="${W - 6}" y="${(H - B + T) / 2}" text-anchor="middle" transform="rotate(90 ${W - 6} ${(H - B + T) / 2})">BREWING RATIO: Grams per Liter</text></svg>`;
  }
  /**
   * The three yields side by side, each with how it is known: delivered (your cup), recovered (every fraction
   * collected) and total extraction (from the grounds, including liquid left in the wet bed: model only).
   * The chart plots delivered yield; recovered yield is a real cup only as "return everything", which the
   * matching lever point shows.
   */
  function yieldsTable(L, r) {
    if (!L || !L.ok) return '';
    const val = (y) => `${y.basis === 'model' ? '≈ ' : ''}${y.percent.toFixed(1)} %`;
    const spread = (y) => (y.range ? `<span class="yr">model range ${y.range[0].toFixed(1)}–${y.range[1].toFixed(1)}</span>`
      : isNum(y.uncertainty) ? `<span class="yr">± ${y.uncertainty.toFixed(1)}, R2 accuracy</span>` : '');
    const tag = (y) => (y.basis === 'model' ? '<span class="tag model">model</span>' : '<span class="tag measured">measured</span>');
    const rows = [];
    const d = L.delivered;
    if (d) rows.push(`<tr><th scope="row">Delivered<span class="ys">in your cup</span></th><td>${val(d)}${spread(d)}</td><td>${tag(d)} ${d.basis === 'model' ? 'Not read yet.' : d.from === 'cup' ? 'Your cup reading × cup mass ÷ dose.' : 'Your fraction readings × the grams in the cup ÷ dose.'}</td></tr>`);
    const rc = L.recovered;
    if (rc) {
      const same = d && Math.abs(rc.percent - d.percent) < 0.05;
      const ret = r.levers.findIndex((l) => /^return-/.test(l.id));
      const why = rc.basis === 'measured' ? `From your readings of every fraction${L.heldBackGrams > 0.5 ? ', the held-back coffee included' : ''}.`
        : L.unreadHeld.length ? `The ${g1(L.heldBackGrams)} g of ${esc(L.unreadHeld.join(' and '))} you held back wasn't read; range over the model's variants${d && d.basis !== 'model' ? ', each scaled to your cup reading' : ''}. Read ${esc(L.unreadHeld.join(' and '))} to measure it.`
        : 'Not read yet.';
      rows.push(`<tr><th scope="row">Recovered<span class="ys">all fractions collected</span></th><td>${val(rc)}${spread(rc)}</td><td>${tag(rc)} ${same ? 'The same solids as delivered: everything you collected went into the cup.' : why}${!same && ret >= 0 && L.unreadHeld.length <= 1 ? ` As a cup: point ${LEVER_KEYS[ret]} on the chart.` : ''}</td></tr>`);
    }
    const t = L.total;
    if (t) rows.push(`<tr><th scope="row">Total extraction<span class="ys">from the grounds</span></th><td>${val(t)}${spread(t)}</td><td><span class="tag model">model only</span> Adds the liquid still in the wet bed, which can't be measured in this workflow${t.from !== 'model' ? `; ${esc(t.from.replace('model ', ''))}` : ''}.</td></tr>`);
    return `<table class="yields"><caption>Three different yields, each ÷ your ${g1(r.line.doseGrams)} g dose</caption><thead><tr><th scope="col">Yield</th><th scope="col">Value</th><th scope="col">How it is known</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
  }
  function resultLegend(r, whole = null) {
    const meas = r.point.source !== 'model';
    return `<p class="small legend rc-legend">${meas ? '<span><span class="key k-meas"></span>your cup</span>' : '<span><span class="key k-model"></span>model estimate</span>'}${whole ? `<span><span class="key k-whole${whole.measured ? '' : ' model'}"></span>whole brew (${whole.measured ? 'measured' : 'model'})</span>` : ''}<span><span class="key k-line"></span>your cup's line (≈ ${r.line.classicGramsPerLiter.toFixed(0)} g/L)</span><span><span class="key k-bccratio"></span>brewing ratio, g/L</span>${meas && r.model ? '<span><span class="key k-model"></span>model</span>' : ''}${r.history.length ? '<span><span class="key k-hist"></span>earlier cups</span>' : ''}</p>`;
  }
  // the printed chart's words (under-developed, bitter, ideal) judge the cup; these only say where it sits
  const ZONE_WORDS = { 'STRONG UNDER-DEVELOPED': 'strong, lower yield', STRONG: 'strong', 'STRONG BITTER': 'strong, higher yield', 'UNDER-DEVELOPED': 'lower yield',
    'IDEAL OPTIMUM BALANCE': 'classic centre', BITTER: 'higher yield', 'WEAK UNDER-DEVELOPED': 'light, lower yield', WEAK: 'light', 'WEAK BITTER': 'light, higher yield' };
  const neutralZone = (n) => ZONE_WORDS[n] || n;
  function resultCard(s, cup) {
    const r = C.brewResult(s, cup.id, { history: state.sessions, targetTds: targetTds() });
    if (!r.ok) {
      const sharedV = s.fractions.some((f) => isShared(f));
      return `<div class="card result"><h2 style="margin-top:0">Where your cup sits</h2><p class="small">Not yet: ${sharedV ? 'read the cup (or the server and the bloom) with the R2. The brewing model does not cover phases that drain into the same vessel, so here the position comes only from readings' : esc(r.reason)}.</p></div>`;
    }
    const p = r.point, z = r.zones, meas = p.source !== 'model';
    const R = C.REFERENCE_REGION;
    const recipeName = (s.recipe && s.recipe.name || 'this recipe').split(' ')[0];
    const zoneLine = (k, zz, unit, d, what) => zz.where === 'inside'
      ? `<b>${what}</b> inside the classic ${zz.lo}–${zz.hi}${unit}${zz.nearEdge ? ', within reading accuracy of its edge' : ''}.`
      : `<b>${what}</b> ${zz.by.toFixed(d)}${unit === ' %' ? ' points' : ''} ${zz.where} the classic ${zz.lo}–${zz.hi}${unit}${zz.nearEdge ? ' (within reading accuracy of it)' : ''}.`;
    const held = r.held.filter((h) => h.share > 0.02);
    const L = C.yieldLadder(s, cup.id, { history: state.sessions, targetTds: targetTds() });
    const cz = r.classicZone;
    const facts = [`<b>Classic chart cell:</b> <span class="zone-name">${esc(neutralZone(cz.name))}</span>${z.tds.nearEdge || z.ey.nearEdge ? ', within reading accuracy of the next cell' : ''}. A reference drawn for drip brews, not a verdict on how your cup tastes: your blind scores are.`,
      zoneLine('tds', z.tds, ' %', 2, 'Strength'), zoneLine('ey', z.ey, ' %', 1, 'Delivered yield')];
    if (held.length) facts.push(`You held back ${held.map((h) => `${Math.round(100 * h.share)} % of ${esc(h.id)}`).join(' and ')}, so <b>delivered yield</b> counts only what you serve and <b>recovered yield</b> adds it back. The classic region was drawn for whole drip brews, where the two are the same.`);
    facts.push(r.line.reachesClassicRegion
      ? `Your cup size (${g1(r.line.doseGrams)}&nbsp;g → ${g1(r.line.cupGrams)}&nbsp;g) crosses the classic region between ${r.line.classicExtractionOnLine[0].toFixed(1)} and ${r.line.classicExtractionOnLine[1].toFixed(1)} % extraction.`
      : `At this cup size (${g1(r.line.doseGrams)}&nbsp;g → ${g1(r.line.cupGrams)}&nbsp;g) the classic strengths come at ${r.line.eyForClassicStrength[0].toFixed(1)}–${r.line.eyForClassicStrength[1].toFixed(1)} % extraction, so grind and time alone can't put the cup in the classic region; the cup size has to change too.`);
    if (meas && r.model) facts.push(`The model predicted ${r.model.tds.toFixed(2)} % (range ${r.model.tdsRange[0].toFixed(2)}–${r.model.tdsRange[1].toFixed(2)}): you measured ${signed(r.model.residual)} points, ${r.model.inside ? 'inside' : 'outside'} its range.`);
    if (r.historySummary) {
      const h = r.historySummary;
      facts.push(`Your earlier ${esc(recipeName)} cups: ${r.history.map((x) => x.tds.toFixed(2)).join(' → ')} %${h.vsLast ? `; this one is ${signed(h.vsLast.dTds)} vs the last` : ''}${h.n > 1 && isNum(h.sdTds) ? `, average ${h.meanTds.toFixed(2)} ± ${h.sdTds.toFixed(2)} %` : ''}.`);
    }
    const tagFor = (b) => (b === 'measured' ? '<span class="tag measured">measured E</span>' : b === 'mass balance' ? '' : `<span class="tag model">${esc(b)}</span>`);
    const levers = r.levers.map((l, i) => `<li><span class="lk" aria-hidden="true">${LEVER_KEYS[i]}</span><span class="lt">${isNum(l.targetTds) ? `To reach your ${l.targetTds.toFixed(2)} %: ${esc(l.label.charAt(0).toLowerCase() + l.label.slice(1))} <span class="muted">(dilution only: same coffee, same extraction)</span>` : esc(l.label)}${l.fractionId ? ` (${g1(l.deltaGrams)} g)` : ''} ${tagFor(l.basis)}</span>
      <span class="lv"><b>${l.tds.toFixed(2)} %</b> at ${l.ey.toFixed(1)} % delivered <span class="muted">(${signed(l.dTds)}${Math.abs(l.dEy) > 0.05 ? `, ${signed(l.dEy, 1)} pts` : ''})</span></span></li>`).join('');
    const measure = !meas ? `<div class="measure-cta">
        <p><b>Measure the cup</b> to put the real point here. The diamond is the model's estimate.</p>
        <ol class="small"><li>Stir the cup and take a spoonful into a small covered cup.</li><li>Let it cool to ${C.R2.sampleTempC[0]}–${C.R2.sampleTempC[1]} °C — the R2 reads samples in that range.</li><li>Zero with distilled water if you haven't today, then use <b>Average of 3</b>.</li></ol>
        <button class="btn primary block" data-act="r2Open" data-kind="cup" data-id="${cup.id}">Read the cup with the R2</button></div>` : '';
    return `<section class="card result" aria-labelledby="result-h">
      <h2 id="result-h" style="margin-top:0">${meas ? 'Your cup on the brewing chart' : 'Where your cup should land'}</h2>
      <div class="result-nums">
        <div><span class="v">${p.tds.toFixed(2)}<small> %</small></span><span class="l">strength, TDS${meas && isNum(p.uTds) ? ` ± ${p.uTds.toFixed(2)}` : ''}</span></div>
        <div><span class="v">${p.ey.toFixed(1)}<small> %</small></span><span class="l">delivered yield${meas && isNum(p.uEy) ? ` ± ${p.uEy.toFixed(1)}` : ''}</span></div>
      </div>
      ${yieldsTable(L, r)}
      <p class="small muted">${meas ? (p.source === 'cup' ? `R2 reading of the cup${p.readings > 1 ? `, mean of ${p.readings}` : ''}` : 'From your R2 readings of the fractions, blended by mass') : '<span class="tag model">model estimate, not measured</span>'} · ${g1(r.line.doseGrams)}&nbsp;g dose · ${g1(r.line.cupGrams)}&nbsp;g cup</p>
      ${measure}
      <p class="bcc-title">Classic Coffee Brewing Control Chart</p>
      <div class="chart-open" data-act="chartOpen" data-sid="${esc(s.id)}" data-cid="${esc(cup.id)}">${resultChart(r)}</div>
      <button class="btn small ghost chart-full" data-act="chartOpen" data-sid="${esc(s.id)}" data-cid="${esc(cup.id)}">Open the chart full screen</button>
      ${resultLegend(r)}
      <p class="small muted">The chart's extraction axis is delivered yield: the solids in your cup ÷ dose.</p>
      <ul class="verdict">${facts.map((f) => `<li>${f}</li>`).join('')}</ul>
      ${levers ? `<h3>To move it next time</h3><ul class="levers">${levers}</ul>
        <label class="field target-tds"><span>Your target strength (% TDS)</span><input inputmode="decimal" data-field="targetTds" value="${targetTds().toFixed(2)}" aria-label="Target strength, percent TDS"></label>
        <p class="small">Changing extraction (grind, temperature, contact time) moves a cup along the dashed line, strength and yield together; water moves it straight down. Neither direction is better by itself: your tasting decides.${r.levers.some((l) => /model/.test(l.basis)) ? ' Points marked <span class="tag model">model</span> use the estimated strength of the held-back fraction; read it with the R2 to make them exact.' : ''}</p>` : ''}
      <p class="small muted">The chart and its cell names are the classic one from the 1950s; its ratio lines assume the grounds keep 2 g of water per gram, so your fractionated cup is drawn on its own line instead. UC Davis's 2023 update found coffee drinkers split into groups that like different parts of the chart, so the centre is a landmark, not a target. Your blind tastings decide.</p>
    </section>`;
  }
  /** Unified brewing-chart SVG: ratio line, model band, whole-brew → cup arrow, measured/scenario points. */
  function brewChart({ ratioSlope = null, model = null, wholeBrew = null, points = [], envelope = null, paths = [] }) {
    const W = 340, H = 250, L = 48, B = 32, T = 10, R = 10;
    const xs = [22], ys = [1.35];
    if (model) { xs.push(model.xHi); ys.push(model.yHi); }
    if (wholeBrew) { xs.push(wholeBrew.x); ys.push(wholeBrew.y); }
    points.forEach((p) => { xs.push(p.x); ys.push(p.y); });
    paths.forEach((p) => p.pts.forEach((q) => { xs.push(q.x); ys.push(q.y); }));
    const xMax = Math.max(25, Math.ceil(Math.max(...xs.filter(isNum)) / 5) * 5 + (Math.max(...xs.filter(isNum)) % 5 > 3.5 ? 5 : 0));
    const yMax = Math.max(1.6, Math.ceil(Math.max(...ys.filter(isNum)) * 1.08 * 4) / 4);
    const X = (x) => L + (x / xMax) * (W - L - R); const Y = (y) => H - B - (y / yMax) * (H - B - T);
    const ticksX = []; for (let v = 0; v <= xMax + 1e-9; v += 5) ticksX.push(v);
    const ticksY = []; const sy = yMax > 2 ? 0.5 : 0.25; for (let v = 0; v <= yMax + 1e-9; v += sy) ticksY.push(v);
    const rr = C.REFERENCE_REGION;
    const diamond = (x, y, r) => `${X(x)},${Y(y) - r} ${X(x) + r},${Y(y)} ${X(x)},${Y(y) + r} ${X(x) - r},${Y(y)}`;
    let ratio = '';
    if (isNum(ratioSlope) && ratioSlope > 0) {
      const xEnd = Math.min(xMax, yMax / ratioSlope);
      ratio = `<line class="ratio" x1="${X(0)}" y1="${Y(0)}" x2="${X(xEnd)}" y2="${Y(xEnd * ratioSlope)}"><title>Your cup, exact from scale masses: TDS = extraction × ${ratioSlope.toFixed(4)}</title></line>`;
    }
    const band = model ? `<line class="band" x1="${X(model.xLo)}" y1="${Y(model.yLo)}" x2="${X(model.xHi)}" y2="${Y(model.yHi)}"><title>Model range across plausible parameters — not a confidence interval</title></line>` : '';
    const arrow = model && wholeBrew ? `<line class="arrow" x1="${X(wholeBrew.x)}" y1="${Y(wholeBrew.y)}" x2="${X(model.x)}" y2="${Y(model.y)}" marker-end="url(#arrowhead)"><title>Your blend design: reserve part of E, add bypass</title></line>` : '';
    return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Brewing control chart: TDS percent against extraction percent">
      <defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="var(--scenario)" stroke-width="1" opacity=".45"/></pattern>
      <marker id="arrowhead" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="var(--model)"/></marker></defs>
      ${ticksX.map((v) => `<line class="grid" x1="${X(v)}" x2="${X(v)}" y1="${T}" y2="${H - B}"/><text x="${X(v)}" y="${H - B + 12}" text-anchor="middle">${v}</text>`).join('')}
      ${ticksY.map((v) => `<line class="grid" x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}"/><text x="${L - 4}" y="${Y(v) + 3}" text-anchor="end">${v.toFixed(2)}</text>`).join('')}
      <line class="axis" x1="${L}" y1="${H - B}" x2="${W - R}" y2="${H - B}"/><line class="axis" x1="${L}" y1="${T}" x2="${L}" y2="${H - B}"/>
      <rect class="ref" x="${X(rr.extractionPercent[0])}" y="${Y(rr.tdsPercent[1])}" width="${X(rr.extractionPercent[1]) - X(rr.extractionPercent[0])}" height="${Y(rr.tdsPercent[0]) - Y(rr.tdsPercent[1])}"><title>${esc(rr.label)}</title></rect>
      ${ratio}
      ${envelope && envelope.length > 2 ? `<polygon class="env" points="${envelope.map((p) => `${X(p.x)},${Y(p.y)}`).join(' ')}"/>` : ''}
      ${paths.map((p) => `<polyline class="${p.cls}" points="${p.pts.map((q) => `${X(q.x)},${Y(q.y)}`).join(' ')}"><title>${esc(p.label)}</title></polyline>`).join('')}
      ${band}${arrow}
      ${wholeBrew ? `<polygon class="pt-model-sm" points="${diamond(wholeBrew.x, wholeBrew.y, 5)}"><title>All fractions combined, no bypass — model</title></polygon>` : ''}
      ${model ? `<polygon class="pt-model" points="${diamond(model.x, model.y, 7)}"><title>Your cup — theoretical model estimate</title></polygon>` : ''}
      ${points.filter((p) => p.err && isNum(p.err.ey)).map((p) => `<line class="errbar" x1="${X(p.x - p.err.ey)}" y1="${Y(p.y - p.err.tds)}" x2="${X(p.x + p.err.ey)}" y2="${Y(p.y + p.err.tds)}"><title>±${p.err.tds} % TDS reading accuracy</title></line>`).join('')}
      ${points.map((p) => `<circle class="${p.kind === 'scenario' ? 'pt-scn' : 'pt-meas'}" cx="${X(p.x)}" cy="${Y(p.y)}" r="${p.r || 5}"><title>${esc(p.label)}</title></circle>`).join('')}
      <text x="${(W + L) / 2}" y="${H - 4}" text-anchor="middle">extraction yield (%) = coffee solids ÷ dose</text>
      <text x="9" y="${(H - B) / 2}" text-anchor="middle" transform="rotate(-90 9 ${(H - B) / 2})">TDS (%)</text></svg>`;
  }

  /** Inputs for a cup: actual pours, or the planned blend before anything is poured. */
  function cupInputFor(s, cup) {
    const input = C.cupInputFromSession(s, cup.id);
    const planned = !cup.steps.length && s.status !== 'brewing';
    if (planned) {
      const steps = mixSteps(s, cup);
      input.selected = Object.fromEntries(steps.filter((x) => x.kind === 'fraction' && isNum(x.target)).map((x) => [x.ref, x.target]));
      input.bypass = steps.filter((x) => x.kind === 'bypass').map((x) => ({ grams: x.target, label: x.label }));
      input.fractions = input.fractions.map((f) => ({ ...f, allocatedElsewhere: 0 }));
      input.measuredFinalMass = null; input.measuredCupTds = null;
    }
    return { input, planned };
  }

  const r2 = (x) => (isNum(x) ? x.toFixed(2) : '—');
  const r1 = (x) => (isNum(x) ? x.toFixed(1) : '—');

  /** First mixed cup's model estimate for a session (used in lists and comparisons). */
  function sessionEstimate(x) {
    const cup = (x.cups || []).find((c) => c.blendedAt);
    if (!cup) return null;
    const input = C.cupInputFromSession(x, cup.id);
    const est = C.modelCupEstimate(x, input);
    return est.ok ? { est, input, cup } : null;
  }
  const ARROW = { 2: '▲▲', 1: '▲', 0: '＝', '-1': '▼', '-2': '▼▼' };

  /** Expected taste from the chart position — hidden until tasted unless revealed (expectation bias). */
  function expectedTasteBlock(s, cup) {
    const ex = C.expectedTasteForSession(s, cup.id);
    if (!ex.ok) return '';
    const mine = s.tastings.filter((t) => t.cupId === cup.id && !t.fractionId).sort((a, b) => a.at - b.at);
    const latest = mine[mine.length - 1];
    const prevS = state.sessions.filter((x) => x.id !== s.id && x.createdAt < s.createdAt && x.recipe && x.recipe.id === s.recipe.id)
      .sort((a, b) => b.createdAt - a.createdAt).find((x) => sessionEstimate(x));
    let vsPrev = null;
    if (prevS) { const pc = prevS.cups.find((c) => c.blendedAt); vsPrev = C.compareWithPrevious(ex, C.expectedTasteForSession(prevS, pc.id)); }
    const history = state.sessions.filter((x) => x.id !== s.id).flatMap((x) => x.tastings.filter((t) => t.cupId && !t.fractionId));
    const cmp = latest ? C.compareTasting(ex, latest, history) : [];
    const youWord = (d) => (d > 0 ? 'higher' : d < 0 ? 'lower' : 'middling');
    const peMeasured = ex.source === 'measured';
    return `<details class="sec research"><summary>Research comparison: drip-study taste maps<span class="small muted hint">optional</span></summary><div class="body">
      <p class="small"><span class="tag model">hypothesis</span> What published taste maps of <b>drip</b> coffee would predict for a cup at this strength and yield. They were made with conventional drip brews, not sequential immersion with withheld fractions and bypass, and have never been checked against your cups. Your own blind scores, on the Taste tab and in Learn, are the evidence.</p>
      ${latest ? '' : '<p class="small muted">Taste first, then reveal: knowing a prediction changes what you notice (expectation bias).</p>'}
      <p><b>${esc(ex.headline)}</b></p>
      <p class="small muted">Read at ${ex.tds.toFixed(2)} % strength and ${peMeasured ? '' : 'about '}${ex.pe.toFixed(1)} % recovered yield (everything collected ÷ dose${peMeasured ? ', from your readings' : '; model, since not every fraction was read'}), the closest match to the yield the taste studies used.</p>
      ${ex.agreement ? `<p class="small muted">${ex.source === 'measured' ? 'Agreement across the reading accuracy' : 'Model-variant agreement'}: ${esc(ex.agreement)} This counts how many ${ex.source === 'measured' ? 'corners of the R2\'s ±0.03 % accuracy' : 'of the model\'s own variants'} point the same way. It is not statistical confidence, not a probability, and not a tested accuracy.${ex.source === 'model' ? ' A refractometer reading would settle the strength and sharpen every line.' : ex.source === 'measured-cup' ? ' Reading the fractions too would pin down the extraction.' : ''}</p>` : ''}
      <ul class="tendencies">
        ${ex.items.map((i) => `<li><span class="lbl">${esc(i.label)}</span><span class="tend"><span aria-hidden="true">${ARROW[i.dir]}</span> ${esc(i.word)}</span><span class="conf conf-${i.confidence}">${i.agree} of ${i.total} variants</span></li>`).join('')}
      </ul>
      ${ex.flags.map((f) => `<p class="small"><span class="tag warn">outside studied range</span> ${esc(f)}</p>`).join('')}
      ${ex.design ? `<p class="small"><b>Your blend design.</b> ${esc(ex.design)}</p>` : ''}
      ${vsPrev ? `<p class="small"><b>${esc(vsPrev.sentence)}</b> <span class="muted">${esc(vsPrev.note)}</span></p>` : ''}
      ${cmp.length ? `<h3>You tasted vs expected</h3><table class="cmp taste-exp"><thead><tr><th>Attribute</th><th>You</th><th>Verdict</th></tr></thead><tbody>
        ${cmp.map((c) => `<tr><td>${esc(c.label)}</td><td>${c.rating} of 5, ${youWord(c.tasted)}</td><td>${esc(c.verdict)}</td></tr>`).join('')}
        </tbody></table><p class="small muted">"You" is compared with ${esc(cmp[0].baselineKind)}. Clean finish is read as the opposite of astringency.</p>` : ''}
      <p class="small muted">${ex.notPredicted.map(esc).join(' ')} ${esc(ex.basis)}</p>
      <details class="sec"><summary>Evidence for each line</summary><div class="body">${ex.items.map((i) => `<p class="small"><b>${esc(i.label)}:</b> ${esc(i.evidence)} <span class="muted">[${i.sources.join(', ')}]</span></p>`).join('')}</div></details>
    </div></details>`;
  }

  /** "Where this brew sits" — theoretical position on the brewing chart, with an exact ratio line. */
  function positionCard(s, cup, input, extras = {}) {
    const est = C.modelCupEstimate(s, input);
    const ev = C.evaluateCup(input);
    const measured = ev.mode === 'measured' && ev.strength ? ev.strength : null;
    const measuredCup = ev.measuredCup;
    const D = gramsOf(s.dose);
    const M = ev.masses.finalMass;
    const slope = isNum(D) && M > 0 && ev.masses.finalMassStatus !== 'discrepancy' ? D / M : null;
    const points = [...(extras.points || [])];
    const errOf = (tds) => ({ tds: C.R2.accuracyPercent, ey: C.extractionUncertainty(C.R2.accuracyPercent, M, D) });
    if (measuredCup) points.push({ x: measuredCup.servedYieldPercent, y: measuredCup.cupTdsPercent, kind: 'measured', r: 6, label: `Measured cup: ${measuredCup.cupTdsPercent.toFixed(2)} % TDS`, err: errOf() });
    else if (measured) points.push({ x: measured.servedYieldPercent, y: measured.cupTdsPercent, kind: 'measured', r: 6, label: `From fraction readings: ${measured.cupTdsPercent.toFixed(2)} % TDS`, err: errOf() });
    let model = null, wholeBrew = null;
    if (est.ok) {
      const c = est.central;
      model = { x: c.servedYieldPercent, y: c.cupTdsPercent, xLo: est.range.servedYieldPercent[0], xHi: est.range.servedYieldPercent[1],
        yLo: est.range.cupTdsPercent[0], yHi: est.range.cupTdsPercent[1] };
      if (isNum(c.wholeBrewTdsPercent)) wholeBrew = { x: c.recoveredYieldPercent, y: c.wholeBrewTdsPercent };
    }
    const chart = brewChart({ ratioSlope: slope, model, wholeBrew, points, envelope: extras.envelope || null, paths: extras.paths || [] });
    const c = est.ok ? est.central : null;
    const rg = est.ok ? est.range : null;
    const fr = est.ok ? Object.entries(c.concentrations).map(([id, v]) => `${esc(id)} ${r2(100 * v)} % <span class="muted">(${r2(100 * est.fractionRange[id][0])}–${r2(100 * est.fractionRange[id][1])})</span>`).join(' · ') : '';
    const r2check = C.refractometerCheck(ev);
    const check = est.ok && (measured || measuredCup) ? (() => {
      const m = measuredCup ? measuredCup.cupTdsPercent : measured.cupTdsPercent;
      const inRange = m >= rg.cupTdsPercent[0] && m <= rg.cupTdsPercent[1];
      return `<p class="small"><span class="tag measured">measured</span> ${r2(m)} % vs model ${r2(c.cupTdsPercent)} % (${m - c.cupTdsPercent >= 0 ? '+' : ''}${r2(m - c.cupTdsPercent)} pp) — ${inRange ? 'inside' : 'outside'} the model range. Measured readings are what count; they are the data a personal calibration needs.</p>`;
    })() : '';
    return `<div class="card position">
      ${extras.compact ? `<h3 style="margin-top:0">${extras.research ? 'The model, and a research comparison' : 'The model'}</h3>` : `<h3 style="margin-top:0">Where this brew sits ${measured || measuredCup ? '<span class="tag measured">measured</span> ' : ''}${est.ok ? `<span class="tag model">${measured || measuredCup ? 'model' : 'theoretical, not measured'}</span>` : ''}</h3>
      ${chart}
      <p class="small legend"><span><span class="key k-model"></span>cup (model)</span><span><span class="key k-band"></span>range</span><span><span class="key k-whole"></span>all fractions, no bypass</span><span><span class="key k-ratio"></span>mass line</span><span><span class="key k-ref"></span>SCA box</span>${points.length ? '<span><span class="key k-meas"></span>measured</span>' : ''}</p>`}
      ${est.ok ? `<div class="stats">
        <div class="stat"><span class="lab">Cup strength (TDS)</span><span class="val">≈ ${r2(c.cupTdsPercent)} %</span><span class="rng">range ${r2(rg.cupTdsPercent[0])}–${r2(rg.cupTdsPercent[1])}</span></div>
        <div class="stat"><span class="lab">Delivered yield</span><span class="val">≈ ${r1(c.servedYieldPercent)} %</span><span class="rng">range ${r1(rg.servedYieldPercent[0])}–${r1(rg.servedYieldPercent[1])}</span></div>
        <div class="stat"><span class="lab">Model: all fractions combined, no bypass</span><span class="val">≈ ${r2(c.wholeBrewTdsPercent)} %</span><span class="rng">TDS at ${r1(c.recoveredYieldPercent)} % recovered yield</span></div>
        <div class="stat"><span class="lab">Model: total extraction from the grounds, incl. liquid left in the bed (not measurable here)</span><span class="val">≈ ${r1(c.groundsExtractionPercent)} %</span><span class="rng">range ${r1(rg.groundsExtractionPercent[0])}–${r1(rg.groundsExtractionPercent[1])}</span></div>
      </div>` : `<p class="small">Theoretical position unavailable: ${esc((est.reasons || []).join('; ') || 'not enough logged data')}.</p>`}
      ${slope && !extras.compact ? `<p class="small">Exact from your scale: this cup lies on the line <b>TDS = extraction × ${slope.toFixed(4)}</b> (${r1(D)} g dose ÷ ${r1(M)} g cup). Only the position along it is estimated.</p>` : ''}
      ${extras.compact ? '' : check}
      ${r2check ? `<p class="small"><span class="tag measured">cup vs fractions</span> ${esc(r2check.message)}</p>` : ''}
      ${extras.research && (est.ok || ev.measuredCup || ev.mode === 'measured') ? expectedTasteBlock(s, cup) : ''}
      ${est.ok ? `<details class="sec"><summary>How this is estimated</summary><div class="body">
        <p class="small">${est.mode === 'percolation'
          ? 'Your logged times, water and fraction weights run through a percolation version of the same model: grounds wet as the bed takes up its water, about half of the equilibrium amount dissolves on wetting (the "rinse"), the rest approaches equilibrium, and the effluent leaves at the bed liquid\'s concentration. How much water the bed kept and when each fraction ran come from your weights and taps. Bypass water adds no coffee.'
          : 'Your logged times, water and fraction weights run through a published full-immersion extraction model: at first wetting about half of the equilibrium amount dissolves at once (the "rinse"), the rest approaches equilibrium exponentially, each drain removes liquid at the bed\'s concentration, and the liquid left in the bed carries into the next stage. Bypass water adds no coffee.'}</p>
        <p class="small">Model fraction strengths: ${fr}</p>
        <ul class="small">${est.basis.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>
        ${(() => { const g = est.mode === 'percolation' ? C.MODEL.percolation.grid : C.MODEL.grid; return `<p class="small">Range = 27 combinations of equilibrium yield ${g.eEq.map((v) => r1(100 * v) + ' %').join(' / ')}, rinse fraction ${g.rinse.join(' / ')}, rate ${g.kPerMin.join(' / ')} min⁻¹: a spread of plausible physics, not a confidence interval.</p>`; })()}
        ${est.assumptions.length ? `<p class="small"><b>Assumed for this brew:</b> ${est.assumptions.map(esc).join('; ')}.</p>` : ''}
        <p class="small muted">${esc(est.validity)}</p>
      </div></details>` : ''}
    </div>`;
  }

  function hull(pts) {
    const p = pts.filter((q) => isNum(q.x) && isNum(q.y)).slice().sort((a, b) => a.x - b.x || a.y - b.y);
    if (p.length < 3) return p;
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const lo = []; for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
    const up = []; for (const q of p.slice().reverse()) { while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
    return lo.slice(0, -1).concat(up.slice(0, -1));
  }
  function viewExplore() {
    const s = exploreSession();
    const close = `<div class="sheethead"><h1 style="margin:0">Explore</h1><span class="spacer"></span><button class="btn small" data-act="close">Done</button></div>`;
    if (!s) return `<div class="sheet" role="dialog" aria-label="Explore"><div class="inner">${close}<p>No brews yet.</p>${libraryBlock()}</div></div>`;
    const cup = cupOf(s);
    const { input, planned } = cupInputFor(s, cup);
    const ev = C.evaluateCup(input);
    const inv = C.inventory(s);
    const collected = s.fractions.filter((f) => f.collected);
    const mb = C.massBalance({ doseGrams: s.dose.valueGrams, contactWater: s.stages.map((st) => (st.water ? st.water.valueGrams : st.waterTarget)),
      collected: collected.map((f) => f.collected.valueGrams) });
    const nominalWater = s.stages.some((st) => !st.water);
    // overlays for the chart: scenario point, bypass / early-return paths, tutorial grid
    const pts = []; const paths = []; let envelope = null;
    if (ev.mode === 'scenario' && ev.strength) {
      pts.push({ x: ev.strength.servedYieldPercent, y: ev.strength.cupTdsPercent, kind: 'scenario', r: 6, label: `SCENARIO: ${ev.strength.cupTdsPercent.toFixed(3)} % TDS` });
    }
    if (ev.solids && ev.strength) {
      const base = ev.masses.selectedGrams + ev.masses.otherGrams;
      paths.push({ cls: 'path', label: 'Bypass dilution 0–90 g (physical identity)', pts: C.bypassPath({ solidsDelivered: ev.solids.solidsDelivered, doseGrams: s.dose.valueGrams, baseMassWithoutBypass: base, bypassFrom: 0, bypassTo: 90 }) });
      const eRow = ev.masses.perFraction.find((p) => p.id === 'E'); const eSol = ev.solids.perFraction.find((p) => p.id === 'E');
      if (eRow && eSol && isNum(eSol.concentration) && eRow.available) {
        paths.push({ cls: 'path2', label: 'E returned 0 → 100 % (other streams fixed)', pts: C.earlyReturnPath({ doseGrams: s.dose.valueGrams, availableE: eRow.available, cE: eSol.concentration,
          otherSolids: ev.solids.solidsDelivered - eSol.solidsSelected, otherMass: ev.masses.modelMass - eRow.selected }) });
      }
    }
    let grid = null;
    if (state.tutorial && collected.length) {
      grid = C.sensitivityGrid({ ...input, scenario: null });
      envelope = hull(grid.map((g) => ({ x: g.servedYieldPercent, y: g.tdsPercent })));
      grid.forEach((g) => { if (isNum(g.tdsPercent)) pts.push({ x: g.servedYieldPercent, y: g.tdsPercent, kind: 'scenario', r: 3, label: `Tutorial: ${g.label}` }); });
    }
    const scnOn = s.scenario.enabled;
    const fid = s.fractions.find((f) => f.id === 'E') ? 'E' : (s.fractions[0] || {}).id;
    const temps = s.temps || {};
    const streams = [{ grams: ev.masses.selectedGrams, tempC: temps.coffee ?? null, label: 'combined fractions' }]
      .concat(cup.bypass.map((b) => ({ grams: b.grams, tempC: isNum(b.tempC) ? b.tempC : null, label: b.label })));
    const tmix = C.mixTemperature({ streams, vessel: isNum(temps.vesselJK) ? { heatCapacityJPerK: temps.vesselJK, tempC: temps.vesselC ?? null } : null });
    const prefTrials = state.sessions.flatMap((x) => (x.preferences || []).map((p) => ({ preferred: p.preferredCupId ? ((x.cups.find((c) => c.id === p.preferredCupId) || {}).label || '').replace('Cup ', '') : 'none', condition: p.preferredCupId ? (x.cups.find((c) => c.id === p.preferredCupId) || {}).condition : null })));
    const ps = C.preferenceSummary(prefTrials);
    return `<div class="sheet" role="dialog" aria-label="Explore"><div class="inner">${close}
      <p class="small muted">${esc(s.bean.name || 'Unnamed bean')}, ${when(s.createdAt)}, ${esc(cup.label.toLowerCase())}. Nothing here is needed to brew.</p>
      ${planned ? '<div class="banner">Showing the <b>planned</b> blend — nothing has been poured into the cup yet.</div>' : ''}

      <details class="sec" open><summary>Strength &amp; Brewing Control Chart</summary><div class="body">
        ${positionCard(s, cup, input, { points: pts, envelope, paths })}
        ${ev.mode === 'scenario' ? `<div class="banner scenario" role="note"><span class="tag scenario">scenario / not measured</span> ${esc((ev.notes[0] || '').replace(/^SCENARIO \/ NOT MEASURED\.\s*/, ''))}</div>` : ''}
        ${grid ? '<div class="banner scenario"><span class="tag scenario">tutorial</span> Nine deliberately different hypotheses (3 recovered yields × 3 E:M:L profiles). The hatched area is their envelope — not a confidence interval.</div>' : ''}
        ${paths.length ? '<p class="small muted">Solid line: adding 0–90 g bypass (pure dilution). Dashed line: returning 0–100 % of E.</p>' : ''}
        ${ev.strength ? `<dl class="kv"><dt>Cup TDS</dt><dd>${pct(ev.strength.cupTdsPercent, 4)} ${provTag(ev.strength.provenance)}</dd><dt>Delivered solids ÷ dose</dt><dd>${pct(ev.strength.servedYieldPercent, 3)}</dd><dt>All recovered fractions ÷ dose</dt><dd>${pct(ev.strength.recoveredYieldPercent, 3)}</dd><dt>Solids in cup</dt><dd>${ev.solids.solidsDelivered.toFixed(4)} g</dd></dl>` : ''}
        ${ev.measuredCup ? `<dl class="kv"><dt>Measured cup TDS</dt><dd>${pct(ev.measuredCup.cupTdsPercent, 3)} ${provTag('measured_tds')}</dd>${isNum(ev.measuredCup.residualPercentPoints) ? `<dt>Measured − mass-weighted prediction</dt><dd>${ev.measuredCup.residualPercentPoints.toFixed(3)} pp</dd>` : ''}</dl>` : ''}
        ${[...ev.issues, ...ev.warnings].map((i) => `<p class="small"><span class="tag ${i.severity === 'error' ? 'error' : 'warn'}">${i.severity}</span> ${esc(i.message)}</p>`).join('')}
        <button class="btn small" data-act="tutorial">${state.tutorial ? 'Hide' : 'Show'} tutorial hypothesis grid</button>
        <p class="small muted">Yields here count solids that reached your vessels or cup — not total extraction from the grounds (solubles left in the wet bed are unknown).</p>
      </div></details>

      <details class="sec"><summary>Measured TDS (refractometer)</summary><div class="body">
        <p class="small muted">Coffee-specific TDS from an instrument only. Water ppm/conductivity is not coffee TDS and is never subtracted automatically.${r2Device() ? ' For the R2, use Mix: it keeps the individual readings, sample temperature and grams taken. Typing here replaces those details.' : ''}</p>
        <label class="field"><span>Instrument</span><input id="tds-instrument" placeholder="e.g. DiFluid R2 (calibrated …)"></label>
        ${collected.map((f) => `<label class="field"><span>${esc(fracName(f.label))} TDS (%)</span><input inputmode="decimal" data-field="tds" data-frac="${esc(f.id)}" value="${f.concentration.provenance === 'measured_tds' ? +(f.concentration.value * 100).toFixed(4) : ''}"></label>`).join('')}
        <label class="field"><span>${esc(cup.label)} final TDS (%)</span><input inputmode="decimal" data-field="tds" data-cup="${cup.id}" value="${cup.measuredCupTds ? +(cup.measuredCupTds.value * 100).toFixed(4) : ''}"></label>
      </div></details>

      <details class="sec" ${scnOn ? 'open' : ''}><summary>What-if scenario (opt-in)</summary><div class="body">
        <p class="small">Without a refractometer, strength is unknown. A scenario asks: <i>if</i> the fractions held this much dissolved coffee, split in this ratio, what would the cup be? It is accounting, not evidence.</p>
        <button class="btn small ${scnOn ? 'primary' : ''}" data-act="scnToggle" aria-pressed="${scnOn}">${scnOn ? 'Scenario ON — tap to turn off' : 'Turn on scenario'}</button>
        ${scnOn ? `<label class="field"><span>Assumed solids recovered across all fractions (% of dose)</span><input inputmode="decimal" data-field="scn" data-f="yield" value="${s.scenario.yieldPercent ?? ''}" placeholder="choose — no default"></label>
          <p class="small muted">Relative concentration weights (any positive numbers; only the ratio matters)</p>
          <div class="grid3">${collected.map((f) => `<label class="field"><span>${esc(f.id)}</span><input inputmode="decimal" data-field="scn" data-f="${esc(f.id)}" value="${s.scenario.weights[f.id] ?? ''}"></label>`).join('')}</div>
          <div class="chips">${C.TUTORIAL_PROFILES.map((p) => `<button class="chip" data-act="scnPreset" data-p="${p.id}">${esc(p.label)}</button>`).join('')}</div>
          <p class="small muted">Presets are illustrative mechanisms, not fitted values, not sweetness, and not published V4.2 coefficients.</p>` : ''}
        <h3>Why mass alone cannot tell you TDS</h3>
        ${nonIdentBlock(input)}
      </div></details>

      <details class="sec"><summary>Fraction ledger &amp; mass balance</summary><div class="body">
        <table class="cmp"><thead><tr><th></th><th>Collected</th><th>Sampled</th><th>Lost</th><th>In cups</th><th>Left</th></tr></thead><tbody>
        ${s.fractions.map((f) => { const v = inv[f.id]; return `<tr><td>${esc(f.id)}</td><td>${g2(v.collected)}</td><td>${g2(v.sampled)}</td><td>${g2(v.lost)}</td><td>${g2(v.allocated)}</td><td>${g2(v.remaining)}</td></tr>`; }).join('')}</tbody></table>
        <dl class="kv" style="margin-top:10px"><dt>Contact water${nominalWater ? ' (some nominal)' : ''}</dt><dd>${g1(mb.contactWaterGrams)} g</dd><dt>Collected E+M+L…</dt><dd>${g1(mb.collectedGrams)} g</dd><dt>Apparent unrecovered</dt><dd>${g1(mb.apparentUnrecoveredGrams)} g</dd></dl>
        <p class="small muted">${esc(mb.note)}</p>${mb.issues.map((i) => `<p class="small"><span class="tag warn">check</span> ${esc(i.message)}</p>`).join('')}
        <h3>Timeline</h3><dl class="kv">${s.stages.map((st) => `<dt>${esc(st.label)} pour end</dt><dd>${clockTime(st.events.pourEndAt)}</dd><dt>valve open</dt><dd>${clockTime(st.events.valveOpenAt)}</dd><dt>flow stop</dt><dd>${clockTime(st.events.flowStopAt)}</dd>`).join('')}</dl>
      </div></details>

      <details class="sec"><summary>Cup temperature estimate</summary><div class="body">
        <p class="small muted">Energy balance from measured temperatures only. It never assumes the coffee temperature and cannot promise 60 °C.</p>
        <div class="grid2"><label class="field"><span>Combined fractions °C</span><input inputmode="decimal" data-field="temp" data-k="coffee" value="${temps.coffee ?? ''}"></label>
        <label class="field"><span>Vessel J/K (optional)</span><input inputmode="decimal" data-field="temp" data-k="vesselJK" value="${temps.vesselJK ?? ''}"></label>
        <label class="field"><span>Vessel start °C</span><input inputmode="decimal" data-field="temp" data-k="vesselC" value="${temps.vesselC ?? ''}"></label></div>
        <p class="small muted">Bypass temperatures are entered on the Mix screen after pouring.</p>
        ${isNum(tmix.tempC) ? `<p><b class="mono">${tmix.tempC.toFixed(1)} °C</b> <span class="tag scenario">estimate</span></p><ul class="small muted">${tmix.assumptions.map((a) => `<li>${esc(a)}</li>`).join('')}</ul>` : `<p class="small">Not computable — missing: ${esc(tmix.missing.join(', ') || 'streams')}</p>`}
      </div></details>

      <details class="sec"><summary>A/B blind test from this brew</summary><div class="body">
        <p class="small">Splits this brew's inventory into two equal-mass cups that differ only in how much of one fraction returns. Withheld coffee is replaced by water so both cups weigh the same.</p>
        <div class="grid3"><label class="field"><span>Fraction</span><select id="ab-frac">${collected.map((f) => `<option ${f.id === fid ? 'selected' : ''}>${esc(f.id)}</option>`).join('')}</select></label>
        <label class="field"><span>Cup A %</span><input id="ab-a" inputmode="decimal" value="65"></label><label class="field"><span>Cup B %</span><input id="ab-b" inputmode="decimal" value="100"></label></div>
        <button class="btn block" data-act="planAB" ${collected.length ? '' : 'disabled'}>Plan two blind cups</button>
        ${s.experiment ? `<p class="small">Planned: ${s.experiment.conditions.map((c) => `code ${esc(c.code)}`).join(' vs ')} (key hidden until tasted).</p>` : ''}
        <h3>Across all brews</h3><p class="small">${esc(ps.sentence)}${isNum(ps.twoSidedSignTestP) ? ` Sign-test p = ${ps.twoSidedSignTestP.toFixed(2)}.` : ''}</p><p class="small muted">${esc(ps.caution)}</p>
      </div></details>

      <details class="sec"><summary>Water profiles</summary><div class="body">
        <p class="small muted">Conductivity ppm alone does not tell hardness, alkalinity or which ions are present. Record the recipe.</p>
        ${state.settings.waters.map((w) => `<p class="small"><b>${esc(w.name)}</b> · ${isNum(w.conductivityPpm) ? w.conductivityPpm + ' ppm (conductivity)' : 'ppm —'} · GH ${esc(w.gh || '—')} · KH ${esc(w.kh || '—')} · ${esc(w.recipe || '')} <button class="btn small ghost" data-act="waterDel" data-id="${w.id}">remove</button></p>`).join('')}
        <div class="grid2"><label class="field"><span>Name</span><input id="wp-name" placeholder="52 ppm drops"></label><label class="field"><span>Conductivity ppm</span><input id="wp-ppm" inputmode="decimal"></label>
        <label class="field"><span>GH (as measured)</span><input id="wp-gh"></label><label class="field"><span>KH / alkalinity</span><input id="wp-kh"></label></div>
        <label class="field"><span>Recipe / source</span><input id="wp-recipe" placeholder="e.g. distilled + 4 drops Aquacode"></label><button class="btn small" data-act="water">Add water</button>
      </div></details>

      ${libraryBlock()}

      <details class="sec"><summary>Diagnostics &amp; settings</summary><div class="body">
        <pre class="small mono" style="white-space:pre-wrap">${esc(diagnosticsText())}</pre>
        <div class="row"><button class="btn small" data-act="persist">Protect storage</button><button class="btn small" data-act="sound">Hold-end beep: ${state.settings.sound ? 'on' : 'off'}</button><button class="btn small" data-act="competeToggle">Compete tab: ${state.settings.compete ? 'on' : 'off'}</button><button class="btn small" data-act="diag">Copy diagnostics</button></div>
      </div></details>
    </div></div>`;
  }
  function nonIdentBlock(input) {
    const profiles = [{ label: 'E:M:L = 1.5 : 1.0 : 0.5 % TDS', c: { E: 0.015, M: 0.01, L: 0.005 } }, { label: 'E:M:L = 3.0 : 2.0 : 1.0 % TDS', c: { E: 0.03, M: 0.02, L: 0.01 } }];
    if (!input.fractions.some((f) => f.id === 'E') || !input.fractions.every((f) => f.collected !== null)) return '<p class="small muted">Available after an E/M/L brew is collected.</p>';
    const rows = profiles.map((p) => {
      const r = C.evaluateCup({ ...input, measuredFinalMass: null, measuredCupTds: null, scenario: null, fractions: input.fractions.map((f) => ({ ...f, concentration: { value: p.c[f.id] ?? 0.01, provenance: PROV.MEASURED_TDS } })) });
      return `<tr><td>${p.label}</td><td>${r.strength ? r.strength.cupTdsPercent.toFixed(2) : '—'}</td><td>${r.strength ? r.strength.servedYieldPercent.toFixed(1) : '—'}</td></tr>`;
    });
    return `<p class="small">Your exact masses fit both of these invented profiles equally well, yet they put the cup in very different places:</p>
      <table class="cmp"><thead><tr><th>Hypothetical</th><th>TDS %</th><th>Yield %</th></tr></thead><tbody>${rows.join('')}</tbody></table>
      <p class="small muted">Recipe time, grind and dose are logged as covariates, not formula inputs.</p>`;
  }
  function libraryBlock() {
    const b = state.bibliography;
    const list = b && b.sources ? b.sources : [];
    return `<details class="sec"><summary>Research library</summary><div class="body">
      <p class="small muted">Summaries in our own words with what each study supports and what it does not establish for V4.2. Open the originals for figures and methods.</p>
      ${!b ? '<p class="small">Loading…</p>' : b.error ? '<p class="small">Library file not available offline yet.</p>' : list.map((x) => `<div style="margin:10px 0"><b class="small">${esc(x.id)} · ${esc(x.short)}</b> <span class="tag ${x.access === 'full-text' ? 'measured' : 'missing'}">${esc(x.access)}</span>
        <p class="small">${esc(x.supports)}</p><p class="small muted">Not established: ${esc(x.notEstablished)}</p>${x.doi ? `<p class="small mono">${esc(x.doi)}</p>` : ''}</div>`).join('')}
    </div></details>`;
  }
  /** The result chart on its own sheet: edge to edge, with a 2× zoom that scrolls to the cup. */
  function viewChartSheet() {
    const c = state.chart || {}; const s = byId(c.sid); const cup = s && s.cups.find((x) => x.id === c.cid);
    const r = cup && C.brewResult(s, cup.id, { history: state.sessions, targetTds: targetTds() });
    const head = `<div class="sheethead"><h1 style="margin:0">Brewing chart</h1><span class="spacer"></span><button class="btn small" data-act="close">Done</button></div>`;
    if (!r || !r.ok) return `<div class="sheet" role="dialog" aria-label="Brewing chart"><div class="inner">${head}<p>Nothing to draw for this cup yet.</p></div></div>`;
    const whole = null; const z = c.zoom === 2 ? 2 : 1;
    return `<div class="sheet chart-sheet" role="dialog" aria-label="Brewing chart, full screen"><div class="inner">${head}
      <div class="seg zoomseg" role="group" aria-label="Chart size"><button data-act="chartZoom" data-v="1" aria-pressed="${z === 1}">Fit</button><button data-act="chartZoom" data-v="2" aria-pressed="${z === 2}">Zoom 2×</button></div>
      <div class="chart-zoom" data-zoom="${z}">${resultChart(r, { whole, clip: 'rcs-clip' })}</div>
      ${resultLegend(r, whole)}
      <p class="small muted">${z === 2 ? 'Scroll sideways and down to move around the chart.' : 'Zoom 2× for larger labels, or pinch to zoom.'}</p>
    </div></div>`;
  }
  function viewScaleSheet() {
    const bt = btAvailable();
    return `<div class="sheet" role="dialog" aria-label="Scale connection"><div class="inner">
      <div class="sheethead"><h1 style="margin:0">Scale</h1><span class="spacer"></span><button class="btn small" data-act="close">Done</button></div>
      ${bt ? liveScaleCard() : `<div class="card"><p><span class="pill"><span class="dot"></span>Manual</span></p>
        <p>Safari on iPhone has no Web Bluetooth, so here you read the scale display and type the number. Each weight is stored as <span class="tag measured">weighed</span> with the time you entered it.</p>
        <p>To connect a TIMEMORE scale, open this page in <b>Bluefy</b>. There the app weighs for you, detects each pour and draws it. Bluefy keeps its own journal; move brews with Export and Import.</p></div>`}
      ${bt && scale.status !== 'connected' ? traceCard() : ''}
      ${bt ? btCheckCard('scale') : ''}
    </div></div>`;
  }
  function liveScaleCard() {
    const cal = scaleCal();
    const head = '<h3 style="margin-top:0">TIMEMORE scale</h3>';
    const err = scale.error ? `<p class="small bt-error" role="alert">${esc(scale.error)}</p>` : '';
    if (scale.status === 'choosing') return `<div class="card">${head}<p>Pick your scale in the list Bluefy shows. If the list closed without connecting, tap <b>Try again</b>.</p>
      <div class="row"><button class="btn primary grow" data-act="scaleConnect">Try again</button><button class="btn ghost" data-act="scaleCancel">Cancel</button></div></div>`;
    if (scale.status === 'connecting') return `<div class="card">${head}<p>Connecting to <b>${esc(scale.name)}</b>…</p>
      <div class="row"><button class="btn grow" data-act="scaleConnect">Pick another device</button><button class="btn ghost" data-act="scaleCancel">Cancel</button></div></div>`;
    if (scale.status === 'reconnecting') return `<div class="card">${head}<p>Lost <b>${esc(scale.name)}</b>. Reconnecting (try ${scale.retries} of 3)… Readings already taken are kept.</p>
      <div class="row"><button class="btn ghost" data-act="scaleCancel">Stop trying</button></div></div>`;
    if (scale.status === 'wrong-device') return `<div class="card">${head}<p><b>${esc(scale.name)}</b> is your DiFluid R2, not the scale. Connect the R2 from a reading on the Mix screen; here, pick the scale.</p>
      <button class="btn primary block" data-act="scaleConnect">Pick the scale</button></div>`;
    if (scale.status === 'no-protocol') {
      const found = scale.services.length ? `; it offers ${scale.services.map((u) => esc(uuid16(u))).join(', ')}` : '';
      const tm = scale.kind && scale.kind.kind === 'timemore';
      return `<div class="card">${head}
      <p>${tm ? `Found <b>${esc(scale.name)}</b>, a TIMEMORE scale, but it doesn't use the Bluetooth format TIMEMORE published for the DOT and Basic3 Link (no FFF0 service${found}).`
        : `<b>${esc(scale.name)}</b> doesn't use TIMEMORE's published Bluetooth format (no FFF0 service${found}). If it isn't your scale, pick another device.`}</p>
      <p class="small">Record its data and send me the file: with a minute of readings and two known weights, a reader can be written for it.</p>
      <div class="row"><button class="btn primary grow" data-act="scaleRecord">Record its data</button><button class="btn grow" data-act="scaleConnect">Pick another device</button></div></div>`;
    }
    if (scale.status !== 'connected') return `<div class="card">${head}
      <p>Connect the scale and the app weighs for you: it notices when you start and stop pouring, draws every pour against the recipe, and fills in weights when the reading is steady.</p>
      <p class="small muted">Reads TIMEMORE's published format (service FFF0). Nothing is ever sent to the scale.</p>
      ${scale.status === 'disconnected' && scale.device
        ? `<div class="row"><button class="btn primary grow" data-act="scaleReconnect">Reconnect ${esc(scale.name)}</button><button class="btn grow" data-act="scaleConnect">Pick a device</button></div>`
        : `<p class="small">Before you tap: close the TIMEMORE app and wake the scale.</p><button class="btn primary block" data-act="scaleConnect">Connect scale</button>`}
      ${err}</div>`;
    const g = scaleGrams();
    const live = `<div class="scale-live"><span data-tick="scale-g">${isNum(g) ? `${g1(g)} g` : isNum(scale.lastRaw) ? String(scale.lastRaw) : '—'}</span>${isNum(g) ? '' : '<small>raw</small>'}</div>`;
    const checkForm = `<div class="row"><input id="scale-check" inputmode="decimal" placeholder="grams on the display" style="max-width:180px"><button class="btn small" data-act="scaleCheck">Check</button></div>`;
    let body;
    if (!scale.frames) body = '<p>Connected. Waiting for weight data…</p>';
    else if (!cal) body = `<p class="small">These are raw numbers from the scale. Put something on it, type what the display shows and tap <b>Check</b>.</p>${checkForm}`;
    else if (!scaleVerified()) body = `<p class="small"><span class="tag measured">1 of 2 checks</span> Pours are drawn now. Check once more with something at least 10 g heavier or lighter, and weights will be filled in for you too.</p>${checkForm}`;
    else body = `<p class="small"><span class="tag measured">checked</span> Matches the display (${cal.confirmations.map((x) => g1(x) + ' g').join(', ')}).</p>
      <label class="field row"><input type="checkbox" data-field="scaleAuto" ${scaleAuto() ? 'checked' : ''} style="width:24px;height:24px"> <span style="margin:0">Start the clock and end each pour when the scale sees it</span></label>
      <p class="small muted">The pour end is taken when the flow has stopped for 2 s and at least 90 % of the water is in. Undo puts it back.</p>`;
    return `<div class="card">${head}<p class="small"><b>${esc(scale.name)}</b>${scale.overload ? ' · <span style="color:var(--danger)">overload</span>' : ''}</p>${live}${body}
      <div class="row"><button class="btn small ghost" data-act="scaleDisconnect">Disconnect</button>${cal ? '<button class="btn small ghost" data-act="scaleRecheck">Check again from scratch</button>' : ''}</div></div>`;
  }
  function traceCard() {
    const tmLine = trace.tmFrames ? `<p class="small"><span class="tag measured">recognised</span> ${trace.tmFrames} frames in TIMEMORE's published format (CRC ${esc(trace.tm.variant)}). Last raw weight value: <b>${trace.lastRaw}</b>. Raw counts are not grams until checked against the display.</p>`
      : trace.frames.length ? '<p class="small"><span class="tag missing">unknown format</span> Data is arriving but not in TIMEMORE\'s published framing. The trace is what decodes it.</p>' : '';
    return `<div class="card"><h3 style="margin-top:0">Record a Bluetooth trace</h3>
      <p class="small">If your scale isn't recognised above, a short recording of its Bluetooth data lets the format be decoded. Nothing is sent to the scale.</p>
      ${trace.status === 'recording' || trace.status === 'disconnected' ? `
        <p class="small"><b>${esc(trace.info.name || 'Device')}</b>: ${trace.chars.length} channel${trace.chars.length === 1 ? '' : 's'}, ${trace.chars.filter((c) => c.props.includes('notify') || c.props.includes('indicate')).length} sending. <b>${trace.frames.length}</b> packets recorded${trace.status === 'disconnected' ? ' (disconnected)' : ''}.</p>
        ${tmLine}
        <div class="row"><input id="trace-g" inputmode="decimal" placeholder="grams on the display" style="max-width:170px"><button class="btn small" data-act="traceMark">Mark this weight</button><button class="btn small ghost" data-act="traceMark" data-empty="1">Mark empty</button></div>
        <p class="small muted">${trace.marks.length ? trace.marks.map((m) => `${clockText((m.at - trace.startedAt) / 1000)} ${m.grams === 0 ? 'empty' : m.grams + ' g'}`).join(' · ') : 'Marks: none yet.'}</p>
        <div class="row"><button class="btn primary grow" data-act="traceSave" ${trace.frames.length ? '' : 'disabled'}>Save the trace</button><button class="btn small ghost" data-act="traceStop">Stop</button></div>`
      : `<ol class="howto small"><li>Turn the scale on and empty it.</li><li>Connect and pick the scale from the list.</li><li>Tap <b>Mark empty</b>, then put on something you know the weight of, type what the display shows and tap <b>Mark this weight</b>. Do this two or three times with different weights.</li><li>Save the trace and send me the file.</li></ol>
        ${trace.status === 'choosing' || trace.status === 'connecting'
          ? `<p class="small">${trace.status === 'choosing' ? 'Pick the scale in the list Bluefy shows.' : `Connecting to <b>${esc(trace.info.name || 'the device')}</b>…`}</p>
             <div class="row"><button class="btn grow" data-act="traceConnect">Try again</button><button class="btn ghost" data-act="traceCancel">Cancel</button></div>`
          : '<button class="btn block" data-act="traceConnect">Connect and record</button>'}`}
      ${trace.error ? `<p class="small bt-error" role="alert">${esc(trace.error)}</p>` : ''}
    </div>`;
  }
  /** Short description of a stored reading. */
  function readingText(c) {
    if (!c || !isNum(c.value)) return '';
    const r = c.reading;
    if (!r) return `${(c.value * 100).toFixed(2)} %${c.instrument ? `, ${esc(c.instrument)}` : ''}`;
    const sm = C.refractometerSummary(r.tdsPercent);
    return `${(c.value * 100).toFixed(2)} %, ${r.tdsPercent.length > 1 ? `mean of ${r.tdsPercent.length}${isNum(sm.sd) ? ` (SD ${sm.sd.toFixed(2)})` : ''}` : 'one reading'}${isNum(r.sampleTempC) ? ` at ${r.sampleTempC.toFixed(1)} °C` : ''}`;
  }
  function viewR2Sheet() {
    const d = state.r2; const s = d && byId(d.sessionId);
    if (!d || !s) return '';
    const target = d.kind === 'cup' || d.kind === 'state' ? s.cups.find((c) => c.id === d.id) : s.fractions.find((f) => f.id === d.id);
    const name = d.kind === 'state' ? `${s.cups.length > 1 ? target.label : 'the cup'} after the change` : d.kind === 'cup' ? (s.cups.length > 1 ? target.label : 'the cup') : fracName(target.label);
    const sm = C.refractometerSummary(d.values, { sampleTempC: d.sampleTempC });
    const z = state.settings.refractometer && state.settings.refractometer.lastZeroAt;
    const zMin = z ? Math.round((now() - z) / 60000) : null;
    let ey = '';
    if (sm.ok && d.kind === 'cup') {
      const ev = C.evaluateSessionCup(s, d.id); const D = gramsOf(s.dose); const M = ev.masses.finalMass;
      if (M > 0 && D > 0) ey = `<p class="small">That puts the cup at <b>${(sm.mean * M / D).toFixed(1)} % extraction</b> (${r1(M)} g cup, ${r1(D)} g dose), ± ${C.extractionUncertainty(sm.uncertaintyPercent, M, D).toFixed(2)} from the reading's uncertainty.</p>`;
    }
    const btHtml = btAvailable() ? (r2bt.status === 'connected' ? `
        <p class="small"><span class="pill ok"><span class="dot"></span>Connected</span> ${esc(r2bt.info.model || 'R2')}${r2bt.info.firmware ? `, firmware ${esc(r2bt.info.firmware)}` : ''}${r2bt.info.serial ? `, SN ${esc(r2bt.info.serial)}` : ''}</p>
        <div class="row"><button class="btn primary grow" data-act="r2Read" ${d.busy ? 'disabled' : ''}>Read once</button><button class="btn grow" data-act="r2Avg" ${d.busy ? 'disabled' : ''}>Average of 3</button></div>
        <div class="row" style="margin-top:6px"><button class="btn small ghost" data-act="r2Zero" ${d.busy ? 'disabled' : ''}>Zero with distilled water</button><span class="grow"></span><button class="btn small ghost" data-act="r2Disconnect">Disconnect</button></div>`
      : r2bt.status === 'choosing' || r2bt.status === 'connecting'
        ? `<p class="small">${r2bt.status === 'choosing' ? 'Pick the R2 in the list Bluefy shows. If the list closed without connecting, tap <b>Try again</b>.' : `Connecting to <b>${esc((r2bt.device && r2bt.device.name) || 'the R2')}</b>…`}</p>
           <div class="row"><button class="btn primary grow" data-act="r2Connect">Try again</button><button class="btn ghost" data-act="r2Cancel">Cancel</button></div>`
        : `<div class="row"><button class="btn grow" data-act="r2Connect">Connect the R2 by Bluetooth</button></div>
         ${r2bt.suggestAll ? '<button class="btn block" data-act="r2ConnectAll" style="margin-top:8px">Show every nearby device</button>'
           : '<p class="small muted">Turn the R2 on first and close the DiFluid app. If it doesn\'t appear, <button class="linkish" data-act="r2ConnectAll">show every nearby device</button>.</p>'}`)
      : `<p class="small muted">This browser can't use Bluetooth (Safari on iPhone has no Web Bluetooth). Read the number on the R2's screen and type it here. To read it straight from the R2, open Aliquot in a Web Bluetooth browser such as Bluefy; its journal is separate, so move brews across with Export and Import.</p>`;
    return `<div class="sheet" role="dialog" aria-label="Refractometer reading"><div class="inner">
      <div class="sheethead"><h1 style="margin:0">R2 reading</h1><span class="spacer"></span><button class="btn small" data-act="r2Close">Cancel</button></div>
      <p class="muted">For ${esc(name)}${d.kind === 'fraction' ? '. Swirl the vessel first.' : '. Stir the cup first.'}</p>
      <div class="card">${btHtml}
        ${d.busy ? `<p class="phase" style="margin:10px 0 0">${esc(d.busy)}</p>` : ''}
        ${r2bt.error ? `<p class="small bt-error" role="alert">${esc(r2bt.error)}</p>` : ''}
        <p class="small ${z && zMin < 120 ? 'muted' : ''}">${z ? `Zeroed ${zMin < 1 ? 'just now' : zMin < 120 ? `${zMin} min ago` : 'more than 2 hours ago. Zero again with distilled water.'}` : 'Not zeroed yet. Zero the R2 with distilled water before the first reading.'}
          ${btAvailable() && r2bt.status === 'connected' ? '' : '<button class="linkish" data-act="r2ZeroManual">I just zeroed it</button>'}</p>
        ${btAvailable() && r2bt.status !== 'connected' ? btCheckCard('R2') : ''}
      </div>
      <div class="card">
        <h3 style="margin-top:0">Readings</h3>
        <div class="r2vals">${d.values.length ? d.values.map((v, i) => `<button class="chip" data-act="r2Remove" data-i="${i}" aria-label="Remove ${v} %">${v.toFixed(2)} % <span aria-hidden="true">×</span></button>`).join('') : '<p class="small muted">None yet.</p>'}</div>
        <label class="field"><span>Type a reading from the R2 screen (% TDS). Several at once are fine: 1.42 1.43</span>
          <div class="row"><input id="r2-input" class="bignum grow" inputmode="decimal" placeholder="0.00" aria-label="TDS percent"><button class="btn" data-act="r2Add">Add</button></div></label>
        <div class="grid2">
          <label class="field"><span>Sample temperature (°C)</span><input inputmode="decimal" data-field="r2f" data-k="sampleTempC" value="${isNum(d.sampleTempC) ? d.sampleTempC : ''}" placeholder="optional"></label>
          ${d.kind === 'fraction' ? `<label class="field"><span>Grams taken from ${esc(target.id)}</span><input inputmode="decimal" data-field="r2f" data-k="sampleGrams" value="${isNum(d.sampleGrams) ? d.sampleGrams : ''}" placeholder="optional"></label>` : ''}
        </div>
        ${d.kind === 'fraction' ? '<p class="small muted">Grams taken are logged as a sample, so the mix targets stay right.</p>' : ''}
        ${sm.ok ? `<div class="r2sum"><span class="val">${sm.mean.toFixed(2)} %</span><span class="small">${sm.n > 1 ? `mean of ${sm.n}, SD ${sm.sd.toFixed(3)}; ±${sm.uncertaintyPercent.toFixed(2)} % including the R2's stated ±0.03 % accuracy` : `one reading; ±${sm.uncertaintyPercent.toFixed(2)} %, the R2's stated accuracy`}</span></div>` : ''}
        ${ey}
        ${sm.ok ? sm.flags.map((f) => `<p class="small"><span class="tag warn">check</span> ${esc(f)}</p>`).join('') : ''}
        <button class="btn primary block" data-act="r2Save" ${sm.ok ? '' : 'disabled'} style="margin-top:12px">Save reading</button>
        ${d.existing ? '<button class="btn small ghost danger block" data-act="r2Delete" style="margin-top:6px">Remove the saved reading</button>' : ''}
      </div>
      <details class="sec"><summary>How to get a good reading</summary><div class="body small">
        <ol class="howto">
          <li>Zero the R2 with distilled water at the start of a session.</li>
          <li>Swirl or stir, then draw a teaspoon of coffee straight away into a small covered cup or a syringe, so nothing evaporates.</li>
          <li>Let it cool to room temperature; the R2 wants the sample at 20–40 °C.</li>
          <li>Put about six drops on the prism, wait for it to settle, and take two or three readings.</li>
          <li>Wipe the prism with distilled water between samples.</li>
        </ol>
        <p class="muted">Readings that spread more than ±0.02 % (the R2's stated precision) usually mean grounds on the prism, a warm sample, or an unstirred cup.</p>
      </div></details>
      ${r2bt.log.length ? `<details class="sec"><summary>Bluetooth log</summary><div class="body"><pre class="log">${esc(r2bt.log.join('\n'))}</pre><button class="btn small" data-act="r2CopyLog">Copy log</button></div></details>` : ''}
    </div></div>`;
  }
  function viewWalkthrough() {
    return `<div class="walk" role="dialog" aria-label="How ALIQUOT works"><div class="panel">
      <div class="walkmark" aria-hidden="true"><svg class="mark" viewBox="0 0 26 22"><rect class="fe" x="1" y="7" width="6" height="14" rx="1.5"/><rect class="fm" x="10" y="2" width="6" height="19" rx="1.5"/><rect class="fl" x="19" y="11.5" width="6" height="9.5" rx="1.5"/></svg></div>
      <h2 style="margin-top:0">Three fractions, one cup</h2>
      <ol><li><b>Brew.</b> For each fraction: tare, pour, tap <b>I finished pouring</b>, wait out the hold, tap <b>Open valve</b>, then <b>Flow stopped</b>, and type the grams.</li>
      <li><b>Mix.</b> Tare the carafe and pour to each scale reading: M, then L, then 65 % of your E, then the bypass water.</li>
      <li><b>Taste</b> at about 60 °C and 45 °C. The journal saves everything as you go.</li></ol>
      <p class="small muted">After mixing you'll see where the cup sits on the brewing chart and how it should taste. Both are theoretical and marked that way; only a refractometer measures strength.</p>
      <button class="btn primary block" data-act="walkDone">Got it</button></div></div>`;
  }

  // Re-rendering replaces the DOM. Never do it under a focused text field (iOS would drop the
  // keyboard mid-entry); preserve which sections are open and the sheet's scroll position.
  let renderPending = false;
  // A tap on a button blurs the focused field first; that blur's change event must not
  // re-render (and detach) the button before its click arrives.
  let holdRender = false; let holdTimer = null;
  function fieldFocused() {
    const a = document.activeElement;
    return !!a && root.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && !['range', 'checkbox', 'file'].includes(a.type);
  }
  const secKey = (d) => { const sm = d.querySelector('summary'); return sm && sm.firstChild ? sm.firstChild.textContent.trim() : null; };
  /** Shown above every screen when something slipped past a handler: the data is saved, Reload is safe. */
  function faultBanner() {
    const f = state.fault; if (!f) return '';
    return `<div class="banner error fault" role="alert"><span><b>Something went wrong:</b> ${esc(f.message)}. Your brews are saved; Reload brings back a brew in progress.</span>
      <button class="btn small" data-act="reload">Reload</button><button class="btn small ghost" data-act="faultCopy">Copy details</button><button class="btn small ghost" data-act="faultDismiss">Dismiss</button></div>`;
  }
  // which version's news the person has already seen (stored once dismissed); a new install starts up to date
  const verNum = (v) => String(v || '0').split('.').map((x) => parseInt(x, 10) || 0);
  const verAtLeast = (a, b, parts = 3) => { const x = verNum(a), y = verNum(b); for (let i = 0; i < parts; i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); } return true; };
  const seenVersionAtLeast = (v, parts = 3) => verAtLeast(state.settings.seenVersion || '0', v, parts);
  function whatsNewCard() {
    if (seenVersionAtLeast('1.12', 2)) return '';
    const titr = !seenVersionAtLeast('1.11', 2);
    return `<div class="card whatsnew" role="status"><p style="margin:0 0 6px"><b>New in ${esc(APP_VERSION)}</b></p>
      <p class="small" style="margin:0 0 6px">After each brew you get one answer: <b>within standard</b> or not, with what to change. The rest is under <b>More detail</b>.</p>
      ${titr ? '<p class="small" style="margin:0 0 6px"><b>Triple Immersion Bloom Titration</b>: tap <b>Bloom titration</b> under Method, just below.</p>' : ''}
      <div class="row">${titr ? '<button class="btn small primary" data-act="method" data-v="tibt">Try bloom titration</button>' : ''}<button class="btn small${titr ? ' ghost' : ''}" data-act="whatsNewDone">Got it</button></div></div>`;
  }

  /** A new version has taken over in the background. Not shown mid-brew: it waits until the brew is done. */
  function updateBanner() {
    const s = active();
    if (!state.updateReady || (s && s.status === 'brewing')) return '';
    return `<div class="banner update" role="status"><span>A new version of ALIQUOT is ready.</span><button class="btn small" data-act="reload">Reload</button></div>`;
  }
  /** Last resort when even the frame (header, tabs, a sheet) fails to draw. */
  function faultPage(e) {
    return `<main id="main" class="fault-page"><h1>ALIQUOT stopped drawing</h1><p>Your brews are saved on this phone. Reload to carry on; a brew in progress comes back where it was.</p>
      <p class="small mono">${esc(String(e && e.message || e))}</p>
      <button class="btn primary block" data-act="reload">Reload</button><button class="btn block" data-act="exportJSON">Export backup</button><button class="btn ghost block" data-act="faultCopy">Copy details</button></main>`;
  }
  function render(force) {
    if (!force && (fieldFocused() || holdRender)) { renderPending = true; return; }
    renderPending = false;
    try { renderFrame(); } catch (e) {
      console.error(e);
      if (!state.fault) state.fault = { message: String(e && e.message || e), where: 'render', stack: String(e && e.stack || ''), at: now(), count: 1 };
      document.body.style.overflow = '';
      root.innerHTML = faultPage(e);
    }
  }
  function renderFrame() {
    const y = window.scrollY;
    const sheetEl = root.querySelector('.sheet'); const sheetY = sheetEl ? sheetEl.scrollTop : 0; const sheetWas = state.sheet;
    const prevSecs = new Map([...root.querySelectorAll('details.sec')].map((d) => [secKey(d), d.open]));
    let mainHtml = '';
    try {
      mainHtml = state.tab === 'brew' ? viewBrew() : state.tab === 'mix' ? viewMix() : state.tab === 'taste' ? viewTaste() : state.tab === 'compete' && state.settings.compete ? viewCompete() : viewJournal();
    } catch (e) {
      mainHtml = `<div class="banner error">Display error: ${esc(e.message)}. Your data is saved. <button class="btn small" data-act="exportJSON">Export backup</button></div>`;
      console.error(e);
    }
    let sheetHtml = '';
    try {
      sheetHtml = state.sheet === 'explore' ? viewExplore() : state.sheet === 'scale' ? viewScaleSheet() : state.sheet === 'r2' ? viewR2Sheet() : state.sheet === 'chart' ? viewChartSheet() : '';
    } catch (e) {
      // a broken sheet closes rather than taking the screen with it
      console.error(e); state.sheet = null; sheetHtml = '';
      if (!state.fault) state.fault = { message: String(e && e.message || e), where: 'sheet', stack: String(e && e.stack || ''), at: now(), count: 1 };
    }
    root.innerHTML = header() + `<main id="main">${faultBanner()}${updateBanner()}${mainHtml}</main>` + tabs()
      + sheetHtml + (state.walkthrough ? viewWalkthrough() : '') + (state.toast ? `<div class="toast" role="status">${esc(state.toast)}</div>` : '');
    document.body.style.overflow = state.sheet || state.walkthrough ? 'hidden' : '';
    root.querySelectorAll('details.sec').forEach((d) => { const k = secKey(d); if (prevSecs.has(k) && !d.hasAttribute('data-force-open')) d.open = prevSecs.get(k); });
    const sh = root.querySelector('.sheet'); if (sh && sheetWas === state.sheet) sh.scrollTop = sheetY;
    if (!state.sheet) window.scrollTo(0, y);
    const cz = root.querySelector('.chart-zoom[data-zoom="2"]');
    if (cz && state.chart && !state.chart.scrolled) {
      state.chart.scrolled = true;
      const pt = cz.querySelector('.rc-pt, .rc-pt-model');
      if (pt) {
        const a = cz.getBoundingClientRect(), b = pt.getBoundingClientRect();
        cz.scrollLeft += b.left + b.width / 2 - (a.left + a.width / 2);
        if (sh) sh.scrollTop += b.top + b.height / 2 - window.innerHeight / 2;
      }
    }
    const f = document.getElementById('import-file');
    if (f) f.onchange = () => { if (f.files[0]) handleImportFile(f.files[0]); };
  }

  // ===================================================== lab notebook (1.10)
  // Editing after brewing, cup changes, dilution and temperature, the ledger, recommendations.
  // Pure arithmetic lives in lab.js (window.AliquotLab); this block only draws and records.
  const LB = window.AliquotLab;
  const targets = () => ({ ...LB.DEFAULT_TARGETS, ...(state.settings.targets || {}) });
  const labMode = () => !!state.settings.lab;
  const BASIS = { measured: ['measured', 'measured'], derived: ['derived', 'from your readings'], scenario: ['scenario', 'scenario'], model: ['model', 'model'], inferred: ['derived', 'inferred'] };
  const basisTag = (b) => { const [cls, txt] = BASIS[b] || ['missing', 'unknown']; return `<span class="tag ${cls}">${esc(txt)}</span>`; };
  const P = (path) => esc(JSON.stringify(path));
  const dtLocal = (ms) => (isNum(ms) ? new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '');
  const editTarget = () => (state.edit && byId(state.edit.sid)) || active() || (state.journalId && byId(state.journalId)) || null;

  async function editS(s, path, value, label, op = 'set') {
    let rev = null;
    await mutate(s, () => { rev = LB.applyEdit(s, path, value, { label, reason: state.editReason || '', op }); }, { undoable: true });
    if (rev) state.editReason = '';
    return rev;
  }
  function fmtVal(v, path) {
    const k = String(path[path.length - 1] && typeof path[path.length - 1] === 'object' ? '' : path[path.length - 1]);
    if (v === null || v === undefined || v === '') return '—';
    if (typeof v === 'number') return /At$/.test(k) ? when(v) : String(Math.round(v * 1000) / 1000);
    if (typeof v === 'boolean') return v ? 'yes' : 'no';
    if (typeof v === 'string') return v.length > 36 ? v.slice(0, 36) + '…' : v;
    if (Array.isArray(v)) return v.every((x) => typeof x === 'string') ? (v.join(', ') || '—') : `${v.length} item${v.length === 1 ? '' : 's'}`;
    if (isNum(v.valueGrams)) return `${g1(v.valueGrams)} g`;
    if (isNum(v.value) && v.provenance === PROV.MEASURED_TDS) return `${(v.value * 100).toFixed(2)} % TDS`;
    if (v.type) return v.type;
    if (isNum(v.grams)) return `${g1(v.grams)} g`;
    if (v.label) return v.label;
    return 'entry';
  }
  /** One editable field bound to a path in the brew record; shows the original value once it has changed. */
  function ef(s, path, label, t = 'num', { unit = '', ph = '', options = null, value, extra = '', note = '' } = {}) {
    const cur = value !== undefined ? value : LB.getPath(s, path);
    const revs = LB.revisionsFor(s, path);
    const orig = revs.length ? revs[0].from : undefined;
    const showWas = revs.length && fmtVal(orig, path) !== fmtVal(LB.getPath(s, path), path);
    const base = `data-field="ed" data-sid="${s.id}" data-path="${P(path)}" data-t="${t}" data-label="${esc(label)}" ${extra}`;
    let input;
    if (t === 'select') input = `<select ${base}>${options.map(([val, lab]) => `<option value="${esc(val)}"${String(val) === String(cur ?? '') ? ' selected' : ''}>${esc(lab)}</option>`).join('')}</select>`;
    else if (t === 'textarea') input = `<textarea ${base} placeholder="${esc(ph)}">${esc(cur ?? '')}</textarea>`;
    else if (t === 'bool' || t === 'doseW') input = `<input type="checkbox" ${base} ${(t === 'doseW' ? cur === PROV.OBSERVED_MANUAL || cur === PROV.OBSERVED_BLE : !!cur) ? 'checked' : ''}>`;
    else {
      const type = t === 'date' ? 'date' : t === 'datetime' ? 'datetime-local' : 'text';
      const val = t === 'datetime' ? dtLocal(cur) : t === 'wrec' ? (cur && isNum(cur.valueGrams) ? cur.valueGrams : '') : (t === 'tags' || t === 'lines') ? (Array.isArray(cur) ? cur.join(', ') : '') : (cur ?? '');
      input = `<input type="${type}" ${['num', 'wrec', 'evsec'].includes(t) ? 'inputmode="decimal"' : ''} ${base} value="${esc(val)}" placeholder="${esc(ph)}">`;
    }
    const cls = t === 'bool' || t === 'doseW' ? 'field check' : 'field';
    return `<label class="${cls} ef${revs.length ? ' changed' : ''}"><span>${esc(label)}${unit ? ` (${unit})` : ''}${showWas ? ` <span class="was">was ${esc(fmtVal(orig, path))}</span>` : ''}${note ? ` <span class="small muted">${note}</span>` : ''}</span>${input}</label>`;
  }

  // ======================================== 1.11: phases, fixed output, bloom titration, flow, competition
  const isAliquotCup = (cup) => !!(cup && (cup.other || []).some((o) => o.sourceCupId));
  const outputCup = (cup) => !!(cup && cup.output && cup.output.mode === 'output');
  // the quick panel during a titration: intensity only (0–5); liking is asked separately
  const TITR_ATTRS = [['sweetness', 'Sweetness'], ['juiciness', 'Juiciness'], ['acidity', 'Acidity'], ['bitterness', 'Bitterness'],
    ['separation', 'Flavour separation'], ['body', 'Body'], ['astringency', 'Astringency'], ['aftertaste', 'Aftertaste']];
  // the simple panel: what usually decides whether a step went too far
  const TITR_SIMPLE = [['sweetness', 'Sweetness'], ['bitterness', 'Bitterness'], ['astringency', 'Astringency (dry, rough)'], ['finish', 'Clean finish']];

  /** Rebuild a saved recipe's phases (added, deleted, merged or renamed in an earlier brew). */
  function applyStructure(s, setup) {
    s.stages = setup.stages.map((t) => ({ id: t.id, label: t.label, kind: t.kind || 'closed', waterTarget: isNum(t.waterTarget) ? t.waterTarget : 0, holdSec: t.holdSec ?? null,
      holdUntilBrewClockSec: null, stir: t.stir || 'none', water: null, events: {}, vesselSwitches: [], fractionIds: (t.fractionIds || []).slice() }));
    const defs = Array.isArray(setup.fractions) ? setup.fractions : [];
    const ids = [...new Set(s.stages.flatMap((st) => st.fractionIds))];
    s.fractions = LB.syncFractionStages(s.stages, ids.map((id) => {
      const d = defs.find((x) => x.id === id) || {};
      return { id, label: d.label || id, stageId: null, collected: null, transactions: [], concentration: { value: null, provenance: PROV.MISSING }, ...(d.directToCup ? { directToCup: 'cup1' } : {}) };
    }));
    const cup = s.cups[0]; if (!cup) return;
    const known = new Set(ids);
    cup.plan = Object.fromEntries(Object.entries(cup.plan || {}).filter(([k]) => known.has(k)));
    for (const [k, v] of Object.entries((setup.blend && setup.blend.plan) || {})) if (known.has(k)) cup.plan[k] = { ...v };
    const ord = setup.blend && Array.isArray(setup.blend.order) ? setup.blend.order : cup.order;
    cup.order = ord.filter((k) => known.has(k));
    for (const k of ids) if (!cup.order.includes(k) && cup.plan[k]) cup.order.push(k);
  }

  /** Live status under the phase title: where the water and the coffee are right now. */
  function brewDash(s, st, tm) {
    if (st.kind === 'percolation') return '';
    const poured = s.stages.filter((x) => !x.skipped && isNum(x.events.pourEndAt));
    const water = sum(poured.map((x) => LB.stageWaterGrams(x).grams));
    const nominal = poured.some((x) => LB.stageWaterGrams(x).nominal);
    const sw = st.kind === 'closed' ? (isNum(st.events.valveOpenAt) ? 'open' : 'closed') : 'open';
    const direct = s.fractions.filter((f) => f.directToCup);
    const server = sum(direct.map((f) => gramsOf(f.collected) || 0));
    const pw = st.water && isNum(st.water.valueGrams) ? st.water.valueGrams : null;
    // three numbers only: what to pour, the Switch, and what is in the server (or poured so far)
    const cells = [
      ['Pour', `${g1(isNum(pw) ? pw : st.waterTarget)} g${isNum(pw) ? '' : ' <small>planned</small>'}`],
      [st.kind === 'closed' ? 'Switch' : 'Valve', sw],
      direct.length ? ['In the server', `${g1(server)} g`] : ['Water so far', `${g1(water)} g${nominal ? ' <small>plan</small>' : ''}`]
    ];
    return `<div class="dash" role="group" aria-label="Brew status">${cells.map(([k, v]) => `<div><span>${k}</span><b>${v}</b></div>`).join('')}</div>`;
  }

  /** Where the liquid went: phases → vessels → cup, from what was weighed. Concentrations only when measured. */
  function flowSVG(s, cup) {
    const W = 340; const st = s.stages.filter((x) => !x.skipped); const fr = s.fractions;
    const n = Math.max(1, st.length), m = Math.max(1, fr.length);
    const bw = (W - 8 * (n + 1)) / n, fw = (W - 8 * (m + 1)) / m;
    const sx = (i) => 8 + i * (bw + 8), fx = (j) => 8 + j * (fw + 8);
    const inv = C.inventory(s);
    const sr = LB.cupStates(s, cup.id, { model: false }); const cur = sr.current;
    const water = sum(cup.bypass.map((b) => b.grams || 0)) + sum((cup.mods || []).flatMap((x) => (x.water || []).map((w) => w.grams || 0)));
    const inCup = (id) => sum(cup.allocations.filter((a) => a.fractionId === id).map((a) => a.grams)) + sum((cup.mods || []).flatMap((x) => (x.fractions || []).filter((y) => y.fractionId === id).map((y) => y.grams)));
    const t = (x, y, txt, cls = '', anchor = 'middle') => `<text class="${cls}" x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${anchor}">${txt}</text>`;
    const box = (x, y, w, h, title, line, col, cls, line2 = '') => `<rect class="fbox ${cls}" x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${h}" rx="6" style="--c:${col}"/>`
      + t(x + w / 2, y + 15, title, 'ft') + t(x + w / 2, y + 30, line, 'fv') + (line2 ? t(x + w / 2, y + 44, line2, 'fs') : '');
    const edge = (x1, y1, x2, y2, col, cls, lab = '') => `<path class="fedge ${cls}" d="M${x1.toFixed(1)} ${y1} C ${x1.toFixed(1)} ${(y1 + y2) / 2}, ${x2.toFixed(1)} ${(y1 + y2) / 2}, ${x2.toFixed(1)} ${y2}" style="--c:${col}"/>`
      + (lab ? t((x1 + x2) / 2 + 4, (y1 + y2) / 2 + 4, lab, 'fl', 'start') : '');
    let g = '';
    const short = (x, k) => (x.length > k ? x.slice(0, k - 1) + '…' : x);
    st.forEach((x, i) => { const w = LB.stageWaterGrams(x); g += box(sx(i), 8, bw, 40, esc(short(x.label.replace(/ immersion$/i, ''), Math.floor(bw / 6.5))), `${g1(w.grams)} g ${w.nominal ? 'plan' : 'in'}`, 'var(--water)', 'phase'); });
    fr.forEach((f, j) => {
      const c = f.concentration; const meas = c && isNum(c.value) && c.provenance === PROV.MEASURED_TDS;
      const v = inv[f.id] || {}; const col = fracColor(s, f.id);
      st.forEach((x, i) => {
        if (!(x.fractionIds || []).includes(f.id)) return;
        const ph = x.vesselReading && isNum(x.vesselReading.phaseGrams) ? `${g1(x.vesselReading.phaseGrams)}` : '';
        g += edge(sx(i) + bw / 2, 48, fx(j) + fw / 2, 100, col, 'extract', ph);
      });
      g += box(fx(j), 100, fw, 52, esc(f.directToCup ? `${f.id} server` : `${f.id} kept apart`), `${g1(v.collected)} g${meas ? ` · ${(c.value * 100).toFixed(2)} %` : ''}`, col, f.directToCup ? 'server' : 'reserve',
        isNum(v.remaining) && v.remaining > 0.05 ? `${g1(v.remaining)} g left` : v.collected > 0 ? 'all used' : '');
    });
    const cw = 150, cx = W - 8 - cw, cy = 206;
    g += box(8, cy, 120, 44, 'Water added', `${g1(water)} g`, 'var(--water)', 'water');
    g += edge(128, cy + 22, cx, cy + 22, 'var(--water)', 'bypass');
    fr.forEach((f, j) => { const a = inCup(f.id); if (a > 0) g += edge(fx(j) + fw / 2, 152, cx + cw / 2, cy, fracColor(s, f.id), f.directToCup ? 'extract' : 'returned', `${g1(a)}`); });
    const out = outputCup(cup) ? cup.output : null;
    const known = cur && (cur.basis === 'measured' || cur.basis === 'derived') && isNum(cur.tdsPercent);
    g += box(cx, cy, cw, 52, esc(cup.label), `${g1(cur && cur.massGrams)} g${out ? ` of ${g1(out.targetGrams)}` : ''}`, 'var(--ink)', 'cup', known ? `${r2(cur.tdsPercent)} % ${cur.basis}` : 'strength not read');
    const pouredW = sum(st.map((x) => LB.stageWaterGrams(x).grams)); const got = sum(fr.map((f) => (inv[f.id] && inv[f.id].collected) || 0));
    const held = pouredW - got;
    const losses = sum(fr.flatMap((f) => (f.transactions || []).map((x) => x.grams || 0))) + sum((cup.mods || []).map((x) => x.removeGrams || 0));
    return `<svg class="flow" viewBox="0 0 ${W} 266" role="img" aria-label="Where the liquid went">${g}</svg>
      <p class="small legend"><span><span class="key k-water"></span>water</span><span><span class="key k-extract"></span>extract</span><span><span class="key k-reserve"></span>kept apart</span><span><span class="key k-returned"></span>returned</span></p>
      <p class="small muted">${got > 0 ? `Held in the bed or lost to evaporation: ${g1(held)} g (poured − collected, computed). ` : ''}${losses > 0 ? `Samples and spills: ${g1(losses)} g. ` : ''}Masses are what you weighed; a strength appears only once it is read.</p>`;
  }

  /** Fixed-output cup after mixing: return the bloom, then top up to the target. Only what is needed for the next step. */
  function titrationCard(s, cup) {
    const os = LB.outputStatus(s, cup.id);
    if (!os.ok) return '';
    const out = cup.output; const left = os.bloomLeftGrams; const coll = os.bloomCollectedGrams;
    const cur = os.state;
    const tz = titrState(s, cup);
    const openTaste = tz.taste; tz.taste = false; // opened once after a bloom addition; afterwards it stays as you leave it
    const plannedB = parseNum(tz.planB) || 0;
    const rem = os.targetGrams - (isNum(os.currentGrams) ? os.currentGrams : NaN) - plannedB;
    const steps = (out.bloomSteps || [1, 2.5, 5]);
    const first = !(os.bloomReturnedGrams > 0);
    const temp = cur.temp;
    const tp = rem > 0 ? LB.thermalPlan({ concentrateGrams: cur.massGrams, concentrateTempC: parseNum(tz.cupT) ?? (temp ? temp.value : null), waterGrams: rem,
      hotTempC: parseNum(tz.hotT), coolTempC: parseNum(tz.roomT), targetTempC: parseNum(tz.serveT), vesselJK: 0, vesselTempC: parseNum(tz.roomT), lossC: 0,
      extras: plannedB > 0 ? [{ grams: plannedB, tempC: parseNum(tz.bloomT) }] : [] }) : null;
    const split = tp && isNum(tp.hotGrams);
    const why = tp && !split ? (tp.reason === 'missing' ? 'Enter the cup, water and serving temperatures (and the bloom’s, if more is still to go in) to split hot and room water.'
      : tp.reason === 'same-temperatures' ? 'Hot and room water are at the same temperature, so the split makes no difference.' : '') : '';
    const clampNote = tp && tp.clamped === 'all-cool' ? `${tp.message}. Add it all at room temperature and let the cup cool to the serving temperature before tasting.`
      : tp && tp.clamped === 'all-hot' ? `${tp.message}. Use all hot water and taste a little cooler, or warm the cup first.` : '';
    const kv = [
      ['Target', `<input class="mini" inputmode="decimal" value="${g1(os.targetGrams)}" data-field="outTarget" data-sid="${s.id}" data-cup="${cup.id}" aria-label="Target beverage grams"> g`],
      ['In the cup now', `<b>${g1(os.currentGrams)} g</b> <span class="small muted">${os.currentBasis === 'weighed' ? 'weighed' : 'from your pours'}</span>`],
      ['Bloom left', `${g1(left)} of ${g1(coll)} g`],
      ['Still to add', os.over ? `<b class="warn">${g1(-os.additionalBypassGrams)} g over</b>` : `<b>${g1(os.additionalBypassGrams)} g</b>`]
    ];
    return `<div class="card titr"><h2 style="margin-top:0">Bloom titration</h2>
      <dl class="kv">${kv.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
      ${isNum(left) && left > 0.05 ? `<p class="small">${first ? `Return about ${g1(out.bloomFirstGrams ?? 5)} g, taste, then more in small steps. Returning none is fine.` : 'Taste after each addition. Stop where you like it.'}</p>
      <div class="row bloomadd">${steps.map((g) => `<button class="btn${first && g === (out.bloomFirstGrams ?? 5) ? ' primary' : ''}" data-act="bloomAdd" data-sid="${s.id}" data-cup="${cup.id}" data-g="${g}" ${g > left + 1e-9 ? 'disabled' : ''}>+${g} g</button>`).join('')}
        <input id="bloom-c" class="mini" inputmode="decimal" placeholder="g" aria-label="Bloom grams to return"><button class="btn" data-act="bloomAdd" data-sid="${s.id}" data-cup="${cup.id}" data-g="custom">Add</button>
        <button class="btn ghost" data-act="bloomAdd" data-sid="${s.id}" data-cup="${cup.id}" data-g="all">All ${g1(left)} g</button></div>` : coll > 0 ? '<p class="small">All of the bloom is in the cup.</p>' : '<p class="small muted">No bloom was weighed, so there is none to return.</p>'}
      <div class="finalw">
        ${!(rem > 0.05) ? `<p class="small">${isNum(rem) ? (rem < -0.05 ? `The cup is ${g1(-rem)} g over the target${plannedB ? ' once the planned bloom is in' : ''}. Keep it, or change the target above.` : 'No more water needed.') : 'Cup mass unknown: weigh it.'}</p>`
          : `<button class="btn${first && left > 0.05 ? '' : ' primary'} block" data-act="finalWater" data-sid="${s.id}" data-cup="${cup.id}" data-mode="${split ? 'split' : 'plain'}">Add ${g1(rem)} g water${split ? `: ${g1(tp.hotGrams)} hot + ${g1(tp.coolGrams)} room` : ''}</button>
          ${plannedB ? `<p class="small">Leaves room for ${g1(plannedB)} g of bloom.</p>` : ''}
          <details class="sec mini"><summary>Hot and room water for a serving temperature</summary><div class="body">
            <div class="grid3"><label class="field"><span>Cup now °C</span><input inputmode="decimal" data-field="titr" data-sid="${s.id}" data-cup="${cup.id}" data-k="cupT" value="${esc(tz.cupT || '')}" placeholder="${temp ? `${temp.basis === 'estimate' ? '≈' : ''}${r1(temp.value)}` : 'measure'}"></label>
              <label class="field"><span>Hot water °C</span><input inputmode="decimal" data-field="titr" data-sid="${s.id}" data-cup="${cup.id}" data-k="hotT" value="${esc(tz.hotT)}"></label>
              <label class="field"><span>Room water °C</span><input inputmode="decimal" data-field="titr" data-sid="${s.id}" data-cup="${cup.id}" data-k="roomT" value="${esc(tz.roomT)}"></label></div>
            <div class="grid3"><label class="field"><span>Serve at °C</span><input inputmode="decimal" data-field="titr" data-sid="${s.id}" data-cup="${cup.id}" data-k="serveT" value="${esc(tz.serveT)}"></label>
              <label class="field"><span>Bloom still to add (g)</span><input inputmode="decimal" data-field="titr" data-sid="${s.id}" data-cup="${cup.id}" data-k="planB" value="${esc(tz.planB)}"></label>
              <label class="field"><span>Bloom °C</span><input inputmode="decimal" data-field="titr" data-sid="${s.id}" data-cup="${cup.id}" data-k="bloomT" value="${esc(tz.bloomT)}"></label></div>
            ${split ? `${clampNote ? `<p class="small"><span class="tag warn">check</span> ${esc(clampNote)}</p>` : ''}<p class="small muted">Mixing estimate (about ${r1(tp.predictedTempC)} °C): one specific heat for coffee and water, no heat lost while pouring, the cup itself ignored. A thermometer reading replaces it.</p>` : `<p class="small">${esc(why)}</p>`}
          </div></details>`}
        <div class="row weighrow"><input id="ow-g" class="grow" inputmode="decimal" value="" placeholder="Cup weighs now (g)" aria-label="The cup weighs now, grams"><input id="ow-t" class="mini" inputmode="decimal" value="" placeholder="°C" aria-label="Cup temperature now">
          <button class="btn small" data-act="outWeigh" data-sid="${s.id}" data-cup="${cup.id}">Save</button></div>
        <p class="small muted">A weighed mass replaces the sum of your pours; a thermometer reading replaces the estimate.</p></div>
      <details class="sec mini"${openTaste ? ' open data-force-open' : ''}><summary>Taste this step <span class="small muted">${esc(cur.index === 0 ? 'as mixed' : cur.label)}</span></summary><div class="body nopad">
        ${tasteCard(`titr-${cup.id}-${cur.id}`, { title: 'Quick tasting', sub: 'How much of each; liking is separate.', attrs: labMode() ? TITR_ATTRS : TITR_SIMPLE, quick: true, data: `data-cup="${cup.id}" data-round="${esc(String(parseNum(tz.serveT) ?? out.serveTempC ?? 58))}"` })}
        <div class="row" style="padding:0 12px 12px"><input id="ts-g" class="mini" inputmode="decimal" placeholder="g"><button class="btn small" data-act="titrSample" data-sid="${s.id}" data-cup="${cup.id}">Log the sample I took out</button></div>
      </div></details>
    </div>`;
  }
  /** Readings, tables and the bloom's own strength: for the curious, under More detail. */
  function titrationNumbers(s, cup) {
    const os = LB.outputStatus(s, cup.id); if (!os.ok) return '';
    const cur = os.state; const coll = os.bloomCollectedGrams;
    const known = cur.basis === 'measured' || cur.basis === 'derived';
    const conc = (id) => { const f = s.fractions.find((x) => x.id === id); const c = f && f.concentration; return c && isNum(c.value) && c.provenance === PROV.MEASURED_TDS ? `${(c.value * 100).toFixed(2)} %` : null; };
    const srvId = (s.fractions.find((f) => f.directToCup) || {}).id;
    const opts = [...new Set([0, 5, 10, 15, coll].filter((b) => isNum(b) && b <= (coll || 0) + 1e-9).map((b) => Math.round(b * 10) / 10))].sort((a, b) => a - b);
    const tbl = LB.bypassTable({ serverGrams: os.serverGrams, bloomAvailableGrams: coll, targetGrams: os.targetGrams, bloomSteps: opts, otherGrams: -os.removedGrams });
    return `<div class="card"><h3 style="margin-top:0">Bloom titration numbers</h3>
      <dl class="kv"><dt>Server (main + late wash)</dt><dd>${g1(os.serverGrams)} g</dd><dt>Bloom returned</dt><dd>${g1(os.bloomReturnedGrams)} g</dd>
        <dt>Water added</dt><dd>${g1(os.bypassAddedGrams)} g</dd>${os.removedGrams > 0 ? `<dt>Taken out (samples)</dt><dd>${g1(os.removedGrams)} g</dd>` : ''}
        <dt>Strength now</dt><dd>${known ? `${r2(cur.tdsPercent)} % ${basisTag(cur.basis)}` : 'not read yet'}</dd></dl>
      <div class="r2row titr-r2"><button class="r2chip${cur.measured ? ' done' : ''}" data-act="r2Open" data-kind="${cur.index === 0 ? 'cup' : 'state'}" data-id="${cup.id}" ${cur.index === 0 ? '' : `data-mod="${esc(cur.id)}"`} data-sid="${s.id}"><b>Cup now</b><span>${cur.measured ? `${r2(cur.measured.tdsPercent)} %` : 'Read'}</span></button>
        ${srvId ? `<button class="r2chip${conc(srvId) ? ' done' : ''}" data-act="r2Open" data-kind="fraction" data-id="${esc(srvId)}" data-sid="${s.id}" style="--frac:${fracColor(s, srvId)}"><span class="sw" aria-hidden="true"></span><b>${esc(srvId)}</b><span>${conc(srvId) || 'Read'}</span></button>` : ''}
        <button class="r2chip${conc(os.bloomId) ? ' done' : ''}" data-act="r2Open" data-kind="fraction" data-id="${esc(os.bloomId)}" data-sid="${s.id}" style="--frac:${fracColor(s, os.bloomId)}"><span class="sw" aria-hidden="true"></span><b>${esc(os.bloomId)}</b><span>${conc(os.bloomId) || 'Read'}</span></button></div>
      <p class="small muted">With the server and the bloom read, each step's strength is worked out from the grams; a reading of the cup itself always wins.</p>
      <h4>Water needed for each bloom return</h4><table class="cmp"><thead><tr><th>Bloom in cup</th><th>Total water</th><th>Still to add</th></tr></thead><tbody>
        ${tbl.map((r) => `<tr${Math.abs(r.bloomGrams - os.bloomReturnedGrams) < 0.05 ? ' class="changed"' : ''}><td>${g1(r.bloomGrams)} g</td><td>${g1(r.totalBypassGrams)} g</td><td>${(() => { const v = r.totalBypassGrams - os.bypassAddedGrams; return v < -0.05 ? `${g1(-v)} g too much` : `${g1(Math.max(0, v))} g`; })()}</td></tr>`).join('')}</tbody></table>
      <p class="small muted">Total water = target − server − bloom returned${os.removedGrams > 0 ? ' + samples taken' : ''}. Water already in the cup is counted once.</p>
      <h4>Strength and delivered yield at ${g1(os.targetGrams)} g</h4><table class="cmp"><thead><tr><th>TDS</th><th>Solids</th><th>Delivered yield</th></tr></thead><tbody>
        ${LB.yieldTargets(gramsOf(s.dose), os.targetGrams).map((r) => `<tr><td>${r.tdsPercent.toFixed(2)} %</td><td>${r.solidsGrams.toFixed(2)} g</td><td>${r2(r.deliveredYieldPercent)} %</td></tr>`).join('')}</tbody></table>
      <p class="small muted">Delivered yield = beverage mass × TDS ÷ dose (${g1(gramsOf(s.dose))} g). The bloom you keep out is extracted but not served.</p></div>`;
  }
  function titrState(s, cup) {
    const k = `${s.id}:${cup.id}`; state.titr = state.titr || {};
    if (!state.titr[k]) state.titr[k] = { cupT: '', hotT: '90', roomT: '', serveT: String((cup.output && cup.output.serveTempC) ?? targets().tasteTempC), planB: '', bloomT: '', taste: false };
    return state.titr[k];
  }

  /** Points against bloom returned: strength (read or derived only) and each sensory attribute. No fitted lines. */
  function pointChart({ pts, xLabel, yLabel, yMin, yMax, yTicks, fmtY = (v) => String(v) }) {
    const W = 340, H = 200, Lm = 40, Rm = 12, T = 12, B = 34;
    const xMax = Math.max(5, ...pts.map((p) => p.x)) * 1.08;
    const X = (v) => Lm + v / xMax * (W - Lm - Rm), Y = (v) => H - B - (v - yMin) / (yMax - yMin) * (H - B - T);
    let grid = '';
    for (const v of yTicks) grid += `<line class="lg" x1="${Lm}" x2="${W - Rm}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}"/><text class="lt" x="${Lm - 5}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end">${fmtY(v)}</text>`;
    const st = xMax > 25 ? 10 : 5;
    for (let v = 0; v <= xMax; v += st) grid += `<line class="lg" y1="${T}" y2="${H - B}" x1="${X(v).toFixed(1)}" x2="${X(v).toFixed(1)}"/><text class="lt" x="${X(v).toFixed(1)}" y="${H - B + 14}" text-anchor="middle">${v}</text>`;
    const seen = {};
    const marks = pts.map((p) => { const k = `${p.x}|${p.y}`; const j = (seen[k] = (seen[k] || 0) + 1) - 1;
      return `<circle class="lp${p.hollow ? '' : ' filled'}" cx="${(X(p.x) + j * 4).toFixed(1)}" cy="${Y(p.y).toFixed(1)}" r="5"><title>${esc(p.title)}</title></circle>`; }).join('');
    return `<svg class="chart learnchart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(yLabel)} against ${esc(xLabel)}">${grid}
      <line class="la" x1="${Lm}" x2="${W - Rm}" y1="${H - B}" y2="${H - B}"/><line class="la" x1="${Lm}" x2="${Lm}" y1="${T}" y2="${H - B}"/>${marks}
      <text class="lx" x="${(W + Lm) / 2}" y="${H - 4}" text-anchor="middle">${esc(xLabel)}</text>
      <text class="lx" x="11" y="${(H - B + T) / 2}" text-anchor="middle" transform="rotate(-90 11 ${(H - B + T) / 2})">${esc(yLabel)}</text></svg>`;
  }
  function titrationLab(s, cup) {
    const ser = LB.titrationSeries(s, cup.id);
    const tz = titrState(s, cup);
    const attr = tz.attr || 'liking';
    const tdsPts = ser.filter((p) => isNum(p.tdsPercent)).map((p) => ({ x: p.bloomReturnedGrams, y: p.tdsPercent, hollow: p.basis !== 'measured', title: `${g1(p.bloomReturnedGrams)} g bloom: ${r2(p.tdsPercent)} % (${p.basis})` }));
    const sens = ser.flatMap((p) => p.tastings.map((t) => ({ x: p.bloomReturnedGrams, y: attr === 'liking' ? t.liking : (t.intensity || {})[attr], title: `${g1(p.bloomReturnedGrams)} g bloom${isNum(t.measuredTempC) ? `, ${t.measuredTempC} °C` : ''}` }))).filter((p) => isNum(p.y));
    const ys = tdsPts.map((p) => p.y); const lo = ys.length ? Math.floor((Math.min(...ys) - 0.05) * 20) / 20 : 1.2, hi = ys.length ? Math.ceil((Math.max(...ys) + 0.05) * 20) / 20 : 1.6;
    const tks = []; for (let v = lo; v <= hi + 1e-9; v += (hi - lo > 0.4 ? 0.1 : 0.05)) tks.push(Math.round(v * 100) / 100);
    const attrs = [['liking', 'Overall liking (1–9)'], ...TITR_ATTRS.map(([k, l]) => [k, `${l} (0–5)`])];
    const bT = (() => { const f = s.fractions.find((x) => x.id === ((cup.output && cup.output.bloomFractionId) || 'B')); const c = f && f.concentration; return c && isNum(c.value) && c.provenance === PROV.MEASURED_TDS ? c.value * 100 : null; })();
    // portions come out of the cup as it is now
    const last = ser[ser.length - 1]; const base = last && isNum(last.tdsPercent) ? last : null;
    const plan = LB.bloomComparisonPlan({ baseGrams: parseNum(tz.portion) || 40, baseTdsPercent: base ? base.tdsPercent : null, bloomTdsPercent: bT,
      bloomGrams: (tz.levels || '0, 2, 4').split(/[,;\s]+/).map(parseNum).filter(isNum), targetTdsPercent: parseNum(tz.matchT) });
    return `<div class="card"><h3 style="margin-top:0">Titration lab</h3>
      <p class="small"><b>Practical titration</b> adds bloom to the same cup and tastes each step: strength, mass and temperature change together, so a difference can’t be put down to the bloom alone.
      <b>Controlled comparison</b> pours equal portions, adds different amounts of bloom, and dilutes each to the same strength and temperature, so only the bloom differs.</p>
      <details class="sec mini"><summary>What each phase is thought to do <span class="small muted">theory</span></summary><div class="body small">
        <p><b>Bloom.</b> The first water wets the bed and drives out gas; what dissolves first is concentrated and its make-up depends on the coffee. Here it is kept apart so its effect can be tasted, not assumed.</p>
        <p><b>Main immersion.</b> Most of the dissolving happens here, while the water is far from saturated.</p>
        <p><b>Late wash.</b> Fresh water meets an already wetted, partly extracted bed and carries out more of what dissolves slowly.</p>
        <p>Compounds dissolve at overlapping rates, so no phase holds only acids, only sweetness or only bitterness. These are hypotheses from extraction kinetics; your readings and blind tastings are the evidence.</p></div></details>
      <h4>Strength against bloom returned</h4>${tdsPts.length ? pointChart({ pts: tdsPts, xLabel: 'Bloom returned (g)', yLabel: 'TDS (%)', yMin: lo, yMax: hi, yTicks: tks, fmtY: (v) => v.toFixed(2) })
        + '<p class="small muted">Filled = read with the R2; hollow = derived from readings and weights.</p>' : '<p class="small muted">No strength yet: read the cup at a step, or read the server and the bloom so later steps can be derived.</p>'}
      <h4>Tasting against bloom returned</h4><label class="field"><span>Show</span><select data-field="titr" data-sid="${s.id}" data-cup="${cup.id}" data-k="attr">${attrs.map(([k, l]) => `<option value="${k}"${k === attr ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>
      ${sens.length ? pointChart({ pts: sens, xLabel: 'Bloom returned (g)', yLabel: attr === 'liking' ? 'Liking' : (TITR_ATTRS.find(([k]) => k === attr) || [, attr])[1], yMin: attr === 'liking' ? 1 : 0, yMax: attr === 'liking' ? 9 : 5,
        yTicks: attr === 'liking' ? [1, 3, 5, 7, 9] : [0, 1, 2, 3, 4, 5] }) : '<p class="small muted">Nothing tasted for this yet. Only your own tastings are plotted; nothing is drawn between them.</p>'}
      <details class="sec mini"><summary>Plan a controlled comparison</summary><div class="body">
        <div class="grid3"><label class="field"><span>Portion of the cup (g)</span><input inputmode="decimal" data-field="titr" data-sid="${s.id}" data-cup="${cup.id}" data-k="portion" value="${esc(tz.portion || '40')}"></label>
          <label class="field"><span>Bloom in each (g)</span><input data-field="titr" data-sid="${s.id}" data-cup="${cup.id}" data-k="levels" value="${esc(tz.levels || '0, 2, 4')}"></label>
          <label class="field"><span>Match at TDS %</span><input inputmode="decimal" data-field="titr" data-sid="${s.id}" data-cup="${cup.id}" data-k="matchT" value="${esc(tz.matchT || '')}"></label></div>
        ${last && last.bloomReturnedGrams > 0 ? `<p class="small"><span class="tag warn">check</span> The cup already holds ${g1(last.bloomReturnedGrams)} g of bloom; each portion carries its share. For a clean test, plan this before returning any.</p>` : ''}
        ${plan.reason === 'needs-readings' ? `<p class="small">Needs R2 readings of the bloom${bT === null ? ' (not read yet)' : ''} and of the cup${base ? '' : ' (not read yet, or the server and bloom)'}. Nothing is calculated without them.</p>`
          : `<table class="cmp"><thead><tr><th>Bloom</th><th>Before water</th><th>Water</th><th>Final</th></tr></thead><tbody>${plan.rows.map((r) => `<tr><td>${g1(r.bloomGrams)} g</td><td>${r2(r.undilutedTdsPercent)} %</td><td>${isNum(r.waterGrams) ? g1(r.waterGrams) + ' g' : '—'}</td><td>${isNum(r.finalGrams) ? g1(r.finalGrams) + ' g' : '—'}</td></tr>`).join('')}</tbody></table>
          ${plan.reason === 'target-above-a-cup' ? '<p class="small">One portion is already weaker than that target; choose a lower TDS.</p>' : isNum(parseNum(tz.matchT)) ? `<button class="btn" data-act="bloomCompare" data-sid="${s.id}" data-cup="${cup.id}">Make these ${plan.rows.length} coded cups</button><p class="small muted">Portions come out of ${esc(cup.label.toLowerCase())}; pour the bloom and water for each on Mix, bring them to the same temperature, then taste blind.</p>` : '<p class="small muted">Enter the strength to match.</p>'}`}
      </div></details></div>`;
  }

  function cupReadingBlockLite(s, cup) {
    const m = cup.measuredCupTds;
    return m && isNum(m.value) ? `<p><span class="tag measured">measured</span> <b>${(m.value * 100).toFixed(2)} % TDS</b> <button class="linkish" data-act="r2Open" data-kind="cup" data-id="${cup.id}">Edit</button></p>`
      : `<button class="btn block" data-act="r2Open" data-kind="cup" data-id="${cup.id}" style="margin-bottom:10px">Read this cup (optional)</button>`;
  }
  // ---------------------------------------------------------------- Is my brew within standard?
  const stdCheck = (s, cup) => LB.standardsCheck(s, cup ? cup.id : null, { choice: state.settings.standard || 'auto', mine: targets() });
  const STATUS_WORD = { tds: { high: 'too strong', low: 'too weak' }, ey: { high: 'too high', low: 'too low' }, mass: { high: 'over', low: 'short' } };
  function stdRowValue(r) { return r.key === 'tds' ? `${r.value.toFixed(2)} %` : r.key === 'ey' ? `${r1(r.value)} %` : `${g1(r.value)} g`; }
  function stdRowRange(r) { return r.key === 'mass' ? `target ${g1(r.target)} g` : r.key === 'tds' ? `${r.range[0].toFixed(2)}–${r.range[1].toFixed(2)} %` : `${r.range[0]}–${r.range[1]} %`; }
  /** One verdict, two or three numbers, one line of advice. Everything else lives under More detail. */
  function standardsCard(s, cup) {
    const c = stdCheck(s, cup); if (!c.ok) return '';
    const head = { within: 'Within standard', outside: 'Outside standard', unchecked: 'Not checked yet' }[c.verdict];
    const mark = { within: '✓', outside: '!', unchecked: '?' }[c.verdict];
    const rows = c.rows.map((r) => `<div class="stdrow ${r.status}"><span class="k">${esc(r.label)}</span><b>${isNum(r.value) ? stdRowValue(r) : '—'}</b>
      <span class="rng">${stdRowRange(r)}</span><span class="sts">${r.status === 'ok' ? 'in range' : r.status === 'unknown' ? 'not read' : STATUS_WORD[r.key][r.status]}</span></div>`).join('');
    const readKind = c.stateIndex > 0 ? `data-kind="state" data-mod="${esc(c.stateId)}"` : 'data-kind="cup"';
    const opts = [['auto', 'Automatic'], ['sca', 'SCA Golden Cup'], ['mine', 'My targets']];
    return `<div class="card std v-${c.verdict}" role="status"><p class="stdhead"><span class="mark" aria-hidden="true">${mark}</span>${head}</p>
      ${rows}
      ${c.advice ? `<p class="small stdadvice">${esc(c.advice)}</p>` : ''}
      ${c.basis === 'derived' ? '<p class="small muted">From your readings and weights.</p>' : ''}
      <div class="row stdfoot"><button class="btn small${c.verdict === 'unchecked' ? ' primary' : ''}" data-act="r2Open" ${readKind} data-id="${cup ? cup.id : c.cupId}" data-sid="${s.id}">${c.basis === 'measured' ? 'Read again' : 'Read the cup'}</button>
        <label class="stdpick"><span class="small muted">Checked against <b>${esc(c.standard.name)}</b></span><select data-field="standard" aria-label="Standard to check against">${opts.map(([v, l]) => `<option value="${v}"${(state.settings.standard || 'auto') === v ? ' selected' : ''}>${l}</option>`).join('')}</select></label></div></div>`;
  }
  /** One short line for lists: the verdict and the strength. */
  function stdLine(s) {
    const c = LB.standardsCheck(s, null, { choice: state.settings.standard || 'auto', mine: targets() });
    if (!c.ok) return '';
    const t = c.rows.find((r) => r.key === 'tds');
    const word = c.verdict === 'within' ? 'within standard' : c.verdict === 'outside' ? 'outside standard' : 'not checked';
    return `<span class="stdtag v-${c.verdict}">${word}</span>${t && isNum(t.value) ? ` <span class="pos">${t.value.toFixed(2)} % TDS</span>` : ''}`;
  }
  /** A portion of another cup: show what it is, not a whole-brew verdict. */
  function aliquotCard(s, cup) {
    const sr = LB.cupStates(s, cup.id, { model: false }); const cur = sr.current;
    const src = (cup.other || []).find((o) => o.sourceCupId); const from = src && s.cups.find((c) => c.id === src.sourceCupId);
    const known = cur.basis === 'measured' || cur.basis === 'derived';
    return `<div class="card"><h3 style="margin-top:0">${esc(cup.label)}${cup.code ? `, code ${esc(cup.code)}` : ''}</h3>
      <dl class="kv"><dt>Made from</dt><dd>${g1(src && src.grams)} g of ${esc(from ? from.label : 'another cup')}</dd>
      ${cup.allocations.map((a) => `<dt>${esc(a.fractionId)} added</dt><dd>${g1(a.grams)} g</dd>`).join('')}
      <dt>Water added</dt><dd>${g1(sum(cup.bypass.map((b) => b.grams || 0)))} g</dd>
      <dt>Mass</dt><dd>${g1(cur.massGrams)} g</dd><dt>Strength</dt><dd>${known ? `${r2(cur.tdsPercent)} % ${basisTag(cur.basis)}` : 'unknown'}</dd>
      ${cup.condition ? `<dt>Condition</dt><dd>${esc(cup.condition)}</dd>` : ''}</dl>
      <p class="small muted">A portion for a side-by-side test. Extraction belongs to the whole brew, so none is given for it here.</p></div>`;
  }

  // ---------------------------------------------------------------- Compete
  const cmpRules = () => state.settings.competeRules || { ...clone(LB.COMPETE_PRESETS[0]) };
  const cmpRun = () => state.settings.competeRun || null;
  function viewCompete() {
    const R = cmpRules(); const run = cmpRun();
    const t = now();
    const phase = run ? run.phase : 'idle';
    const el = run && run.startAt ? (t - run.startAt) / 1000 : 0;
    const lim = phase === 'setup' ? R.setupSec : R.runSec;
    const remain = isNum(lim) ? lim - el : null;
    const res = run && run.phase === 'done' ? LB.rehearsalResult(R, { elapsedSec: run.elapsedSec, cups: run.cups || [] }) : null;
    const num = (k, l, u = '') => `<label class="field"><span>${l}${u ? ` (${u})` : ''}</span><input inputmode="decimal" data-field="cmpRule" data-k="${k}" value="${isNum(R[k]) ? R[k] : ''}" placeholder="not set"></label>`;
    const hist = (state.settings.rehearsals || []).slice(0, 12);
    const tri = (state.settings.triangles || []).slice(0, 12);
    const tz = state.tri || { correct: '', trials: '', label: '' };
    const tr = LB.triangleResult(parseNum(tz.correct), parseNum(tz.trials));
    return `<h1>Compete</h1>
      <p class="small muted">Practice service under competition rules. Every number is editable: rules change each season and between leagues.</p>
      <label class="field"><span>Rules</span><select data-field="cmpPreset">${LB.COMPETE_PRESETS.map((p) => `<option value="${p.id}"${R.id === p.id ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}${R.custom ? '<option selected>Edited rules</option>' : ''}</select></label>
      ${R.verified === false ? `<div class="banner warn">${esc(R.note || 'Not verified.')}</div>` : `<p class="small muted">${esc(R.note || '')}</p>`}
      <div class="card cmpclock" data-phase="${phase}">
        <p class="small muted">${phase === 'idle' ? 'Ready' : phase === 'setup' ? 'Set-up time' : phase === 'run' ? 'Service time' : 'Finished'}</p>
        <div class="clock${isNum(remain) && remain < 0 ? ' alert' : ''}" data-tick="compete">${phase === 'done' ? mmss(run.elapsedSec) : isNum(remain) ? (remain < 0 ? '+' + mmss(-remain) : mmss(remain)) : mmss(el)}</div>
        ${phase === 'run' ? `<p class="small">${(run.cups || []).length} of ${R.cups ?? '?'} served</p>` : ''}
        <div class="row">${phase === 'idle' ? `${isNum(R.setupSec) ? '<button class="btn" data-act="cmpGo" data-v="setup">Start set-up time</button>' : ''}<button class="btn primary grow" data-act="cmpGo" data-v="run">Start service</button>`
          : phase === 'setup' ? '<button class="btn primary grow" data-act="cmpGo" data-v="run">Start service</button>'
          : phase === 'run' ? `<button class="btn primary giant" data-act="cmpServe">Cup served</button><button class="btn" data-act="cmpGo" data-v="stop">Time</button>`
          : '<button class="btn" data-act="cmpGo" data-v="reset">New rehearsal</button>'}</div>
      </div>
      ${phase === 'done' ? `<div class="card"><h3 style="margin-top:0">This rehearsal</h3>
        ${(run.cups || []).map((c, i) => `<div class="grid3"><span class="small"><b>Cup ${i + 1}</b> at ${mmss(c.atSec)}</span><label class="field"><span>g</span><input inputmode="decimal" data-field="cmpCup" data-i="${i}" data-k="grams" value="${isNum(c.grams) ? c.grams : ''}"></label><label class="field"><span>TDS %</span><input inputmode="decimal" data-field="cmpCup" data-i="${i}" data-k="tdsPercent" value="${isNum(c.tdsPercent) ? c.tdsPercent : ''}"></label></div>`).join('')}
        <dl class="kv"><dt>Service time</dt><dd>${mmss(run.elapsedSec)}${res.overSec > 0 ? ` <span class="tag warn">${Math.round(res.overSec)} s over</span>` : ''}</dd>
        ${isNum(R.penaltyPerSec) ? `<dt>Time penalty</dt><dd>${res.penalty.toFixed(1)} points</dd>` : ''}${res.dq ? '<dt>Result</dt><dd><b class="warn">Over the disqualification limit</b></dd>' : ''}
        ${isNum(res.spread.grams) ? `<dt>Spread between cups</dt><dd>${g1(res.spread.grams)} g${isNum(res.spread.tdsPercent) ? `, ${r2(res.spread.tdsPercent)} % TDS` : ''}</dd>` : ''}</dl>
        ${res.issues.map((x) => `<p class="small"><span class="tag warn">check</span> ${esc(x)}</p>`).join('')}
        <label class="field"><span>Notes</span><input data-field="cmpNote" value="${esc(run.note || '')}" placeholder="what went wrong, what to change"></label>
        <button class="btn primary" data-act="cmpSave">Save rehearsal</button></div>` : ''}
      <details class="sec"><summary>Rule numbers</summary><div class="body">
        <div class="grid2">${num('setupSec', 'Set-up time', 's')}${num('runSec', 'Service time', 's')}</div>
        <label class="field"><span>Warnings at (s remaining)</span><input data-field="cmpRule" data-k="warningsSec" value="${esc((R.warningsSec || []).join(', '))}"></label>
        <div class="grid3">${num('penaltyPerSec', 'Penalty per s', 'points')}${num('maxPenalty', 'Max penalty')}${num('dqOverSec', 'Disqualified after', 's over')}</div>
        <div class="grid3">${num('cups', 'Cups')}${num('minMl', 'Min per cup', 'ml')}${num('maxTdsPercent', 'Max TDS', '%')}</div>
        <label class="field"><span>Judging</span><input data-field="cmpRule" data-k="judging" value="${esc(R.judging || '')}"></label>
        <p class="small muted">Blank means the rule does not apply. A millilitre of coffee is taken as about a gram.</p></div></details>
      <details class="sec"><summary>Can I tell them apart? <span class="small muted">triangle test</span></summary><div class="body">
        <p class="small">Someone sets three cups, two the same, coded and shuffled. You pick the odd one. Repeat; guessing gets one in three right.</p>
        <div class="grid3"><label class="field"><span>What was tested</span><input data-field="tri" data-k="label" value="${esc(tz.label)}" placeholder="e.g. 5 vs 10 g bloom"></label>
          <label class="field"><span>Correct</span><input inputmode="decimal" data-field="tri" data-k="correct" value="${esc(tz.correct)}"></label><label class="field"><span>Trials</span><input inputmode="decimal" data-field="tri" data-k="trials" value="${esc(tz.trials)}"></label></div>
        ${tr.ok ? `<p><b>${esc(tr.message)}</b> <span class="small muted">p = ${tr.pValue.toFixed(3)}</span></p><button class="btn small" data-act="triSave">Save result</button>` : ''}
        ${tri.length ? `<ul class="small">${tri.map((x) => `<li>${esc(x.label || 'Test')}: ${x.correct}/${x.trials}, p = ${x.pValue.toFixed(3)} ${x.significant ? '<span class="tag measured">distinct</span>' : ''} <span class="muted">${when(x.at)}</span></li>`).join('')}</ul>` : ''}</div></details>
      <div class="card"><h3 style="margin-top:0">Rehearsals</h3>${hist.length ? `<table class="cmp"><thead><tr><th>When</th><th>Time</th><th>Penalty</th><th>Cups</th></tr></thead><tbody>${hist.map((h) => `<tr><td>${when(h.at)}<br><span class="small muted">${esc(h.rulesName || '')}</span></td><td>${mmss(h.elapsedSec)}</td><td>${h.result.dq ? 'DQ' : h.result.penalty.toFixed(1)}</td><td>${(h.cups || []).length}</td></tr>`).join('')}</tbody></table>
        ${(() => { const ts = hist.map((h) => h.elapsedSec); const m = sum(ts) / ts.length; return ts.length > 1 ? `<p class="small muted">Mean ${mmss(m)}, fastest ${mmss(Math.min(...ts))}, slowest ${mmss(Math.max(...ts))}.</p>` : ''; })()}` : '<p class="small muted">None yet.</p>'}</div>`;
  }
  let cmpWarned = null;
  function tickCompete() {
    const run = cmpRun(); if (!run || !(run.phase === 'setup' || run.phase === 'run')) { cmpWarned = null; return; }
    const R = cmpRules(); const lim = run.phase === 'setup' ? R.setupSec : R.runSec;
    const el = (now() - run.startAt) / 1000; const remain = isNum(lim) ? lim - el : null;
    if (isNum(remain)) {
      const key = `${run.startAt}:${run.phase}`;
      if (!cmpWarned || cmpWarned.key !== key) cmpWarned = { key, done: new Set((R.warningsSec || []).filter((w) => w > remain)) };
      for (const w of [...(R.warningsSec || []), 0]) if (remain <= w && !cmpWarned.done.has(w)) { cmpWarned.done.add(w); beep(); announce(w === 0 ? 'Time.' : `${w >= 60 ? `${w / 60} minute${w === 60 ? '' : 's'}` : `${w} seconds`} left.`); }
    }
    if (state.tab !== 'compete') return;
    const c = root.querySelector('[data-tick="compete"]'); if (!c) return;
    c.textContent = isNum(remain) ? (remain < 0 ? '+' + mmss(-remain) : mmss(remain)) : mmss(el);
    c.classList.toggle('alert', isNum(remain) && remain < 0);
  }

  const titrActions = {
    async bloomAdd(d) {
      const s = byId(d.sid); const cup = s.cups.find((c) => c.id === d.cup); const os = LB.outputStatus(s, cup.id);
      let g = d.g === 'all' ? os.bloomLeftGrams : d.g === 'custom' ? parseNum((document.getElementById('bloom-c') || {}).value) : parseNum(d.g);
      if (!isNum(g) || g <= 0) { toast('Enter the grams of bloom to return'); return; }
      if (isNum(os.bloomLeftGrams) && g > os.bloomLeftGrams + 1e-9) { toast(`Only ${g1(os.bloomLeftGrams)} g of bloom is left`); return; }
      g = Math.round(g * 100) / 100;
      const total = os.bloomReturnedGrams + g;
      // no stored label: the text follows the grams if they are corrected later
      const mod = { id: 'mod-' + uid().slice(0, 8), at: now(), kind: 'bloom', water: [], fractions: [{ fractionId: os.bloomId, grams: g }], removeGrams: null, note: 'bloom titration' };
      titrState(s, cup).taste = true;
      await editS(s, ['cups', { id: cup.id }, 'mods', { id: mod.id }], mod, `${cup.label}: bloom +${g1(g)} g (${g1(total)} g in total)`, 'insert');
      toast(`${g1(g)} g of bloom recorded. Taste when ready.`);
    },
    async finalWater(d) {
      const s = byId(d.sid); const cup = s.cups.find((c) => c.id === d.cup); const tz = titrState(s, cup);
      const os = LB.outputStatus(s, cup.id); const plannedB = parseNum(tz.planB) || 0;
      const rem = os.targetGrams - os.currentGrams - plannedB; if (!(rem > 0)) return;
      const cur = os.state; const round = (x) => Math.round(x * 10) / 10;
      let water = [{ grams: round(rem), tempC: null, label: 'Water' }];
      if (d.mode === 'split') {
        const tp = LB.thermalPlan({ concentrateGrams: cur.massGrams, concentrateTempC: parseNum(tz.cupT) ?? (cur.temp ? cur.temp.value : null), waterGrams: rem, hotTempC: parseNum(tz.hotT), coolTempC: parseNum(tz.roomT),
          targetTempC: parseNum(tz.serveT), vesselJK: 0, vesselTempC: parseNum(tz.roomT), lossC: 0, extras: plannedB > 0 ? [{ grams: plannedB, tempC: parseNum(tz.bloomT) }] : [] });
        if (isNum(tp.hotGrams)) water = [{ grams: round(tp.hotGrams), tempC: parseNum(tz.hotT), label: 'Hot water' }, { grams: round(tp.coolGrams), tempC: parseNum(tz.roomT), label: 'Room-temperature water' }].filter((w) => w.grams > 0);
      }
      const mod = { id: 'mod-' + uid().slice(0, 8), at: now(), kind: 'final-water', water, fractions: [], removeGrams: null, note: `final water toward ${g1(os.targetGrams)} g`, target: { grams: os.targetGrams } };
      await editS(s, ['cups', { id: cup.id }, 'mods', { id: mod.id }], mod, `${cup.label}: final water +${g1(sum(water.map((w) => w.grams)))} g`, 'insert');
      toast('Water recorded. Weigh the cup to confirm the final mass.');
    },
    async outWeigh(d) {
      const s = byId(d.sid); const cup = s.cups.find((c) => c.id === d.cup);
      const g = parseNum((document.getElementById('ow-g') || {}).value); const t = parseNum((document.getElementById('ow-t') || {}).value);
      if (g === null && t === null) { toast('Enter a weight or a temperature'); return; }
      if ((g !== null && !(g >= 0)) || (t !== null && !isNum(t))) { toast('Enter numbers'); return; }
      const last = (cup.mods || []).slice(-1)[0];
      await mutate(s, () => {
        const at = now();
        if (last) {
          const ll = last.label || LB.describeMod(last);
          if (g !== null) LB.applyEdit(s, ['cups', { id: cup.id }, 'mods', { id: last.id }, 'measuredMassGrams'], g, { at, label: `${cup.label}: weighed after "${ll}"` });
          if (t !== null) LB.applyEdit(s, ['cups', { id: cup.id }, 'mods', { id: last.id }, 'measuredTempC'], t, { at, label: `${cup.label}: temperature after "${ll}"` });
        } else {
          if (g !== null) LB.applyEdit(s, ['cups', { id: cup.id }, 'measuredFinalMass'], { valueGrams: g, provenance: PROV.OBSERVED_MANUAL, recordedAt: at, origin: 'manual' }, { at, label: `${cup.label}: weighed` });
          if (t !== null) LB.applyEdit(s, ['cups', { id: cup.id }, 'measuredTempC'], t, { at, label: `${cup.label}: temperature` });
        }
      });
      toast('Saved');
    },
    async titrSample(d) {
      const s = byId(d.sid); const cup = s.cups.find((c) => c.id === d.cup);
      const g = parseNum((document.getElementById('ts-g') || {}).value);
      if (!isNum(g) || g <= 0) { toast('Enter the grams taken out'); return; }
      const mod = { id: 'mod-' + uid().slice(0, 8), at: now(), kind: 'sample', water: [], fractions: [], removeGrams: g, note: 'tasting sample' };
      await editS(s, ['cups', { id: cup.id }, 'mods', { id: mod.id }], mod, `${cup.label}: tasting sample −${g1(g)} g`, 'insert');
      toast('Sample logged; the remaining water to the target goes up by the same amount.');
    },
    async bloomCompare(d) {
      const s = byId(d.sid); const cup = s.cups.find((c) => c.id === d.cup); const tz = titrState(s, cup);
      const bid = (cup.output && cup.output.bloomFractionId) || 'B';
      const ser = LB.titrationSeries(s, cup.id); const f = s.fractions.find((x) => x.id === bid);
      const bT = f && f.concentration && f.concentration.provenance === PROV.MEASURED_TDS ? f.concentration.value * 100 : null;
      const portion = parseNum(tz.portion) || 40; const levels = (tz.levels || '0, 2, 4').split(/[,;\s]+/).map(parseNum).filter(isNum);
      const base = ser[ser.length - 1];
      const plan = LB.bloomComparisonPlan({ baseGrams: portion, baseTdsPercent: base && base.tdsPercent, bloomTdsPercent: bT, bloomGrams: levels, targetTdsPercent: parseNum(tz.matchT) });
      if (!plan.ok) { toast('That plan is not possible'); return; }
      const inv = C.inventory(s)[bid]; const need = sum(levels);
      if (inv && isNum(inv.remaining) && need > inv.remaining + 1e-9) { toast(`Only ${g1(inv.remaining)} g of bloom is left`); return; }
      const cur = LB.cupStates(s, cup.id).current;
      if (isNum(cur.massGrams) && portion * levels.length > cur.massGrams + 1e-9) { toast(`The cup holds ${g1(cur.massGrams)} g`); return; }
      const r = recipeById(s.recipe.id) || ALL_RECIPES[0];
      const codes = C.blindCodes(plan.rows.length, Math.random); const letters = 'ABCDEFGH'; const at = now();
      await mutate(s, () => {
        const ids = [];
        plan.rows.forEach((row, i) => {
          const id = `bc-${at.toString(36)}-${i}`; ids.push(id);
          const c = newCup(id, `Bloom ${letters[i]}`, r, codes[i]);
          c.plan = row.bloomGrams > 0 ? { [bid]: { mode: 'grams', value: row.bloomGrams } } : {}; c.order = row.bloomGrams > 0 ? [bid] : [];
          c.fixedTargets = row.bloomGrams > 0 ? { [bid]: row.bloomGrams } : null;
          c.bypassPlan = row.waterGrams > 0.05 ? [{ id: 'water', label: 'Water', grams: Math.round(row.waterGrams * 10) / 10, nominalTempC: null }] : [];
          c.other = [{ id: 'src', label: `From ${cup.label}`, grams: portion, solidsGrams: portion * base.tdsPercent / 100, solidsBasis: base.basis === 'measured' ? 'derived' : base.basis, sourceCupId: cup.id, sourceStateId: base.stateId }];
          c.condition = `${g1(row.bloomGrams)} g bloom at ${parseNum(tz.matchT).toFixed(2)} %`;
          c.design = { mode: 'bloom-compare', bloomGrams: row.bloomGrams, targetTdsPercent: parseNum(tz.matchT), sourceCupId: cup.id };
          if (!c.order.length && !c.bypassPlan.length) c.blendedAt = at;
          LB.applyEdit(s, ['cups', { id }], c, { at, op: 'insert', label: `Bloom ${letters[i]} created` });
        });
        const mod = { id: 'mod-' + uid().slice(0, 8), at, water: [], fractions: [], removeGrams: portion * plan.rows.length, note: `${plan.rows.length} portions of ${portion} g for a bloom comparison`, label: `Removed ${g1(portion * plan.rows.length)} g for a bloom comparison` };
        LB.applyEdit(s, ['cups', { id: cup.id }, 'mods', { id: mod.id }], mod, { at, op: 'insert', label: `${cup.label}: portions taken` });
        LB.applyEdit(s, ['experiment'], { type: 'bloom-compare', name: 'Bloom return at matched strength', hypothesis: 'Returning bloom changes the cup beyond its effect on strength.',
          independent: 'bloom returned (g)', variable: `bloom ${levels.join(' vs ')} g at ${parseNum(tz.matchT).toFixed(2)} %`, dependents: ['overall preference', 'sweetness', 'bitterness', 'clarity'],
          controls: ['TDS', 'serving temperature', 'portion mass', 'cup'], confounders: ['tasting order', 'cooling while pouring'],
          conditions: ids.map((id, i) => ({ cupId: id, code: codes[i], condition: s.cups.find((c) => c.id === id).condition })), tastingOrder: C.shuffle(ids.slice(), Math.random), primaryMetric: 'overall preference', createdAt: at }, { at, label: 'Experiment' });
        if (s.status === 'complete') s.status = 'tasting';
      });
      state.cupId = s.cups.find((c) => c.id.startsWith(`bc-${at.toString(36)}`)).id; state.tab = 'mix'; state.activeId = s.id; render(); window.scrollTo(0, 0);
      toast(`${plan.rows.length} coded cups. Pour each portion, then its bloom and water.`);
    },
    async stageAddPhase(d) {
      const s = active() || byId(state.journalId); if (!s) return;
      const label = ((document.getElementById('ap-label') || {}).value || '').trim();
      const g = parseNum((document.getElementById('ap-g') || {}).value); const h = parseNum((document.getElementById('ap-s') || {}).value);
      const into = (document.getElementById('ap-into') || {}).value;
      if (g !== null && !(g >= 0)) { toast('Water must be 0 g or more'); return; }
      await mutate(s, () => {
        const at = now(); let fid = into || null;
        if (into === '__new') {
          const used = new Set(s.fractions.map((f) => f.id)); let n = 1; while (used.has(`X${n}`)) n++; fid = `X${n}`;
          LB.applyEdit(s, ['fractions', { id: fid }], { id: fid, label: `${fid} — ${label || 'extra phase'}`, stageId: null, collected: null, transactions: [], concentration: { value: null, provenance: PROV.MISSING } }, { at, op: 'insert', label: `Vessel ${fid} added` });
        }
        LB.addStage(s, { afterId: d.stage, label, kind: 'closed', waterGrams: isNum(g) ? g : 0, holdSec: isNum(h) ? h : null, drainsInto: fid, at });
        logEvent(s, 'phase-added', { after: d.stage, label });
      });
      toast('Phase added after this one');
    },
    async finishBrew() {
      const s = active(); if (!s) return;
      if (!confirm('Finish brewing now? Phases not done are marked skipped. You can edit them later.')) return;
      await mutate(s, () => {
        const at = now();
        for (const st of s.stages.slice(s.stageIndex)) if (!stageComplete(s, st)) LB.applyEdit(s, ['stages', { id: st.id }, 'skipped'], true, { at, label: `${st.label} skipped (brew finished early)` });
        logEvent(s, 'brew-finished-early'); advanceIfComplete(s);
      });
      state.tab = 'mix'; render();
    },
    async phaseOp(d) {
      const s = byId(d.sid); if (!s) return;
      const at = now(); let ok = null;
      if (d.op === 'del') { if (!confirm('Delete this phase? Its vessels are handed to the phase before it, so no gram is lost.')) return; }
      await mutate(s, () => {
        if (d.op === 'up' || d.op === 'down') ok = LB.moveStage(s, d.stage, d.op === 'up' ? -1 : 1, { at });
        else if (d.op === 'del') ok = LB.deleteStage(s, d.stage, { at });
        else if (d.op === 'merge') ok = LB.mergeStages(s, d.stage, { at });
        else if (d.op === 'split') { const g = parseNum((document.getElementById('sp-' + d.stage) || {}).value); ok = LB.splitStage(s, d.stage, g, { at }); }
        else if (d.op === 'add') ok = LB.addStage(s, { afterId: d.stage, label: '', at });
      }, { undoable: true });
      toast(ok ? 'Done' : d.op === 'split' ? 'Enter grams below the phase total' : 'Not possible here');
    },
    async cmpGo(d) {
      const R = cmpRules(); const run = cmpRun() || { phase: 'idle' }; unlockAudio();
      if (d.v === 'setup') state.settings.competeRun = { phase: 'setup', startAt: now(), rulesId: R.id };
      else if (d.v === 'run') state.settings.competeRun = { phase: 'run', startAt: now(), setupUsedSec: run.phase === 'setup' ? (now() - run.startAt) / 1000 : null, cups: [], rulesId: R.id };
      else if (d.v === 'stop' && run.phase === 'run') state.settings.competeRun = { ...run, phase: 'done', elapsedSec: (now() - run.startAt) / 1000 };
      else if (d.v === 'reset') state.settings.competeRun = null;
      await saveSettings(); keepAwake(d.v === 'setup' || d.v === 'run'); render();
    },
    async cmpServe() {
      const run = cmpRun(); if (!run || run.phase !== 'run') return; const R = cmpRules();
      run.cups = [...(run.cups || []), { atSec: (now() - run.startAt) / 1000, grams: null, tdsPercent: null }];
      announce(`Cup ${run.cups.length} served.`);
      if (isNum(R.cups) && run.cups.length >= R.cups) { run.phase = 'done'; run.elapsedSec = run.cups[run.cups.length - 1].atSec; keepAwake(false); }
      await saveSettings(); render();
    },
    async cmpSave() {
      const run = cmpRun(); if (!run || run.phase !== 'done') return; const R = cmpRules();
      const result = LB.rehearsalResult(R, { elapsedSec: run.elapsedSec, cups: run.cups || [] });
      state.settings.rehearsals = [{ id: uid(), at: now(), rulesId: R.id, rulesName: R.name, rules: clone(R), elapsedSec: run.elapsedSec, setupUsedSec: run.setupUsedSec ?? null, cups: clone(run.cups || []), result, note: run.note || '', sessionId: state.activeId || null },
        ...(state.settings.rehearsals || [])].slice(0, 200);
      state.settings.competeRun = null; await saveSettings(); render(); toast('Rehearsal saved');
    },
    async triSave() {
      const tz = state.tri || {}; const r = LB.triangleResult(parseNum(tz.correct), parseNum(tz.trials)); if (!r.ok) return;
      state.settings.triangles = [{ id: uid(), at: now(), label: tz.label || '', correct: r.correct, trials: r.trials, pValue: r.pValue, significant: r.significant }, ...(state.settings.triangles || [])].slice(0, 200);
      state.tri = null; await saveSettings(); render(); toast('Triangle test saved');
    },
    async whatsNewDone() { state.settings.seenVersion = APP_VERSION; await saveSettings(); render(); },
    async competeToggle() { state.settings.compete = !state.settings.compete; await saveSettings(); if (!state.settings.compete && state.tab === 'compete') state.tab = 'journal'; render(); toast(state.settings.compete ? 'Compete tab on' : 'Compete tab hidden'); }
  };
  const titrFields = {
    titr: (d, el) => { const s = byId(d.sid); const cup = s && s.cups.find((c) => c.id === d.cup); if (!cup) return; titrState(s, cup)[d.k] = el.value; render(); },
    outTarget: async (d, el) => {
      const s = byId(d.sid); const cup = s && s.cups.find((c) => c.id === d.cup); const v = parseNum(el.value);
      if (!isNum(v) || v <= 0) { toast('Enter the target in grams'); render(); return; }
      await editS(s, ['cups', { id: cup.id }, 'output', 'targetGrams'], v, `${cup.label}: target beverage`);
    },
    cmpPreset: async (d, el) => { const p = LB.COMPETE_PRESETS.find((x) => x.id === el.value); if (!p) return; state.settings.competeRules = clone(p); await saveSettings(); render(); },
    cmpRule: async (d, el) => {
      const R = { ...cmpRules(), custom: true };
      if (d.k === 'judging') R[d.k] = el.value;
      else if (d.k === 'warningsSec') R[d.k] = el.value.split(/[,;\s]+/).map(parseNum).filter(isNum).sort((a, b) => b - a);
      else { const v = String(el.value).trim() === '' ? null : parseNum(el.value); if (v !== null && !isNum(v)) { toast('Enter a number'); render(); return; } R[d.k] = v; }
      state.settings.competeRules = R; await saveSettings(); render();
    },
    cmpCup: async (d, el) => { const run = cmpRun(); if (!run) return; const v = String(el.value).trim() === '' ? null : parseNum(el.value); run.cups[Number(d.i)][d.k] = isNum(v) ? v : null; await saveSettings(); render(); },
    cmpNote: async (d, el) => { const run = cmpRun(); if (!run) return; run.note = el.value; await saveSettings(); },
    tri: (d, el) => { state.tri = state.tri || { correct: '', trials: '', label: '' }; state.tri[d.k] = el.value; render(); }
  };

  // ---------------------------------------------------- Edit brew view
  const ROAST = ['', 'very light', 'light', 'medium-light', 'medium', 'medium-dark', 'dark'].map((x) => [x, x || '—']);
  const RECON = [['', 'leave open'], ['unlogged-water', 'water I did not log'], ['cup-loss', 'coffee lost from the cup'], ['evaporation', 'evaporation'], ['scale-error', 'the weighing was wrong']];
  const reasonOpts = Object.entries(LB.LOSS_REASONS);
  function txnReason(t) { return t.reason || (t.type === 'sample' ? (/r2|refract/i.test(`${t.note || ''} ${t.id || ''}`) ? 'refractometer' : 'tasting') : 'spill'); }
  function viewEdit(s) {
    if (!s) { state.edit = null; return viewJournal(); }
    const revs = s.revisions || [];
    const checks = LB.softChecks(s);
    const open = state.edit.open || '';
    const sec = (id, title, body, note = '') => `<details class="sec edsec"${open === id ? ' open' : ''}><summary>${title}${note ? ` <span class="small muted">${note}</span>` : ''}</summary><div class="body">${body}</div></details>`;
    const b = s.bean || {}; const e = s.equipment || {};
    const bean = ef(s, ['bean', 'name'], 'Bean', 'text') + ef(s, ['bean', 'origin'], 'Origin', 'text', { ph: 'e.g. Mt. Apo, Philippines' })
      + `<div class="grid2">${ef(s, ['bean', 'species'], 'Species', 'text', { ph: 'Arabica' })}${ef(s, ['bean', 'variety'], 'Variety', 'text', { ph: 'Catimor' })}</div>`
      + `<div class="grid2">${ef(s, ['bean', 'process'], 'Process', 'text', { ph: 'honey' })}${ef(s, ['bean', 'roastLevel'], 'Roast level', 'select', { options: ROAST })}</div>`
      + ef(s, ['bean', 'roastDate'], 'Roast date', 'date');
    const setup = ef(s, ['createdAt'], 'Brewed on', 'datetime')
      + `<div class="grid2">${ef(s, ['dose', 'valueGrams'], 'Dose', 'num', { unit: 'g' })}${ef(s, ['dose', 'provenance'], 'Dose was weighed', 'doseW')}</div>`
      + `<div class="grid2">${ef(s, ['equipment', 'grinder', 'name'], 'Grinder', 'text')}${ef(s, ['equipment', 'grinder', 'setting'], 'Setting', 'text')}</div>`
      + `<div class="grid2">${ef(s, ['equipment', 'dripper'], 'Dripper', 'text')}${ef(s, ['equipment', 'filter'], 'Filter', 'text')}</div>`
      + `<div class="grid2">${ef(s, ['equipment', 'water'], 'Water', 'text')}${ef(s, ['equipment', 'waterTdsPpm'], 'Water TDS', 'num', { unit: 'ppm' })}</div>`
      + `<p class="small muted">Water ppm comes from a conductivity meter. It describes the water and is not comparable to coffee TDS from a refractometer.</p>`
      + ef(s, ['equipment', 'kettleTempC', 'value'], 'Water temperature', 'num', { unit: '°C' });
    const base = s.brewStartAt;
    const stages = s.stages.map((st) => {
      const w = LB.stageWaterGrams(st); const ev = st.events || {};
      const sec2 = (k) => (isNum(ev[k]) && isNum(base) ? Math.round((ev[k] - base) / 100) / 10 : '');
      const evf = (k, lab) => ef(s, ['stages', { id: st.id }, 'events', k], lab, 'evsec', { unit: 's from start', value: sec2(k), extra: `data-base="${base}"` });
      const tm = C.stageTiming(st, now(), base);
      const k = s.stages.indexOf(st);
      return `<div class="edblock"><h4>${esc(st.label)}${st.skipped ? ' <span class="tag warn">skipped</span>' : ''}${st.added ? ' <span class="tag nominal">added</span>' : ''}</h4>
        ${ef(s, ['stages', { id: st.id }, 'label'], 'Name', 'text')}
        <div class="grid3">${ef(s, ['stages', { id: st.id }, 'waterTarget'], 'Planned water', 'num', { unit: 'g' })}${ef(s, ['stages', { id: st.id }, 'holdSec'], 'Planned hold', 'num', { unit: 's' })}${ef(s, ['stages', { id: st.id }, 'kind'], 'Switch', 'select', { options: [['closed', 'closed (immersion)'], ['open', 'open (drip)'], ...(st.kind === 'percolation' ? [['percolation', 'percolation']] : [])] })}</div>
        <label class="field"><span>Drains into</span><select data-field="stageDrain" data-sid="${s.id}" data-stage="${esc(st.id)}">${s.fractions.map((f) => `<option value="${esc(f.id)}"${(st.fractionIds || []).includes(f.id) ? ' selected' : ''}>${esc(fracName(f.label))}</option>`).join('')}<option value=""${(st.fractionIds || []).length ? '' : ' selected'}>nothing kept</option></select></label>
        ${st.vesselReading ? ef(s, ['stages', { id: st.id }, 'vesselReading', 'grams'], 'Server reading after this phase', 'num', { unit: 'g', note: 'cumulative' }) : ''}
        ${ef(s, ['stages', { id: st.id }, 'water'], 'Water poured', 'wrec', { unit: 'g', ph: `${st.waterTarget} planned` })}
        ${(st.extraPours || []).map((p) => `<p class="small">Extra pour ${g1(p.grams)} g${p.note ? `, ${esc(p.note)}` : ''} <button class="btn small ghost" data-act="edPourDel" data-sid="${s.id}" data-stage="${esc(st.id)}" data-pid="${esc(p.id)}">Delete pour</button></p>`).join('')}
        <div class="row"><input id="ep-${esc(st.id)}" inputmode="decimal" placeholder="g" aria-label="${esc(st.label)} extra pour grams" style="max-width:90px"><button class="btn small" data-act="edPourAdd" data-sid="${s.id}" data-stage="${esc(st.id)}">Add unplanned pour</button></div>
        <p class="small muted">Total contact water ${g1(w.grams)} g${w.nominal ? ' (planned value; not entered)' : ''}.</p>
        ${isNum(base) ? `<div class="grid2">${evf('pourStartAt', 'Pour start')}${evf('pourEndAt', 'Pour end')}</div><div class="grid2">${evf('valveOpenAt', 'Switch opened')}${evf('flowStopAt', 'Flow stopped')}</div>
          <p class="small muted">Immersion ${isNum(tm.actualHoldSec) ? Math.round(tm.actualHoldSec) + ' s' : '—'}, drawdown ${isNum(tm.drawdownSec) ? Math.round(tm.drawdownSec) + ' s' : '—'}.</p>` : '<p class="small muted">No brew clock was started, so times cannot be edited.</p>'}
        ${ef(s, ['stages', { id: st.id }, 'stir'], 'Agitation', 'text')}${ef(s, ['stages', { id: st.id }, 'skipped'], 'Stage skipped', 'bool')}
        <div class="row phaseops"><button class="btn small" data-act="phaseOp" data-op="up" data-sid="${s.id}" data-stage="${esc(st.id)}" ${k === 0 ? 'disabled' : ''} aria-label="Move ${esc(st.label)} up">↑</button><button class="btn small" data-act="phaseOp" data-op="down" data-sid="${s.id}" data-stage="${esc(st.id)}" ${k === s.stages.length - 1 ? 'disabled' : ''} aria-label="Move ${esc(st.label)} down">↓</button>
          <button class="btn small" data-act="phaseOp" data-op="merge" data-sid="${s.id}" data-stage="${esc(st.id)}" ${k === s.stages.length - 1 ? 'disabled' : ''}>Merge with next</button><button class="btn small" data-act="phaseOp" data-op="add" data-sid="${s.id}" data-stage="${esc(st.id)}">Add after</button>
          <input id="sp-${esc(st.id)}" class="mini" inputmode="decimal" placeholder="g" aria-label="Split ${esc(st.label)} after this many grams"><button class="btn small" data-act="phaseOp" data-op="split" data-sid="${s.id}" data-stage="${esc(st.id)}">Split</button>
          <button class="btn small ghost danger" data-act="phaseOp" data-op="del" data-sid="${s.id}" data-stage="${esc(st.id)}" ${s.stages.length < 2 ? 'disabled' : ''}>Delete</button></div></div>`;
    }).join('');
    const inv = C.inventory(s);
    const fractions = s.fractions.map((f) => {
      const c = f.concentration; const has = c && isNum(c.value) && c.provenance === PROV.MEASURED_TDS;
      return `<div class="edblock" style="--frac:${fracColor(s, f.id)}"><h4><span class="sw" aria-hidden="true"></span>${esc(f.id)}</h4>
        ${ef(s, ['fractions', { id: f.id }, 'label'], 'Name', 'text')}${ef(s, ['fractions', { id: f.id }, 'collected'], 'Collected', 'wrec', { unit: 'g' })}
        <p class="small">TDS: ${has ? `${(c.value * 100).toFixed(2)} % <span class="tag measured">measured</span>` : 'not measured'} <button class="btn small" data-act="r2Open" data-kind="fraction" data-id="${esc(f.id)}" data-sid="${s.id}">${has ? 'Edit readings' : 'Add reading'}</button></p>
        ${(f.transactions || []).map((t) => `<div class="row txnrow"><input inputmode="decimal" value="${t.grams}" data-field="ed" data-t="txn" data-k="grams" data-sid="${s.id}" data-path="${P(['fractions', { id: f.id }, 'transactions', { id: t.id }])}" data-label="${esc(f.id)} removal" aria-label="grams" style="max-width:80px">
          <select data-field="ed" data-t="txn" data-k="reason" data-sid="${s.id}" data-path="${P(['fractions', { id: f.id }, 'transactions', { id: t.id }])}" data-label="${esc(f.id)} removal">${reasonOpts.map(([k, l]) => `<option value="${k}"${txnReason(t) === k ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>
          <button class="btn small ghost" data-act="edDel" data-sid="${s.id}" data-path="${P(['fractions', { id: f.id }, 'transactions', { id: t.id }])}" data-label="${esc(f.id)} removal">Delete</button></div>`).join('')}
        <div class="row txnrow"><input id="et-g-${esc(f.id)}" inputmode="decimal" placeholder="g" style="max-width:80px" aria-label="${esc(f.id)} grams removed"><select id="et-r-${esc(f.id)}">${reasonOpts.map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join('')}</select><button class="btn small" data-act="edAddTxn" data-sid="${s.id}" data-frac="${esc(f.id)}">Log removal</button></div>
        <p class="small muted">In cups ${g1(inv[f.id].allocated)} g · left ${g1(inv[f.id].remaining)} g</p></div>`;
    }).join('') + `<div class="edblock"><h4>Add a fraction</h4><div class="grid2"><label class="field"><span>Name</span><input id="af-label" placeholder="e.g. Second early"></label><label class="field"><span>Collected (g)</span><input id="af-g" inputmode="decimal"></label></div>
      <label class="field"><span>Stage</span><select id="af-stage">${s.stages.map((st) => `<option value="${esc(st.id)}">${esc(st.label)}</option>`).join('')}</select></label><button class="btn small" data-act="edAddFrac" data-sid="${s.id}">Add fraction</button></div>`;
    const cups = s.cups.map((cup) => {
      const alloc = (id) => sum(cup.allocations.filter((a) => a.fractionId === id).map((a) => a.grams));
      return `<div class="edblock"><h4>${esc(cup.label)}${cup.code ? `, code ${esc(cup.code)}` : ''}</h4>
        ${ef(s, ['cups', { id: cup.id }, 'label'], 'Name', 'text')}
        <div class="grid3">${s.fractions.filter((f) => f.collected).map((f) => `<label class="field"><span>${esc(f.id)} in cup (g)</span><input inputmode="decimal" value="${alloc(f.id) || ''}" data-field="ed" data-t="alloc" data-frac="${esc(f.id)}" data-sid="${s.id}" data-path="${P(['cups', { id: cup.id }, 'allocations'])}" data-label="${esc(cup.label)}: ${esc(f.id)} in cup"></label>`).join('')}</div>
        ${cup.bypass.map((bp) => `<div class="row txnrow"><input value="${esc(bp.label)}" data-field="ed" data-t="bypass" data-k="label" data-bid="${esc(bp.id)}" data-sid="${s.id}" data-path="${P(['cups', { id: cup.id }, 'bypass'])}" data-label="${esc(cup.label)}: water" aria-label="label" style="max-width:130px">
          <input inputmode="decimal" value="${bp.grams}" data-field="ed" data-t="bypass" data-k="grams" data-bid="${esc(bp.id)}" data-sid="${s.id}" data-path="${P(['cups', { id: cup.id }, 'bypass'])}" data-label="${esc(cup.label)}: ${esc(bp.label)} g" aria-label="grams" style="max-width:70px"><span class="unit">g</span>
          <input inputmode="decimal" value="${isNum(bp.tempC) ? bp.tempC : ''}" placeholder="°C" data-field="ed" data-t="bypass" data-k="tempC" data-bid="${esc(bp.id)}" data-sid="${s.id}" data-path="${P(['cups', { id: cup.id }, 'bypass'])}" data-label="${esc(cup.label)}: ${esc(bp.label)} °C" aria-label="temperature" style="max-width:60px">
          <button class="btn small ghost" data-act="edDelBypass" data-sid="${s.id}" data-cup="${cup.id}" data-bid="${esc(bp.id)}">Delete</button></div>`).join('')}
        <button class="btn small" data-act="edAddBypass" data-sid="${s.id}" data-cup="${cup.id}">Add water stream</button>
        <div class="grid2">${ef(s, ['cups', { id: cup.id }, 'measuredFinalMass'], 'Weighed cup', 'wrec', { unit: 'g' })}${ef(s, ['cups', { id: cup.id }, 'measuredTempC'], 'Cup temperature', 'num', { unit: '°C' })}</div>
        ${ef(s, ['cups', { id: cup.id }, 'reconciliation'], 'If the weighed cup differs, the gap is', 'select', { options: RECON, value: cup.reconciliation ? cup.reconciliation.type : '' })}
        <p class="small">Cup TDS: ${cup.measuredCupTds && isNum(cup.measuredCupTds.value) ? `${(cup.measuredCupTds.value * 100).toFixed(2)} % <span class="tag measured">measured</span>` : 'not measured'} <button class="btn small" data-act="r2Open" data-kind="cup" data-id="${cup.id}" data-sid="${s.id}">${cup.measuredCupTds ? 'Edit readings' : 'Add reading'}</button></p>
        ${cup.output ? `<div class="grid2">${ef(s, ['cups', { id: cup.id }, 'output', 'targetGrams'], 'Target beverage', 'num', { unit: 'g' })}${ef(s, ['cups', { id: cup.id }, 'output', 'mode'], 'Mode', 'select', { options: [['output', 'fixed output'], ['input', 'fixed input']] })}</div>` : ''}
        ${(cup.mods || []).length ? `<p class="small"><b>Changes after mixing</b></p>${cup.mods.map((m) => { const mp = ['cups', { id: cup.id }, 'mods', { id: m.id }]; return `<div class="modedit"><p class="small"><b>${esc(m.label || LB.describeMod(m))}</b>, ${when(m.at)} <button class="btn small ghost" data-act="edDel" data-sid="${s.id}" data-path="${P(mp)}" data-label="${esc(cup.label)}: change">Delete</button></p>
          <div class="grid3">${(m.fractions || []).map((x, i) => ef(s, [...mp, 'fractions', i, 'grams'], `${x.fractionId} added`, 'num', { unit: 'g' })).join('')}
          ${(m.water || []).map((x, i) => ef(s, [...mp, 'water', i, 'grams'], x.label || 'Water', 'num', { unit: 'g' }) + ef(s, [...mp, 'water', i, 'tempC'], `${x.label || 'Water'} at`, 'num', { unit: '°C' })).join('')}
          ${m.removeGrams > 0 ? ef(s, [...mp, 'removeGrams'], 'Taken out', 'num', { unit: 'g' }) : ''}${ef(s, [...mp, 'measuredMassGrams'], 'Weighed after', 'num', { unit: 'g' })}${ef(s, [...mp, 'measuredTempC'], 'Temperature after', 'num', { unit: '°C' })}</div></div>`; }).join('')}` : ''}</div>`;
    }).join('');
    const tastes = (s.tastings || []).map((t) => {
      if (state.tasteEdit === t.id) return tasteCard(`edit-${t.id}`, { title: 'Edit tasting', sub: '', data: `data-edit="${t.id}" data-sid="${s.id}"` });
      const cup = s.cups.find((c) => c.id === t.cupId);
      return `<div class="row tastrow"><span class="grow small"><b>${t.fractionId ? 'Fraction ' + esc(t.fractionId) : esc(cup ? cup.label : '')}</b> ${t.roundLabel === 'room' ? 'room temp.' : isNum(t.nominalTempC) ? `~${t.nominalTempC} °C` : ''} · liking ${t.liking ?? '—'}${(t.descriptors || []).length ? ` · ${esc(t.descriptors.join(', '))}` : ''}</span>
        <button class="btn small" data-act="tasteEdit" data-tid="${t.id}" data-sid="${s.id}">Edit</button><button class="btn small ghost" data-act="edDel" data-sid="${s.id}" data-path="${P(['tastings', { id: t.id }])}" data-label="Tasting">Delete</button></div>`;
    }).join('') || '<p class="small muted">No tastings yet. Add one from Taste.</p>';
    const x = s.experiment || {};
    const expt = ef(s, ['experiment', 'template'], 'Template', 'select', { options: [['', '—'], ...LB.EXPERIMENTS.map((t) => [t.id, t.name])] })
      + `<button class="btn small ghost" data-act="exFill" data-sid="${s.id}">Fill from template</button>`
      + ef(s, ['experiment', 'hypothesis'], 'Hypothesis', 'textarea') + ef(s, ['experiment', 'independent'], 'Independent variable', 'text', { value: x.independent ?? x.variable ?? '' })
      + ef(s, ['experiment', 'dependents'], 'Dependent variables', 'lines', { note: 'comma separated' }) + ef(s, ['experiment', 'controls'], 'Held constant', 'lines')
      + ef(s, ['experiment', 'confounders'], 'Possible confounders', 'lines') + ef(s, ['experiment', 'replicateOf'], 'Replicate of (brew date or note)', 'text')
      + ef(s, ['experiment', 'result'], 'Results', 'textarea') + ef(s, ['experiment', 'conclusion'], 'Conclusion', 'textarea');
    const notes = ef(s, ['tags'], 'Tags', 'tags', { note: 'comma separated', ph: 'dilution, E study' }) + ef(s, ['conclusion'], 'Conclusion', 'textarea') + ef(s, ['notes'], 'Notes', 'textarea');
    const revList = revs.length ? `<ol class="revs">${[...revs].reverse().map((r) => `<li><span><b>${esc(r.label)}</b>: ${r.op === 'insert' ? 'added' : r.op === 'delete' ? `deleted (${esc(fmtVal(r.from, r.path))})` : `${esc(fmtVal(r.from, r.path))} → ${esc(fmtVal(r.to, r.path))}`}${r.restores ? ' <span class="tag nominal">restore</span>' : ''}</span>
        <span class="small muted">${when(r.at)}${r.reason ? ` · ${esc(r.reason)}` : ''}</span><button class="btn small ghost" data-act="revRestore" data-sid="${s.id}" data-rid="${r.id}">Restore</button></li>`).join('')}</ol>` : '<p class="small muted">No changes since brewing.</p>';
    const lastUndoable = [...revs].reverse().find((r) => !r.restores);
    const canRedo = revs.length && revs[revs.length - 1].restores;
    return `<button class="btn small ghost back" data-act="edClose">‹ Done</button>
      <h1>Edit brew</h1>
      <p class="small muted">${esc(b.name || 'Unnamed bean')}, ${when(s.createdAt)}. Every change is kept in the history below with the value it replaced. Results update immediately.</p>
      <div class="row edtools"><button class="btn small" data-act="revUndo" data-sid="${s.id}" ${lastUndoable ? '' : 'disabled'}>Undo last change</button><button class="btn small" data-act="revRedo" data-sid="${s.id}" ${canRedo ? '' : 'disabled'}>Redo</button>
        <span class="grow"></span>${s.status === 'complete' ? `<button class="btn small" data-act="reopen" data-id="${s.id}">Reopen</button>` : `<span class="status">${esc(s.status)}</span>`}</div>
      <label class="field"><span>Reason for the next change <span class="small muted">optional</span></span><input data-field="editReason" value="${esc(state.editReason || '')}" placeholder="e.g. misread the scale"></label>
      ${checks.length ? `<div class="card checks">${checks.map((c) => `<p class="small"><span class="tag ${c.level === 'warn' ? 'warn' : c.level === 'block' ? 'error' : 'nominal'}">${c.level === 'warn' ? 'check' : c.level === 'block' ? 'needed' : 'note'}</span> ${esc(c.text)}</p>`).join('')}<p class="small muted">Notices only. Nothing here stops you saving.</p></div>` : ''}
      ${sec('bean', 'Bean and roast', bean)}${sec('setup', 'Setup', setup)}${sec('stages', 'Stages and pours', stages)}${sec('fractions', 'Fractions', fractions)}
      ${sec('cups', 'Cups', cups)}${sec('tastings', 'Tastings', tastes, `${(s.tastings || []).length}`)}${sec('experiment', 'Experiment', expt)}${sec('notes', 'Tags, conclusion and notes', notes)}
      ${sec('history', 'History of changes', revList, `${revs.length}`)}
      <div class="row" style="margin-top:12px"><button class="btn small" data-act="dupBrew" data-id="${s.id}">Duplicate as a new record</button><button class="btn small" data-act="savePreset" data-id="${s.id}">Save as my recipe</button></div>`;
  }

  // ------------------------------------------------- cup states + changes
  const stateLabel = (st) => (st.index === 0 ? 'As mixed' : esc(st.label));
  function cupChangesCard(s, cup, { title = 'This cup over time' } = {}) {
    const sr = LB.cupStates(s, cup.id);
    const cc = state.cc && state.cc.sid === s.id && state.cc.cupId === cup.id ? state.cc : null;
    const cur = sr.current;
    const inv = C.inventory(s);
    const rows = sr.states.map((st) => `<div class="cstate${st === cur ? ' cur' : ''}"><div class="cs1"><span class="lbl">${stateLabel(st)}</span><span class="mass">${g1(st.massGrams)} g${st.massBasis === 'weighed' ? ' <span class="small muted">weighed</span>' : ''}</span></div>
      <div class="cs2"><span><b>${isNum(st.tdsPercent) ? `${r2(st.tdsPercent)} %` : '—'}</b> ${basisTag(st.basis)}${st.measured && st.predicted && st.index > 0 ? ` <span class="small muted">expected ${r2(st.predicted.tdsPercent)}</span>` : ''}</span>
        <span class="small">${isNum(st.beverageYieldPercent) && (st.basis === 'measured' || st.basis === 'derived') ? `yield ${r1(st.beverageYieldPercent)} %` : ''}${st.temp ? ` · ${st.temp.basis === 'estimate' ? '≈' : ''}${r1(st.temp.value)} °C` : ''}</span>
        <button class="btn small ghost" data-act="r2Open" data-kind="${st.index === 0 ? 'cup' : 'state'}" data-id="${cup.id}" ${st.index === 0 ? '' : `data-mod="${esc(st.id)}"`} data-sid="${s.id}">${st.measured ? 'Readings' : 'Read'}</button></div></div>`).join('');
    const warn = sr.states.flatMap((st) => st.warnings.map((w) => `<p class="small"><span class="tag warn">check</span> ${esc(w)}</p>`)).join('') + (sr.blocked ? '<p class="small"><span class="tag warn">check</span> The weighed cup and the logged pours disagree. Resolve it in the cup card or in Edit brew.</p>' : '');
    const reserved = s.fractions.filter((f) => inv[f.id] && inv[f.id].remaining > 0.05);
    let form = '';
    if (cc && cc.kind === 'water') {
      form = `<div class="ccform"><p class="small">Water added to ${esc(cup.label.toLowerCase())}. Leave a temperature blank if you didn't measure it.</p>
        <div class="grid2"><label class="field"><span>Hot water (g)</span><input inputmode="decimal" data-field="cc" data-k="hot" value="${esc(cc.hot || '')}"></label><label class="field"><span>at °C</span><input inputmode="decimal" data-field="cc" data-k="hotT" value="${esc(cc.hotT || '')}"></label></div>
        <div class="grid2"><label class="field"><span>Cool water (g)</span><input inputmode="decimal" data-field="cc" data-k="cool" value="${esc(cc.cool || '')}"></label><label class="field"><span>at °C</span><input inputmode="decimal" data-field="cc" data-k="coolT" value="${esc(cc.coolT || '')}"></label></div>`;
    } else if (cc && cc.kind === 'fraction') {
      form = `<div class="ccform">${reserved.length ? `<label class="field"><span>Fraction</span><select data-field="cc" data-k="frac">${reserved.map((f) => `<option value="${esc(f.id)}"${cc.frac === f.id ? ' selected' : ''}>${esc(f.id)}: ${g1(inv[f.id].remaining)} g left</option>`).join('')}</select></label>
        <label class="field"><span>Grams returned to the cup</span><input inputmode="decimal" data-field="cc" data-k="fg" value="${esc(cc.fg || '')}"></label>` : '<p class="small">No reserved coffee is left.</p>'}`;
    } else if (cc && cc.kind === 'remove') {
      form = `<div class="ccform"><p class="small">Coffee taken out of the cup (an aliquot, a sample, a spill). Strength is unchanged; the cup gets smaller.</p>
        <label class="field"><span>Grams removed</span><input inputmode="decimal" data-field="cc" data-k="rg" value="${esc(cc.rg || '')}"></label>`;
    }
    if (form) form += `<label class="field"><span>Note <span class="small muted">optional</span></span><input data-field="cc" data-k="note" value="${esc(cc.note || '')}"></label>
      <div class="row"><button class="btn primary grow" data-act="ccSave">Record this change</button><button class="btn ghost" data-act="ccCancel">Cancel</button></div></div>`;
    const showTemps = sr.states.some((st) => st.temp);
    return `<div class="card cupstates"><h3 style="margin-top:0">${esc(title)}</h3>
      <div class="cstates">${rows}</div>
      ${warn}
      <p class="small muted">Delivered yield is the beverage's: water and removing an aliquot leave it unchanged. ${showTemps ? '≈ marks a mixing estimate. ' : ''}A reading belongs to the state it was taken in.</p>
      ${form || `<div class="row ccbtns"><button class="btn small" data-act="ccOpen" data-sid="${s.id}" data-cup="${cup.id}" data-kind="water">Add water</button><button class="btn small" data-act="ccOpen" data-sid="${s.id}" data-cup="${cup.id}" data-kind="fraction" ${reserved.length ? '' : 'disabled'}>Return reserved coffee</button><button class="btn small" data-act="ccOpen" data-sid="${s.id}" data-cup="${cup.id}" data-kind="remove">Take some out</button></div>`}
      ${cup.measuredTempC === undefined || cup.measuredTempC === null ? '' : ''}
    </div>`;
  }

  // ------------------------------------------------- dilution and temperature
  function dilState(s, cup) {
    const k = `${s.id}:${cup.id}`;
    state.dil = state.dil || {};
    if (!state.dil[k]) state.dil[k] = { target: '', hotT: '92', coolT: '', concT: '', serveT: String(targets().tasteTempC), vessel: '', loss: '', alG: '30', alT: '' };
    return state.dil[k];
  }
  function dilutionChart(cur, rows, T) {
    const W = 340, H = 190, Lm = 40, Rm = 12, Tm = 12, Bm = 32;
    const maxW = Math.max(40, ...rows.filter((r) => r.ok).map((r) => r.waterGrams)) * 1.1;
    const pts = LB.dilutionCurve({ massGrams: cur.massGrams, tdsPercent: cur.tdsPercent, doseGrams: null, maxWaterGrams: maxW, steps: 60 });
    const yMax = Math.ceil((cur.tdsPercent + 0.05) * 10) / 10, yMin = Math.max(0.5, Math.floor((Math.min(T.tdsPercent[0], pts[pts.length - 1].tdsPercent) - 0.05) * 10) / 10);
    const X = (w) => Lm + (w / maxW) * (W - Lm - Rm); const Y = (t) => H - Bm - ((t - yMin) / (yMax - yMin)) * (H - Bm - Tm);
    const f = (v) => v.toFixed(1);
    let grid = '';
    for (let t = yMin; t <= yMax + 1e-9; t += 0.1) grid += `<line class="dl-grid" x1="${Lm}" x2="${W - Rm}" y1="${f(Y(t))}" y2="${f(Y(t))}"/><text class="dl-tick" x="${Lm - 4}" y="${f(Y(t) + 3)}" text-anchor="end">${t.toFixed(1)}</text>`;
    const step = maxW > 60 ? 20 : 10;
    for (let w = 0; w <= maxW; w += step) grid += `<text class="dl-tick" x="${f(X(w))}" y="${H - Bm + 13}" text-anchor="middle">${w}</text>`;
    const band = `<rect class="dl-band" x="${Lm}" y="${f(Y(T.tdsPercent[1]))}" width="${W - Lm - Rm}" height="${f(Y(T.tdsPercent[0]) - Y(T.tdsPercent[1]))}"><title>Your starting range</title></rect>`;
    const line = `<polyline class="dl-line" points="${pts.map((p) => `${f(X(p.waterGrams))},${f(Y(p.tdsPercent))}`).join(' ')}"/>`;
    const marks = rows.filter((r) => r.ok && r.waterGrams <= maxW).map((r) => `<circle class="dl-pt" cx="${f(X(r.waterGrams))}" cy="${f(Y(r.targetTdsPercent))}" r="3.5"><title>${r.targetTdsPercent.toFixed(2)} %: +${r.waterGrams.toFixed(1)} g</title></circle>`).join('');
    return `<svg class="chart dilchart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Cup strength falls from ${cur.tdsPercent.toFixed(2)} percent as water is added; delivered yield does not change">
      ${band}${grid}${line}${marks}<circle class="dl-now" cx="${X(0)}" cy="${f(Y(cur.tdsPercent))}" r="5"/>
      <text class="dl-ax" x="${(W + Lm) / 2}" y="${H - 4}" text-anchor="middle">water added (g)</text><text class="dl-ax" x="10" y="${(H - Bm) / 2}" text-anchor="middle" transform="rotate(-90 10 ${(H - Bm) / 2})">TDS %</text></svg>`;
  }
  function dilutionLab(s, cup) {
    const sr = LB.cupStates(s, cup.id); const cur = sr.current; const T = targets();
    const known = cur.basis === 'measured' || cur.basis === 'derived';
    if (!isNum(cur.tdsPercent) || !(cur.massGrams > 0)) return `<div class="card"><h3 style="margin-top:0">Dilution lab</h3><p class="small muted">Needs the cup's strength: read the cup, or read every fraction in it.</p></div>`;
    const d = dilState(s, cup);
    const list = [...new Set([...LB.DILUTION_TARGETS, T.tdsPercent[0], T.tdsPercent[1]].map((x) => Math.round(x * 100) / 100))].sort((a, b) => b - a);
    const rows = LB.dilutionTable({ massGrams: cur.massGrams, tdsPercent: cur.tdsPercent, targets: list });
    const custom = parseNum(d.target); const cRes = isNum(custom) ? LB.dilution({ massGrams: cur.massGrams, tdsPercent: cur.tdsPercent, targetTdsPercent: custom }) : null;
    const inRange = (t) => t >= T.tdsPercent[0] - 1e-9 && t <= T.tdsPercent[1] + 1e-9;
    const table = `<table class="cmp dil"><thead><tr><th>Target %</th><th>Add g</th><th>Cup g</th></tr></thead><tbody>${rows.map((r) => `<tr class="${inRange(r.targetTdsPercent) ? 'mine' : ''}"><td>${r.targetTdsPercent.toFixed(2)}</td>${r.ok ? `<td>${g1(r.waterGrams)}</td><td>${g1(r.finalMassGrams)}</td>` : '<td colspan="2" class="small muted">needs more coffee, not water</td>'}</tr>`).join('')}</tbody></table>`;
    // temperature for the water about to be added
    const water = cRes && cRes.ok ? cRes.waterGrams : null;
    const concT = parseNum(d.concT); const hotT = parseNum(d.hotT); const coolT = parseNum(d.coolT); const serveT = parseNum(d.serveT);
    const tp = isNum(water) && water > 0 ? LB.thermalPlan({ concentrateGrams: cur.massGrams, concentrateTempC: isNum(concT) ? concT : (cur.temp && cur.temp.basis === 'measured' ? cur.temp.value : null),
      waterGrams: water, hotTempC: hotT, coolTempC: coolT, targetTempC: serveT, vesselJK: parseNum(d.vessel) || 0, vesselTempC: parseNum(d.vessel) > 0 ? (isNum(coolT) ? coolT : null) : null, lossC: parseNum(d.loss) || 0 }) : null;
    const tempOut = tp ? (tp.reason === 'missing' ? `<p class="small muted">For a temperature plan, enter: ${esc(tp.missing.join(', '))}.</p>`
      : `<p class="small"><b>${g1(tp.hotGrams)} g hot + ${g1(tp.coolGrams)} g cool</b> → about ${r1(tp.predictedTempC)} °C. ${tp.message ? `<span class="tag warn">limit</span> ${esc(tp.message)}.` : ''} Reachable with this much water: ${r1(tp.range[0])}–${r1(tp.range[1])} °C.</p>
        <p class="small muted">${tp.assumptions.map(esc).join('. ')}. A thermometer reading after mixing replaces this estimate.</p>`) : '';
    const al = parseNum(d.alG); const alTargets = (d.alT || '').split(/[,;\s]+/).map(parseNum).filter(isNum);
    const alList = alTargets.length ? alTargets : [Math.round(cur.tdsPercent * 100) / 100, T.tdsPercent[1], Math.round((T.tdsPercent[0] + T.tdsPercent[1]) * 10) / 20, T.tdsPercent[0]];
    const ap = isNum(al) && al > 0 ? LB.aliquotPlan({ sourceMassGrams: cur.massGrams, sourceTdsPercent: cur.tdsPercent, aliquotGrams: al, targets: [...new Set(alList)] }) : null;
    return `<div class="card dillab"><h3 style="margin-top:0">Dilution lab</h3>
      <p class="small">From <b>${g1(cur.massGrams)} g at ${r2(cur.tdsPercent)} %</b> ${basisTag(cur.basis)}. Delivered yield stays <b>${r1(cur.beverageYieldPercent)} %</b> whatever water you add.</p>
      ${known ? '' : '<p class="small"><span class="tag warn">model</span> This strength is a model estimate, so every number below is too. Read the cup first.</p>'}
      ${dilutionChart(cur, rows, T)}
      <p class="small muted">Shaded: your starting range ${T.tdsPercent[0].toFixed(2)}–${T.tdsPercent[1].toFixed(2)} %. Assumes the water adds no coffee solids.</p>
      ${table}
      <div class="grid2"><label class="field"><span>Your target TDS (%)</span><input inputmode="decimal" data-field="dil" data-sid="${s.id}" data-cup="${cup.id}" data-k="target" value="${esc(d.target)}" placeholder="e.g. 1.40"></label>
        <div class="field"><span>&nbsp;</span>${cRes ? (cRes.ok ? `<b>+${g1(cRes.waterGrams)} g → ${g1(cRes.finalMassGrams)} g</b>` : `<span class="small">${esc(cRes.message || 'Not possible')}</span>`) : ''}</div></div>
      ${cRes && cRes.ok && cRes.waterGrams > 0 ? `<details class="sec mini"><summary>Serving temperature</summary><div class="body">
        <div class="grid2"><label class="field"><span>Cup now (°C)</span><input inputmode="decimal" data-field="dil" data-sid="${s.id}" data-cup="${cup.id}" data-k="concT" value="${esc(d.concT || (cur.temp && cur.temp.basis === 'measured' ? cur.temp.value : ''))}"></label><label class="field"><span>Target (°C)</span><input inputmode="decimal" data-field="dil" data-sid="${s.id}" data-cup="${cup.id}" data-k="serveT" value="${esc(d.serveT)}"></label></div>
        <div class="grid2"><label class="field"><span>Hot water (°C)</span><input inputmode="decimal" data-field="dil" data-sid="${s.id}" data-cup="${cup.id}" data-k="hotT" value="${esc(d.hotT)}"></label><label class="field"><span>Cool water (°C)</span><input inputmode="decimal" data-field="dil" data-sid="${s.id}" data-cup="${cup.id}" data-k="coolT" value="${esc(d.coolT)}"></label></div>
        <div class="grid2"><label class="field"><span>Cup heat capacity (J/K) <span class="small muted">optional</span></span><input inputmode="decimal" data-field="dil" data-sid="${s.id}" data-cup="${cup.id}" data-k="vessel" value="${esc(d.vessel)}"></label><label class="field"><span>Expected cooling (°C) <span class="small muted">optional</span></span><input inputmode="decimal" data-field="dil" data-sid="${s.id}" data-cup="${cup.id}" data-k="loss" value="${esc(d.loss)}"></label></div>
        ${tempOut}</div></details>
        <button class="btn primary block" data-act="dilApply" data-sid="${s.id}" data-cup="${cup.id}">Add ${tp && tp.ok !== undefined && isNum(tp.hotGrams) ? `${g1(tp.hotGrams)} g hot + ${g1(tp.coolGrams)} g cool` : `${g1(cRes.waterGrams)} g water`} to ${esc(cup.label.toLowerCase())}</button>` : ''}
      <details class="sec mini"><summary>Blind strength test from this cup</summary><div class="body">
        <p class="small">Equal aliquots of the same coffee, each brought to a different strength. Composition and extraction are identical by construction, so strength is the only variable.</p>
        <div class="grid2"><label class="field"><span>Aliquot (g)</span><input inputmode="decimal" data-field="dil" data-sid="${s.id}" data-cup="${cup.id}" data-k="alG" value="${esc(d.alG)}"></label><label class="field"><span>Strengths (%)</span><input data-field="dil" data-sid="${s.id}" data-cup="${cup.id}" data-k="alT" value="${esc(d.alT)}" placeholder="${alList.map((x) => x.toFixed(2)).join(', ')}"></label></div>
        ${ap ? `<table class="cmp"><thead><tr><th>Strength %</th><th>Coffee g</th><th>Water g</th></tr></thead><tbody>${ap.rows.map((r) => `<tr><td>${r.targetTdsPercent.toFixed(2)}</td><td>${g1(al)}</td><td>${r.ok ? g1(r.waterGrams) : 'n/a'}</td></tr>`).join('')}</tbody></table>
          ${ap.problem ? `<p class="small"><span class="tag warn">check</span> ${esc(ap.problem)}</p>` : ''}${ap.rows.some((r) => !r.ok) ? '<p class="small"><span class="tag warn">check</span> A strength above the cup needs more coffee, not water.</p>' : ''}
          <button class="btn block" data-act="aliquots" data-sid="${s.id}" data-cup="${cup.id}" ${ap.ok ? '' : 'disabled'}>Create ${ap.rows.length} coded cups</button>
          <p class="small muted">Each becomes a cup with a blind code and a random tasting order. Diluted aliquots are also cooler; taste them at the same temperature.</p>` : ''}
      </div></details></div>`;
  }

  // ------------------------------------------------- ledger and diagram
  function ledgerCard(s) {
    const led = LB.fractionLedger(s);
    if (!led.rows.some((r) => r.collected)) return '';
    const inf = s.cups.map((c) => LB.inferMissingFraction(s, c.id)).find((x) => x.ok) || null;
    const tdsCell = (r) => r.tds ? `${(r.tds.value * 100).toFixed(2)}${r.tds.n > 1 ? `<br><span class="small muted">n ${r.tds.n}${isNum(r.tds.sd) ? `, SD ${r.tds.sd.toFixed(2)}` : ''}</span>` : ''}`
      : inf && inf.fractionId === r.id ? `<span class="inferred">${inf.tdsPercent.toFixed(2)}±${inf.plusMinusPercent.toFixed(2)}</span><br>${basisTag('inferred')}` : '—';
    return `<div class="card ledger"><h3 style="margin-top:0">Where every gram went</h3>${massDiagram(s, led)}
      <table class="cmp led"><thead><tr><th></th><th>Collected</th><th>Cups</th><th>Left</th><th>Out</th><th>TDS %</th><th>Solids</th></tr></thead><tbody>
      ${led.rows.filter((r) => r.collected !== null).map((r) => `<tr><td><b>${esc(r.id)}</b></td><td>${g1(r.collected)}</td><td>${g1(r.used)}</td><td>${g1(r.reserved)}</td><td>${g1(r.sampled + r.discarded + r.lost)}</td><td>${tdsCell(r)}</td><td>${isNum(r.solidsGrams) ? `${g2(r.solidsGrams)} g${isNum(r.solidsSharePercent) && led.measuredAll ? `<br><span class="small muted">${Math.round(r.solidsSharePercent)} %</span>` : ''}` : '—'}</td></tr>`).join('')}</tbody></table>
      <p class="small muted">Out = samples, discards and spills. Solids = collected × TDS for measured fractions only${led.measuredAll ? `; recovered yield ${r1(led.recoveredYieldPercent)} % ${basisTag('derived')}` : led.partialRecoveredYieldPercent ? `; the measured fractions alone hold ${r1(led.partialRecoveredYieldPercent)} % of the dose (a lower bound)` : ''}.</p>
      ${inf ? `<p class="small">${basisTag('inferred')} ${esc(inf.note)}${inf.plausible ? '' : ' The result is outside a plausible range, so one of the readings or masses is probably off.'}</p>` : ''}
      <p class="small muted">Water in ${g1(led.waterInGrams)} g${led.waterNominal ? ' (partly planned values)' : ''}, collected ${g1(led.collectedGrams)} g: ${g1(led.notCollectedGrams)} g stayed in the bed, evaporated or went unlogged.</p></div>`;
  }
  function massDiagram(s, led) {
    const rows = led.rows.filter((r) => isNum(r.collected) && r.collected > 0);
    const cups = s.cups.map((c) => { try { return { c, st: LB.cupStates(s, c.id, { model: false }).current }; } catch (e) { return null; } }).filter((x) => x && x.st.composition.totalGrams > 0);
    const maxG = Math.max(1, ...rows.map((r) => r.collected), ...cups.map((x) => x.st.composition.totalGrams));
    const W = 340, Lw = 34, bar = 14, gap = 8; const X = (g) => (g / maxG) * (W - Lw - 6);
    const cupShade = (i) => `cup${i % 4}`;
    let y = 14; let out = '<text class="md-h" x="2" y="10">Fractions: where they went</text>';
    for (const r of rows) {
      y += 6; let x = Lw;
      const seg = (g, cls, title) => { if (!(g > 0.01)) return ''; const w = X(g); const o = `<rect class="md ${cls}" x="${x.toFixed(1)}" y="${y}" width="${Math.max(0.8, w).toFixed(1)}" height="${bar}"><title>${esc(title)}: ${g.toFixed(1)} g</title></rect>`; x += w; return o; };
      let segs = '';
      s.cups.forEach((c, i) => { segs += seg(r.inCups[c.id] || 0, `${cupShade(i)}`, `${r.id} in ${c.label}`); });
      segs += seg(r.reserved || 0, 'res', `${r.id} left`) + seg(r.sampled, 'smp', `${r.id} sampled`) + seg(r.discarded + r.lost, 'lost', `${r.id} discarded or lost`);
      out += `<text class="md-l" x="2" y="${y + 11}">${esc(r.id)}</text>${segs}`;
      y += bar + gap - 6;
    }
    y += 16; out += `<text class="md-h" x="2" y="${y}">Cups: what is in them</text>`; y += 4;
    for (const [i, { c, st }] of cups.entries()) {
      y += 6; let x = Lw;
      const seg = (g, fill, title, cls = '') => { if (!(g > 0.01)) return ''; const w = X(g); const o = `<rect class="md ${cls}" x="${x.toFixed(1)}" y="${y}" width="${Math.max(0.8, w).toFixed(1)}" height="${bar}" style="${fill ? `fill:${fill}` : ''}"><title>${esc(title)}: ${g.toFixed(1)} g</title></rect>`; x += w; return o; };
      let segs = '';
      for (const [id, g] of Object.entries(st.composition.fractions)) segs += seg(g, fracColor(s, id), `${id}`);
      segs += seg(st.composition.waterGrams, null, 'water', 'water') + seg(st.composition.otherGrams, null, 'from another cup', 'smp');
      out += `<text class="md-l" x="2" y="${y + 11}">${esc((c.code || c.label.replace('Cup ', '') || '').slice(0, 4))}</text>${segs}<rect class="md-cup ${cupShade(i)}" x="${Lw - 6}" y="${y}" width="3" height="${bar}"/>`;
      y += bar + gap - 6;
    }
    return `<svg class="chart massdiag" viewBox="0 0 ${W} ${y + 8}" role="img" aria-label="Mass balance: each fraction split into cups, left, sampled and lost; each cup split into fractions and water">${out}</svg>
      <p class="small muted legend">${s.cups.slice(0, 4).map((c, i) => `<span class="key cup${i}"></span>${esc(s.cups.length > 1 ? (c.code ? `code ${c.code}` : c.label) : 'in the cup')}`).join(' ')} <span class="key res"></span>left${rows.some((r) => r.sampled > 0) ? ' <span class="key smp"></span>sampled' : ''}${rows.some((r) => r.discarded + r.lost > 0) ? ' <span class="key lost"></span>lost' : ''} <span class="key water"></span>water. Cup bars use each fraction's colour.</p>`;
  }

  // ------------------------------------------------- recommendations
  const REC_STATUS = { 'do-first': ['warn', 'do first'], next: ['measured', 'next'], later: ['nominal', 'later'], done: ['measured', 'checked'] };
  function recsCard(s, cup) {
    const recs = LB.recommend(s, cup.id, { targets: targets(), history: state.sessions });
    if (!recs.length) return '';
    const one = (r, openIt) => { const [cls, txt] = REC_STATUS[r.status] || ['nominal', r.status];
      return `<details class="sec rec"${openIt ? ' open' : ''}><summary>${r.step}. ${esc(r.title)} <span class="tag ${cls}">${txt}</span></summary><div class="body"><dl class="kv rec">
        <dt>Seen</dt><dd class="txt">${r.observations.map(esc).join('<br>')}</dd><dt>Why</dt><dd class="txt">${esc(r.mechanism)}</dd><dt>Try</dt><dd class="txt">${esc(r.intervention)}</dd>
        ${r.keepConstant.length ? `<dt>Keep</dt><dd class="txt">${esc(r.keepConstant.join(', '))}</dd>` : ''}<dt>Arithmetic</dt><dd class="txt">${esc(r.mathEffect)}</dd><dt>Taste guess</dt><dd class="txt">${esc(r.sensoryHypothesis)}</dd>
        <dt>Limits</dt><dd class="txt">${esc(r.limitations)}</dd><dt>Check by</dt><dd class="txt">${esc(r.verify)}</dd></dl></div></details>`; };
    const first = recs.find((r) => r.status === 'do-first');
    const body = labMode() ? recs.map((r) => one(r, r === first)).join('') : `${first ? one(first, true) : ''}<details class="sec mini"><summary>All eight steps</summary><div class="body">${recs.filter((r) => r !== first).map((r) => one(r, false)).join('')}</div></details>`;
    return `<div class="card recs"><h3 style="margin-top:0">What to try next</h3><p class="small muted">Worked out from this cup's data in a fixed order: measurement, strength, dilution, composition, matched strength, then grind and the rest. Later steps wait for earlier ones.</p>${body}</div>`;
  }

  // ------------------------------------------------- Learn additions
  function targetsCard() {
    const T = targets();
    const f = (k, i, lab, unit) => `<label class="field"><span>${lab} (${unit})</span><input inputmode="decimal" data-field="tgt" data-k="${k}" data-i="${i ?? ''}" value="${i === null ? T[k] : T[k][i]}"></label>`;
    return `<details class="sec"><summary>Your starting targets</summary><div class="body"><p class="small muted">${esc(T.note)}</p>
      <div class="grid2">${f('tdsPercent', 0, 'TDS from', '%')}${f('tdsPercent', 1, 'to', '%')}</div><div class="grid2">${f('deliveredYieldPercent', 0, 'Yield from', '%')}${f('deliveredYieldPercent', 1, 'to', '%')}</div>
      ${f('tasteTempC', null, 'First tasting', '°C')}</div></details>`;
  }
  function calibrationCard(bean) {
    const cal = LB.calibration(state.sessions, { bean });
    if (!cal.points.length) return '';
    const o = cal.overall;
    return `<details class="sec"><summary>How well the model predicts your cups <span class="small muted">${o.n}</span></summary><div class="body">
      <table class="cmp"><thead><tr><th>Brew</th><th>Model %</th><th>Read %</th><th>Off by</th></tr></thead><tbody>${cal.points.slice(-8).reverse().map((p) => `<tr><td>${when(p.at)}</td><td>${r2(p.predictedTdsPercent)}</td><td>${r2(p.measuredTdsPercent)}</td><td>${p.errorPercentPoints >= 0 ? '+' : ''}${r2(p.errorPercentPoints)} (${p.percentError >= 0 ? '+' : ''}${Math.round(p.percentError)} %)</td></tr>`).join('')}</tbody></table>
      <p class="small">${o.n} reading${o.n > 1 ? 's' : ''}: mean absolute error ${r2(o.maePercentPoints)} pp, bias ${o.biasPercentPoints >= 0 ? '+' : ''}${r2(o.biasPercentPoints)} pp, ${Math.round(100 * o.inRangeShare)} % inside the model range${isNum(o.medianRatio) ? `; readings run ×${o.medianRatio.toFixed(2)} the model (median)` : ''}.</p>
      ${cal.byRecipe.length > 1 ? `<p class="small muted">${cal.byRecipe.map((g) => `${esc(g.key)}: n ${g.n}, bias ${r2(g.biasPercentPoints)} pp`).join(' · ')}</p>` : ''}
      <p class="small muted">${o.enough ? 'Enough readings for the bias to mean something for this coffee. ' : 'Fewer than five readings: too few to trust a bias. '}${esc(cal.note)}</p></div></details>`;
  }
  function preferencesCard(bean) {
    const pts = LB.tastingPoints(state.sessions, { bean });
    const ps = LB.preferenceSummary(pts);
    if (!ps.n) return '';
    const fmt = (v, k) => (k === 'tempC' ? r1(v) : k === 'tdsPercent' ? r2(v) : r1(v));
    return `<details class="sec"><summary>What your liking follows <span class="small muted">${ps.n} tastings</span></summary><div class="body">
      <table class="cmp"><thead><tr><th></th><th>n</th><th>Best-liked range</th><th>ρ</th></tr></thead><tbody>${ps.vars.map((v) => `<tr><td>${esc(v.label)}</td><td>${v.n}</td><td>${v.bestRange ? `${fmt(v.bestRange[0], v.key)}–${fmt(v.bestRange[1], v.key)}` : '—'}</td><td>${isNum(v.rho) && v.n >= 3 ? v.rho.toFixed(2) : '—'}</td></tr>`).join('')}</tbody></table>
      <p class="small muted">Best-liked range: your top quarter of tastings. ρ is a rank correlation with liking (−1 to 1). ${ps.vars.some((v) => v.n >= 8) ? '' : 'Fewer than eight tastings per variable: orientation only, not an optimum. '}${esc(ps.note)}</p></div></details>`;
  }

  // ------------------------------------------------- actions
  const labActions = {
    editOpen: (d) => { const s = byId(d.id); if (!s) return; state.edit = { sid: s.id, open: d.sec || '' }; state.tab = 'journal'; state.journalId = s.id; render(); window.scrollTo(0, 0); },
    edClose: () => { state.edit = null; state.tasteEdit = null; render(); window.scrollTo(0, 0); },
    edDel: async (d) => { const s = byId(d.sid); if (!s) return; await editS(s, JSON.parse(d.path), null, `${d.label || 'Entry'} deleted`, 'delete'); toast('Deleted. Restore it from History if needed.'); },
    edAddTxn: async (d) => {
      const s = byId(d.sid); const g = parseNum((document.getElementById('et-g-' + d.frac) || {}).value); const reason = (document.getElementById('et-r-' + d.frac) || {}).value || 'other';
      if (!isNum(g) || g <= 0) { toast('Enter the grams removed'); return; }
      const id = uid();
      await editS(s, ['fractions', { id: d.frac }, 'transactions', { id }], { id, type: reason === 'tasting' || reason === 'refractometer' ? 'sample' : 'loss', reason, grams: g, at: now(), note: LB.LOSS_REASONS[reason] }, `${d.frac}: ${LB.LOSS_REASONS[reason].toLowerCase()}`, 'insert');
    },
    edAddBypass: async (d) => {
      const s = byId(d.sid); const cup = s.cups.find((c) => c.id === d.cup); const id = 'w-' + uid().slice(0, 8);
      await editS(s, ['cups', { id: cup.id }, 'bypass', { id }], { id, label: 'Water', grams: 0, tempC: null, nominalTempC: null, tempProvenance: PROV.MISSING, at: now() }, `${cup.label}: water stream`, 'insert');
    },
    edDelBypass: async (d) => {
      const s = byId(d.sid); const cup = s.cups.find((c) => c.id === d.cup);
      await editS(s, ['cups', { id: cup.id }, 'bypass'], cup.bypass.filter((b) => b.id !== d.bid), `${cup.label}: water stream deleted`);
    },
    edPourAdd: async (d) => {
      const s = byId(d.sid); const g = parseNum((document.getElementById('ep-' + d.stage) || {}).value);
      if (!isNum(g) || g <= 0) { toast('Enter the grams poured'); return; }
      await mutate(s, () => { LB.addPour(s, d.stage, g, { at: now() }); });
      toast(`Pour of ${g1(g)} g added`);
    },
    edPourDel: async (d) => { const s = byId(d.sid); await mutate(s, () => { LB.removePour(s, d.stage, d.pid, { at: now() }); }); toast('Pour deleted'); },
    edAddFrac: async (d) => {
      const s = byId(d.sid); const label = ((document.getElementById('af-label') || {}).value || '').trim(); const g = parseNum((document.getElementById('af-g') || {}).value);
      const stageId = (document.getElementById('af-stage') || {}).value;
      if (g !== null && (!isNum(g) || g < 0)) { toast('Collected grams must be a number'); return; }
      let id; await mutate(s, () => { id = LB.addFraction(s, { label, stageId, collectedGrams: isNum(g) ? g : null, at: now() }); });
      toast(`Fraction ${id} added`);
    },
    revRestore: async (d) => { const s = byId(d.sid); let r; await mutate(s, () => { r = LB.restoreRevision(s, d.rid, { at: now(), reason: state.editReason || '' }); }); state.editReason = ''; toast(r ? 'Restored' : 'Nothing to restore'); },
    revUndo: async (d) => {
      const s = byId(d.sid); const last = [...(s.revisions || [])].reverse().find((r) => !r.restores);
      if (!last) { toast('Nothing to undo'); return; }
      await mutate(s, () => { LB.restoreRevision(s, last.id, { at: now(), reason: 'Undo' }); }); toast('Undone');
    },
    revRedo: async (d) => {
      const s = byId(d.sid); const revs = s.revisions || []; const last = revs[revs.length - 1];
      if (!last || !last.restores) { toast('Nothing to redo'); return; }
      await mutate(s, () => { LB.restoreRevision(s, last.id, { at: now(), reason: 'Redo' }); }); toast('Redone');
    },
    reopen: async (d) => {
      const s = byId(d.id); const status = s.cups.every((c) => c.blendedAt) ? 'tasting' : s.cups.some((c) => c.blendedAt || c.steps.length) ? 'mixing' : 'mixing';
      await editS(s, ['status'], status, 'Status');
      state.edit = null; state.activeId = s.id; state.cupId = s.cups[0].id; state.tab = status === 'tasting' ? 'taste' : 'mix'; render(); window.scrollTo(0, 0);
      toast('Reopened. Finish again from Taste when done.');
    },
    tasteEdit: (d) => { const s = byId(d.sid); const t = s.tastings.find((x) => x.id === d.tid); if (!t) return;
      state.taste[`edit-${t.id}`] = { intensity: { ...t.intensity }, quality: { ...(t.quality || {}) }, liking: t.liking, descriptors: [...(t.descriptors || [])], note: t.note || '', measuredTempC: isNum(t.measuredTempC) ? String(t.measuredTempC) : '' };
      state.tasteEdit = t.id; render(); },
    exFill: async (d) => {
      const s = byId(d.sid); const x = s.experiment || {}; const t = LB.EXPERIMENTS.find((e) => e.id === x.template);
      if (!t) { toast('Pick a template first'); return; }
      const val = { ...x, name: t.name, hypothesis: x.hypothesis || t.hypothesis, independent: x.independent || x.variable || t.independent,
        dependents: (x.dependents && x.dependents.length) ? x.dependents : t.dependents, controls: (x.controls && x.controls.length) ? x.controls : t.controls,
        confounders: (x.confounders && x.confounders.length) ? x.confounders : t.confounders };
      await editS(s, ['experiment'], val, 'Experiment from template');
    },
    dupBrew: async (d) => {
      const s = byId(d.id); const c = clone(s); c.id = uid(); c.createdAt = s.createdAt; c.updatedAt = now(); c.duplicateOf = s.id; c.revisions = []; c.starred = false;
      c.notes = `[Copy of the ${when(s.createdAt)} record] ${c.notes || ''}`;
      state.sessions.push(c); await save(c); state.journalId = c.id; state.edit = { sid: c.id, open: '' }; render(); toast('Copy made. Edit it freely; the original is unchanged.');
    },
    savePreset: async (d) => {
      const s = byId(d.id); const name = `${s.bean.name || 'Brew'} ${when(s.createdAt)}`;
      const p = { id: uid(), name, savedAt: now(), from: s.id, setup: setupFromSession(s) };
      state.settings.presets = [p, ...(state.settings.presets || [])].slice(0, 20); await saveSettings(); toast(`Saved as "${name}" on the Brew screen`);
    },
    presetUse: (d) => { const p = (state.settings.presets || []).find((x) => x.id === d.id); if (!p) return; state.brewSetup = clone(p.setup); render(); toast(`${p.name}: recipe, equipment and blend loaded`); },
    presetDel: async (d) => { state.settings.presets = (state.settings.presets || []).filter((x) => x.id !== d.id); await saveSettings(); render(); },
    report: async (d) => {
      const s = byId(d.id); const labels = Object.fromEntries([...ATTRS, ...ATTRS_ADV, ...QUALITY].map(([k, l]) => [k, l]));
      await download(`aliquot-${(s.bean.name || 'brew').replace(/[^\w-]+/g, '-').slice(0, 30)}-${new Date(s.createdAt).toISOString().slice(0, 10)}.md`, LB.brewReport(s, { attrLabels: labels }), 'text/markdown');
    },
    exportCups: async () => { await download(`aliquot-cups-${stamp()}.csv`, LB.cupsToCSV(state.sessions), 'text/csv'); },
    labToggle: async () => { state.settings.lab = !state.settings.lab; await saveSettings(); render(); toast(state.settings.lab ? 'Lab mode: every panel shown' : 'Brew mode: essentials first'); },
    ccOpen: (d) => { const s = byId(d.sid); const inv = C.inventory(s); const first = s.fractions.find((f) => inv[f.id] && inv[f.id].remaining > 0.05);
      state.cc = { sid: d.sid, cupId: d.cup, kind: d.kind, frac: first ? first.id : '', hotT: '92' }; render(); },
    ccCancel: () => { state.cc = null; render(); },
    ccSave: async () => {
      const cc = state.cc; const s = byId(cc.sid); const cup = s.cups.find((c) => c.id === cc.cupId); if (!cup) return;
      const num = (v) => (String(v ?? '').trim() === '' ? null : parseNum(v));
      const mod = { id: 'mod-' + uid().slice(0, 8), at: now(), water: [], fractions: [], removeGrams: null, note: cc.note || '' };
      if (cc.kind === 'water') {
        for (const [g, t, lab] of [[num(cc.hot), num(cc.hotT), 'Hot water'], [num(cc.cool), num(cc.coolT), 'Cool water']]) {
          if (g === null) continue;
          if (!isNum(g) || g < 0) { toast('Water grams must be a number'); return; }
          if (t !== null && !isNum(t)) { toast('Temperature must be a number'); return; }
          if (g > 0) mod.water.push({ grams: g, tempC: t, label: lab });
        }
        if (!mod.water.length) { toast('Enter the grams of water added'); return; }
      } else if (cc.kind === 'fraction') {
        const g = num(cc.fg); const inv = C.inventory(s)[cc.frac];
        if (!isNum(g) || g <= 0) { toast('Enter the grams returned'); return; }
        if (inv && isNum(inv.remaining) && g > inv.remaining + 1e-9) { toast(`Only ${g1(inv.remaining)} g of ${cc.frac} is left`); return; }
        mod.fractions.push({ fractionId: cc.frac, grams: g });
      } else {
        const g = num(cc.rg); const cur = LB.cupStates(s, cup.id, { model: false }).current;
        if (!isNum(g) || g <= 0) { toast('Enter the grams taken out'); return; }
        if (isNum(cur.massGrams) && g > cur.massGrams + 1e-9) { toast(`The cup holds ${g1(cur.massGrams)} g`); return; }
        mod.removeGrams = g;
      }
      mod.label = LB.describeMod(mod);
      await editS(s, ['cups', { id: cup.id }, 'mods', { id: mod.id }], mod, `${cup.label}: ${mod.label}`, 'insert');
      state.cc = null; toast('Change recorded. Read or taste the cup again when ready.');
    },
    dilApply: async (d) => {
      const s = byId(d.sid); const cup = s.cups.find((c) => c.id === d.cup); const ds = dilState(s, cup);
      const cur = LB.cupStates(s, cup.id).current; const t = parseNum(ds.target);
      const res = LB.dilution({ massGrams: cur.massGrams, tdsPercent: cur.tdsPercent, targetTdsPercent: t });
      if (!res.ok || !(res.waterGrams > 0)) { toast('Nothing to add for that target'); return; }
      const tp = LB.thermalPlan({ concentrateGrams: cur.massGrams, concentrateTempC: parseNum(ds.concT) ?? (cur.temp && cur.temp.basis === 'measured' ? cur.temp.value : null), waterGrams: res.waterGrams,
        hotTempC: parseNum(ds.hotT), coolTempC: parseNum(ds.coolT), targetTempC: parseNum(ds.serveT), vesselJK: parseNum(ds.vessel) || 0, vesselTempC: parseNum(ds.coolT), lossC: parseNum(ds.loss) || 0 });
      const round = (g) => Math.round(g * 10) / 10;
      const water = isNum(tp.hotGrams) ? [{ grams: round(tp.hotGrams), tempC: parseNum(ds.hotT), label: 'Hot water' }, { grams: round(tp.coolGrams), tempC: parseNum(ds.coolT), label: 'Cool water' }].filter((w) => w.grams > 0)
        : [{ grams: round(res.waterGrams), tempC: null, label: 'Water' }];
      const mod = { id: 'mod-' + uid().slice(0, 8), at: now(), water, fractions: [], removeGrams: null, note: `Diluted toward ${t.toFixed(2)} %`, target: { tdsPercent: t } };
      mod.label = `Diluted to ${t.toFixed(2)} % (+${g1(sum(water.map((w) => w.grams)))} g)`;
      await editS(s, ['cups', { id: cup.id }, 'mods', { id: mod.id }], mod, `${cup.label}: ${mod.label}`, 'insert');
      toast('Water recorded. Weigh or read the cup to confirm.');
    },
    aliquots: async (d) => {
      const s = byId(d.sid); const cup = s.cups.find((c) => c.id === d.cup); const ds = dilState(s, cup); const T = targets();
      const cur = LB.cupStates(s, cup.id).current; const al = parseNum(ds.alG);
      const list = (ds.alT || '').split(/[,;\s]+/).map(parseNum).filter(isNum);
      const tg = [...new Set(list.length ? list : [Math.round(cur.tdsPercent * 100) / 100, T.tdsPercent[1], Math.round((T.tdsPercent[0] + T.tdsPercent[1]) * 10) / 20, T.tdsPercent[0]])];
      const ap = LB.aliquotPlan({ sourceMassGrams: cur.massGrams, sourceTdsPercent: cur.tdsPercent, aliquotGrams: al, targets: tg });
      if (!ap.ok) { toast(ap.problem || 'That plan is not possible'); return; }
      const r = recipeById(s.recipe.id) || ALL_RECIPES[0];
      const codes = C.blindCodes(tg.length, Math.random);
      const letters = 'ABCDEFGH';
      const at = now();
      await mutate(s, () => {
        const ids = [];
        ap.rows.forEach((row, i) => {
          const id = `aq-${at.toString(36)}-${i}`; ids.push(id);
          const c = newCup(id, `Aliquot ${letters[i]}`, r, codes[i]);
          c.plan = {}; c.order = []; c.bypassPlan = [];
          c.other = [{ id: 'src', label: `From ${cup.label}`, grams: al, solidsGrams: al * cur.tdsPercent / 100, solidsBasis: cur.basis === 'measured' ? 'derived' : cur.basis,
            beverageYieldPercent: cur.beverageYieldPercent, sourceCupId: cup.id, sourceStateId: cur.id }];
          c.bypass = row.waterGrams > 0 ? [{ id: 'water', label: 'Water', grams: Math.round(row.waterGrams * 10) / 10, tempC: null, nominalTempC: null, tempProvenance: PROV.MISSING, at }] : [];
          c.blendedAt = at; c.condition = `${row.targetTdsPercent.toFixed(2)} % TDS`;
          c.design = { mode: 'aliquot', targetTdsPercent: row.targetTdsPercent, sourceCupId: cup.id };
          LB.applyEdit(s, ['cups', { id }], c, { at, op: 'insert', label: `Aliquot ${letters[i]} created` });
        });
        const mod = { id: 'mod-' + uid().slice(0, 8), at, water: [], fractions: [], removeGrams: al * tg.length, note: `${tg.length} aliquots of ${al} g for a strength test`, label: `Removed ${g1(al * tg.length)} g for ${tg.length} aliquots` };
        LB.applyEdit(s, ['cups', { id: cup.id }, 'mods', { id: mod.id }], mod, { at, op: 'insert', label: `${cup.label}: aliquots taken` });
        const t = LB.EXPERIMENTS.find((e) => e.id === 'concentration');
        const order = C.shuffle(ids.slice(), Math.random);
        LB.applyEdit(s, ['experiment'], { type: 'aliquot-strength', template: 'concentration', name: t.name, hypothesis: t.hypothesis, independent: t.independent, variable: `TDS ${tg.map((x) => x.toFixed(2)).join(' vs ')} %`,
          dependents: t.dependents, controls: t.controls, confounders: t.confounders, conditions: ids.map((id, i) => ({ cupId: id, code: codes[i], condition: `${tg[i].toFixed(2)} % TDS` })),
          tastingOrder: order, primaryMetric: 'overall preference', createdAt: at }, { at, label: 'Experiment' });
        if (s.status === 'complete') s.status = 'tasting';
      });
      state.tab = 'taste'; state.activeId = s.id; render(); window.scrollTo(0, 0);
      toast(`${tg.length} coded cups ready. Taste them blind; the key appears after your preference.`);
    }
  };
  const labFields = {
    ed: async (d, el) => {
      const s = byId(d.sid); if (!s) return;
      const path = JSON.parse(d.path); const raw = el.type === 'checkbox' ? el.checked : el.value; const t = d.t;
      const num = () => { const v = String(raw).trim() === '' ? null : parseNum(raw); if (v !== null && !isNum(v)) { toast('Enter a number'); render(); throw new Error('skip'); } return v; };
      let v; let label = d.label;
      try {
        if (t === 'num') v = num();
        else if (t === 'text' || t === 'textarea' || t === 'date') v = String(raw);
        else if (t === 'datetime') { if (!raw) { render(); return; } v = new Date(raw).getTime(); if (!isNum(v)) { toast('Not a valid date'); render(); return; } }
        else if (t === 'wrec') { const g = num(); if (g !== null && g < 0) { toast('Grams cannot be negative'); render(); return; } v = g === null ? null : { valueGrams: g, provenance: PROV.OBSERVED_MANUAL, origin: 'edit', recordedAt: now() }; }
        else if (t === 'evsec') { const sec = num(); v = sec === null ? null : Number(d.base) + sec * 1000; }
        else if (t === 'tags' || t === 'lines') v = [...new Set(String(raw).split(',').map((x) => x.trim()).filter(Boolean))];
        else if (t === 'bool') v = !!raw;
        else if (t === 'doseW') v = raw ? PROV.OBSERVED_MANUAL : PROV.NOMINAL;
        else if (t === 'alloc') {
          const g = num(); if (g !== null && g < 0) { toast('Grams cannot be negative'); render(); return; }
          const cur = LB.getPath(s, path) || [];
          v = [...cur.filter((a) => a.fractionId !== d.frac), ...(g > 0 ? [{ fractionId: d.frac, grams: g, spec: { mode: 'grams', value: g }, at: now(), edited: true }] : [])];
        } else if (t === 'bypass') {
          const cur = LB.getPath(s, path) || [];
          let val = raw; if (d.k !== 'label') { val = num(); if (d.k === 'grams' && (val === null || val < 0)) { toast('Grams must be 0 or more'); render(); return; } }
          v = cur.map((b) => (b.id !== d.bid ? b : { ...b, [d.k]: val, ...(d.k === 'tempC' ? { tempProvenance: isNum(val) ? PROV.OBSERVED_MANUAL : PROV.MISSING } : {}) }));
        } else if (t === 'txn') {
          const cur = LB.getPath(s, path); if (!cur) return;
          if (d.k === 'grams') { const g = num(); if (!(g > 0)) { toast('Grams must be above 0'); render(); return; } v = { ...cur, grams: g }; }
          else v = { ...cur, reason: raw, type: raw === 'tasting' || raw === 'refractometer' ? 'sample' : 'loss', note: LB.LOSS_REASONS[raw] };
        } else return;
      } catch (e) { if (e.message === 'skip') return; throw e; }
      if (path[0] === 'cups' && path[2] === 'reconciliation') v = v ? { type: v, at: now() } : null;
      const rev = await editS(s, path, v, label);
      // a server collected straight into the cup: the cup holds whatever the server held
      if (rev && path[0] === 'fractions' && path[2] === 'collected') {
        const f = s.fractions.find((x) => x.id === path[1].id); const cup = f && f.directToCup && s.cups.find((c) => c.id === f.directToCup);
        if (cup) {
          const g = gramsOf(f.collected);
          const next = [...cup.allocations.filter((a) => !(a.fractionId === f.id && a.direct)), ...(g > 0 ? [{ fractionId: f.id, grams: g, at: now(), direct: true }] : [])];
          await editS(s, ['cups', { id: cup.id }, 'allocations'], next, `${cup.label}: follows ${f.id}`);
        }
      }
      if (rev) toast(`Saved${rev.from !== null && rev.from !== undefined && typeof rev.from !== 'object' ? ` (was ${fmtVal(rev.from, path)})` : ''}`);
    },
    editReason: (d, el) => { state.editReason = el.value; },
    cc: (d, el) => { if (state.cc) { state.cc[d.k] = el.value; if (d.k === 'frac') render(); } },
    dil: (d, el) => { const s = byId(d.sid); const cup = s && s.cups.find((c) => c.id === d.cup); if (!cup) return; dilState(s, cup)[d.k] = el.value; render(); },
    tgt: async (d, el) => {
      const v = parseNum(el.value); if (!isNum(v)) { toast('Enter a number'); render(); return; }
      const T = targets(); const next = { tdsPercent: [...T.tdsPercent], deliveredYieldPercent: [...T.deliveredYieldPercent], tasteTempC: T.tasteTempC };
      if (d.i === '') next[d.k] = v; else next[d.k][Number(d.i)] = v;
      for (const k of ['tdsPercent', 'deliveredYieldPercent']) if (next[k][0] > next[k][1]) next[k] = [next[k][1], next[k][0]];
      state.settings.targets = next; await saveSettings(); render();
    },
    jq: (d, el) => { state.jq = state.jq || {}; state.jq[d.k] = el.type === 'checkbox' ? el.checked : el.value; render(); }
  };

  // ============================================================ events
  const ACT = {
    tab: (d) => { if (d.v === 'journal' && state.tab === 'journal') { state.journalId = null; state.compare = false; } state.tab = d.v; state.overpour = null; render(); window.scrollTo(0, 0); },   // re-tap Journal → back to the list (iOS convention)
    ...brewActions,
    start: brewActions.start, resume: journalActions.resume,
    ...mixActions, record: mixActions.record,
    int: tasteActions.int, qual: tasteActions.qual, smode: tasteActions.smode, addRound: tasteActions.addRound, tasteEditCancel: () => { state.tasteEdit = null; render(); }, like: tasteActions.like, desc: tasteActions.desc, saveTaste: tasteActions.save, prefer: tasteActions.prefer,
    sampleFrac: tasteActions.sampleFrac, finish: tasteActions.finish,
    openEntry: journalActions.open, back: journalActions.back, compare: journalActions.compare, star: journalActions.star, del: journalActions.del,
    exportJSON: journalActions.exportJSON, exportCSV: journalActions.exportCSV, exportDict: journalActions.exportDict, importPick: journalActions.importPick,
    importApply: journalActions.importApply, importCancel: journalActions.importCancel, help: journalActions.help,
    ...exploreActions, water: exploreActions.water,
    ...labActions,
    ...titrActions,
    traceConnect: () => traceConnect(),
    repeatBrew: (d) => {
      const s = byId(d.id); if (!s) return;
      state.brewSetup = setupFromSession(s); state.tab = 'brew'; state.journalId = null; state.compare = false;
      render(); window.scrollTo(0, 0);
      toast('Same recipe, equipment and blend; measurements start empty. Tap Start when ready.');
    },
    repeatClear: () => { state.brewSetup = null; render(); },
    jqClear: () => { state.jq = {}; render(); },
    jview: (d) => { state.journalView = d.v === 'learn' ? 'learn' : 'brews'; state.journalId = null; render(); window.scrollTo(0, 0); },
    dzN: (d) => { const s = active() || byId(state.journalId); if (!s) return; designerState(s).n = Number(d.v) === 3 ? 3 : 2; state.designerOpen = true; render(); },
    dzMode: (d) => { const s = active() || byId(state.journalId); if (!s) return; designerState(s).mode = d.v; state.designerOpen = true; render(); },
    dzApply: async () => {
      const s = active() || byId(state.journalId); if (!s) return;
      if (s.cups.some((c) => c.steps.length)) { toast('A cup is already being mixed — design cups before mixing'); return; }
      const { d, plan } = designerPlan(s);
      if (!plan.ok) { toast('This design doesn\'t fit what is left of the fractions'); return; }
      const r = recipeById(s.recipe.id) || ALL_RECIPES[0];
      const codes = C.blindCodes(d.n, Math.random); const order = C.shuffle(plan.plan.map((_, k) => k), Math.random);
      const differs = (f) => new Set(plan.plan.map(f)).size > 1;
      const ids = Object.keys(plan.plan[0].grams);
      const vary = [...ids.filter((id) => differs((p) => p.percent[id])).map((id) => `${id} ${plan.plan.map((p) => p.percent[id]).join(' vs ')} %`),
        ...(d.mode === 'water' && differs((p) => Math.round(p.water * 10)) ? [`water ${plan.plan.map((p) => g1(p.water)).join(' vs ')} g`] : [])];
      await mutate(s, () => {
        s.cups = plan.plan.map((p, i) => {
          const c = newCup(`cup${DZ_LETTERS[i]}`, `Cup ${DZ_LETTERS[i]}`, r, codes[i]);
          // rounded down to 0.1 g: rounding up could plan, together, more of a fraction than exists
          const down = (g) => Math.floor(g * 10 + 1e-9) / 10;
          c.fixedTargets = Object.fromEntries(ids.map((id) => [id, down(p.grams[id])]));
          c.plan = Object.fromEntries(ids.map((id) => [id, { mode: 'grams', value: down(p.grams[id]) }]));
          c.order = r.blendOrder.filter((id) => id in p.grams);
          c.bypassPlan = p.water > 0.05 ? [{ id: 'water', label: 'Water', grams: Math.round(p.water * 10) / 10, nominalTempC: null }] : [];
          c.condition = `${ids.map((id) => `${id} ${p.percent[id]} %`).join(', ')}${p.water > 0.05 ? `, water ${g1(p.water)} g` : ''}`;
          c.design = { mode: d.mode, percent: { ...p.percent }, waterGrams: Math.round(p.water * 10) / 10, predictedTdsPercent: p.tdsPercent, target: plan.target };
          return c;
        });
        s.experiment = { type: 'blend-design', mode: d.mode, variable: vary.join('; ') || 'blend', target: plan.target,
          conditions: s.cups.map((c) => ({ cupId: c.id, code: c.code, condition: c.condition })),
          tastingOrder: order.map((k) => s.cups[k].id), primaryMetric: 'overall preference', createdAt: now() };
        logEvent(s, 'blend-design', s.experiment);
      });
      state.cupId = s.cups[0].id; state.designerOpen = false;
      toast(`${d.n} cups planned. Mix guides each cup; tasting is blind by code.`);
    },
    reload: () => { location.reload(); },
    faultDismiss: () => { state.fault = null; render(); },
    faultCopy: async () => { const t = faultText(); try { await navigator.clipboard.writeText(t); toast('Details copied'); } catch (e) { download('aliquot-error.txt', t, 'text/plain'); } },
    chartOpen: (d) => { state.chart = { sid: d.sid, cid: d.cid, zoom: 1, scrolled: false }; state.sheet = 'chart'; render(); },
    chartZoom: (d) => { if (state.chart) { state.chart.zoom = Number(d.v) === 2 ? 2 : 1; state.chart.scrolled = false; } render(); },
    scaleConnect: () => scaleConnect(),
    scaleCancel: () => {
      scale.attempt += 1; const d = scale.device;
      if (d && scale.status !== 'connected') { try { d.gatt.disconnect(); } catch (e) { /* gone */ } }
      btlog('scale: cancelled');
      Object.assign(scale, { status: scale.status === 'reconnecting' ? 'disconnected' : 'idle', error: null }); render();
    },
    scaleReconnect: async () => {
      const d = scale.device; if (!d) { await scaleConnect(); return; }
      btlog(`scale: reconnect to "${scale.name}"`); scale.retries = 0;
      await scaleAttach(d, ++scale.attempt);
    },
    scaleRecord: async () => { const d = scale.device; if (!d) return; await traceAttach(d, ++trace.attempt); },
    traceCancel: () => { trace.attempt += 1; const d = trace.device; if (d && trace.status === 'connecting') { try { d.gatt.disconnect(); } catch (e) { /* gone */ } } btlog('trace: cancelled'); Object.assign(trace, { status: 'idle', error: null }); render(); },
    r2Cancel: () => { r2bt.attempt += 1; const d = r2bt.device; if (d && r2bt.status === 'connecting') { try { d.gatt.disconnect(); } catch (e) { /* gone */ } } r2log('cancelled'); Object.assign(r2bt, { status: 'idle', error: null }); render(); },
    btCopyLog: async () => {
      const t = [diagnosticsText(), `bluetooth radio: ${bt.available === null ? 'not reported' : bt.available ? 'on' : 'off or not allowed'}`, '', ...bt.log].join('\n');
      try { await navigator.clipboard.writeText(t); toast('Bluetooth log copied'); } catch (e) { download('aliquot-bluetooth-log.txt', t, 'text/plain'); }
    },
    scaleDisconnect: () => { scale.attempt += 1; btlog('scale: disconnected by you'); flushTrace(true); scale.rec = null; const d = scale.device; scale.status = 'idle'; scale.device = null; try { d && d.gatt.disconnect(); } catch (e) { /* gone */ } render(); },
    scaleRecheck: async () => { const all = { ...(state.settings.scaleCal || {}) }; delete all[scale.key]; state.settings.scaleCal = all; await saveSettings(); scale.recent = []; render(); },
    scaleCheck: async () => {
      const el = document.getElementById('scale-check'); const g = parseNum(el && el.value);
      if (!isNum(g)) { toast('Type the grams the scale display shows'); return; }
      if (!isNum(scale.lastRaw)) { toast('No reading from the scale yet'); return; }
      const d = C.inferScaleDivisor(scale.lastRaw, g);
      if (!isNum(d)) { toast(`The scale sent ${scale.lastRaw}, which doesn't match ${g} g at any scale factor. Nothing saved.`); return; }
      const all = { ...(state.settings.scaleCal || {}) };
      let rec = all[scale.key];
      if (!rec || rec.divisor !== d) rec = { divisor: d, confirmations: [], firstConfirmedAt: now() };
      all[scale.key] = { ...rec, confirmations: [...rec.confirmations, g] };
      state.settings.scaleCal = all; await saveSettings(); scale.recent = [];
      toast(scaleVerified() ? 'Scale checked — it will weigh for you' : 'First check saved');
    },
    useScale: (d) => {
      const st = scaleStable();
      if (!scaleVerified() || st.state !== 'stable') { toast('Wait for a steady reading'); return; }
      const el = document.getElementById(d.target); if (!el) return;
      const v = Math.round(st.grams * 10) / 10; el.value = v.toFixed(1);
      scale.candidate = { target: d.target, grams: v, at: now(), device: scale.name };
    },
    traceMark: (d) => {
      const g = d.empty ? 0 : parseNum((document.getElementById('trace-g') || {}).value);
      if (!isNum(g) || g < 0) { toast('Type the grams the scale display shows'); return; }
      trace.marks.push({ at: now(), grams: g, packetIndex: trace.frames.length }); toast(g ? `Marked ${g} g` : 'Marked empty'); render();
    },
    traceStop: () => { trace.attempt += 1; try { trace.device && trace.device.gatt.disconnect(); } catch (e) { /* gone */ } trace.status = 'disconnected'; btlog('trace: stopped'); render(); },
    traceSave: async () => {
      const body = JSON.stringify({ format: 'aliquot-ble-trace', version: 1, app: APP_VERSION, recordedAt: new Date(trace.startedAt).toISOString(), userAgent: navigator.userAgent,
        device: trace.info, characteristics: trace.chars, marks: trace.marks, timemore: { frames: trace.tmFrames, variant: trace.tm && trace.tm.variant, crcFailures: trace.tm && trace.tm.failures },
        packets: trace.frames }, null, 1);
      await download(`aliquot-scale-trace-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`, body, 'application/json');
    },
    r2Open: (d) => {
      const s = (d.sid && byId(d.sid)) || active() || (state.journalId && byId(state.journalId)); if (!s) return;
      const target = d.kind === 'cup' || d.kind === 'state' ? s.cups.find((c) => c.id === d.id) : s.fractions.find((f) => f.id === d.id);
      const mod = d.kind === 'state' ? (target.mods || []).find((m) => m.id === d.mod) : null;
      if (d.kind === 'state' && !mod) return;
      const cur = d.kind === 'state' ? mod.reading : d.kind === 'cup' ? target.measuredCupTds : target.concentration;
      const r = cur && cur.reading;
      state.r2 = { sessionId: s.id, kind: d.kind, id: d.id, mod: d.mod || null, existing: !!(cur && isNum(cur.value)), busy: null,
        values: r ? r.tdsPercent.slice() : cur && isNum(cur.value) ? [Math.round(cur.value * 10000) / 100] : [],
        mode: r ? r.mode : 'single', origin: r ? r.origin : 'manual', sampleTempC: r ? r.sampleTempC ?? null : null, prismTempC: r ? r.prismTempC ?? null : null,
        refractiveIndex: r ? r.refractiveIndex ?? null : null, sampleGrams: r ? r.sampleGrams ?? null : null };
      state.sheet = 'r2'; render(); btCheckAvailability();
    },
    r2Close: () => { state.sheet = null; state.r2 = null; render(); },
    r2Add: () => {
      const el = document.getElementById('r2-input'); const raw = (el && el.value || '').trim();
      const vals = raw.split(/[\s;]+|,(?=\s)|,(?=\d+\.)/).map((x) => parseNum(x)).filter((x) => x !== null);
      if (!vals.length || vals.some((v) => !isNum(v) || v < -1 || v > 30)) { toast('Type TDS as a percentage, e.g. 1.42'); return; }
      state.r2.values.push(...vals); if (state.r2.origin !== 'bluetooth') state.r2.origin = 'manual'; render();
    },
    r2Remove: (d) => { state.r2.values.splice(Number(d.i), 1); render(); },
    r2Connect: () => r2Connect(false),
    r2ConnectAll: () => r2Connect(true),
    r2Disconnect: () => { r2bt.attempt += 1; r2log('disconnected by you'); try { r2bt.device && r2bt.device.gatt.disconnect(); } catch (e) { /* already gone */ } r2bt.status = 'idle'; r2bt.ch = null; render(); },
    r2Read: async () => { state.r2.busy = 'Reading…'; render(); await r2Write(C.R2_COMMANDS.singleTest()); },
    r2Avg: async () => { state.r2.busy = 'Reading 1 of 3…'; state.r2.mode = 'average'; render(); await r2Write(C.R2_COMMANDS.averageTest(3)); },
    r2Zero: async () => { state.r2.busy = 'Zeroing…'; render(); await r2Write(C.R2_COMMANDS.calibrate()); },
    r2ZeroManual: async () => { state.settings.refractometer = { ...(state.settings.refractometer || { device: C.R2.device }), lastZeroAt: now() }; await saveSettings(); render(); },
    r2CopyLog: async () => { const t = r2bt.log.join('\n'); try { await navigator.clipboard.writeText(t); toast('Log copied'); } catch (e) { download('aliquot-r2-log.txt', t, 'text/plain'); } },
    r2Save: async () => {
      const d = state.r2; const s = byId(d.sessionId);
      const sm = C.refractometerSummary(d.values, { sampleTempC: d.sampleTempC });
      if (!sm.ok) return;
      const grams = d.kind === 'fraction' && isNum(d.sampleGrams) && d.sampleGrams > 0 ? d.sampleGrams : null;
      if (grams) {
        const f = s.fractions.find((x) => x.id === d.id);
        const inv = C.inventory(s)[d.id];
        const already = (f.transactions || []).filter((t) => t.id === `r2-${f.id}`).reduce((a, t) => a + t.grams, 0);
        const free = inv && isNum(inv.remaining) ? inv.remaining + already : null;
        if (free !== null && grams > free + 1e-9) { toast(`Only ${g1(free)} g of ${f.id} is left to sample`); return; }
      }
      if (!r2Device()) { state.settings.refractometer = { ...(state.settings.refractometer || {}), device: C.R2.device }; await saveSettings(); }
      const rs = state.settings.refractometer || {};
      const rec = C.refractometerRecord({ values: d.values, mode: d.values.length > 1 && d.mode === 'single' ? 'single' : d.mode, origin: d.origin,
        sampleTempC: d.sampleTempC, prismTempC: d.prismTempC, refractiveIndex: d.refractiveIndex, sampleGrams: grams,
        serial: r2bt.info.serial, model: r2bt.info.model, firmware: r2bt.info.firmware, zeroedAt: rs.lastZeroAt }, now());
      // every reading change is a revision: a replaced reading can be restored from History
      await mutate(s, () => {
        const label = `TDS reading: ${d.kind === 'fraction' ? d.id : (s.cups.find((c) => c.id === d.id) || {}).label || 'cup'}`;
        if (d.kind === 'state') { LB.applyEdit(s, ['cups', { id: d.id }, 'mods', { id: d.mod }, 'reading'], rec, { at: now(), label: `${label} after a change` }); logEvent(s, 'refractometer', { target: d.id, state: d.mod, tdsPercent: sm.mean, n: sm.n }); return; }
        if (d.kind === 'cup') { LB.applyEdit(s, ['cups', { id: d.id }, 'measuredCupTds'], rec, { at: now(), label }); logEvent(s, 'refractometer', { target: d.id, tdsPercent: sm.mean, n: sm.n }); return; }
        const f = s.fractions.find((x) => x.id === d.id);
        LB.applyEdit(s, ['fractions', { id: f.id }, 'concentration'], rec, { at: now(), label });
        const tx = (f.transactions || []).filter((t) => t.id !== `r2-${f.id}`);
        if (grams) tx.push({ id: `r2-${f.id}`, type: 'sample', reason: 'refractometer', grams, at: now(), note: 'R2 sample' });
        LB.applyEdit(s, ['fractions', { id: f.id }, 'transactions'], tx, { at: now(), label: `${f.id}: refractometer sample` });
        logEvent(s, 'refractometer', { target: d.id, tdsPercent: sm.mean, n: sm.n });
      });
      state.sheet = null; state.r2 = null; toast(`Saved ${sm.mean.toFixed(2)} % TDS`); render();
    },
    r2Delete: async () => {
      const d = state.r2; const s = byId(d.sessionId);
      await mutate(s, () => {
        if (d.kind === 'state') LB.applyEdit(s, ['cups', { id: d.id }, 'mods', { id: d.mod }, 'reading'], null, { at: now(), label: 'TDS reading deleted' });
        else if (d.kind === 'cup') LB.applyEdit(s, ['cups', { id: d.id }, 'measuredCupTds'], null, { at: now(), label: 'Cup TDS reading deleted' });
        else { const f = s.fractions.find((x) => x.id === d.id); LB.applyEdit(s, ['fractions', { id: f.id }, 'concentration'], { value: null, provenance: PROV.MISSING }, { at: now(), label: `${f.id} TDS reading deleted` });
          LB.applyEdit(s, ['fractions', { id: f.id }, 'transactions'], (f.transactions || []).filter((t) => t.id !== `r2-${f.id}`), { at: now(), label: `${f.id}: refractometer sample` }); }
      });
      state.sheet = null; state.r2 = null; render();
    },
    walkDone: async () => { state.walkthrough = false; state.settings.seenWalkthrough = true; await saveSettings(); render(); }
  };
  // name clashes resolved explicitly
  ACT.water = exploreActions.water;
  const FIELD = {
    ...labFields,
    ...titrFields,
    standard: async (d, el) => { state.settings.standard = el.value; await saveSettings(); render(); },
    stageDrain: async (d, el) => {
      const s = byId(d.sid); if (!s) return; const v = el.value;
      await mutate(s, () => { LB.setStageDrain(s, d.stage, v ? [v] : [], { at: now() }); }, { undoable: true });
      toast('Saved');
    },
    learnBean: (d, el) => { state.learnBean = el.value || null; render(); },
    dz: (d, el) => {
      const s = active() || byId(state.journalId); if (!s) return;
      const z = designerState(s); const v = parseNum(el.value); const i = Number(d.i);
      if (d.k === 'pct' && isNum(v)) z.pct[i][d.f] = Math.max(0, Math.min(100, v));
      else if (d.k === 'water' && isNum(v)) z.water[i] = Math.max(0, v);
      else if (d.k === 'targetTds') z.targetTds = isNum(v) ? v : null;
      else if (d.k === 'baseWater' && isNum(v)) z.baseWater = Math.max(0, v);
      state.designerOpen = true; render();
    },
    targetTds: async (d, el) => {
      const v = parseNum(el.value);
      if (!isNum(v) || v < 0.5 || v > 3) { toast('Target strength: a number between 0.50 and 3.00 %'); render(); return; }
      state.settings.targetTds = Math.round(v * 100) / 100; await saveSettings(); render();
    },
    setup: brewActions.setup, water: brewActions.water, plan: mixActions.plan, finalMass: mixActions.finalMass, bypassTemp: mixActions.bypassTemp,
    taste: tasteActions.field, notes: journalActions.notes,
    r2f: (d, el) => { if (state.r2) { const v = parseNum(el.value); state.r2[d.k] = isNum(v) ? v : null; render(); } },
    scaleAuto: async (d, el) => { state.settings.scaleAuto = !!el.checked; await saveSettings(); render(); },
    refr: async (d, el) => { state.settings.refractometer = el.value ? { ...(state.settings.refractometer || {}), device: el.value } : null; await saveSettings(); render(); }, scn: exploreActions.scnField, tds: exploreActions.tds, temp: exploreActions.temp
  };
  root.addEventListener('focusout', () => setTimeout(() => { if (renderPending && !fieldFocused() && !holdRender) render(); }, 0));
  root.addEventListener('pointerdown', (e) => {
    if (!e.target.closest('[data-act]')) return;
    holdRender = true; clearTimeout(holdTimer);
    holdTimer = setTimeout(() => { holdRender = false; if (renderPending && !fieldFocused()) render(); }, 800);
  }, true);
  root.addEventListener('click', (e) => {
    const el = e.target.closest('[data-act]'); if (!el) return;
    const fn = ACT[el.dataset.act]; if (!fn) return;
    e.preventDefault();
    holdRender = false; clearTimeout(holdTimer);
    if (fieldFocused()) document.activeElement.blur();
    Promise.resolve(fn({ ...el.dataset }, el)).catch((err) => { console.error(err); toast('Error: ' + err.message); })
      .finally(() => { if (renderPending && !fieldFocused()) render(); });
  });
  root.addEventListener('change', (e) => {
    const el = e.target.closest('[data-field]'); if (!el) return;
    const fn = FIELD[el.dataset.field]; if (!fn) return;
    Promise.resolve(fn({ ...el.dataset }, el)).catch((err) => { console.error(err); toast('Error: ' + err.message); });
  });
  root.addEventListener('input', (e) => {
    const el = e.target;
    if (el.type === 'range' && el.dataset.field === 'plan') {
      const lab = el.closest('.attr') && el.closest('.attr').querySelector('.name .mono');
      if (lab) lab.textContent = `${el.value} %`;
    }
    if (el.dataset.field === 'taste') tasteActions.field({ ...el.dataset }, el);
  });
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const el = e.target;
    if (el.id && el.id.startsWith('w-')) { e.preventDefault(); ACT.saveFraction({ frac: el.id.slice(2) }); }
    if (el.id === 'mix-reading') { e.preventDefault(); const b = root.querySelector('[data-act="record"]'); if (b) b.click(); }
    if (el.dataset && (el.dataset.field === 'jq' || el.dataset.field === 'ed' || el.dataset.field === 'dil') && el.tagName === 'INPUT') { e.preventDefault(); el.blur(); }
  });

  // ---- live clock (wall-clock based: survives backgrounding)
  let lastPhase = null; let lastPerc = null;
  setInterval(() => { try { tick(); } catch (e) { reportFault(e, 'clock'); } }, 250);
  function tick() {
    tickCompete();
    const s = active();
    root.querySelectorAll('[data-tick="since"]').forEach((el) => { el.textContent = Math.round((now() - Number(el.dataset.t)) / 60000); });
    if (!s || s.status !== 'brewing') return;
    const st = curStage(s); if (!st) return;
    const tm = C.stageTiming(st, now(), s.brewStartAt);
    let key = `${s.id}:${st.id}:${tm.phase}`;
    if (st.kind === 'percolation' && isNum(st.events.pourStartAt) && tm.phase !== 'drained') {
      const ps = percState(st, tm.elapsedSec || 0);
      const pk = `${key}:p${ps.due}:s${ps.switchDue ? 1 : 0}:${st.vesselSwitches.length}`;
      if (pk !== lastPerc) {
        const prev = lastPerc; lastPerc = pk;
        if (prev && prev.startsWith(key)) {
          const was = /:p(\d+):s(\d)/.exec(prev);
          if (was && ps.due > Number(was[1]) && ps.pulses[ps.due - 1]) { beep(); announce(pulseText(ps.pulses[ps.due - 1], ps.due > 1 ? ps.pulses[ps.due - 2].toGrams : 0)); }
          else if (was && ps.switchDue && was[2] === '0') { beep(); announce('Switch vessels.'); }
        }
        if (state.tab === 'brew' && !state.sheet) render();
      }
    }
    if (key !== lastPhase) {
      const wasHold = lastPhase && lastPhase.endsWith(':hold') && lastPhase.startsWith(`${s.id}:${st.id}`);
      lastPhase = key;
      // The beep and announcement fire on any screen, even with Explore open.
      if (wasHold && tm.phase === 'open-now') { beep(); announce('Hold complete. Open the valve.'); if (state.tab === 'brew' && !state.sheet) render(); else toast('Hold complete — open the valve'); return; }
      if ((tm.phase === 'open-now' || tm.phase === 'hold') && state.tab === 'brew' && !state.sheet) render();
    }
    if (state.tab !== 'brew' || state.sheet) return;
    const c = root.querySelector('[data-tick="clock"]');
    if (!c) return;
    const lv = root.querySelector('[data-tick="level"]');
    if (lv && tm.phase === 'hold' && isNum(st.holdSec) && st.holdSec > 0) lv.style.setProperty('--p', Math.min(1, 1 - tm.holdRemainingSec / st.holdSec).toFixed(3));
    if (tm.phase === 'hold') c.textContent = mmss(tm.holdRemainingSec);
    else if (tm.phase === 'open-now') c.textContent = '+' + mmss(tm.overrunSec);
    else if (tm.phase === 'ready-to-open') c.textContent = mmss(tm.holdElapsedSec);
    else if (tm.phase === 'draining') c.textContent = mmss(isNum(tm.elapsedSec) ? tm.elapsedSec : tm.drainElapsedSec);
    else if (tm.phase === 'pour' && isNum(st.events.pourStartAt)) c.textContent = mmss((now() - st.events.pourStartAt) / 1000);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { const s = active(); if (s && s.status === 'brewing') keepAwake(true); render(); checkForUpdate(); }
  });

  // ============================================================ faults
  // Platform refusals (no permission, user cancelled a chooser, not supported) are not bugs.
  const BENIGN = /ResizeObserver loop|^Script error\.?$/;
  const BENIGN_NAMES = ['AbortError', 'NotAllowedError', 'NotSupportedError', 'NotFoundError', 'SecurityError'];
  function reportFault(err, where) {
    const message = String((err && err.message) || err || 'Unknown error');
    if (BENIGN.test(message) || (err && BENIGN_NAMES.includes(err.name))) return;
    console.error(err);
    if (state.fault && state.fault.message === message) { state.fault.count += 1; return; }
    state.fault = { message, where, stack: String(err && err.stack || '').split('\n').slice(0, 8).join('\n'), at: now(), count: 1 };
    render(true);
  }
  window.addEventListener('error', (e) => reportFault(e.error || e.message, 'script'));
  window.addEventListener('unhandledrejection', (e) => reportFault(e.reason, 'promise'));
  function faultText() {
    const f = state.fault;
    return [diagnosticsText(), f ? `fault (${f.where}, ×${f.count}, ${new Date(f.at).toISOString()}): ${f.message}\n${f.stack}` : 'fault: none'].join('\n');
  }

  // ============================================================ updates
  // The service worker installs a new version in the background and takes over at once; the page
  // still runs the old code, so offer a reload. iOS rarely re-checks on its own: check on return.
  let swReg = null; let swCheckedAt = 0;
  function watchUpdates(reg) {
    swReg = reg;
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !state.updateReady) { state.updateReady = true; render(); } });
  }
  function checkForUpdate() {
    if (!swReg || Date.now() - swCheckedAt < 15 * 60e3) return;
    swCheckedAt = Date.now(); swReg.update().catch(() => {});
  }

  // ============================================================== boot
  async function boot() {
    try { db = await openDB(); } catch (e) { db = null; storageMode = 'localStorage'; }
    try {
      const loaded = await store.all('sessions');
      state.sessions = loaded.map(C.migrateSession);
      state.legacy = await store.all('legacy');
      state.settings = { ...state.settings, ...(await kvGet('settings', {})) };
    } catch (e) { state.saveError = 'Could not read saved data: ' + e.message; }
    const brewing = state.sessions.filter((s) => s.status === 'brewing').sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (brewing) { state.activeId = brewing.id; state.cupId = brewing.cups[0].id; }
    else {
      const mixing = state.sessions.filter((s) => s.status === 'mixing' || s.status === 'tasting').sort((a, b) => b.updatedAt - a.updatedAt)[0];
      if (mixing && now() - mixing.updatedAt < 6 * 3600e3) { state.activeId = mixing.id; state.cupId = mixing.cups[0].id; state.tab = mixing.status === 'mixing' ? 'mix' : 'taste'; }
    }
    if (navigator.storage && navigator.storage.persisted) { try { state.persisted = await navigator.storage.persisted(); } catch (e) { /* ignore */ } }
    if (!state.settings.seenWalkthrough) { state.walkthrough = true; if (!state.sessions.length && !state.settings.seenVersion) state.settings.seenVersion = APP_VERSION; }
    render();
    if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').then(watchUpdates).catch(() => {});
  }
  window.__aliquot = { state, C }; // for tests/diagnostics only
  boot();
})();
