// sim.js - one simulation tick = plant sensors -> PLC inputs -> one PLC scan
// -> PLC outputs -> plant advances 10 ms. No rendering, no control logic:
// the browser page and Node tests import this same module.
//
//   import { createFactorySim } from './web/src/sim.js';
//   const sim = await createFactorySim();
//   sim.tick(60);                               // 600 ms after power-up
//   sim.plant.spawnBox('B');
//   sim.press('PB_START_FWD', 5);               // hold start for 5 ticks
//   sim.tick(500);
//   sim.snapshot().state.CNT_B;                 // 1
import { createPlc } from '../../plc/plc-bridge.js';
import { createPlant } from './plant/plant.js';

// Operator panel inputs (everything that is not a plant signal).
// b contacts PB_STOP / EMG_STOP are TRUE when not pressed; SS_AUTO TRUE = auto.
export const OPERATOR_DEFAULTS = Object.freeze({
  PB_START_FWD: false,
  PB_START_REV: false,
  PB_STOP: true,
  EMG_STOP: true,
  PB_RESET: false,
  SS_AUTO: true,
  PB_JOG_FWD: false,
  PB_JOG_REV: false,
  PB_PUSH_MAN: false,
});

/**
 * Wire an existing PLC instance (from plc/plc-bridge.js createPlc()) to a plant.
 * Inputs are written before every scan, so the b contacts are already TRUE on
 * the first scan.
 */
export function createSim(plc, plant = createPlant()) {
  const operator = { ...OPERATOR_DEFAULTS };
  let inputs = { ...operator, ...plant.sensors() };
  let outputs = plc.getOutputs();
  let state = plc.getState();

  function tick(n = 1) {
    for (let k = 0; k < n; k++) {
      inputs = { ...operator, ...plant.sensors() };
      plc.setInputs(inputs);
      plc.scan(1);
      outputs = plc.getOutputs();
      state = plc.getState();
      plant.step(outputs);
    }
  }

  function setOperator(name, value) {
    if (!(name in OPERATOR_DEFAULTS)) throw new Error(`sim: '${name}' is not an operator input`);
    operator[name] = !!value;
  }

  return {
    plc,
    plant,
    tick,
    setOperator,
    /** Set several operator inputs: { NAME: bool, ... }. */
    setOperators(values) {
      for (const [name, value] of Object.entries(values)) setOperator(name, value);
    },
    /** Operator inputs as currently set. */
    getOperator() {
      return { ...operator };
    },
    /**
     * Momentary push button: set to its pressed value for `ticks` scans, then
     * release. a contacts are pressed = TRUE, b contacts (PB_STOP, EMG_STOP) pressed = FALSE.
     */
    press(name, ticks = 5) {
      const pressed = !OPERATOR_DEFAULTS[name];
      setOperator(name, pressed);
      tick(ticks);
      setOperator(name, !pressed);
    },
    /** Inputs written for the last scan, outputs/state after it, plant after its step. */
    snapshot() {
      return {
        inputs: { ...inputs },
        outputs: { ...outputs },
        state: { ...state },
        plant: plant.snapshot(),
      };
    },
  };
}

/** Load a fresh PLC (WebAssembly) and a fresh plant, wired together. */
export async function createFactorySim() {
  return createSim(await createPlc(), createPlant());
}
