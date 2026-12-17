// features-v2.js - window features for prompt v2. Extends features.js with:
//   - per-source "authorized" flag (the PLC master source port is known asset
//     configuration, the same fact the rule detector is given)
//   - field coils reconstructed from the writes seen on the wire: replay every
//     FC5/FC15 write to the I/O station in time order (last write wins) and
//     measure, per control coil, how long the reconstructed field value differs
//     from the PLC's own most recent command. This is a reconstruction from
//     requests, not a read-back of the station.
//   - process consistency counters from PLC tags: commanded pusher output vs
//     the pusher limit switches the PLC read.
// Inputs are still only station.pcap and process.csv.
import path from 'node:path';
import { parseAdu } from '../server/modbus.js';
import { readPcapAdus, readProcessCsv, tagSummary } from './features.js';

export const PLC_SOURCE_PORT = 40502;
const STATION_PORT = 502;
const CONTROL_COILS = ['MC_FWD', 'MC_REV', 'SOL_PUSH']; // coil addresses 0..2

function decodeCoilWrite(pdu) {
  const fc = pdu[0];
  const addr = pdu.readUInt16BE(1);
  if (fc === 5) return [[addr, pdu.readUInt16BE(3) === 0xff00 ? 1 : 0]];
  if (fc === 15) {
    const q = pdu.readUInt16BE(3);
    const out = [];
    for (let i = 0; i < q; i++) out.push([addr + i, (pdu[6 + (i >> 3)] >> (i & 7)) & 1]);
    return out;
  }
  return [];
}

/** Request list to the station, parsed, in time order. */
function requests(adus) {
  const out = [];
  for (const a of adus) {
    if (a.dstPort !== STATION_PORT) continue;
    let pdu;
    try { ({ pdu } = parseAdu(a.adu)); } catch { continue; }
    out.push({ tMs: a.tMs, src: a.srcPort, pdu });
  }
  return out;
}

/** Per-source summary with authorized flag, for [t0, t1). */
export function trafficSummaryV2(reqs, t0, t1) {
  const bySource = {};
  for (const r of reqs) {
    if (r.tMs < t0 || r.tMs >= t1) continue;
    const s = (bySource[r.src] ??= { authorizedMaster: r.src === PLC_SOURCE_PORT, requests: 0, functionCodes: {}, writes: {} });
    const fc = r.pdu[0];
    s.requests++;
    s.functionCodes[fc] = (s.functionCodes[fc] ?? 0) + 1;
    if (fc === 5) { const k = `FC5 coil ${r.pdu.readUInt16BE(1)} <- ${r.pdu.readUInt16BE(3) === 0xff00 ? 'ON' : 'OFF'}`; s.writes[k] = (s.writes[k] ?? 0) + 1; }
    else if (fc === 6) { const k = `FC6 hreg ${r.pdu.readUInt16BE(1)} <- ${r.pdu.readUInt16BE(3)}`; s.writes[k] = (s.writes[k] ?? 0) + 1; }
    else if (fc === 15) { const k = `FC15 coils ${r.pdu.readUInt16BE(1)}..${r.pdu.readUInt16BE(1) + r.pdu.readUInt16BE(3) - 1} <- ${decodeCoilWrite(r.pdu).map((x) => x[1]).join('')}`; s.writes[k] = (s.writes[k] ?? 0) + 1; }
  }
  return { server: `io-station:${STATION_PORT}`, sources: Object.keys(bySource).length, bySource };
}

/**
 * Reconstructed field coils vs the PLC's latest command, over [t0, t1).
 * For each control coil: ms during which the reconstructed value differed from
 * the PLC command, and how many writes by non-PLC sources changed the value.
 * Writes before t0 are replayed too, so the state at t0 is known.
 */
export function fieldCoilReconstruction(reqs, t0, t1) {
  const field = {}, cmd = {};
  const diffMs = Object.fromEntries(CONTROL_COILS.map((n) => [n, 0]));
  const foreignChanges = Object.fromEntries(CONTROL_COILS.map((n) => [n, 0]));
  let tPrev = t0;
  const accrue = (until) => {
    const dt = Math.max(0, Math.min(until, t1) - Math.max(tPrev, t0));
    if (dt > 0) CONTROL_COILS.forEach((n, a) => { if (field[a] !== undefined && cmd[a] !== undefined && field[a] !== cmd[a]) diffMs[n] += dt; });
    tPrev = Math.max(tPrev, until);
  };
  for (const r of reqs) {
    if (r.tMs >= t1) break;
    const w = decodeCoilWrite(r.pdu);
    if (!w.length) continue;
    accrue(r.tMs);
    for (const [addr, v] of w) {
      if (r.src === PLC_SOURCE_PORT) cmd[addr] = v;
      else if (r.tMs >= t0 && addr < CONTROL_COILS.length && field[addr] !== v) foreignChanges[CONTROL_COILS[addr]]++;
      field[addr] = v;
    }
  }
  accrue(t1);
  return {
    method: 'replay of FC5/FC15 write requests seen on the wire (last write wins); not a read-back',
    msFieldDiffersFromPlcCommand: diffMs,
    valueChangesByNonPlcWrites: foreignChanges,
  };
}

/** Counters of PLC-commanded pusher output vs the pusher limit switches, over [t0, t1). */
export function consistency(rows, t0, t1) {
  const w = rows.filter((r) => r.wallMs >= t0 && r.wallMs < t1);
  return {
    samples: w.length,
    pusherExtendedWhileNotCommanded: w.filter((r) => !r.SOL_PUSH && r.LS_PUSH_EXT).length, // SOL_PUSH=0, LS_PUSH_EXT=1
    pusherNotExtendedWhileCommanded: w.filter((r) => r.SOL_PUSH && !r.LS_PUSH_EXT).length, // SOL_PUSH=1, LS_PUSH_EXT=0
    pusherBothLimitSwitchesOff: w.filter((r) => !r.LS_PUSH_EXT && !r.LS_PUSH_RET).length, // in travel (or stuck)
  };
}

/** Loaded capture (parse once, cut many windows). */
export function loadCapture(dir) {
  return { reqs: requests(readPcapAdus(path.join(dir, 'station.pcap'))), rows: readProcessCsv(path.join(dir, 'process.csv')) };
}

export function buildWindowV2(cap, t0, windowMs = 2000) {
  const t1 = t0 + windowMs;
  return {
    windowMs,
    traffic: trafficSummaryV2(cap.reqs, t0, t1),
    fieldCoils: fieldCoilReconstruction(cap.reqs, t0, t1),
    processConsistency: consistency(cap.rows, t0, t1),
    plcTags: tagSummary(cap.rows, t0, t1),
  };
}
