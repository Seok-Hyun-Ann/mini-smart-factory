// plc-bridge.js - name-based access to the PLC program compiled to WebAssembly
// (src/*.st -> iec2c -> C -> emcc -> build/wasm/plc.mjs).
// Same module in the browser (vite) and in Node. No control logic here.
//
//   import { createPlc } from '../plc/plc-bridge.js';
//   const plc = await createPlc();
//   plc.setInput('PB_STOP', true);  ...  plc.scan();
//   plc.getOutputs().MC_FWD;  plc.getState().CNT_B;
//
// See plc/io-contract.md for the meaning of every name.
import createPlcModule from '../build/wasm/plc.mjs';

// Index = position in plc/harness.c tables (address order in src/PRG_Main.st).
export const INPUTS = Object.freeze([
  'PB_START_FWD', // %IX0.0
  'PB_START_REV', // %IX0.1
  'PB_STOP', //      %IX0.2 (b contact: TRUE = not pressed)
  'EMG_STOP', //     %IX0.3 (b contact: TRUE = not pressed)
  'OL_OK', //        %IX0.4 (b contact: TRUE = no overload)
  'PB_RESET', //     %IX0.5
  'SEN_ENTRY', //    %IX0.6
  'SEN_TYPE_B', //   %IX0.7
  'SEN_DIVERT', //   %IX1.0
  'LS_PUSH_EXT', //  %IX1.1
  'LS_PUSH_RET', //  %IX1.2
  'SS_AUTO', //      %IX1.3 (TRUE = auto)
  'PB_JOG_FWD', //   %IX1.4
  'PB_JOG_REV', //   %IX1.5
  'PB_PUSH_MAN', //  %IX1.6
]);

export const OUTPUTS = Object.freeze([
  'MC_FWD', //     %QX0.0
  'MC_REV', //     %QX0.1
  'SOL_PUSH', //   %QX0.2
  'LAMP_RUN', //   %QX0.3
  'LAMP_ALARM', // %QX0.4
  'BUZZER', //     %QX0.5
  'LAMP_AUTO', //  %QX0.6
]);

const inputIndex = new Map(INPUTS.map((n, i) => [n, i]));

/**
 * Load a fresh PLC instance (own memory, power-up state: virtual time 0,
 * every input FALSE). Set the inputs you need (b contacts TRUE) before the
 * first scan(), otherwise the first scan sees EMERGENCY STOP pressed.
 */
export async function createPlc() {
  const m = await createPlcModule();
  m._plc_init();

  if (m._plc_input_count() !== INPUTS.length || m._plc_output_count() !== OUTPUTS.length) {
    throw new Error('plc-bridge: I/O table size does not match build/wasm/plc.mjs');
  }

  const idx = (name) => {
    const i = inputIndex.get(name);
    if (i === undefined) throw new Error(`plc-bridge: unknown input '${name}'`);
    return i;
  };

  return {
    /** Write one input (%IX). */
    setInput(name, value) {
      m._plc_set_input(idx(name), value ? 1 : 0);
    },
    /** Write several inputs: { NAME: bool, ... }. */
    setInputs(values) {
      for (const [name, value] of Object.entries(values)) m._plc_set_input(idx(name), value ? 1 : 0);
    },
    /** Read back one input as last written. */
    getInput(name) {
      return m._plc_get_input(idx(name)) !== 0;
    },
    /** All inputs: { NAME: bool, ... }. */
    getInputs() {
      const o = {};
      INPUTS.forEach((n, i) => { o[n] = m._plc_get_input(i) !== 0; });
      return o;
    },
    /** Run n scans; each scan advances PLC virtual time by one task period (10 ms). */
    scan(n = 1) {
      for (let k = 0; k < n; k++) m._plc_scan();
    },
    /** Outputs after the last scan: { MC_FWD: bool, ..., ALARM_CODE: number }. */
    getOutputs() {
      const o = {};
      OUTPUTS.forEach((n, i) => { o[n] = m._plc_get_output(i) !== 0; });
      o.ALARM_CODE = m._plc_get_alarm_code() & 0xffff;
      return o;
    },
    /** Monitor values (no address) after the last scan, plus scan counter and virtual time. */
    getState() {
      const scans = m._plc_scan_count();
      return {
        STATE: m._plc_get_state(),
        CNT_A: m._plc_get_cnt_a() & 0xffff,
        CNT_B: m._plc_get_cnt_b() & 0xffff,
        scans,
        timeMs: scans * m._plc_tick_ms(),
      };
    },
    /** Task period in ms (from src/Config.st). */
    tickMs: m._plc_tick_ms(),
    /** Power cycle: program re-initialised, inputs FALSE, time 0. */
    reset() {
      m._plc_init();
    },
  };
}
