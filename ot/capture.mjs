// capture.mjs - the dataset launcher. Generates ONE labelled capture folder for
// ONE bounded attack run (or a normal baseline), so "one pcap per attack"
// (완료기준 4) holds. Headless (no vite): this is for datasets, not the demo.
//
//   npm run ot:capture -- --attack A2 [--out <folder>] [--attack-ms 4000]
//   npm run ot:capture -- --attack none            # a normal baseline folder
//
// The launcher OWNS the folder: it creates it and passes the path to every
// process, then writes meta.json merging both sides. The PLC writes process.csv
// (+ hmi.pcap for A5), the station writes station.pcap, the attacker node writes
// labels.csv. Time axis everywhere is Date.now() epoch ms, so the files align.
import { spawnSync, fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srv = (f) => path.join(root, 'ot', 'server', f);
const args = Object.fromEntries(
  process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1] ?? true]] : a), []),
);
const ATTACK = String(args.attack ?? 'A2').toUpperCase(); // A2/A4/A5 or NONE
const PORTS = { station: Number(args.station ?? 502), hmi: Number(args.hmi ?? 1502), ws: Number(args.ws ?? 8502), src: 40502 };
const BASELINE_MS = Number(args['baseline-ms'] ?? 3000);
const ATTACK_MS = Number(args['attack-ms'] ?? 4000);
const BOXES = String(args.boxes ?? 'A,B,A').split(',').map((b) => b.trim().toUpperCase());

const d0 = new Date();
const p2 = (n) => String(n).padStart(2, '0');
const stamp = `${d0.getFullYear()}${p2(d0.getMonth() + 1)}${p2(d0.getDate())}-${p2(d0.getHours())}${p2(d0.getMinutes())}${p2(d0.getSeconds())}`;
const OUT = path.resolve(root, args.out || path.join('dataset', `${ATTACK === 'NONE' ? 'normal' : ATTACK}-${stamp}`));
fs.mkdirSync(OUT, { recursive: true });
const f = (name) => path.join(OUT, name);
const recordsHmi = ATTACK === 'A5';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1. build WASM unless told not to (dataset runs should use the same binary)
if (!('no-build' in args)) {
  const w = spawnSync(process.execPath, [path.join(root, 'scripts', 'wasm.mjs')], { cwd: root, stdio: 'inherit' });
  if (w.status !== 0) { console.error('[capture] WASM build failed'); process.exit(1); }
}

// 2. fork the OT processes with the folder paths. stdout piped so we can wait
//    for "ready" and tee it for debugging.
const kids = [];
function start(label, file, a) {
  const c = fork(file, a, { cwd: root, stdio: ['inherit', 'pipe', 'inherit', 'ipc'] });
  c.stdout.on('data', (d) => process.stdout.write(`  [${label}] ${d}`));
  c.on('error', () => {}); // IPC send after the child exited must not kill the capture
  kids.push({ label, c });
  return c;
}
const ready = (c) => new Promise((res) => c.stdout.on('data', (d) => /ready/i.test(String(d)) && res()));

const plcArgs = ['--station', String(PORTS.station), '--hmi', String(PORTS.hmi), '--src-port', String(PORTS.src),
  '--log', f('process.csv'), '--stats', f('plc-stats.json')];
if (recordsHmi) plcArgs.push('--hmi-pcap', f('hmi.pcap'));
const plc = start('plc', srv('plc-runtime.mjs'), plcArgs);
const station = start('station', srv('station-runtime.mjs'),
  ['--port', String(PORTS.station), '--hmi', String(PORTS.hmi), '--ws', String(PORTS.ws), '--plc-src', String(PORTS.src), '--pcap', f('station.pcap')]);
const attacker = start('attacker', path.join(root, 'ot', 'attack', 'runtime.mjs'),
  ['--ws', String(PORTS.ws), '--station', String(PORTS.station), '--hmi', String(PORTS.hmi), '--labels', f('labels.csv')]);
// relay the PLC's HMI (:1502) traffic summary to the station's detector (A5)
plc.on('message', (m) => { if (m?.type === 'traffic' && station.connected) { try { station.send(m); } catch { /* ignore */ } } });

await Promise.all([ready(plc), ready(station), ready(attacker)]);
await sleep(800);

// 3. drive the line and run the window
const alerts = [];
const statuses = [];
let lastState = null;
const ws = new WebSocket(`ws://127.0.0.1:${PORTS.ws}`);
await new Promise((res, rej) => { ws.once('open', res); ws.once('error', rej); });
ws.on('message', (d) => { let m; try { m = JSON.parse(d); } catch { return; } if (m.type === 'alert') alerts.push(m); else if (m.type === 'attack') statuses.push({ status: m.status, tMs: m.tMs }); else if (m.type === 'state') lastState = m; });
const send = (m) => ws.send(JSON.stringify(m));

const startEpoch = Date.now();
// bring the line up (retry start until MC_FWD, honoring the ~0.5s restart delay).
// PB_STOP / EMG_STOP are b-contacts: leave them TRUE (not pressed) - the defaults
// already are. Starting needs PB_START_FWD pressed while PB_STOP/EMG_STOP/OL_OK
// are TRUE (plc/io-contract.md: 기동 조건).
for (let i = 0; i < 20; i++) {
  send({ type: 'setOperator', name: 'PB_START_FWD', value: true });
  await sleep(120);
  send({ type: 'setOperator', name: 'PB_START_FWD', value: false });
  await sleep(300);
  if (lastState?.field?.coils?.MC_FWD) break;
}
let bi = 0;
const spawnNext = () => send({ type: 'spawnBox', box: BOXES[bi++ % BOXES.length] });
spawnNext();

// baseline window (no attack): expect no alerts
await sleep(BASELINE_MS);
const baselineAlerts = alerts.length;
const scansBefore = lastState?.plc?.state?.scans ?? 0;

// attack window
let attackEpoch = null;
if (ATTACK !== 'NONE') {
  attackEpoch = Date.now();
  send({ type: 'attack', id: ATTACK });
  const until = Date.now() + ATTACK_MS;
  while (Date.now() < until) { spawnNext(); await sleep(Math.min(900, until - Date.now())); }
  send({ type: 'attack-stop', id: ATTACK });
  await sleep(1500); // let it settle / recover
}
const endEpoch = Date.now();
const scansAfter = lastState?.plc?.state?.scans ?? 0;

ws.close();

// 4. tear down and let the processes flush their files + pcap sidecars
// wait for each process to exit on its own (they flush pcap + sidecars first);
// kill only as a last resort after 8 s
await Promise.all(kids.map(({ c }) => new Promise((res) => {
  if (c.exitCode !== null) return res();
  const to = setTimeout(() => { if (!c.killed) c.kill(); res(); }, 8000);
  c.once('exit', () => { clearTimeout(to); res(); });
  try { if (c.connected) c.send('shutdown'); } catch { /* ignore */ }
})));

// 5. gather both sides into meta.json
const readJson = (p) => { try { return JSON.parse(fs.readFileSync(p, 'utf8')); } catch { return null; } };
const size = (p) => { try { return fs.statSync(p).size; } catch { return 0; } };
const rulesSeen = {}; for (const a of alerts) rulesSeen[a.rule] = (rulesSeen[a.rule] ?? 0) + 1;
const meta = {
  attack: ATTACK,
  ports: { station: PORTS.station, hmi: PORTS.hmi, ws: PORTS.ws, plcSource: PORTS.src },
  epoch: { created: startEpoch, attackStart: attackEpoch, end: endEpoch },
  windows: { baselineMs: BASELINE_MS, attackMs: ATTACK === 'NONE' ? 0 : ATTACK_MS },
  boxes: BOXES,
  detection: { baselineAlerts, byRule: rulesSeen, total: alerts.length, firstAlertTMs: alerts[0]?.tMs ?? null },
  attackStatuses: statuses,
  scans: { before: scansBefore, after: scansAfter, delta: scansAfter - scansBefore },
  plcStats: readJson(f('plc-stats.json')),
  pcap: {
    station: { bytes: size(f('station.pcap')), ...(readJson(f('station.pcap.meta.json')) || {}) },
    hmi: recordsHmi ? { bytes: size(f('hmi.pcap')), ...(readJson(f('hmi.pcap.meta.json')) || {}) } : null,
  },
  files: [],
};
fs.writeFileSync(f('meta.json'), JSON.stringify(meta, null, 2));
meta.files = fs.readdirSync(OUT).sort();
fs.writeFileSync(f('meta.json'), JSON.stringify(meta, null, 2)); // rewrite with files listed

console.log('\n=== capture complete ===');
console.log('folder:', OUT);
console.log(JSON.stringify({ attack: ATTACK, baselineAlerts, byRule: rulesSeen, statuses: statuses.map((s) => s.status), scansDelta: meta.scans.delta, files: meta.files }, null, 2));
process.exit(0);
