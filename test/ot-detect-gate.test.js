// ot-detect-gate.test.js - deterministic unit tests (injected virtual clock) for
// the two detector interactions that are hard to prove with a live flood:
//   1. the flood gate: during an I/O-station read flood (A4), PLC->field coil
//      divergence is write starvation, NOT an injected command, so
//      PROC-COIL-MISMATCH is suppressed - but NET-UNAUTH-WRITE is not, and the
//      rule recovers after the hold-off.
//   2. observeView: a sustained unreachable HMI poll (A5) raises NET-FLOOD-HMI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDetector } from '../ot/detect/index.js';

// virtual clock shared by detector + test
function makeDet() {
  let tMs = 0;
  const alerts = [];
  const det = createDetector({ onAlert: (a) => alerts.push(a), clock: () => tMs, cooldownMs: 0, mismatchCycles: 3 });
  det.setStationPort(502);
  det.setPlcSource(40502);
  det.setHmiPort(1502);
  return { det, alerts, now: () => tMs, adv: (ms) => (tMs += ms) };
}
const floodSummary = (readsPer100ms = 60) => ({ server: 'station', windowMs: 100, bySource: { 55123: { req: readsPer100ms, reads: readsPer100ms, writes: 0, distinctReadAddrs: 1, exceptions: 0 } } });
const mism = () => ({ commanded: { MC_FWD: true, MC_REV: false, SOL_PUSH: true }, actual: { MC_FWD: false, MC_REV: false, SOL_PUSH: false } });
const rules = (alerts) => alerts.map((a) => a.rule);

test('flood gate: PROC-COIL-MISMATCH suppressed during an I/O-station flood', () => {
  const { det, alerts, adv } = makeDet();
  det.observeTraffic(floodSummary()); // arms the gate; also emits NET-FLOOD
  for (let i = 0; i < 5; i++) { det.observeTags(mism()); adv(50); } // 5 mismatching samples
  assert.ok(rules(alerts).includes('NET-FLOOD'), 'the flood itself is still detected');
  assert.ok(!rules(alerts).includes('PROC-COIL-MISMATCH'), 'no false coil-mismatch while flooded');
});

test('no flood: the same mismatching samples DO raise PROC-COIL-MISMATCH', () => {
  const { det, alerts, adv } = makeDet();
  for (let i = 0; i < 5; i++) { det.observeTags(mism()); adv(50); }
  assert.ok(rules(alerts).includes('PROC-COIL-MISMATCH'), 'coil mismatch detected when there is no flood');
});

test('flood gate recovers: PROC-COIL-MISMATCH fires again after the hold-off', () => {
  const { det, alerts, adv } = makeDet();
  det.observeTraffic(floodSummary());
  for (let i = 0; i < 5; i++) { det.observeTags(mism()); adv(50); }
  assert.ok(!rules(alerts).includes('PROC-COIL-MISMATCH'), 'suppressed during the flood');
  adv(4500); // past floodHoldMs with no new flood summary
  for (let i = 0; i < 5; i++) { det.observeTags(mism()); adv(50); }
  assert.ok(rules(alerts).includes('PROC-COIL-MISMATCH'), 'fires again once the flood is over');
});

test('link gate: a stale PLC :502 link suppresses PROC-COIL-MISMATCH without a flood summary', () => {
  // The heavy-flood case: the :502 traffic summary never reaches the detector
  // (the flooded worker cannot post it), but the PLC's link.staleMs arrives on
  // the unflooded :1502 poll alongside the tags. A stale link must suppress.
  const { det, alerts, adv } = makeDet();
  const staleLink = { readFails: 20, staleMs: 800, maxStaleMs: 1200, lastLatencyMs: 50 };
  for (let i = 0; i < 5; i++) { det.observeTags({ ...mism(), link: staleLink }); adv(50); }
  assert.ok(!rules(alerts).includes('PROC-COIL-MISMATCH'), 'stale PLC link suppresses coil mismatch');
  // once the link recovers, the same mismatch is a real divergence again
  const freshLink = { readFails: 20, staleMs: 10, maxStaleMs: 1200, lastLatencyMs: 2 };
  for (let i = 0; i < 5; i++) { det.observeTags({ ...mism(), link: freshLink }); adv(50); }
  assert.ok(rules(alerts).includes('PROC-COIL-MISMATCH'), 'healthy link: mismatch detected');
});

test('observeView: a sustained unreachable HMI poll raises NET-FLOOD-HMI (A5)', () => {
  const { det, alerts } = makeDet();
  det.observeView({ port: 1502, reachable: true, staleMs: 0 });
  det.observeView({ port: 1502, reachable: false, staleMs: 120 }); // brief: no alert
  assert.ok(!rules(alerts).includes('NET-FLOOD-HMI'), 'a brief poll miss is not an alert');
  det.observeView({ port: 1502, reachable: false, staleMs: 900 }); // sustained
  const dov = alerts.find((a) => a.rule === 'NET-FLOOD-HMI');
  assert.ok(dov, 'sustained unreachable HMI poll detected as Denial of View');
  assert.equal(dov.attack, 'A5');
});
