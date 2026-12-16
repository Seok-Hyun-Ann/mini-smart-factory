// plc-link.js - the master-side I/O layer of the PLC runtime. Each cycle it
// polls the remote I/O station for the input image (FC2), runs one PLC scan,
// and writes the outputs back (FC15 coils, FC6 ALARM_CODE register). The PLC
// control logic is entirely the compiled ST (plc/plc-bridge.js); this layer
// only moves I/O over Modbus.
//
// I/O-layer settings (not control logic - documented in ot/modbus-map.md):
//   - poll timeout: a read that does not answer in time is a failed poll.
//   - on a failed poll the PLC HOLDS the last input image (freeze-last), the
//     common remote-I/O default, and the scan still runs on that image.
//   - the first scan is withheld until the first successful read, so the
//     all-FALSE power-up image never latches EMERGENCY STOP / OVERLOAD.
import { INPUTS, OUTPUTS } from '../../plc/plc-bridge.js';

const IN_COUNT = INPUTS.length; // 15 discrete inputs at addr 0..14
const OUT_COUNT = OUTPUTS.length; // 7 coils at addr 0..6
const ALARM_REG = 0; // holding register 0

export function createPlcLink({ plc, master, pollTimeoutMs = 50 }) {
  let lastInputs = null; // last good input image (bool[15])
  let firstReadDone = false;
  const metrics = {
    cycles: 0,
    reads: 0,
    readFails: 0,
    writeFails: 0,
    maxLatencyMs: 0,
    sumLatencyMs: 0,
    maxStaleCycles: 0, // longest run of cycles scanned on a held image
  };
  let staleRun = 0;

  async function cycle() {
    metrics.cycles++;
    // 1. poll inputs
    let fresh = false;
    const t0 = performance.now();
    try {
      const bits = await master.readDiscreteInputs(0, IN_COUNT, pollTimeoutMs);
      const dt = performance.now() - t0;
      metrics.reads++;
      metrics.sumLatencyMs += dt;
      if (dt > metrics.maxLatencyMs) metrics.maxLatencyMs = dt;
      lastInputs = bits;
      firstReadDone = true;
      fresh = true;
    } catch {
      metrics.readFails++;
    }

    if (!firstReadDone) return { ok: false, scanned: false, fresh: false };

    if (fresh) staleRun = 0;
    else {
      staleRun++;
      if (staleRun > metrics.maxStaleCycles) metrics.maxStaleCycles = staleRun;
    }

    // 2. apply held/fresh image and scan once
    const values = {};
    INPUTS.forEach((n, i) => (values[n] = !!lastInputs[i]));
    plc.setInputs(values);
    plc.scan(1);
    const outputs = plc.getOutputs();
    const state = plc.getState();

    // 3. write outputs back to the I/O station
    const coils = OUTPUTS.map((n) => !!outputs[n]);
    try {
      await master.writeMultipleCoils(0, coils, pollTimeoutMs);
      await master.writeSingleRegister(ALARM_REG, outputs.ALARM_CODE & 0xffff, pollTimeoutMs);
    } catch {
      metrics.writeFails++;
    }
    void OUT_COUNT;
    return { ok: true, scanned: true, fresh, outputs, state };
  }

  return {
    cycle,
    metrics,
    get avgLatencyMs() {
      return metrics.reads ? metrics.sumLatencyMs / metrics.reads : 0;
    },
  };
}
