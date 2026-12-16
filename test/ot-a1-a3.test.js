// ot-a1-a3.test.js - test-mode (deterministic) checks for A1 (recon, no plant
// impact) and A3 (brute-force I/O). A2 is in ot-a2.test.js. A4/A5 are resource
// floods and are checked in run mode (ot-run-dos.test.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRig } from './ot-rig.js';
import { connectA1 } from '../ot/attack/a1.js';
import { connectA3 } from '../ot/attack/a3.js';

test('A1 Remote Discovery: address scan detected + labelled, no plant impact', async () => {
  const rig = await makeRig();
  await rig.startLine();

  const a1 = await connectA1({ port: rig.port });
  const row = rig.labels.start('A1', 'T0846+T0861', 'io-station', 'recon sweep');
  rig.plant.spawnBox('A'); // a good box should still pass and be counted
  await rig.tick(400, async () => { await a1.step(); }); // sweep runs, then the box finishes
  rig.labels.end(row);
  await a1.close();

  const rules = new Set(rig.detector.alerts.map((a) => a.rule));
  assert.ok(rules.has('NET-ADDR-SCAN'), 'the read sweep is detected');
  assert.ok(!rules.has('NET-UNAUTH-WRITE'), 'recon writes nothing');
  assert.ok(!rules.has('PROC-COIL-MISMATCH'), 'recon does not disturb the coils');

  const s = rig.plc.getState();
  assert.equal(s.STATE !== 9, true, 'no alarm: the line runs normally under recon');
  assert.equal(s.CNT_A, 1, 'the A box still passes and is counted (no plant impact)');
  assert.equal(rig.labels.rows.length, 1, 'the recon run is labelled');
  await rig.close();
});

test('A3 Brute Force I/O: toggle + forward-reverse detected, labelled, plant disturbed', async () => {
  const rig = await makeRig();
  await rig.startLine();

  const a3 = await connectA3({ port: rig.port });
  const row = rig.labels.start('A3', 'T0806', 'io-station', 'brute force I/O');
  let bothOnSeen = false;
  await rig.tick(150, async () => {
    await a3.step();
    const c = rig.station.latestCoils();
    if (c.MC_FWD && c.MC_REV) bothOnSeen = true; // dangerous condition reached on the wire
  });
  rig.labels.end(row);
  await a3.close();

  const rules = new Set(rig.detector.alerts.map((a) => a.rule));
  assert.ok(rules.has('NET-UNAUTH-WRITE'), 'writes come from a non-PLC source');
  assert.ok(rules.has('NET-WRITE-TOGGLE'), 'rapid coil toggling is detected');
  assert.ok(rules.has('PROC-FWD-REV'), 'forward+reverse-at-once is detected');
  assert.ok(bothOnSeen, 'plant impact: the field coils held MC_FWD and MC_REV on at once');
  for (const a of rig.detector.alerts) assert.equal(a.attack === 'A3' || a.attack === 'A2', true);
  assert.equal(rig.labels.rows.length, 1, 'the A3 run is labelled');
  await rig.close();
});
