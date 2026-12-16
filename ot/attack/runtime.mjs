// runtime.mjs - the attacker node as its own process, driven over the view's
// WebSocket bridge. It is a separate Modbus client to the I/O station (its own
// loopback connection and source port), exactly as a real attacker on the OT
// segment would be, so its frames are captured and the detector sees them as a
// non-PLC source.
//
//   node ot/attack/runtime.mjs [--ws 8502] [--station 502] [--host 127.0.0.1]
//
// The browser's attack button sends {type:'attack', id:'A2'} on the bridge; the
// bridge rebroadcasts non-core messages to every other ws client, so this
// process receives it. It replies with {type:'attack', id, status, technique}.
// A1..A5 are all wired (see ./index.js).
import { WebSocket } from 'ws';
import { ATTACKS, attackList } from './index.js';
import { assertLoopback } from './guard.js';
import { createLabelLog } from './labels.js';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1]]] : a), []),
);
const WS_PORT = Number(args.ws ?? 8502);
const STATION_PORT = Number(args.station ?? 502);
const HMI_PORT = Number(args.hmi ?? 1502);
const HOST = args.host ? String(args.host) : '127.0.0.1';
const LABELS_PATH = args.labels || null; // dataset: one labels.csv per capture
assertLoopback(HOST); // never target anything but loopback

const labels = createLabelLog(); // wall clock: aligns with pcap / process log
// Persist the label log synchronously whenever it changes. A dataset run tears
// us down with a kill (no exit handler runs on Windows), so the file must be
// current the instant an attack ends, not deferred to shutdown.
function flushLabels() {
  if (!LABELS_PATH) return;
  try {
    labels.write(LABELS_PATH);
  } catch {
    /* ignore */
  }
}
const running = new Map(); // attackId -> { stop }

let ws = null;
function send(msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function startAttack(id) {
  const entry = ATTACKS[id];
  if (!entry || !entry.runLive) {
    send({ type: 'attack', id, status: 'error', message: `${id} not runnable yet` });
    return;
  }
  if (running.has(id)) return; // already running
  send({ type: 'attack', id, status: 'started', technique: entry.meta.technique, tMs: Date.now() });
  const port = entry.targetPort === 'hmi' ? HMI_PORT : STATION_PORT;
  const opts = { host: HOST, port, labels };
  if (id === 'A1') opts.hmiPort = HMI_PORT; // A1 also sweeps the HMI server
  const run = entry.runLive(opts);
  running.set(id, run);
  run.done
    .then(() => {})
    .catch((e) => send({ type: 'attack', id, status: 'error', message: String(e.message || e) }))
    .finally(() => {
      running.delete(id);
      flushLabels(); // the row now has its end time - persist before any teardown
      send({ type: 'attack', id, status: 'stopped', technique: entry.meta.technique, tMs: Date.now() });
    });
}

function stopAttack(id) {
  running.get(id)?.stop();
}

function sendAttackList() {
  // The view renders its A1..A5 buttons from this (labels + implemented flag),
  // so it never has to hardcode the roster. Relayed to the browser by the bridge.
  send({ type: 'attackList', attacks: attackList() });
}

function connect() {
  ws = new WebSocket(`ws://${HOST}:${WS_PORT}`);
  ws.on('open', () => {
    process.stdout.write(`ATTACKER ready: ws=${WS_PORT} station=${STATION_PORT}\n`);
    sendAttackList(); // best-effort push for any client already connected
  });
  ws.on('message', (data) => {
    let msg;
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    // A start command carries no status; our own status echoes (which the bridge
    // does not send back to us anyway) would carry one - ignore those.
    if (msg.type === 'attack' && msg.status == null) startAttack(String(msg.id).toUpperCase());
    else if (msg.type === 'attack-stop') stopAttack(String(msg.id).toUpperCase());
    else if (msg.type === 'getAttackList') sendAttackList();
  });
  ws.on('close', () => {
    if (!stopping) setTimeout(connect, 500); // bridge may still be starting
  });
  ws.on('error', () => {});
}

let stopping = false;
function shutdown() {
  if (stopping) return;
  stopping = true;
  for (const r of running.values()) r.stop();
  flushLabels();
  try {
    ws?.close();
  } catch {
    /* ignore */
  }
  setTimeout(() => process.exit(0), 200);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('message', (m) => m === 'shutdown' && shutdown());
process.on('disconnect', shutdown); // launcher died -> do not orphan

connect();
