'use strict';
// node --test tests/verify-trace.test.js — the scale-trace verifier against simulated recordings
const test = require('node:test');
const assert = require('node:assert/strict');
const C = require('../core.js');
const { analyseTrace } = require('../tools/verify-trace.js');

const crc = (bytes) => { let c = 0xffff; for (const b of bytes) { c ^= b; for (let i = 0; i < 8; i++) c = (c & 1) ? (c >>> 1) ^ 0xa001 : c >>> 1; } return c & 0xffff; };
const tmFrame = (raw) => { const w = raw | 0; const body = [0xa5, 0x5a, 1, 1, 0, 9, (w >>> 24) & 255, (w >>> 16) & 255, (w >>> 8) & 255, w & 255, 0, 0, 0, 0, 0]; const c = crc(body); return [...body, c >> 8, c & 255]; };
const hex = (b) => b.map((x) => x.toString(16).padStart(2, '0')).join(' ');   // as the app's recorder writes it
/** A recording: each step holds a raw value for 10 packets, then you mark what the display shows. */
function record(encode, steps) {
  const packets = []; const marks = [];
  for (const [raw, grams] of steps) {
    for (let i = 0; i < 10; i++) packets.push({ at: packets.length * 100, char: '0000fff1-0000-1000-8000-00805f9b34fb', hex: hex(encode(raw)) });
    if (grams !== null) marks.push({ at: packets.length * 100, grams, packetIndex: packets.length });
  }
  return { format: 'aliquot-ble-trace', version: 1, device: { name: 'TIMEMORE TES008' }, characteristics: [], marks, packets };
}

test('TIMEMORE framing with marks that fit one divisor is verified', () => {
  const r = analyseTrace(record(tmFrame, [[0, 0], [1003, 100.3], [3001, 300.1]]), C);
  assert.equal(r.format, 'timemore-open');
  assert.equal(r.verified, true);
  assert.equal(r.divisor, 10);
  assert.ok(r.lines.some((l) => /VERIFIED/.test(l)));
});

test('TIMEMORE framing whose readings disagree with the marks is not verified', () => {
  const r = analyseTrace(record(tmFrame, [[0, 0], [1000, 150], [3000, 300]]), C);
  assert.equal(r.format, 'timemore-open');
  assert.equal(r.verified, false);
});

test('an unknown format: the field that follows the marks is found, but never called verified', () => {
  // a made-up 7-byte packet: header, a little-endian 16-bit weight in tenths of a gram at byte 2, padding
  const enc = (raw) => [0xaa, 0x01, raw & 255, (raw >> 8) & 255, 0, 0, 0x55];
  const r = analyseTrace(record(enc, [[0, 0], [1000, 100], [2345, 234.5]]), C);
  assert.equal(r.format, 'candidates');
  assert.equal(r.verified, false);
  const best = r.candidates[0];
  assert.equal(best.offset, 2); assert.equal(best.encoding, 'u16le');
  assert.ok(Math.abs(best.countsPerGram - 10) < 1e-9);
});

test('too few marks: nothing is claimed', () => {
  const enc = (raw) => [0xaa, raw & 255, (raw >> 8) & 255];
  const r = analyseTrace(record(enc, [[0, 0], [1000, 100]]), C);
  assert.equal(r.verified, false);
  assert.equal(r.candidates.length, 0);
  assert.equal(analyseTrace({ format: 'something-else' }, C).ok, false);
});
