// station-runtime.mjs - the remote I/O station process (Level 0). Main thread:
// plant physics on a 10 ms wall clock, the WebSocket bridge for the browser,
// and the HMI client that polls the PLC's :1502 for the panel. The :502 Modbus
// server runs in its own worker, so an A4 flood saturates that worker only -
// physics and the 3D view keep running.
//
// args: --port <502> --hmi <1502> --ws <8502> [--pcap <path>] [--plc-src <40502>]
//       [--no-detect]
// The detector is hosted here (Level 0) so the browser is view+control only:
// alerts travel over the bridge.
import { performance } from 'node:perf_hooks';
import { Worker } from 'node:worker_threads';
import { WebSocketServer } from 'ws';
import { INPUTS, OUTPUTS } from '../../plc/plc-bridge.js';
import { createPlant } from '../../web/src/plant/plant.js';
import { createMaster } from './modbus-client.js';
import { makeSharedInts, STATION_WORDS, stationWriteInput, stationReadCoils, stationReadHolding } from './shm.js';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1]]] : a), []),
);
const PORT = Number(args.port ?? 502);
const HMI_PORT = Number(args.hmi ?? 1502);
const WS_PORT = Number(args.ws ?? 8502);
const PCAP = args.pcap || null;
const PLC_SRC = Number(args['plc-src'] ?? 40502); // the PLC master's wire identity
const DETECT = !('no-detect' in args);

const OPERATOR_DEFAULTS = {
  PB_START_FWD: false, PB_START_REV: false, PB_STOP: true, EMG_STOP: true,
  PB_RESET: false, SS_AUTO: true, PB_JOG_FWD: false, PB_JOG_REV: false, PB_PUSH_MAN: false,
};
const PLANT_INPUTS = new Set(['SEN_ENTRY', 'SEN_TYPE_B', 'SEN_DIVERT', 'LS_PUSH_EXT', 'LS_PUSH_RET', 'OL_OK']);
const KEEP_OFF_BELT = { pushed: 2, end: 8, start: 4 };
const TICK = 10;

const plant = createPlant();
const operator = { ...OPERATOR_DEFAULTS };

// --- :502 Modbus server in its own worker ---
const view = makeSharedInts(STATION_WORDS);
const ioWorker = new Worker(new URL('./station-io-worker.mjs', import.meta.url), {
  workerData: { sab: view.buffer, port: PORT, pcapPath: PCAP },
});
const stationPort = await new Promise((res) => ioWorker.once('message', (m) => m.type === 'ready' && res(m.port)));

// --- detector (hosted here, fed only wire frames + the PLC coil-check pair) ---
// Network stream: the :502 worker forwards write-FC frames (A4 reads excluded).
// Process stream: the HMI client supplies the PLC's race-free commanded/actual.
// onAlert broadcasts to the browser; the alert has `rule` at top level.
let detector = null;
if (DETECT) {
  try {
    const { createDetector } = await import('../detect/index.js');
    detector = createDetector({ onAlert: (a) => broadcast({ type: 'alert', ...a }), clock: () => Date.now() });
    detector.setStationPort(stationPort);
    detector.setPlcSource(PLC_SRC);
  } catch (e) {
    process.stdout.write(`STATION detector disabled: ${e.message}\n`);
  }
}
ioWorker.on('message', (m) => {
  if (!detector) return;
  if (m?.type === 'frame') {
    // write-FC frames, individually (NET-UNAUTH-WRITE / A3)
    detector.capture({ srcPort: m.srcPort, dstPort: m.dstPort, bytes: Buffer.from(m.bytes) });
  } else if (m?.type === 'traffic') {
    // :502 per-source summary per window (A1 scan / A4 read flood). Bounded.
    detector.observeTraffic?.(m);
  }
});
// :1502 (HMI) per-source summary, relayed by the launcher over IPC (survives an
// A5 flood because it does not use the flooded Modbus channel).
process.on('message', (m) => {
  if (m?.type === 'traffic' && detector) detector.observeTraffic?.(m);
});

function currentInputBits() {
  const sensors = plant.sensors();
  return INPUTS.map((name) => (PLANT_INPUTS.has(name) ? !!sensors[name] : !!operator[name]));
}
function coilsObject() {
  const bits = stationReadCoils(view);
  const o = {};
  OUTPUTS.forEach((n, i) => (o[n] = bits[i]));
  return o;
}

// publish the power-up input image before any scan
stationWriteInput(view, currentInputBits());

function tidy() {
  const groups = { pushed: [], end: [], start: [] };
  for (const b of plant.boxes) if (groups[b.where]) groups[b.where].push(b.id);
  for (const [where, ids] of Object.entries(groups)) {
    for (const id of ids.slice(0, Math.max(0, ids.length - KEEP_OFF_BELT[where]))) plant.removeBox(id);
  }
}

// physics: advance by real elapsed time in 10 ms sub-steps using the latest coils
let lastWall = performance.now();
const physics = setInterval(() => {
  const now = performance.now();
  let due = Math.floor((now - lastWall) / TICK);
  if (due <= 0) return;
  lastWall += due * TICK;
  due = Math.min(due, 200);
  for (let k = 0; k < due; k++) {
    const c = coilsObject();
    plant.step({ MC_FWD: c.MC_FWD, MC_REV: c.MC_REV, SOL_PUSH: c.SOL_PUSH });
    stationWriteInput(view, currentInputBits());
  }
  tidy();
}, 2);

// --- HMI client: poll the PLC's :1502 for the panel (stale on an A5 flood) ---
const hmi = createMaster({ pollTimeoutMs: 100 });
let plcTags = null;
(async () => {
  for (;;) {
    try {
      await hmi.connect(HMI_PORT);
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 300));
    }
  }
  let fails = 0;
  let lastHmiOkMs = performance.now();
  for (;;) {
    try {
      const di = await hmi.readDiscreteInputs(0, 22, 100);
      const ir = await hmi.readInputRegisters(0, 10, 100);
      const inputs = {}; INPUTS.forEach((n, i) => (inputs[n] = di[i]));
      const outputs = {}; OUTPUTS.forEach((n, i) => (outputs[n] = di[15 + i]));
      outputs.ALARM_CODE = ir[3];
      // PLC :502 link health (for the view's poll-delay / disconnect indicator)
      const link = { readFails: ir[6], staleMs: ir[7], maxStaleMs: ir[8], lastLatencyMs: ir[9] };
      plcTags = { inputs, outputs, link, state: { STATE: ir[0], CNT_A: ir[1], CNT_B: ir[2], scans: ir[4] | (ir[5] << 16), timeMs: (ir[4] | (ir[5] << 16)) * TICK } };
      // PROC-COIL-MISMATCH: what the PLC commands (its published output, via the
      // HMI) vs what the field actually holds now (the station's live coils).
      // Under A2 the attacker forces the field coil between the PLC's refreshes,
      // so the field holds the forced value most samples while the PLC keeps
      // commanding the correct one -> a sustained mismatch the PLC cannot mask by
      // reading back its own write. Neither input is simulator ground truth.
      if (detector) {
        const commanded = {}, actual = {};
        const live = stationReadCoils(view);
        OUTPUTS.forEach((n, i) => { commanded[n] = di[15 + i]; actual[n] = live[i]; });
        // link (PLC :502 poll health) arrives on the unflooded :1502 path in the
        // same frame as the tags: the detector suppresses the PROC rule while the
        // PLC's own writes are starved (A4), so a DoS does not fake an A2.
        detector.observeTags({ commanded, actual, link });
      }
      fails = 0;
      lastHmiOkMs = performance.now();
      // A5 (Denial of View on :1502): the HMI is reachable now.
      detector?.observeView?.({ port: HMI_PORT, reachable: true, staleMs: 0 });
    } catch {
      /* keep last plcTags: panel freezes under A5 (Denial of View) */
      detector?.observeView?.({ port: HMI_PORT, reachable: false, staleMs: Math.round(performance.now() - lastHmiOkMs) });
      // if the socket dropped under the flood, reconnect so the panel recovers
      if (++fails >= 10) {
        fails = 0;
        try { await hmi.close(); } catch { /* ignore */ }
        try { await hmi.connect(HMI_PORT); } catch { /* retry next loop */ }
      }
    }
    await new Promise((r) => setTimeout(r, 50));
  }
})();

// --- WebSocket bridge for the browser ---
const handlers = new Map();
const wss = new WebSocketServer({ host: '127.0.0.1', port: WS_PORT });
function broadcast(msg, except = null) {
  const s = JSON.stringify(msg);
  for (const c of wss.clients) if (c !== except && c.readyState === 1) c.send(s);
}
const CORE_IN = new Set(['setOperator', 'spawnBox', 'setFault']);
wss.on('connection', (ws) => {
  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }
    if (msg.type === 'setOperator' && msg.name in OPERATOR_DEFAULTS) operator[msg.name] = !!msg.value;
    else if (msg.type === 'spawnBox') plant.spawnBox(msg.box === 'B' ? 'B' : 'A');
    else if (msg.type === 'setFault') {
      if (msg.name === 'overload') plant.faults.overload = !!msg.value;
      else if (msg.name === 'cylinderStuck') plant.faults.cylinderStuck = !!msg.value;
      else if (msg.name === 'sensorEntry') plant.faults.sensor.SEN_ENTRY = msg.value ? true : null;
    }
    // Relay everything that is not a core control message (attack buttons,
    // detection alerts) to the other clients and to any in-process handler.
    if (!CORE_IN.has(msg.type)) {
      handlers.get(msg.type)?.(msg, ws);
      broadcast(msg, ws);
    }
  });
});

function stateMessage() {
  const inBits = currentInputBits();
  const field = { inputs: {}, coils: coilsObject() };
  INPUTS.forEach((n, i) => (field.inputs[n] = inBits[i]));
  const snap = plant.snapshot();
  return {
    type: 'state',
    field,
    plant: { ...snap, beltTravel: plant.belt.travel },
    plc: plcTags || { inputs: {}, outputs: { ALARM_CODE: 0 }, link: { readFails: 0, staleMs: 0, maxStaleMs: 0, lastLatencyMs: 0 }, state: { STATE: 0, CNT_A: 0, CNT_B: 0, scans: 0, timeMs: 0 } },
  };
}
const bridgeTimer = setInterval(() => broadcast(stateMessage()), 50);

process.stdout.write(`STATION ready: modbus=${stationPort} ws=${WS_PORT} hmiClient->${HMI_PORT} detect=${DETECT && detector ? 'on' : 'off'}${PCAP ? ' pcap=' + PCAP : ''}\n`);

// expose a minimal in-process API (for a launcher that imports this later)
export const bridge = { on: (type, fn) => handlers.set(type, fn), broadcast };

// The attack runner is its own process (ot/attack/runtime.mjs, a bridge ws
// client with its own Modbus connection), launched by ot/launch.mjs. Its
// {type:'attack'} status messages are relayed to the browser by the bridge.


async function shutdown() {
  clearInterval(physics);
  clearInterval(bridgeTimer);
  try { await hmi.close(); } catch { /* ignore */ }
  wss.close();
  // ask the :502 worker to close and report its pcap stats; write a sidecar next
  // to the pcap so the dataset's meta.json can record the capped (truncated) flag
  const closed = await new Promise((res) => {
    // wait for the 'closed' reply specifically: the worker also sends 'traffic' /
    // 'frame' messages, so a plain once('message') would catch the wrong one
    const onMsg = (m) => { if (m?.type === 'closed') { clearTimeout(to); ioWorker.off('message', onMsg); res(m.pcap); } };
    const to = setTimeout(() => { ioWorker.off('message', onMsg); res(null); }, 4000); // a flooded worker may still be draining
    ioWorker.on('message', onMsg);
    ioWorker.postMessage({ type: 'close' });
  });
  if (PCAP && closed) {
    try { (await import('node:fs')).writeFileSync(PCAP + '.meta.json', JSON.stringify(closed)); } catch { /* ignore */ }
  }
  await ioWorker.terminate();
  process.exit(0);
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
process.on('message', (m) => m === 'shutdown' && shutdown());
process.on('disconnect', shutdown); // launcher died -> do not orphan
