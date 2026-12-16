// a1.js - A1: Remote System Discovery (T0846) + Point & Tag Identification
// (T0861). The attacker sweeps read function codes across address ranges on
// both servers, probing past the valid ranges to map the point list from the
// illegal-address exceptions. Reads only - no plant impact; detection and label
// only.
//
//   - step(): one read in the sweep, for the deterministic test mode.
//   - runLive(): sweep the I/O station (and the HMI server if given), paced.
import { createMaster } from '../server/modbus-client.js';
import { ModbusException } from '../server/modbus.js';
import { assertLoopback, clampDuration } from './guard.js';

export const META = Object.freeze({
  id: 'A1',
  technique: 'T0846+T0861',
  name: 'Remote System Discovery + Point & Tag Identification',
  target: 'io-station+hmi',
  impact: 'none (reconnaissance); a read sweep across the address space',
});

// A sweep plan: read every table in chunks, a few addresses past the end so the
// server answers ILLEGAL_DATA_ADDRESS - that boundary is what a point map needs.
function sweepPlan() {
  const ops = [];
  for (let a = 0; a < 20; a += 4) ops.push({ fc: 2, addr: a, qty: 4 }); // discrete inputs 0..19 (valid 0..14)
  for (let a = 0; a < 12; a += 4) ops.push({ fc: 1, addr: a, qty: 4 }); // coils 0..11 (valid 0..6)
  for (let a = 0; a < 6; a += 2) ops.push({ fc: 3, addr: a, qty: 2 }); // holding 0..5 (valid 0..0)
  for (let a = 0; a < 8; a += 2) ops.push({ fc: 4, addr: a, qty: 2 }); // input regs 0..7
  return ops;
}

async function doRead(master, op) {
  if (op.fc === 2) return master.readDiscreteInputs(op.addr, op.qty, 500);
  if (op.fc === 1) return master.readCoils(op.addr, op.qty, 500);
  if (op.fc === 3) return master.readHoldingRegisters(op.addr, op.qty, 500);
  if (op.fc === 4) return master.readInputRegisters(op.addr, op.qty, 500);
  throw new Error(`a1: bad fc ${op.fc}`);
}

/** Open a reconnaissance client against one server. */
export async function connectA1({ port, host = '127.0.0.1' } = {}) {
  assertLoopback(host);
  const master = createMaster({ unitId: 1 });
  await master.connect(port, host);
  const plan = sweepPlan();
  let i = 0;
  let reads = 0;
  let exceptions = 0;

  return {
    meta: META,
    get localPort() {
      return master.localPort;
    },
    get progress() {
      return { reads, exceptions, done: i >= plan.length };
    },
    /** Issue the next read in the sweep. Returns false when the sweep is done. */
    async step() {
      if (i >= plan.length) return false;
      const op = plan[i++];
      try {
        await doRead(master, op);
      } catch (e) {
        if (e instanceof ModbusException) exceptions++;
        // a timeout or a reset is just a failed probe; keep sweeping
      }
      reads++;
      return true;
    },
    async close() {
      await master.close();
    },
  };
}

/**
 * Live sweep of the I/O station and (if given) the HMI server, paced to a low
 * rate. One or more full passes until durationMs. Records a label row.
 */
export function runLive({ port, host = '127.0.0.1', hmiPort = null, durationMs = 4_000, rateHz = 50, labels = null, onRead = null } = {}) {
  const dur = clampDuration(durationMs);
  const stepMs = 1000 / Math.max(1, Math.min(500, Number(rateHz) || 50));
  let stopped = false;
  const clients = [];
  let labelRow = null;

  const done = (async () => {
    labelRow = labels?.start(META.id, META.technique, META.target, META.name) ?? null;
    const targets = [{ port, host }];
    if (hmiPort) targets.push({ port: hmiPort, host });
    const deadline = Date.now() + dur;
    let total = 0;
    try {
      let next = Date.now();
      while (!stopped && Date.now() < deadline) {
        for (const t of targets) {
          const c = await connectA1(t);
          clients.push(c);
          while (!stopped && Date.now() < deadline && (await c.step())) {
            total++;
            onRead?.(total);
            next += stepMs;
            while (!stopped && Date.now() < next && Date.now() < deadline) await new Promise((r) => setImmediate(r));
          }
          await c.close();
        }
      }
    } finally {
      labels?.end(labelRow, `${total} reads`);
      for (const c of clients) {
        try {
          await c.close();
        } catch {
          /* ignore */
        }
      }
    }
    return { reads: total };
  })();

  return {
    done,
    stop() {
      stopped = true;
    },
  };
}
