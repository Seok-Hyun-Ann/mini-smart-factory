// variant-capture.mjs - capture folders for stage-2 generalization tests, built
// only from the stage-1 server runtimes (imported/forked, never modified):
//   - a "busy normal" run: the line runs and boxes flow continuously so the
//     pusher keeps cycling (a hard negative for the detector), no attacker.
//   - A2-family write-attack variants driven by a bounded, loopback-only client
//     of our own (its own source port, so the detector sees a non-PLC source):
//       mc-rev  : force MC_REV on / MC_FWD off, sustained       -> T0855
//       slow    : force SOL_PUSH on at ~4 Hz, sparse/intermittent -> T0855
//       toggle  : flip MC_FWD on/off as fast as possible         -> T0806
//
//   node ot/llm/variant-capture.mjs --variant busy-normal --out dataset/...
//   node ot/llm/variant-capture.mjs --variant mc-rev|slow|toggle --out dataset/...
//
// Writes the same files as ot/capture.mjs (station.pcap via station-runtime,
// process.csv via plc-runtime, labels.csv we write ourselves, meta.json), on the
// Date.now() epoch axis, so ot/llm/features-v2.js reads them unchanged.
import { spawnSync, fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';
import { createMaster } from '../server/modbus-client.js';
import { assertLoopback, clampDuration, CAPS } from '../attack/guard.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const srv = (f) => path.join(root, 'ot', 'server', f);
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1] ?? true]] : a), []));
const VARIANT = String(args.variant ?? 'busy-normal');
const HOST = '127.0.0.1';
const P = { station: Number(args.station ?? 1702), hmi: Number(args.hmi ?? 1703), ws: Number(args.ws ?? 1704), src: Number(args.src ?? 41702) };
const BASELINE_MS = Number(args['baseline-ms'] ?? 4000);
const ATTACK_MS = Number(args['attack-ms'] ?? 4000);
const SETTLE_MS = Number(args['settle-ms'] ?? 4000);
const OUT = path.resolve(root, args.out);
fs.mkdirSync(OUT, { recursive: true });
const f = (name) => path.join(OUT, name);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
assertLoopback(HOST);

// 1. build WASM (same binary as the demo/tests) unless told not to
if (!('no-build' in args)) {
  const w = spawnSync(process.execPath, [path.join(root, 'scripts', 'wasm.mjs')], { cwd: root, stdio: 'inherit' });
  if (w.status !== 0) { console.error('[variant-capture] WASM build failed'); process.exit(1); }
}

const kids = [];
function start(label, file, a) {
  const c = fork(file, a, { cwd: root, stdio: ['inherit', 'pipe', 'inherit', 'ipc'] });
  c.stdout.on('data', (d) => process.stdout.write(`  [${label}] ${d}`));
  c.on('error', () => {});
  kids.push({ label, c });
  return c;
}
const ready = (c) => new Promise((res) => c.stdout.on('data', (d) => /ready/i.test(String(d)) && res()));

const plc = start('plc', srv('plc-runtime.mjs'), ['--station', String(P.station), '--hmi', String(P.hmi), '--src-port', String(P.src), '--log', f('process.csv'), '--stats', f('plc-stats.json')]);
const station = start('station', srv('station-runtime.mjs'), ['--port', String(P.station), '--hmi', String(P.hmi), '--ws', String(P.ws), '--plc-src', String(P.src), '--pcap', f('station.pcap')]);
plc.on('message', (m) => { if (m?.type === 'traffic' && station.connected) { try { station.send(m); } catch { /* ignore */ } } });

// --- our own bounded variant writers (loopback only, capped) ---
const COIL = { MC_FWD: 0, MC_REV: 1, SOL_PUSH: 2 };
async function runMcRev(ms) {
  const m = createMaster({ unitId: 1 }); await m.connect(P.station, HOST);
  const port = m.localPort; const dl = Date.now() + clampDuration(ms); let n = 0;
  try { while (Date.now() < dl && n < CAPS.maxRequests) { await m.writeSingleCoil(COIL.MC_REV, true); await m.writeSingleCoil(COIL.MC_FWD, false); n += 2; let t = Date.now() + 2.5; while (Date.now() < t && Date.now() < dl) await new Promise((r) => setImmediate(r)); } } finally { await m.close(); }
  return { port, writes: n, technique: 'T0855', target: 'MC_REV' };
}
async function runSlow(ms) {
  const m = createMaster({ unitId: 1 }); await m.connect(P.station, HOST);
  const port = m.localPort; const dl = Date.now() + clampDuration(ms); let n = 0;
  try { while (Date.now() < dl && n < CAPS.maxRequests) { await m.writeSingleCoil(COIL.SOL_PUSH, true); n += 1; await sleep(250); } } finally { await m.close(); } // ~4 Hz, sparse
  return { port, writes: n, technique: 'T0855', target: 'SOL_PUSH' };
}
async function runToggle(ms) {
  const m = createMaster({ unitId: 1 }); await m.connect(P.station, HOST);
  const port = m.localPort; const dl = Date.now() + clampDuration(ms); let n = 0; let v = true;
  try { while (Date.now() < dl && n < CAPS.maxRequests) { await m.writeSingleCoil(COIL.MC_FWD, v); v = !v; n += 1; await new Promise((r) => setImmediate(r)); } } finally { await m.close(); }
  return { port, writes: n, technique: 'T0806', target: 'MC_FWD' };
}
const RUNNERS = { 'mc-rev': runMcRev, slow: runSlow, toggle: runToggle };

let ws;
const statuses = [];
let lastState = null;
let attackEpoch = null, attackEndEpoch = null, attackInfo = null;

async function main() {
  await Promise.all([ready(plc), ready(station)]);
  await sleep(800);
  ws = new WebSocket(`ws://127.0.0.1:${P.ws}`);
  await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
  ws.on('message', (d) => { let m; try { m = JSON.parse(d); } catch { return; } if (m.type === 'state') lastState = m; });
  const send = (m) => ws.send(JSON.stringify(m));
  const startEpoch = Date.now();

  // bring the line up (retry PB_START_FWD until MC_FWD)
  for (let i = 0; i < 20; i++) { send({ type: 'setOperator', name: 'PB_START_FWD', value: true }); await sleep(120); send({ type: 'setOperator', name: 'PB_START_FWD', value: false }); await sleep(300); if (lastState?.field?.coils?.MC_FWD) break; }

  // keep boxes flowing the whole time so the pusher keeps cycling
  const boxes = String(args.boxes ?? 'B,A,B,B,A').split(',').map((b) => b.trim().toUpperCase());
  let bi = 0; let spawning = true;
  (async () => { while (spawning) { send({ type: 'spawnBox', box: boxes[bi++ % boxes.length] }); await sleep(Number(args['box-ms'] ?? 700)); } })();

  await sleep(BASELINE_MS);

  if (VARIANT !== 'busy-normal') {
    const runner = RUNNERS[VARIANT];
    if (!runner) throw new Error(`unknown variant ${VARIANT}`);
    attackEpoch = Date.now();
    attackInfo = await runner(ATTACK_MS);
    attackEndEpoch = Date.now();
    statuses.push({ status: 'started', tMs: attackEpoch }, { status: 'stopped', tMs: attackEndEpoch });
    // label row in the same schema as ot/attack/labels.js
    fs.writeFileSync(f('labels.csv'), `attack_id,technique,target,t_start_ms,t_end_ms,note\n${VARIANT},${attackInfo.technique},${attackInfo.target},${attackEpoch},${attackEndEpoch},${attackInfo.writes} writes from port ${attackInfo.port}\n`);
    await sleep(SETTLE_MS);
  } else {
    fs.writeFileSync(f('labels.csv'), 'attack_id,technique,target,t_start_ms,t_end_ms,note\n');
    await sleep(SETTLE_MS);
  }
  spawning = false;
  const endEpoch = Date.now();
  try { ws.close(); } catch { /* ignore */ }

  // tear down: ask each child to exit (it flushes pcap + sidecars), kill as last resort
  await Promise.all(kids.map(({ c }) => new Promise((res) => {
    if (c.exitCode !== null) return res();
    const to = setTimeout(() => { if (!c.killed) c.kill(); res(); }, 8000);
    c.once('exit', () => { clearTimeout(to); res(); });
    try { if (c.connected) c.send('shutdown'); } catch { /* ignore */ }
  })));

  const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
  const size = (p) => { try { return fs.statSync(p).size; } catch { return 0; } };
  const meta = {
    variant: VARIANT, technique: attackInfo?.technique ?? null, target: attackInfo?.target ?? null,
    ports: { station: P.station, hmi: P.hmi, ws: P.ws, plcSource: P.src },
    epoch: { created: startEpoch, attackStart: attackEpoch, attackEnd: attackEndEpoch, end: endEpoch },
    windows: { baselineMs: BASELINE_MS, attackMs: VARIANT === 'busy-normal' ? 0 : ATTACK_MS, settleMs: SETTLE_MS },
    boxes, attackStatuses: statuses, attackWrites: attackInfo?.writes ?? 0, attackSourcePort: attackInfo?.port ?? null,
    plcStats: readJson(f('plc-stats.json')),
    pcap: { station: { bytes: size(f('station.pcap')), ...(readJson(f('station.pcap.meta.json')) || {}) } },
    files: [],
  };
  fs.writeFileSync(f('meta.json'), JSON.stringify(meta, null, 2));
  meta.files = fs.readdirSync(OUT).sort();
  fs.writeFileSync(f('meta.json'), JSON.stringify(meta, null, 2));
  console.log('\n=== variant capture complete ===');
  console.log(JSON.stringify({ variant: VARIANT, technique: meta.technique, writes: meta.attackWrites, srcPort: meta.attackSourcePort, files: meta.files }, null, 2));
  process.exit(0);
}
main().catch((e) => { console.error('[variant-capture] error:', e); for (const { c } of kids) try { c.kill(); } catch { /* ignore */ } process.exit(1); });
