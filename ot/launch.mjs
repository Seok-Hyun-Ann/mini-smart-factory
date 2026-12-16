// launch.mjs - `npm run ot`. Builds the WASM PLC, then starts the OT network:
//   - the I/O station process (:502 field server + plant physics + bridge :8502)
//   - the PLC runtime process (master + HMI server :1502)
//   - the attacker node (ot/attack/runtime.mjs, a bridge client)
//   - the vite dev server for the browser view (?mode=modbus)
// Each flood target lives in its own worker thread inside its process, so a
// DoS saturates only its target. Ctrl+C stops everything.
import { spawnSync, fork, execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srv = (f) => path.join(root, 'ot', 'server', f);

const PORTS = { station: 502, hmi: 1502, ws: 8502 };

// 1. build the WASM PLC (same binary as the browser demo)
console.log('[ot] building WASM PLC...');
const wasm = spawnSync(process.execPath, [path.join(root, 'scripts', 'wasm.mjs')], { cwd: root, stdio: 'inherit' });
if (wasm.status !== 0) {
  console.error('[ot] WASM build failed');
  process.exit(1);
}

const children = [];
function start(label, file, args) {
  const c = fork(file, args, { cwd: root, stdio: ['inherit', 'inherit', 'inherit', 'ipc'] });
  c.on('exit', (code) => console.log(`[ot] ${label} exited (${code})`));
  c.on('error', () => {}); // e.g. IPC send after the child exited: never crash the launcher
  children.push(c);
  return c;
}

// 2. OT processes
const plc = start('plc', srv('plc-runtime.mjs'), ['--station', String(PORTS.station), '--hmi', String(PORTS.hmi)]);
const station = start('station', srv('station-runtime.mjs'), ['--port', String(PORTS.station), '--hmi', String(PORTS.hmi), '--ws', String(PORTS.ws)]);
// attacker node: its own process + its own Modbus connection (loopback only),
// driven by the view's attack button over the bridge
start('attacker', path.join(root, 'ot', 'attack', 'runtime.mjs'), ['--ws', String(PORTS.ws), '--station', String(PORTS.station), '--hmi', String(PORTS.hmi)]);
// relay the PLC's HMI (:1502) traffic summary to the station's detector (A5)
plc.on('message', (m) => { if (m?.type === 'traffic' && station.connected) { try { station.send(m); } catch { /* ignore */ } } });

// 3. vite dev server for the browser
const { createServer } = await import('vite');
const vite = await createServer({ configFile: path.join(root, 'vite.config.js') });
await vite.listen();
const info = vite.resolvedUrls?.local?.[0] ?? `http://localhost:${vite.config.server.port ?? 5173}/`;
console.log(`\n[ot] factory view: ${info}?mode=modbus`);
console.log('[ot] Ctrl+C to stop.\n');

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  console.log('\n[ot] stopping...');
  for (const c of children) {
    try { c.send('shutdown'); } catch { /* ignore */ }
  }
  setTimeout(() => {
    for (const c of children) if (!c.killed) c.kill();
  }, 600);
  try { await vite.close(); } catch { /* ignore */ }
  setTimeout(() => process.exit(0), 900);
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
// If npm is killed without a signal reaching us (e.g. a background `npm run ot`
// whose npm process is terminated), do not orphan the servers. npm runs the
// script through a shell (npm -> cmd/sh -> this), so the direct parent can
// outlive npm: watch the parent AND the grandparent, stop when either is gone.
function parentOf(pid) {
  try {
    const out = process.platform === 'win32'
      ? execFileSync('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').ParentProcessId`], { encoding: 'utf8' })
      : execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)], { encoding: 'utf8' });
    const n = Number(out.trim());
    return n > 0 ? n : null;
  } catch {
    return null;
  }
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const watched = [process.ppid, parentOf(process.ppid)].filter((pid) => pid && alive(pid));
setInterval(() => {
  for (const pid of watched) {
    try {
      process.kill(pid, 0);
    } catch {
      stop();
      return;
    }
  }
}, 1000).unref();
