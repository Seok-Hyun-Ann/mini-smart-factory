// detect/index.js - rule-based detection for the OT network.
//
// Inputs, and ONLY these - never the simulator ground truth (box present /
// colour), which lives solely on the label path:
//   1. capture({srcPort,dstPort,bytes}) - Modbus frames, same signature as the
//      pcap recorder. In TEST mode the detector is the station's recorder, so it
//      sees every request AND response (reads included). In RUN mode the :502
//      worker forwards only WRITE frames here (A4 read floods are isolated),
//      and read-based facts arrive instead via observeTraffic().
//   2. observeTraffic({server,windowMs,bySource}) - a periodic per-source count
//      summary from each server worker (reads/writes/req/distinctReadAddrs/
//      exceptions). Flood-safe (one message per window, whatever the flood rate).
//   3. observeTags({commanded,actual}) - PLC-side tags: what the PLC commands
//      (its published output) vs the field's live coils. Fed only on a fresh
//      poll.
//
// Alerts are throttled per (rule, server) so a sustained attack raises a steady
// trickle, not a storm. Each alert: {rule,attack,technique,severity,kind,name,
// detail,tMs,...evidence}. `name`/`detail` are Korean (the UI shows them).
import { parseAdu } from '../server/modbus.js';

const WRITE_FCS = new Set([5, 6, 15, 16]);
const READ_FCS = new Set([1, 2, 3, 4]);
const CONTROL_COILS = { 0: 'MC_FWD', 1: 'MC_REV', 2: 'SOL_PUSH' };

// Thresholds (documented in the README detection table). The I/O station's
// normal wire load is ~300 req/s total (PLC FC2+FC15+FC6, ~100/s each); A2/A3
// add write bursts, so the flood rule keys on the READ rate (A4 is a read
// flood; A2/A3 do not read) or on a connection count far above the lone PLC.
const TH = Object.freeze({
  scanWindowMs: 2000,
  scanDistinctAddrs: 8, // a source reading this many distinct addresses = a sweep
  scanExceptions: 2, // illegal-address exceptions = probing the point map
  toggleWindowMs: 1000,
  toggleFlips: 10, // coil flips/s from a source = brute-force toggling
  floodReadRate: 400, // read req/s on :502 >> the PLC's ~100/s = A4 flood
  floodConnCount: 5, // connections on :502 >> the lone PLC = A4 flood (fallback)
  floodHoldMs: 4000, // suppress PROC-COIL-MISMATCH this long past a flooded window
  linkStaleMs: 150, // PLC's :502 read stale this long = field frozen by DoS, not injection
  viewStaleMs: 500, // HMI poll unreachable this long = Denial of View (A5)
});

export const RULES = Object.freeze({
  'NET-UNAUTH-WRITE': {
    kind: 'net', attack: 'A2', technique: 'T0855', severity: 'high',
    name: '비인가 쓰기 출발지', desc: 'I/O 국 코일 쓰기가 PLC 아닌 출발지에서 옴',
  },
  'PROC-COIL-MISMATCH': {
    kind: 'proc', attack: 'A2', technique: 'T0855', severity: 'high',
    name: '출력 코일 불일치', desc: 'PLC가 명령한 제어 코일과 I/O 국이 들고 있는 코일이 다름',
  },
  'NET-WRITE-TOGGLE': {
    kind: 'net', attack: 'A3', technique: 'T0806', severity: 'high',
    name: '출력 토글 폭주', desc: '한 출발지가 모터 코일을 빠르게 반복 토글',
  },
  'PROC-FWD-REV': {
    kind: 'proc', attack: 'A3', technique: 'T0806', severity: 'high',
    name: '정·역 동시 출력', desc: 'I/O 국 코일에 MC_FWD와 MC_REV가 동시에 ON',
  },
  'NET-ADDR-SCAN': {
    kind: 'net', attack: 'A1', technique: 'T0846+T0861', severity: 'medium',
    name: '주소 스캔', desc: '한 출발지가 넓은 주소 범위를 읽거나 잘못된 주소로 예외를 유발',
  },
  'NET-FLOOD': {
    kind: 'net', attack: 'A4', technique: 'T0814', severity: 'high',
    name: 'I/O 국 요청 폭주', desc: 'I/O 국(:502)에 정상 폴링을 훨씬 넘는 요청 폭주',
  },
  'NET-FLOOD-HMI': {
    kind: 'net', attack: 'A5', technique: 'T0815', severity: 'high',
    name: 'HMI 요청 폭주', desc: 'HMI 서버(:1502)에 정상 조회를 훨씬 넘는 읽기 폭주',
  },
});

// A sliding-window timestamp counter.
function makeWindow() {
  const ts = [];
  return {
    add(now) { ts.push(now); },
    count(now, win) { while (ts.length && now - ts[0] > win) ts.shift(); return ts.length; },
  };
}

export function createDetector({ onAlert = () => {}, clock = () => Date.now(), cooldownMs = 1000, mismatchCycles = 3 } = {}) {
  let stationPort = null;
  let hmiPort = null;
  let plcSource = null;
  let stationFloodUntil = 0; // while clock() < this, a :502 flood is in effect

  const alerts = [];
  const lastEmit = new Map();
  const counts = new Map();
  const mismatchRun = new Map(); // coil -> consecutive mismatched samples
  const fwdRevRun = { n: 0 };

  // per-source write state (from capture)
  const src = new Map(); // srcPort -> { writes:Window, flips:Window, coil:{} , addrs:Map(addr->ts), exc:Window }
  function S(port) {
    let s = src.get(port);
    if (!s) { s = { writes: makeWindow(), flips: makeWindow(), coil: {}, addrs: new Map(), exc: makeWindow() }; src.set(port, s); }
    return s;
  }

  function emit(rule, extra, key) {
    const now = clock();
    const ek = key ? `${rule}:${key}` : rule;
    const prev = lastEmit.get(ek);
    counts.set(rule, (counts.get(rule) ?? 0) + 1);
    if (prev != null && now - prev < cooldownMs) return null;
    lastEmit.set(ek, now);
    const meta = RULES[rule];
    const { detail, ...evidence } = extra ?? {};
    const alert = {
      rule, attack: meta.attack, technique: meta.technique, severity: meta.severity,
      kind: meta.kind, name: meta.name, detail: detail ?? meta.desc, tMs: now, ...evidence,
    };
    alerts.push(alert);
    onAlert(alert);
    return alert;
  }

  function checkScan(port, s, now) {
    // prune address set
    for (const [a, t] of s.addrs) if (now - t > TH.scanWindowMs) s.addrs.delete(a);
    const distinct = s.addrs.size;
    const exc = s.exc.count(now, TH.scanWindowMs);
    if (distinct >= TH.scanDistinctAddrs || exc >= TH.scanExceptions) {
      emit('NET-ADDR-SCAN', {
        srcPort: port, distinctAddrs: distinct, exceptions: exc,
        detail: `출발포트 ${port}가 ${TH.scanWindowMs} ms 동안 주소 ${distinct}개 읽기 / 예외 ${exc}회`,
      }, String(port));
    }
  }

  return {
    setStationPort(port) { stationPort = port; },
    setHmiPort(port) { hmiPort = port; },
    setPlcSource(port) { plcSource = port; },

    // --- stream 1: frames ---
    capture({ srcPort, dstPort, bytes }) {
      let pdu;
      try { ({ pdu } = parseAdu(bytes)); } catch { return; }
      const fc = pdu[0];
      const now = clock();

      // response frames carry the exception bit (fc & 0x80); in test mode the
      // station forwards responses too, so count a source's exceptions by the
      // ephemeral port the response is addressed to.
      if (fc & 0x80) {
        if (dstPort != null && dstPort !== stationPort) S(dstPort).exc.add(now);
        return;
      }

      const toStation = stationPort == null || dstPort === stationPort;
      if (!toStation) return; // only inspect requests to the I/O station here

      if (WRITE_FCS.has(fc)) {
        if (plcSource != null && srcPort === plcSource) return; // the PLC: allowed
        const s = S(srcPort);
        s.writes.add(now);
        // NET-UNAUTH-WRITE: any write from a non-PLC source
        const addr = pdu.readUInt16BE(1);
        const coil = CONTROL_COILS[addr];
        emit('NET-UNAUTH-WRITE', {
          srcPort, fc, addr, coil,
          detail: `출발포트 ${srcPort}가 PLC(${plcSource})가 아닌데 I/O 국 ${coil ? `코일 ${coil}` : `주소 ${addr}`}에 쓰기(FC${fc})`,
        }, String(srcPort));
        // NET-WRITE-TOGGLE: rapid flips of a control coil (A3, not A2 which holds)
        if (fc === 5) {
          const val = pdu.readUInt16BE(3) === 0xff00;
          if (coil === 'MC_FWD' || coil === 'MC_REV') {
            if (s.coil[addr] !== undefined && s.coil[addr] !== val) s.flips.add(now);
            s.coil[addr] = val;
            if (s.flips.count(now, TH.toggleWindowMs) >= TH.toggleFlips) {
              emit('NET-WRITE-TOGGLE', {
                srcPort, flipsPerSec: s.flips.count(now, TH.toggleWindowMs),
                detail: `출발포트 ${srcPort}가 ${TH.toggleWindowMs} ms에 모터 코일 ${s.flips.count(now, TH.toggleWindowMs)}회 토글`,
              }, String(srcPort));
            }
          }
        }
      } else if (READ_FCS.has(fc)) {
        // test-mode read visibility: track distinct addresses for the scan rule
        if (plcSource != null && srcPort === plcSource) return;
        const s = S(srcPort);
        const addr = pdu.readUInt16BE(1);
        const qty = pdu.length >= 5 ? pdu.readUInt16BE(3) : 1;
        for (let k = 0; k < qty && k < 64; k++) s.addrs.set(`${fc}:${addr + k}`, now);
        checkScan(srcPort, s, now);
      }
    },

    // --- stream 2: periodic server summaries (run mode, flood-safe) ---
    // Two shapes are accepted, both one message per window (whatever the flood
    // rate):
    //   flat  { port, reqRate, connCount, windowMs }        - the :502 io-worker
    //   bySrc { server, windowMs, bySource:{port:{reqs,reads,distinctReadAddrs,
    //           exceptions}} }                              - a per-source summary
    // This heartbeat also drives the A5 staleness check: if the HMI poll
    // (observeTags) has gone silent while summaries still arrive, the view is
    // being denied - a fallback that needs no :1502 feed.
    observeTraffic(summary = {}) {
      const now = clock();

      // per-source shape (e.g. the :1502 HMI worker summary)
      if (summary.bySource) {
        const server = summary.server ?? 'station';
        const win = summary.windowMs || 100;
        for (const [portStr, c] of Object.entries(summary.bySource)) {
          const port = Number(portStr);
          if (server === 'station' && plcSource != null && port === plcSource) continue; // the PLC
          const readRate = ((c.reads ?? c.reqs ?? c.req ?? 0) * 1000) / win;
          if (readRate >= TH.floodReadRate) {
            if (server === 'hmi') {
              emit('NET-FLOOD-HMI', { server, srcPort: port, reqPerSec: Math.round(readRate), detail: `출발포트 ${port}가 HMI 서버(:1502)에 약 ${Math.round(readRate)} req/s 읽기 폭주 (Denial of View)` }, 'hmi');
            } else {
              // Arm the flood gate on the CONDITION, before emit (emit is
              // cooldown-limited): an I/O-station read flood means a coil
              // mismatch now reflects write starvation, not an injected command.
              stationFloodUntil = now + TH.floodHoldMs;
              emit('NET-FLOOD', { server, srcPort: port, reqPerSec: Math.round(readRate), detail: `출발포트 ${port}가 I/O 국(:502)에 약 ${Math.round(readRate)} req/s 폭주` }, 'station');
            }
          }
          if ((c.distinctReadAddrs ?? 0) >= TH.scanDistinctAddrs || (c.exceptions ?? 0) >= TH.scanExceptions) {
            emit('NET-ADDR-SCAN', { server, srcPort: port, distinctAddrs: c.distinctReadAddrs ?? 0, exceptions: c.exceptions ?? 0, detail: `출발포트 ${port}가 ${server}에서 주소 ${c.distinctReadAddrs ?? 0}개 읽기 / 예외 ${c.exceptions ?? 0}회 (스캔)` }, `${server}-scan:${port}`);
          }
        }
        return;
      }

      // flat shape (the :502 io-worker rate)
      const { port, reqRate, reads, connCount, windowMs = 100, distinctReadAddrs, exceptions } = summary;
      if (hmiPort != null && port === hmiPort) {
        const rr = ((reads ?? reqRate ?? 0) * 1000) / windowMs;
        if (rr >= TH.floodReadRate) emit('NET-FLOOD-HMI', { server: 'hmi', reqPerSec: Math.round(rr), detail: `HMI 서버(:1502)에 약 ${Math.round(rr)} req/s 읽기 폭주` }, 'hmi');
        return;
      }
      const isStation = stationPort == null || port === stationPort;
      if (!isStation) return;
      // A4: a read flood on the I/O station. Key on the READ rate (A2/A3 add
      // writes, not reads) or, if reads are not split out, on a connection count
      // far above the lone PLC.
      const readRate = reads != null ? (reads * 1000) / windowMs : null;
      const flooded = readRate != null ? readRate >= TH.floodReadRate : (connCount ?? 0) >= TH.floodConnCount;
      if (flooded) {
        stationFloodUntil = now + TH.floodHoldMs; // arm the PROC gate (see above)
        emit('NET-FLOOD', {
          server: 'station', reqPerSec: Math.round(reqRate ?? 0), readPerSec: readRate != null ? Math.round(readRate) : undefined, connCount,
          detail: `I/O 국(:502)에 비정상 요청 폭주 (읽기 ${readRate != null ? Math.round(readRate) + '/s' : '?'}, 연결 ${connCount ?? '?'})`,
        }, 'station');
      }
      if ((distinctReadAddrs ?? 0) >= TH.scanDistinctAddrs || (exceptions ?? 0) >= TH.scanExceptions) {
        emit('NET-ADDR-SCAN', { server: 'station', distinctAddrs: distinctReadAddrs ?? 0, exceptions: exceptions ?? 0, detail: `I/O 국(:502)에서 주소 ${distinctReadAddrs ?? 0}개 읽기 / 예외 ${exceptions ?? 0}회 (스캔)` }, 'station-scan');
      }
    },

    // --- stream 3: PLC-tag linkage ---
    observeTags({ commanded, actual, link } = {}) {
      if (!commanded || !actual) return;
      // While an I/O-station flood (A4) is in effect, the PLC's writes to :502
      // are starved, so the field coils lag the PLC's commands. That divergence
      // is a denial-of-service artifact, not an injected command, so suppress
      // PROC-COIL-MISMATCH and reset its run counters. NET-UNAUTH-WRITE is NOT
      // gated, so a real A2 that writes during a flood is still caught on the
      // network side.
      //
      // Two independent signals arm the suppression:
      //  - stationFloodUntil: set from the :502 traffic summary (NET-FLOOD). That
      //    summary comes from the flooded worker, so under a heavy flood it can
      //    lapse for seconds.
      //  - link.staleMs: the PLC's own "time since last good :502 read", which it
      //    publishes to :1502 and the station reads on the SAME poll as these
      //    tags - an unflooded, in-lockstep signal that stays valid when the
      //    summary lapses. A stale link means the PLC cannot reach the field,
      //    so a coil divergence is loss-of-comms, not injection.
      const linkStale = link && Number(link.staleMs) >= TH.linkStaleMs;
      const floodActive = clock() < stationFloodUntil || linkStale;
      for (const name of Object.values(CONTROL_COILS)) {
        if (floodActive) { mismatchRun.set(name, 0); continue; }
        const mismatch = !!commanded[name] !== !!actual[name];
        const run = mismatch ? (mismatchRun.get(name) ?? 0) + 1 : 0;
        mismatchRun.set(name, run);
        if (run >= mismatchCycles) {
          emit('PROC-COIL-MISMATCH', {
            coil: name, commanded: !!commanded[name], actual: !!actual[name],
            detail: `PLC가 명령한 ${name}=${!!commanded[name]}인데 I/O 국은 ${!!actual[name]} (${run}샘플 연속)`,
          }, name);
        }
      }
      // PROC-FWD-REV: the field holds both motor directions on at once
      if (actual.MC_FWD && actual.MC_REV) {
        fwdRevRun.n++;
        emit('PROC-FWD-REV', {
          detail: 'I/O 국 코일에 MC_FWD와 MC_REV가 동시에 ON (정·역 동시, 위험)',
        });
      } else {
        fwdRevRun.n = 0;
      }
    },

    // --- stream 4: the station's own view (HMI poll) health ---
    // The station polls the PLC's :1502 for the panel. Called every poll with
    // reachable + how long the poll has been stale. A read flood on :1502 (A5)
    // starves this poll, so a sustained unreachable span IS the Denial of View -
    // detected from the station's own vantage, independent of the :1502 traffic
    // relay. The plant keeps running regardless, which is the T0815 signature.
    observeView({ reachable, staleMs = 0 } = {}) {
      if (!reachable && staleMs >= TH.viewStaleMs) {
        emit('NET-FLOOD-HMI', {
          server: 'hmi', staleMs: Math.round(staleMs),
          detail: `HMI 조회가 ${Math.round(staleMs)} ms 동안 응답 없음 (화면 갱신 멈춤, Denial of View)`,
        }, 'hmi');
      }
    },

    get alerts() { return alerts; },
    get counts() { return Object.fromEntries(counts); },
  };
}
