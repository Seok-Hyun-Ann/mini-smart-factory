// station-io-worker.mjs - the remote I/O station's Modbus server on :502,
// running ALONE in a worker thread. Serves FC2 reads of the input image and
// FC5/15 coil writes / FC6-16 register writes against the shared memory the
// physics main thread owns. A request flood (A4) saturates only this thread.
import { parentPort, workerData } from 'node:worker_threads';
import { INPUTS, OUTPUTS } from '../../plc/plc-bridge.js';
import { handleRequest } from './modbus.js';
import { startModbusServer } from './mb-worker-common.js';
import { stationReadInput, stationReadCoils, stationReadHolding, stationWriteCoils, stationWriteHolding } from './shm.js';
import { createPcapStream } from './pcap.js';

const view = new Int32Array(workerData.sab);
const recorder = workerData.pcapPath ? createPcapStream({ path: workerData.pcapPath, maxPackets: workerData.pcapMaxPackets ?? 200000 }) : null;

// Reused store arrays (refreshed from SAB before each request).
const store = {
  coils: new Uint8Array(OUTPUTS.length),
  discreteInputs: new Uint8Array(INPUTS.length),
  holding: new Uint16Array(1),
  inputRegs: new Uint16Array(0),
};

function handle(pdu) {
  const inb = stationReadInput(view);
  for (let i = 0; i < INPUTS.length; i++) store.discreteInputs[i] = inb[i] ? 1 : 0;
  const cb = stationReadCoils(view);
  for (let i = 0; i < OUTPUTS.length; i++) store.coils[i] = cb[i] ? 1 : 0;
  store.holding[0] = stationReadHolding(view);

  const resp = handleRequest(pdu, store);

  // worker is the sole writer of coils/holding - flush back to SAB
  stationWriteCoils(view, Array.from(store.coils, (x) => !!x));
  stationWriteHolding(view, store.holding[0]);
  return resp;
}

// Forward only write-FC request frames to the main thread for the detector's
// network stream. An A4 read flood (FC2) is never forwarded, so the detector and
// main thread stay unflooded; the write rate is bounded (PLC poll + attacker).
const WRITE_FCS = new Set([5, 6, 15, 16]);
function tap({ srcPort, dstPort, bytes, pdu }) {
  if (!WRITE_FCS.has(pdu[0])) return;
  parentPort.postMessage({ type: 'frame', srcPort, dstPort, bytes: Uint8Array.from(bytes) });
}

const srv = await startModbusServer({ port: workerData.port, host: '127.0.0.1', handle, recorder, tap });
parentPort.postMessage({ type: 'ready', port: srv.port });

// Bounded per-source traffic summary for A1/A4 detection: one message per window
// whatever the flood size, so the detector sees read-based attacks without
// re-flooding main (write frames still go through `tap` individually).
const WINDOW_MS = 100;
const trafficTimer = setInterval(() => {
  parentPort.postMessage({ type: 'traffic', server: 'station', windowMs: WINDOW_MS, bySource: srv.drainTraffic() });
}, WINDOW_MS);

parentPort.on('message', async (msg) => {
  if (msg?.type === 'close') {
    clearInterval(trafficTimer);
    await srv.close();
    const pcap = recorder ? recorder.close() : null;
    parentPort.postMessage({ type: 'closed', pcap });
  } else if (msg?.type === 'pcapStatus') {
    parentPort.postMessage({ type: 'pcapStatus', count: recorder?.count ?? 0, capped: recorder?.capped ?? false });
  }
});
