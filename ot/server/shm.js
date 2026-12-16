// shm.js - SharedArrayBuffer layout shared between a main thread and its one
// Modbus-server worker. Each word has a SINGLE writer thread and is read/written
// with one Atomics call, so a multi-bit image (e.g. SEN_ENTRY + SEN_TYPE_B)
// never tears across a physics step.
//
// Station SAB (physics main thread <-> :502 server worker):
//   [0] input image  - 15 bits, written by main (sensors + operator), read by worker (FC2)
//   [1] coils         - 7 bits,  written by worker (FC5/15),           read by main (physics)
//   [2] holding/alarm - ALARM_CODE word, written by worker (FC6/16),   read by main
//
// PLC SAB (scan main thread <-> :1502 HMI server worker, read-only on the wire):
//   [0] input image (15)  [1] outputs (7)  [2] STATE  [3] CNT_A  [4] CNT_B
//   [5] ALARM_CODE        [6] scans
//   [7] readFails  [8] staleMs (now)  [9] maxStaleMs  [10] lastLatencyMs
//   -- the PLC's own :502 poll-health, so the view can show link delay (A4).

export const STATION_WORDS = 3;
export const PLC_WORDS = 11;

export function makeSharedInts(n) {
  return new Int32Array(new SharedArrayBuffer(n * 4));
}

function packBits(bits) {
  let w = 0;
  for (let i = 0; i < bits.length; i++) if (bits[i]) w |= 1 << i;
  return w;
}
function unpackBits(w, n) {
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[i] = ((w >> i) & 1) === 1;
  return out;
}

// --- station ---
export function stationWriteInput(view, bits15) {
  Atomics.store(view, 0, packBits(bits15));
}
export function stationReadInput(view) {
  return unpackBits(Atomics.load(view, 0), 15);
}
export function stationWriteCoils(view, bits7) {
  Atomics.store(view, 1, packBits(bits7));
}
export function stationReadCoils(view) {
  return unpackBits(Atomics.load(view, 1), 7);
}
export function stationWriteHolding(view, value) {
  Atomics.store(view, 2, value & 0xffff);
}
export function stationReadHolding(view) {
  return Atomics.load(view, 2) & 0xffff;
}

// --- plc / hmi ---
export function plcWriteTags(view, { inputs15, outputs7, STATE, CNT_A, CNT_B, ALARM_CODE, scans }) {
  Atomics.store(view, 0, packBits(inputs15));
  Atomics.store(view, 1, packBits(outputs7));
  Atomics.store(view, 2, STATE | 0);
  Atomics.store(view, 3, CNT_A & 0xffff);
  Atomics.store(view, 4, CNT_B & 0xffff);
  Atomics.store(view, 5, ALARM_CODE & 0xffff);
  Atomics.store(view, 6, scans | 0);
}
export function plcReadTags(view) {
  return {
    inputs15: unpackBits(Atomics.load(view, 0), 15),
    outputs7: unpackBits(Atomics.load(view, 1), 7),
    STATE: Atomics.load(view, 2),
    CNT_A: Atomics.load(view, 3) & 0xffff,
    CNT_B: Atomics.load(view, 4) & 0xffff,
    ALARM_CODE: Atomics.load(view, 5) & 0xffff,
    scans: Atomics.load(view, 6),
  };
}

// The I/O task is the sole writer of the poll-health words (7..10). Values are
// clamped to 16 bits so they survive the HMI's input-register exposure.
const clamp16 = (n) => Math.max(0, Math.min(0xffff, n | 0));
export function plcWriteLink(view, { readFails, staleMs, maxStaleMs, lastLatencyMs }) {
  Atomics.store(view, 7, clamp16(readFails));
  Atomics.store(view, 8, clamp16(staleMs));
  Atomics.store(view, 9, clamp16(maxStaleMs));
  Atomics.store(view, 10, clamp16(lastLatencyMs));
}
export function plcReadLink(view) {
  return {
    readFails: Atomics.load(view, 7) & 0xffff,
    staleMs: Atomics.load(view, 8) & 0xffff,
    maxStaleMs: Atomics.load(view, 9) & 0xffff,
    lastLatencyMs: Atomics.load(view, 10) & 0xffff,
  };
}
