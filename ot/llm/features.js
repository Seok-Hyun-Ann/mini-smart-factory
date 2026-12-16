// features.js - builds the feature summary for ONE time window of a capture
// folder, from the same kinds of input the rule detector is allowed to see:
//   - station.pcap : Modbus requests/responses at the I/O station (:502),
//                    summarised per source port (counts, function codes,
//                    write targets/values, exception responses)
//   - process.csv  : PLC-side tags (PLC outputs + the inputs the PLC read)
// labels.csv and meta.json are never read here: labels are for scoring only and
// meta.json carries the rule detector's alerts.
import fs from 'node:fs';
import path from 'node:path';
import { parseAdu } from '../server/modbus.js';

const STATION_PORT = 502;

/** Parse a pcap written by ot/server/pcap.js into [{tMs, srcPort, dstPort, adu}]. */
export function readPcapAdus(file) {
  const buf = fs.readFileSync(file);
  if (buf.length < 24 || buf.readUInt32LE(0) !== 0xa1b2c3d4) throw new Error(`not a pcap: ${file}`);
  const out = [];
  let off = 24;
  while (off + 16 <= buf.length) {
    const tMs = buf.readUInt32LE(off) * 1000 + Math.floor(buf.readUInt32LE(off + 4) / 1000);
    const len = buf.readUInt32LE(off + 8);
    const frame = buf.subarray(off + 16, off + 16 + len);
    off += 16 + len;
    if (frame.length < 54 || frame.readUInt16BE(12) !== 0x0800) continue;
    const ihl = (frame[14] & 0x0f) * 4;
    const tcp = 14 + ihl;
    const thl = (frame[tcp + 12] >> 4) * 4;
    const payload = frame.subarray(tcp + thl);
    if (payload.length === 0) continue; // handshake / bare ACK
    out.push({ tMs, srcPort: frame.readUInt16BE(tcp), dstPort: frame.readUInt16BE(tcp + 2), adu: payload });
  }
  return out;
}

/** Parse process.csv into rows of numbers keyed by column. */
export function readProcessCsv(file) {
  const [head, ...lines] = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
  const cols = head.split(',');
  return lines.map((l) => {
    const v = l.split(',').map(Number);
    return Object.fromEntries(cols.map((c, i) => [c, v[i]]));
  });
}

function bits(pdu, qty) {
  let s = '';
  for (let i = 0; i < qty; i++) s += (pdu[6 + (i >> 3)] >> (i & 7)) & 1;
  return s;
}

// Describe one write request as a short, stable key.
function writeKey(pdu) {
  const fc = pdu[0];
  const addr = pdu.readUInt16BE(1);
  if (fc === 5) return `FC5 coil ${addr} <- ${pdu.readUInt16BE(3) === 0xff00 ? 'ON' : 'OFF'}`;
  if (fc === 6) return `FC6 hreg ${addr} <- ${pdu.readUInt16BE(3)}`;
  if (fc === 15) { const q = pdu.readUInt16BE(3); return `FC15 coils ${addr}..${addr + q - 1} <- ${bits(pdu, q)}`; }
  if (fc === 16) return `FC16 hregs ${addr}..${addr + pdu.readUInt16BE(3) - 1}`;
  return `FC${fc}`;
}

/** Per-source traffic summary of requests to the I/O station in [t0, t1). */
export function trafficSummary(adus, t0, t1) {
  const bySource = {};
  const src = (p) => (bySource[p] ??= { requests: 0, functionCodes: {}, writes: {}, exceptionResponses: 0 });
  for (const a of adus) {
    if (a.tMs < t0 || a.tMs >= t1) continue;
    let pdu;
    try { ({ pdu } = parseAdu(a.adu)); } catch { continue; }
    if (a.dstPort === STATION_PORT) {
      const s = src(a.srcPort);
      s.requests++;
      s.functionCodes[pdu[0]] = (s.functionCodes[pdu[0]] ?? 0) + 1;
      if ([5, 6, 15, 16].includes(pdu[0])) { const k = writeKey(pdu); s.writes[k] = (s.writes[k] ?? 0) + 1; }
    } else if (a.srcPort === STATION_PORT && pdu[0] & 0x80) {
      src(a.dstPort).exceptionResponses++;
    }
  }
  return { server: `io-station:${STATION_PORT}`, sources: Object.keys(bySource).length, bySource };
}

/** PLC tag summary over [t0, t1): per boolean tag "onSamples/total", numeric first->last. */
export function tagSummary(rows, t0, t1) {
  const w = rows.filter((r) => r.wallMs >= t0 && r.wallMs < t1);
  if (w.length === 0) return { samples: 0 };
  const first = w[0], last = w[w.length - 1];
  const numeric = ['STATE', 'CNT_A', 'CNT_B', 'ALARM_CODE'];
  const out = { samples: w.length, sampleIntervalMs: 100 };
  for (const k of numeric) out[k] = { first: first[k], last: last[k], distinct: [...new Set(w.map((r) => r[k]))] };
  const boolCols = Object.keys(first).filter((k) => k !== 'wallMs' && k !== 'tMs' && !numeric.includes(k));
  out.booleanOnSamples = Object.fromEntries(boolCols.map((k) => [k, `${w.filter((r) => r[k]).length}/${w.length}`]));
  return out;
}

/** Feature object for the window [t0, t0+windowMs) of a capture folder. */
export function buildWindow(dir, t0, windowMs = 2000) {
  const t1 = t0 + windowMs;
  const adus = readPcapAdus(path.join(dir, 'station.pcap'));
  const rows = readProcessCsv(path.join(dir, 'process.csv'));
  return {
    windowMs,
    traffic: trafficSummary(adus, t0, t1),
    plcTags: tagSummary(rows, t0, t1),
  };
}
