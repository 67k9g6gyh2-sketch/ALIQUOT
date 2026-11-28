// Reference (JS) implementation of the TIMEMORE open-scale-protocol framing, used only
// to generate test vectors for the Swift driver. Layout: A5 5A | opcode | cmd | len(2, BE) | payload | CRC(2)
'use strict';
function crcModbus(bytes) { // CRC-16, poly 0x8005 reflected (0xA001), init 0xFFFF, no xorout
  let crc = 0xFFFF;
  for (const b of bytes) { crc ^= b; for (let i = 0; i < 8; i++) crc = (crc & 1) ? (crc >>> 1) ^ 0xA001 : crc >>> 1; }
  return crc & 0xFFFF;
}
function crcCms(bytes) { // CRC-16, poly 0x8005 not reflected, init 0xFFFF, no xorout
  let crc = 0xFFFF;
  for (const b of bytes) { crc ^= b << 8; for (let i = 0; i < 8; i++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x8005) & 0xFFFF : (crc << 1) & 0xFFFF; }
  return crc & 0xFFFF;
}
const i32be = (v) => { const b = Buffer.alloc(4); b.writeInt32BE(v); return [...b]; };
const i16be = (v) => { const b = Buffer.alloc(2); b.writeInt16BE(v); return [...b]; };
const u16be = (v) => { const b = Buffer.alloc(2); b.writeUInt16BE(v); return [...b]; };
function frame(opcode, cmd, payload, variant) {
  const body = [0xA5, 0x5A, opcode, cmd, ...u16be(payload.length), ...payload];
  const crc = variant.startsWith('modbus') ? crcModbus(body) : crcCms(body);
  const crcBytes = variant.endsWith('be') ? [crc >> 8, crc & 0xFF] : [crc & 0xFF, crc >> 8];
  return [...body, ...crcBytes];
}
const hex = (arr) => arr.map((b) => b.toString(16).padStart(2, '0')).join('');
module.exports = { crcModbus, crcCms, i32be, i16be, u16be, frame, hex };
