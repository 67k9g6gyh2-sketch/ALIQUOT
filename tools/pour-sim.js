// Deterministic scale-trace simulator for pour-detection tests and fixtures (no randomness without a seed).
// A scale under dripper + vessel: pours add weight at a rate; tares and vessel moves change the reading
// abruptly; readings carry noise and are rounded to the display resolution, sampled every ~100 ms.
'use strict';

function lcg(seed) {
  let x = (seed >>> 0) || 1;
  return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 4294967296; };
}

/**
 * @param o.events  [{ at: s, pour: { grams, rate } } | { at: s, set: grams } | { at: s, add: grams, over: s }]
 * @param o.durationSec, o.seed, o.noise (± grams, uniform), o.jitterMs (± around 100 ms), o.resolution (g), o.start (g)
 */
function simulate({ events, durationSec, seed = 1, noise = 0.1, jitterMs = 0, resolution = 0.1, start = 0, startedAt = 1795824000000 }) {
  const rnd = lcg(seed);
  const ev = events.slice().sort((a, b) => a.at - b.at);
  let w = start, t = 0;
  const samples = [];
  const truth = [];
  const active = [];          // { left, rate, startAt, grams }
  const ramps = [];           // { left, perSec }
  let next = 0;
  const dtNominal = 0.1;
  while (t <= durationSec + 1e-9) {
    while (next < ev.length && ev[next].at <= t + 1e-9) {
      const e = ev[next++];
      if (e.pour) { const p = { left: e.pour.grams, rate: e.pour.rate, startAt: e.at, grams: e.pour.grams }; active.push(p); truth.push(p); }
      else if ('set' in e) w = e.set;
      else if ('add' in e) { if (e.over > 0) ramps.push({ left: e.add, perSec: e.add / e.over }); else w += e.add; }
    }
    const r = resolution > 0 ? Math.round((w + (rnd() * 2 - 1) * noise) / resolution) * resolution : w;
    samples.push([Math.round(t * 1000), Math.round(r * 1000) / 1000]);
    const dt = dtNominal + (jitterMs ? ((rnd() * 2 - 1) * jitterMs) / 1000 : 0);
    for (const p of active) {
      if (p.left <= 0) continue;
      const add = Math.min(p.left, p.rate * dt); p.left -= add; w += add;
      if (p.left <= 1e-9) p.endAt = t + dt * (add / (p.rate * dt));
    }
    for (const r2 of ramps) {
      if (Math.abs(r2.left) <= 1e-9) continue;
      const add = Math.sign(r2.left) * Math.min(Math.abs(r2.left), Math.abs(r2.perSec) * dt); r2.left -= add; w += add;
    }
    t += dt;
  }
  return { startedAt, samples, truth: truth.map((p) => ({ startAt: startedAt + p.startAt * 1000, endAt: startedAt + (p.endAt ?? t) * 1000, grams: p.grams - Math.max(0, p.left) })) };
}

/** The HyTrac P1 schedule as a TIMEMORE would see it: dripper + vessel on the scale (not tared), bloom,
 *  second pour, vessel switch to M (lift dripper, swap vessel), tare, last pour, switch to L. */
function hytracScenario({ seed = 3, jitterMs = 30, late = 0 } = {}) {
  return simulate({ seed, jitterMs, durationSec: 160, start: 412.3, events: [
    { at: 3, pour: { grams: 45, rate: 5.2 } },
    { at: 38 + late, pour: { grams: 85, rate: 4.6 } },
    { at: 58, add: -(412.3 + 70), over: 0.4 },      // lift dripper + vessel E off
    { at: 60, add: 380 + 60, over: 0.3 },           // vessel M + dripper (with wet bed) back on
    { at: 66, set: 0 },                             // tare
    { at: 68, pour: { grams: 80, rate: 5.6 } },
    { at: 108, add: -(380 + 60 + 80 - 70), over: 0.4 },
    { at: 110, add: 380 + 40, over: 0.3 },
  ] });
}

module.exports = { simulate, hytracScenario, lcg };
