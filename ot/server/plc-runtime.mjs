// plc-runtime.mjs - the PLC runtime process (Level 1). Scan and Modbus I/O are
// separate tasks (see map §5/§7): the scan runs on a 10 ms wall clock on the
// held input image and never waits on the network, so T_JAM / T_PUSH advance at
// wall rate; the I/O task reads the image (FC2) and writes outputs (FC15/FC6)
// paced to one round-trip per tick. The read-only HMI server (:1502) runs in
// its own worker thread so an A5 flood cannot stall the scan.
//
// args: --station <502> --hmi <1502> [--timeout <ms>] [--log <csvPath>]
import { performance } from 'node:perf_hooks';
import { Worker } from 'node:worker_threads';
import { createPlc, INPUTS, OUTPUTS } from '../../plc/plc-bridge.js';
import { createMaster } from './modbus-client.js';
import { makeSharedInts, PLC_WORDS, plcWriteTags, plcWriteLink } from './shm.js';
import { createProcessLog } from './process-log.js';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1]]] : a), []),
);
const STATION_PORT = Number(args.station ?? 502);
const HMI_PORT = Number(args.hmi ?? 1502);
const POLL_TIMEOUT = Number(args.timeout ?? 50);
// Below the Windows dynamic port range (49152+) so it never clashes with an
// ephemeral client port. This fixed source port is the PLC's wire identity.
const PLC_SRC_PORT = Number(args['src-port'] ?? 40502);
const LOG = args.log || null;
const STATS = args.stats || null;
const HMI_PCAP = args['hmi-pcap'] || null; // A5 pcap: capture of the :1502 flood

const plc = await createPlc();
const TICK = plc.tickMs;

// --- HMI server (:1502) in its own worker ---
const hmiView = makeSharedInts(PLC_WORDS);
const hmiWorker = new Worker(new URL('./hmi-server-worker.mjs', import.meta.url), {
  workerData: { sab: hmiView.buffer, port: HMI_PORT, pcapPath: HMI_PCAP },
});
await new Promise((res) => hmiWorker.once('message', (m) => m.type === 'ready' && res()));

// Relay the HMI (:1502) worker's per-source traffic summary to the launcher,
// which forwards it to the station's detector. This path is Node IPC, not the
// flooded Modbus channel, so A5 traffic still reaches the detector during the
// flood. No launcher / channel closed -> skipped.
hmiWorker.on('message', (m) => {
  if (m?.type === 'traffic' && process.connected) { try { process.send(m); } catch { /* launcher gone */ } }
});

// --- master to the I/O station (:502), fixed source port = wire identity ---
const master = createMaster({ pollTimeoutMs: POLL_TIMEOUT, localPort: PLC_SRC_PORT });
async function connectMaster() {
  for (;;) {
    try {
      await master.connect(STATION_PORT);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 300)); // station may not be up yet
    }
  }
}
await connectMaster();

let heldImage = null;
let firstRead = false;
let latestCoils = OUTPUTS.map(() => false);
let latestAlarm = 0;
let running = true;
let lastGoodMs = performance.now();

// Poll-health counters (honest A4 measurement: does the poll actually fail?).
const m = { reads: 0, readFails: 0, writes: 0, writeFails: 0, maxStaleMs: 0, lastLatencyMs: 0 };

async function ioLoop() {
  while (running) {
    const t0 = performance.now();
    try {
      heldImage = await master.readDiscreteInputs(0, INPUTS.length, POLL_TIMEOUT);
      firstRead = true;
      lastGoodMs = performance.now();
      m.lastLatencyMs = lastGoodMs - t0;
      m.reads++;
    } catch {
      m.readFails++; // freeze-last: keep heldImage
      m.lastLatencyMs = performance.now() - t0; // a timed-out poll shows as high latency
    }
    const stale = performance.now() - lastGoodMs;
    if (stale > m.maxStaleMs) m.maxStaleMs = stale;
    // publish the :502 link health so the view can show poll delay / loss (A4)
    plcWriteLink(hmiView, { readFails: m.readFails, staleMs: stale, maxStaleMs: m.maxStaleMs, lastLatencyMs: m.lastLatencyMs });
    try {
      await master.writeMultipleCoils(0, latestCoils, POLL_TIMEOUT);
      await master.writeSingleRegister(0, latestAlarm & 0xffff, POLL_TIMEOUT);
      m.writes++;
    } catch {
      m.writeFails++;
    }
    await new Promise((r) => setTimeout(r, TICK)); // paced to ~one round-trip per tick
  }
}

let statsTimer = null;
if (STATS) {
  const fs = await import('node:fs');
  statsTimer = setInterval(() => {
    const s = plc.getState();
    const o = plc.getOutputs();
    const stats = { ...m, maxStaleMs: Math.round(m.maxStaleMs), scans: s.scans, CNT_A: s.CNT_A, CNT_B: s.CNT_B, STATE: s.STATE, ALARM_CODE: o.ALARM_CODE };
    try { fs.writeFileSync(STATS, JSON.stringify(stats)); } catch { /* ignore */ }
  }, 300);
}

const log = LOG ? createProcessLog(LOG) : null;
let lastLogMs = 0;

function publishTags() {
  const s = plc.getState();
  const o = plc.getOutputs();
  const inputs = {};
  INPUTS.forEach((n, i) => (inputs[n] = !!(heldImage && heldImage[i])));
  plcWriteTags(hmiView, {
    inputs15: INPUTS.map((n) => inputs[n]),
    outputs7: OUTPUTS.map((n) => !!o[n]),
    STATE: s.STATE,
    CNT_A: s.CNT_A,
    CNT_B: s.CNT_B,
    ALARM_CODE: o.ALARM_CODE,
    scans: s.scans,
  });
  if (log && s.timeMs - lastLogMs >= 100) {
    lastLogMs = s.timeMs;
    const outputs = {};
    OUTPUTS.forEach((n) => (outputs[n] = !!o[n]));
    log.row({ tMs: s.timeMs, STATE: s.STATE, CNT_A: s.CNT_A, CNT_B: s.CNT_B, ALARM_CODE: o.ALARM_CODE, outputs, inputs });
  }
}

async function scanLoop() {
  const start = performance.now();
  let last = start;
  while (running) {
    const now = performance.now();
    if (!firstRead) {
      last = now;
    } else {
      const due = Math.floor((now - last) / TICK);
      if (due > 0) {
        last += due * TICK;
        const n = Math.min(due, 50);
        for (let k = 0; k < n; k++) {
          const values = {};
          INPUTS.forEach((name, i) => (values[name] = !!heldImage[i]));
          plc.setInputs(values);
          plc.scan(1);
          const o = plc.getOutputs();
          latestCoils = OUTPUTS.map((name) => !!o[name]);
          latestAlarm = o.ALARM_CODE;
        }
        publishTags();
      }
    }
    await new Promise((r) => setImmediate(r));
  }
}

process.stdout.write(`PLC ready: station=${STATION_PORT} hmi=${HMI_PORT} srcPort=${PLC_SRC_PORT}\n`);
ioLoop();
scanLoop();

async function shutdown() {
  running = false;
  if (statsTimer) clearInterval(statsTimer);
  await new Promise((r) => setTimeout(r, 30));
  try {
    await master.close();
  } catch {
    /* ignore */
  }
  // close the HMI worker and capture its A5 pcap stats; write a sidecar so the
  // dataset meta.json can record the capped (truncated) flag
  const closed = await new Promise((res) => {
    // wait for 'closed' specifically (the worker also sends 'traffic' messages)
    const onMsg = (msg) => { if (msg?.type === 'closed') { clearTimeout(to); hmiWorker.off('message', onMsg); res(msg.pcap); } };
    const to = setTimeout(() => { hmiWorker.off('message', onMsg); res(null); }, 4000); // a flooded worker may still be draining
    hmiWorker.on('message', onMsg);
    hmiWorker.postMessage({ type: 'close' });
  });
  if (HMI_PCAP && closed) {
    const fs = await import('node:fs');
    try { fs.writeFileSync(HMI_PCAP + '.meta.json', JSON.stringify(closed)); } catch { /* ignore */ }
  }
  if (log) log.close();
  process.stdout.write(`PLC poll health: reads=${m.reads} readFails=${m.readFails} writeFails=${m.writeFails} maxStaleMs=${Math.round(m.maxStaleMs)}\n`);
  await new Promise((r) => setTimeout(r, 50));
  await hmiWorker.terminate();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('message', (msg) => msg === 'shutdown' && shutdown());
process.on('disconnect', shutdown); // launcher died -> do not orphan
