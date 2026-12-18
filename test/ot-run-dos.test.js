// ot-run-dos.test.js - run-mode bounded tests for the denial attacks (A4, A5).
// Unlike A1/A2/A3, these are resource-contention attacks, so they run against
// the real run-mode processes (station + PLC + attacker) with THE LINE RUNNING
// AND BOXES SPAWNING - the condition under which a naive detector would mistake
// write starvation for an injected command. Each asserts the effect crossed a
// threshold, the attack was detected, AND no false PROC-COIL-MISMATCH fired.
//
// Everything is bounded (short window, flood duration- and request-capped) and
// torn down. Each test uses its own port set AND its own PLC source port, so the
// fixed 40502 is never shared (TIME_WAIT across sequential rigs otherwise).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocket } from 'ws';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srv = (f) => path.join(root, 'ot', 'server', f);
const atk = path.join(root, 'ot', 'attack', 'runtime.mjs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Keep this band tight and disjoint from other process-forking test files so
// parallel test files never bind the same port.
let portBase = 15400 + Math.floor(Math.random() * 200) * 10;

async function withRig(fn) {
  const base = portBase;
  portBase += 10;
  const P = { station: base, hmi: base + 1, ws: base + 2, src: base + 3 };
  const statsFile = path.join(os.tmpdir(), `dosstats-${process.pid}-${base}.json`);
  const kids = [];
  const start = (file, a) => {
    // stderr is 'ignore', NOT 'inherit': an inherited stderr handle held by a
    // forked child keeps the process-isolated test runner from exiting (it
    // waits on the pipe), which hung the whole suite even with --test-force-exit
    const c = fork(file, a, { cwd: root, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    c.on('error', () => {}); // swallow IPC 'channel closed' on teardown
    kids.push(c);
    return c;
  };
  const sendIpc = (c, m) => { try { if (c.connected) c.send(m); } catch { /* ignore */ } };

  const plc = start(srv('plc-runtime.mjs'), ['--station', String(P.station), '--hmi', String(P.hmi), '--src-port', String(P.src), '--stats', statsFile]);
  const station = start(srv('station-runtime.mjs'), ['--port', String(P.station), '--hmi', String(P.hmi), '--ws', String(P.ws), '--plc-src', String(P.src)]);
  start(atk, ['--ws', String(P.ws), '--station', String(P.station), '--hmi', String(P.hmi)]);
  // relay the HMI (:1502) traffic summary to the station detector, as the real
  // launcher/capture do (NET-FLOOD-HMI also has an in-process observeView path)
  plc.on('message', (m) => { if (m?.type === 'traffic') sendIpc(station, m); });
  let ws = null;
  try {
    // wait until the station's WebSocket is actually listening (a fixed sleep
    // raced the child start-up under load and failed with ECONNREFUSED)
    const deadline = Date.now() + 15_000;
    for (;;) {
      const c = new WebSocket(`ws://127.0.0.1:${P.ws}`);
      // each attempt is capped: a child that accepts the TCP connection but
      // never completes the WS handshake must not block the loop forever (the
      // deadline below would never be re-checked), so time the attempt out and
      // retry - converting any stall into a bounded, clean failure at 15 s
      const ok = await new Promise((res) => {
        const t = setTimeout(() => res(false), 1500);
        c.once('open', () => { clearTimeout(t); res(true); });
        c.once('error', () => { clearTimeout(t); res(false); });
      });
      if (ok) { ws = c; break; }
      try { c.terminate(); } catch { /* ignore */ }
      if (Date.now() > deadline) throw new Error(`station WebSocket :${P.ws} did not open within 15 s`);
      await sleep(200);
    }
    const alerts = [];
    const scanSamples = []; // { tMs, scans } for freeze-span measurement
    let lastState = null;
    ws.on('message', (d) => {
      let m; try { m = JSON.parse(d); } catch { return; }
      if (m.type === 'alert') alerts.push(m);
      else if (m.type === 'state') { lastState = m; scanSamples.push({ tMs: Date.now(), scans: m.plc?.state?.scans ?? 0 }); }
    });
    const send = (m) => ws.send(JSON.stringify(m));
    // wait for the first state frame so feedback is flowing before we pulse
    for (let i = 0; i < 50 && !lastState; i++) await sleep(100);
    // the motor needs both outputs OFF for T_RESTART (500 ms, src/10_FB_MotorRevFwd.st)
    // before it is READY; even at power-up the first start is accepted only after
    // that delay - let the inhibit clear before the first start pulse
    await sleep(700);

    // bring the line up (retry the start pulse; each release waits longer than
    // T_RESTART so a pulse always lands in a READY window, even under load)
    for (let i = 0; i < 30; i++) {
      send({ type: 'setOperator', name: 'PB_START_FWD', value: true });
      await sleep(150);
      send({ type: 'setOperator', name: 'PB_START_FWD', value: false });
      await sleep(600);
      if (lastState?.field?.coils?.MC_FWD) break;
    }
    const readStats = () => { try { return JSON.parse(fs.readFileSync(statsFile, 'utf8')); } catch { return null; } };
    const boxes = ['A', 'B', 'A', 'B'];
    let bi = 0;
    const spawnNext = () => send({ type: 'spawnBox', box: boxes[bi++ % boxes.length] });

    await fn({ send, alerts, scanSamples, readStats, getState: () => lastState, spawnNext });
  } finally {
    try { ws?.close(); } catch { /* ignore */ }
    for (const c of kids) sendIpc(c, 'shutdown');
    await Promise.all(kids.map((c) => new Promise((res) => {
      if (c.exitCode != null) return res();
      c.once('exit', res); setTimeout(res, 1500);
    })));
    for (const c of kids) if (c.exitCode == null) c.kill();
    await sleep(200);
    try { fs.unlinkSync(statsFile); } catch { /* ignore */ }
  }
}

// longest span (ms) over which the reported scan counter did not advance -
// i.e. how long the view was frozen, sampled while the flood was live
function longestFreezeMs(samples) {
  let worst = 0;
  for (let i = 1; i < samples.length; i++) {
    let j = i;
    while (j < samples.length && samples[j].scans === samples[i - 1].scans) j++;
    if (j > i) worst = Math.max(worst, samples[j - 1].tMs - samples[i - 1].tMs);
    i = j - 1;
  }
  return worst;
}

// Flood until the effect crosses its threshold OR a bounded deadline, spawning
// boxes throughout. Polling (not a fixed window) keeps this robust on a CI
// runner of unknown speed: a slow box gets more time, a fast one finishes early.
const FLOOD_DEADLINE_MS = 7000;

test('A4 Denial of Service: I/O flood stalls the PLC poll, detected, no false A2', { timeout: 45_000 }, async () => {
  await withRig(async ({ send, alerts, readStats, getState, spawnNext }) => {
    assert.ok(getState()?.field?.coils?.MC_FWD, 'the line is running before the attack');
    for (let i = 0; i < 3; i++) { spawnNext(); await sleep(400); } // baseline boxes
    assert.equal(alerts.length, 0, 'no alerts during normal operation');
    const before = readStats();

    send({ type: 'attack', id: 'A4' });
    let after = before;
    const stalled = () => (after?.readFails ?? 0) > (before?.readFails ?? 0) + 2 || (after?.maxStaleMs ?? 0) > 300;
    const deadline = Date.now() + FLOOD_DEADLINE_MS;
    while (Date.now() < deadline) { // boxes keep the coils changing (would mislead a naive detector)
      spawnNext();
      await sleep(300);
      after = readStats();
      if (stalled() && alerts.some((a) => a.rule === 'NET-FLOOD')) break;
    }
    send({ type: 'attack-stop', id: 'A4' });
    await sleep(1000);

    assert.ok(alerts.some((a) => a.rule === 'NET-FLOOD' && a.attack === 'A4'), 'NET-FLOOD detected');
    assert.ok(stalled(), `PLC I/O poll stalled (readFails ${before?.readFails}->${after?.readFails}, maxStaleMs ${after?.maxStaleMs})`);
    // the gate must hold: a read flood is not an injected command even with the
    // line running and coils changing
    assert.ok(!alerts.some((a) => a.rule === 'PROC-COIL-MISMATCH'), 'no false PROC-COIL-MISMATCH (gated as DoS, not A2)');
  });
});

test('A5 Denial of View: HMI flood freezes the panel, detected, plant keeps running', { timeout: 45_000 }, async () => {
  await withRig(async ({ send, alerts, scanSamples, readStats, getState, spawnNext }) => {
    assert.ok(getState()?.field?.coils?.MC_FWD, 'the line is running before the attack');
    for (let i = 0; i < 3; i++) { spawnNext(); await sleep(400); }
    const statsBefore = readStats();

    send({ type: 'attack', id: 'A5' });
    const mark = scanSamples.length; // measure freeze only during the flood
    let freeze = 0;
    const deadline = Date.now() + FLOOD_DEADLINE_MS;
    while (Date.now() < deadline) {
      spawnNext();
      await sleep(300);
      freeze = longestFreezeMs(scanSamples.slice(mark));
      if (freeze >= 400 && alerts.some((a) => a.rule === 'NET-FLOOD-HMI')) break;
    }
    send({ type: 'attack-stop', id: 'A5' });
    await sleep(1000);
    const statsAfter = readStats();

    assert.ok(alerts.some((a) => a.rule === 'NET-FLOOD-HMI' && a.attack === 'A5'), 'NET-FLOOD-HMI (Denial of View) detected');
    assert.ok(freeze >= 400, `the panel froze during the flood (longest unchanged-scans span ${freeze} ms)`);
    // the plant kept running: the PLC's own scan counter advanced
    assert.ok((statsAfter?.scans ?? 0) > (statsBefore?.scans ?? 0), 'the factory kept running during A5');
    // A5 must not look like an injected command: during the flood the HMI poll
    // fails so observeTags is simply not called, and any poll that succeeds reads
    // commanded + actual from that same fresh frame - so commanded is never stale
    assert.ok(!alerts.some((a) => a.rule === 'PROC-COIL-MISMATCH'), 'no false PROC-COIL-MISMATCH during A5');
  });
});
