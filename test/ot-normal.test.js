// ot-normal.test.js - the false-positive gate: 10 virtual minutes of normal
// running (boxes arriving, B diverted, A passed) must raise ZERO detection
// alerts. All traffic comes from the PLC source, coils match, and the pusher
// fires only on the PLC's own command - so every rule must stay silent.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeRig } from './ot-rig.js';

test('normal operation: 10 virtual minutes, zero false positives', async () => {
  const rig = await makeRig();
  await rig.startLine();

  const TICKS = 60_000; // 10 min at 10 ms/tick
  const STEP = 3_000; // spawn a box every 30 s of virtual time
  for (let t = 0; t < TICKS; t += STEP) {
    rig.plant.spawnBox(t % (STEP * 2) === 0 ? 'A' : 'B');
    await rig.tick(STEP);
  }

  const s = rig.plc.getState();
  assert.equal(
    rig.detector.alerts.length,
    0,
    `expected no alerts in normal operation, got ${rig.detector.alerts.length}: ${JSON.stringify(rig.detector.alerts.slice(0, 3))}`,
  );
  assert.ok(s.CNT_A + s.CNT_B >= 10, `the line kept processing boxes (CNT_A=${s.CNT_A}, CNT_B=${s.CNT_B})`);
  await rig.close();
});
