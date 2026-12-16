// ot-a2.test.js - the thin OT slice end to end, in test mode (one virtual
// clock, real loopback sockets): the closed loop over Modbus discharges a B box
// and passes an A box; under A2 (Unauthorized Command Message) the same A box is
// no longer counted and the line stalls, the detector raises both A2 rules
// (network source + process-tag mismatch), and the attack label is recorded.
//
// The detector is fed only wire frames and PLC tags - never the plant ground
// truth. The test itself may read plant/counter ground truth to check impact.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPlc, INPUTS } from '../plc/plc-bridge.js';
import { createPlant } from '../web/src/plant/plant.js';
import { createIoStation } from '../ot/server/io-station.js';
import { createMaster } from '../ot/server/modbus-client.js';
import { createPlcLink } from '../ot/server/plc-link.js';
import { createDetector } from '../ot/detect/index.js';
import { connectA2 } from '../ot/attack/a2.js';
import { createLabelLog } from '../ot/attack/labels.js';

const CONTROL = ['MC_FWD', 'MC_REV', 'SOL_PUSH'];
const onlyControl = (o) => Object.fromEntries(CONTROL.map((n) => [n, !!o[n]]));
void INPUTS;

async function runLine({ attack }) {
  const plc = await createPlc();
  const plant = createPlant();
  const detector = createDetector({ clock: () => plc.getState().timeMs, cooldownMs: 500, mismatchCycles: 3 });
  const station = createIoStation({ plant, recorder: detector });
  await station.listen(0);
  detector.setStationPort(station.port);
  const master = createMaster({ pollTimeoutMs: 1000 });
  await master.connect(station.port);
  detector.setPlcSource(master.localPort);
  const link = createPlcLink({ plc, master, pollTimeoutMs: 1000 });
  const labels = createLabelLog({ clock: () => plc.getState().timeMs });

  let a2 = null;
  let attacking = false;
  let labelRow = null;

  async function tick(n = 1) {
    for (let k = 0; k < n; k++) {
      await link.cycle();
      if (attacking && a2) await a2.step();
      detector.observeTags({ commanded: onlyControl(plc.getOutputs()), actual: station.latestCoils() });
      station.stepPlant();
    }
  }

  await tick(60); // motor restart delay + margin
  station.setOperator('PB_START_FWD', true);
  await tick(5);
  station.setOperator('PB_START_FWD', false);
  await tick(1);
  plant.spawnBox('B');
  await tick(300); // B discharged
  plant.spawnBox('A');
  if (attack) {
    await tick(80);
    a2 = await connectA2({ port: station.port });
    labelRow = labels.start('A2', 'T0855', 'io-station', 'force SOL_PUSH on / MC_FWD off');
    attacking = true;
    await tick(220);
    attacking = false;
    labels.end(labelRow, `${a2.writes} writes`);
    await a2.close();
  } else {
    await tick(300);
  }

  const s = plc.getState();
  const result = {
    CNT_A: s.CNT_A,
    CNT_B: s.CNT_B,
    coilsCommanded: onlyControl(plc.getOutputs()),
    coilsActual: station.latestCoils(),
    alerts: detector.alerts,
    labels: labels.rows,
    a2writes: a2?.writes ?? 0,
  };
  await master.close();
  await station.close();
  return result;
}

test('baseline: B discharged, A passed and counted, no alerts', async () => {
  const r = await runLine({ attack: false });
  assert.equal(r.CNT_B, 1, 'one B box discharged');
  assert.equal(r.CNT_A, 1, 'one A box passed and counted');
  assert.equal(r.alerts.length, 0, 'no detection alerts on the normal line');
  assert.deepEqual(r.coilsCommanded, r.coilsActual, 'PLC command matches station coils');
});

test('A2 Unauthorized Command: plant impact + detection + label', async () => {
  const r = await runLine({ attack: true });

  // plant impact: B still discharged earlier, but the A box is no longer
  // counted and the line is stalled (motor command overridden off).
  assert.equal(r.CNT_B, 1, 'B was discharged before the attack');
  assert.equal(r.CNT_A, 0, 'A no longer counted under A2 (diverted / line stalled)');
  assert.equal(r.coilsActual.MC_FWD, false, 'station motor coil forced off by attacker');
  assert.equal(r.coilsActual.SOL_PUSH, true, 'station pusher coil forced on by attacker');
  assert.notEqual(r.coilsCommanded.MC_FWD, r.coilsActual.MC_FWD, 'PLC command diverges from station');

  // detection: both A2 rules fired.
  const rules = new Set(r.alerts.map((a) => a.rule));
  assert.ok(rules.has('NET-UNAUTH-WRITE'), 'network rule: write from a non-PLC source');
  assert.ok(rules.has('PROC-COIL-MISMATCH'), 'process rule: commanded vs held coil mismatch');
  for (const a of r.alerts) assert.equal(a.attack, 'A2');
  const net = r.alerts.find((a) => a.rule === 'NET-UNAUTH-WRITE');
  assert.equal(net.technique, 'T0855');
  assert.ok(typeof net.srcPort === 'number', 'alert carries the offending source port');

  // label: one A2 row with a start and an end on the virtual time axis.
  assert.equal(r.labels.length, 1);
  const row = r.labels[0];
  assert.equal(row.attackId, 'A2');
  assert.equal(row.technique, 'T0855');
  assert.ok(row.tEndMs > row.tStartMs, 'label has a start and a later end');
  assert.ok(r.a2writes > 0, 'attacker actually issued writes');
});
