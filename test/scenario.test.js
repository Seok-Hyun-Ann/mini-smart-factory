// Scenario tests: PLC program (src/*.st compiled to WebAssembly) + plant model,
// driven by the same simulation tick module the browser page uses.
// Expected values (alarm codes, counters, states) come from plc/io-contract.md;
// the test only sets inputs / faults and checks the results.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createFactorySim } from '../web/src/sim.js';

const STATE = { STOP: 0, RUN_FWD: 1, ALARM: 9 };
const ALARM = { EMG: 1, OL: 2, JAM: 4, PUSH: 8 };

// Run ticks until cond(snapshot) is true or `limit` ticks pass. Returns the snapshot.
function tickUntil(sim, cond, limit) {
  for (let i = 0; i < limit; i++) {
    sim.tick(1);
    const s = sim.snapshot();
    if (cond(s)) return s;
  }
  return sim.snapshot();
}

// Power up, wait for the motor restart delay, press start forward.
async function running() {
  const sim = await createFactorySim();
  sim.tick(60);
  sim.press('PB_START_FWD', 5);
  const s = sim.snapshot();
  assert.equal(s.state.STATE, STATE.RUN_FWD, 'line should be running forward after start');
  assert.equal(s.outputs.MC_FWD, true);
  return sim;
}

test('B box is pushed off and CNT_B counts', async () => {
  const sim = await running();
  const box = sim.plant.spawnBox('B');
  let pushSeen = false;
  const s = tickUntil(sim, (x) => {
    pushSeen ||= x.outputs.SOL_PUSH;
    return x.state.CNT_B === 1 && x.outputs.MC_FWD;
  }, 1000);
  assert.equal(s.state.CNT_B, 1);
  assert.equal(s.state.CNT_A, 0);
  assert.ok(pushSeen, 'pusher solenoid should have turned on');
  assert.equal(s.plant.boxes.find((b) => b.id === box.id).where, 'pushed');
  assert.equal(s.outputs.ALARM_CODE, 0);
  assert.equal(s.state.STATE, STATE.RUN_FWD);
});

test('A box passes through and CNT_A counts', async () => {
  const sim = await running();
  const box = sim.plant.spawnBox('A');
  let pushSeen = false;
  const s = tickUntil(sim, (x) => {
    pushSeen ||= x.outputs.SOL_PUSH;
    return x.plant.boxes.find((b) => b.id === box.id).where !== 'belt';
  }, 1000);
  assert.equal(s.plant.boxes.find((b) => b.id === box.id).where, 'end');
  assert.equal(s.state.CNT_A, 1);
  assert.equal(s.state.CNT_B, 0);
  assert.equal(pushSeen, false, 'pusher must not move for an A box');
  assert.equal(s.outputs.ALARM_CODE, 0);
});

test('overload fault: alarm code 2, motor stops', async () => {
  const sim = await running();
  sim.plant.faults.overload = true;
  sim.tick(10);
  const s = sim.snapshot();
  assert.equal(s.outputs.ALARM_CODE, ALARM.OL);
  assert.equal(s.state.STATE, STATE.ALARM);
  assert.equal(s.outputs.MC_FWD, false);
  assert.equal(s.outputs.LAMP_ALARM, true);
});

test('entry sensor stuck ON: alarm code 4 (entry jam)', async () => {
  const sim = await running();
  sim.plant.faults.sensor.SEN_ENTRY = true;
  const s = tickUntil(sim, (x) => x.outputs.ALARM_CODE !== 0, 1000);
  assert.equal(s.outputs.ALARM_CODE, ALARM.JAM);
  assert.equal(s.state.STATE, STATE.ALARM);
  assert.equal(s.outputs.MC_FWD, false);
});

test('pusher cylinder stuck: alarm code 8, B box not counted', async () => {
  const sim = await running();
  sim.plant.faults.cylinderStuck = true;
  const box = sim.plant.spawnBox('B');
  const s = tickUntil(sim, (x) => x.outputs.ALARM_CODE !== 0, 1000);
  assert.equal(s.outputs.ALARM_CODE, ALARM.PUSH);
  assert.equal(s.state.STATE, STATE.ALARM);
  assert.equal(s.state.CNT_B, 0);
  assert.equal(s.outputs.SOL_PUSH, false);
  assert.equal(s.plant.boxes.find((b) => b.id === box.id).where, 'belt');
});

test('emergency stop: alarm code 1, belt and box stop', async () => {
  const sim = await running();
  const box = sim.plant.spawnBox('A');
  sim.tick(50);
  sim.setOperator('EMG_STOP', false);
  sim.tick(1);
  const s = sim.snapshot();
  assert.equal(s.outputs.MC_FWD, false);
  assert.equal(s.outputs.MC_REV, false);
  assert.equal(s.outputs.ALARM_CODE, ALARM.EMG);
  assert.equal(s.state.STATE, STATE.ALARM);
  const x0 = s.plant.boxes.find((b) => b.id === box.id).x;
  sim.tick(100);
  const s2 = sim.snapshot();
  assert.equal(s2.plant.boxes.find((b) => b.id === box.id).x, x0, 'box must not move after emergency stop');
  assert.equal(s2.outputs.MC_FWD, false);
});
