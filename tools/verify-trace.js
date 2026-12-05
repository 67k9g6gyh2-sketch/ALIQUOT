#!/usr/bin/env node
'use strict';
/*
 * Verify a scale's Bluetooth data against what its display showed.
 *
 *   node tools/verify-trace.js aliquot-scale-trace-….json
 *
 * Input: the file saved by the app's trace recorder (Scale › Record a Bluetooth trace, or "Record its data").
 * It holds every notification packet and your marks ("empty", then the grams the display showed).
 *
 * What it checks, in order:
 *   1. TIMEMORE's published framing (A5 5A …, CRC-checked). If frames are found, it takes the weight reading
 *      just before each mark and checks that one divisor (1, 10, 100 or 1000) turns every reading into the
 *      grams you marked, within 0.15 g. That is the evidence that the app's live decoder works on your scale.
 *   2. Otherwise it searches each channel for a number that tracks your marks: every byte offset, 16/24/32-bit,
 *      little- and big-endian, signed and unsigned. A candidate must fit every mark within 0.2 g with a
 *      positive scale. Candidates are a lead for writing a reader, not a verified decoder.
 *
 * Exit code: 0 verified, 2 not verified (unknown format, too few marks, or marks that don't fit).
 * Nothing here talks to a device; it reads a file.
 */
const fs = require('fs');
const path = require('path');

// the recorder writes "a5 5a 01 …"; accept that and unspaced hex alike
const hexBytes = (h) => (String(h || '').replace(/[^0-9a-f]/gi, '').match(/../g) || []).map((x) => parseInt(x, 16));
const median = (v) => { const s = v.slice().sort((a, b) => a - b); return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };

const READERS = [];
for (const width of [2, 3, 4]) for (const endian of ['le', 'be']) for (const signed of [false, true]) {
  READERS.push({ name: `${signed ? 'i' : 'u'}${width * 8}${endian}`, width, read(b, o) {
    let v = 0;
    for (let i = 0; i < width; i++) v = v * 256 + b[o + (endian === 'le' ? width - 1 - i : i)];
    if (signed && v >= 2 ** (width * 8 - 1)) v -= 2 ** (width * 8);
    return v;
  } });
}

function analyseTrace(trace, C) {
  const out = { ok: false, verified: false, format: 'unknown', device: trace && trace.device ? trace.device.name || '' : '', lines: [], candidates: [] };
  const say = (l) => out.lines.push(l);
  if (!trace || trace.format !== 'aliquot-ble-trace') { say('Not an ALIQUOT trace file (format aliquot-ble-trace).'); return out; }
  const packets = trace.packets || [];
  const marks = (trace.marks || []).filter((m) => Number.isFinite(m.grams) && Number.isInteger(m.packetIndex));
  out.ok = true;
  say(`Device: ${out.device || '(no name)'}; ${packets.length} packets on ${new Set(packets.map((p) => p.char)).size} channel(s); ${marks.length} mark(s).`);
  for (const c of trace.characteristics || []) say(`  channel ${c.uuid} (service ${c.service}): ${(c.props || []).join(', ')}`);
  if (marks.filter((m) => m.grams > 0).length < 2) say('Fewer than two marks with weight on the scale: mark empty, then two known weights at least 10 g apart.');

  // 1. TIMEMORE's published framing
  const weights = []; // [packetIndex, raw]
  const byChar = {};
  packets.forEach((p, i) => {
    const parser = byChar[p.char] || (byChar[p.char] = C.timemoreParser());
    for (const f of parser.push(hexBytes(p.hex))) { const w = C.timemoreWeight(f); if (w) weights.push([i, w.weightRaw]); }
  });
  const failures = Object.values(byChar).reduce((a, p) => a + p.failures, 0);
  const variant = (Object.values(byChar).find((p) => p.variant) || {}).variant || null;
  if (weights.length) {
    out.format = 'timemore-open';
    say(`TIMEMORE framing found: ${weights.length} weight frames, CRC variant ${variant}, ${failures} rejected.`);
    const at = (m) => median(weights.filter(([i]) => i < m.packetIndex).slice(-5).map(([, r]) => r));
    const rows = marks.map((m) => ({ grams: m.grams, raw: at(m) })).filter((r) => r.raw !== null);
    const loaded = rows.filter((r) => r.grams > 0);
    const fits = C.SCALE_DIVISORS.filter((d) => loaded.length >= 2 && loaded.every((r) => Math.abs(r.raw / d - r.grams) <= 0.15));
    for (const r of rows) say(`  mark ${r.grams} g ← raw ${r.raw}${fits.length === 1 ? ` → ${(r.raw / fits[0]).toFixed(2)} g` : ''}`);
    if (fits.length === 1 && loaded.length >= 2 && Math.max(...loaded.map((r) => r.grams)) - Math.min(...loaded.map((r) => r.grams)) >= 10) {
      out.verified = true; out.divisor = fits[0];
      say(`VERIFIED: divisor ${fits[0]} turns every reading into the grams you marked (within 0.15 g). The app's live reader works on this scale.`);
    } else {
      say(fits.length > 1 ? 'Not verified: more than one divisor fits; mark weights further apart.' : 'Not verified: no single divisor fits every mark, or too few marks.');
    }
    return out;
  }
  say(`No TIMEMORE framing (${failures} near-misses). Searching each channel for a number that follows your marks…`);

  // 2. search for a weight field
  const loaded = marks.filter((m) => m.grams > 0);
  const distinct = new Set(marks.map((m) => m.grams)).size;
  if (distinct < 3) { say('Need at least three different marks (empty and two weights) to search. Not verified.'); return out; }
  const chars = [...new Set(packets.map((p) => p.char))];
  for (const ch of chars) {
    const idx = packets.map((p, i) => (p.char === ch ? i : -1)).filter((i) => i >= 0);
    const lastBefore = (m) => { const j = idx.filter((i) => i < m.packetIndex).pop(); return j === undefined ? null : hexBytes(packets[j].hex); };
    const snaps = marks.map((m) => ({ grams: m.grams, b: lastBefore(m) })).filter((x) => x.b);
    if (snaps.length < 3) continue;
    const len = Math.min(...snaps.map((x) => x.b.length));
    for (const rd of READERS) for (let o = 0; o + rd.width <= len; o++) {
      const pts = snaps.map((x) => ({ g: x.grams, v: rd.read(x.b, o) }));
      const a = pts.reduce((p, q) => (q.g > p.g ? q : p)), z = pts.reduce((p, q) => (q.g < p.g ? q : p));
      if (a.g === z.g || a.v === z.v) continue;
      const perGram = (a.v - z.v) / (a.g - z.g);                 // counts per gram
      if (!(perGram >= 0.5 && perGram <= 20000)) continue;   // a scale reports whole grams to tenths of a milligram, not beyond
      const worst = Math.max(...pts.map((p) => Math.abs((p.v - z.v) / perGram + z.g - p.g)));
      const roundness = Math.abs(Math.log10(perGram) - Math.round(Math.log10(perGram)));   // 1, 10, 100, 1000 counts per gram are typical
      if (worst <= 0.2) out.candidates.push({ channel: ch, offset: o, encoding: rd.name, width: rd.width, countsPerGram: perGram, worstErrorGrams: worst, roundness });
    }
  }
  out.candidates.sort((x, y) => Math.round(100 * x.worstErrorGrams) - Math.round(100 * y.worstErrorGrams) || x.roundness - y.roundness || x.width - y.width || x.offset - y.offset);
  out.format = out.candidates.length ? 'candidates' : 'unknown';
  if (out.candidates.length) {
    say(`${out.candidates.length} candidate field(s) follow every mark within 0.2 g. Best:`);
    for (const c of out.candidates.slice(0, 5)) say(`  ${c.channel} byte ${c.offset}, ${c.encoding}: ${c.countsPerGram.toFixed(3)} counts per gram, worst error ${c.worstErrorGrams.toFixed(3)} g`);
    say('Not verified: a candidate is a lead for writing a reader. Confirm it with a second recording at other weights.');
  } else say('No field follows the marks. Not verified: send this file so the format can be studied.');
  return out;
}

module.exports = { analyseTrace };

if (require.main === module) {
  const file = process.argv[2];
  if (!file) { console.error('usage: node tools/verify-trace.js <trace.json>'); process.exit(64); }
  const C = require(path.join(__dirname, '..', 'core.js'));
  const r = analyseTrace(JSON.parse(fs.readFileSync(file, 'utf8')), C);
  console.log(r.lines.join('\n'));
  process.exit(r.verified ? 0 : 2);
}
