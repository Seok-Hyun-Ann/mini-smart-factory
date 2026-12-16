// ot-rig.js - shared test-mode rig for the OT tests (not a test file itself).
// One virtual clock, real loopback sockets, fully serialized and deterministic:
// each tick runs the PLC I/O cycle, then an optional onTick hook (where a test
// injects an attacker's deterministic step), then the detector's tag sample,
// then the plant advances. The detector is the station's recorder, so in test
// mode it sees every frame (reads included) - run-mode flood isolation does not
// apply here.
import { createPlc } from '../plc/plc-bridge.js';
import { createPlant } from '../web/src/plant/plant.js';
import { createIoStation } from '../ot/server/io-station.js';
import { createMaster } from '../ot/server/modbus-client.js';
import { createPlcLink } from '../ot/server/plc-link.js';
import { createDetector } from '../ot/detect/index.js';
import { createLabelLog } from '../ot/attack/labels.js';

const CONTROL = ['MC_FWD', 'MC_REV', 'SOL_PUSH'];
const onlyControl = (o) => Object.fromEntries(CONTROL.map((n) => [n, !!o[n]]));

export async function makeRig({ mismatchCycles = 3, cooldownMs = 500 } = {}) {
  const plc = await createPlc();
  const plant = createPlant();
  const detector = createDetector({ clock: () => plc.getState().timeMs, cooldownMs, mismatchCycles });
  const station = createIoStation({ plant, recorder: detector });
  await station.listen(0);
  detector.setStationPort(station.port);
  const master = createMaster({ pollTimeoutMs: 1000 });
  await master.connect(station.port);
  detector.setPlcSource(master.localPort);
  const link = createPlcLink({ plc, master, pollTimeoutMs: 1000 });
  const labels = createLabelLog({ clock: () => plc.getState().timeMs });

  async function tick(n = 1, onTick = null) {
    for (let k = 0; k < n; k++) {
      await link.cycle();
      if (onTick) await onTick(k);
      detector.observeTags({ commanded: onlyControl(plc.getOutputs()), actual: station.latestCoils() });
      station.stepPlant();
    }
  }

  // Power up and start the line running forward (motor-restart delay + pulse).
  async function startLine() {
    await tick(60);
    station.setOperator('PB_START_FWD', true);
    await tick(5);
    station.setOperator('PB_START_FWD', false);
    await tick(5);
  }

  async function close() {
    await master.close();
    await station.close();
  }

  return { plc, plant, detector, station, master, link, labels, tick, startLine, close, port: station.port };
}
