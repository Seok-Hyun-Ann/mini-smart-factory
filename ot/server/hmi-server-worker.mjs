// hmi-server-worker.mjs - the PLC's read-only HMI server on :1502, running
// ALONE in a worker thread. Exposes the PLC status the HMI / 3D panel reads.
// A read flood here (A5, Denial of View) saturates only this thread; the scan
// on the PLC main thread keeps running (the factory keeps moving).
//
// FC2 Discrete Inputs: 0..14 = PLC input image, 15..21 = PLC outputs.
// FC4 Input Registers: 0 STATE, 1 CNT_A, 2 CNT_B, 3 ALARM_CODE, 4 scans low,
//   5 scans high, 6 readFails, 7 staleMs, 8 maxStaleMs, 9 lastLatencyMs
//   (6..9 = PLC :502 poll health, for the view's link indicator).
// No write function code is accepted (read-only).
import { parentPort, workerData } from 'node:worker_threads';
import { handleRequest } from './modbus.js';
import { startModbusServer } from './mb-worker-common.js';
import { createPcapStream } from './pcap.js';
import { plcReadTags, plcReadLink } from './shm.js';

const view = new Int32Array(workerData.sab);
// A5 (Denial of View) targets this :1502 server; an optional recorder reconstructs
// the flood pcap, framed on this server's own port (not 502).
const recorder = workerData.pcapPath
  ? createPcapStream({ path: workerData.pcapPath, serverPort: workerData.port, maxPackets: workerData.pcapMaxPackets ?? 200000 })
  : null;

const store = {
  coils: new Uint8Array(0), // no writable coils -> write FCs return illegal address
  discreteInputs: new Uint8Array(22),
  holding: new Uint16Array(0),
  inputRegs: new Uint16Array(10),
};

function handle(pdu) {
  const t = plcReadTags(view);
  for (let i = 0; i < 15; i++) store.discreteInputs[i] = t.inputs15[i] ? 1 : 0;
  for (let i = 0; i < 7; i++) store.discreteInputs[15 + i] = t.outputs7[i] ? 1 : 0;
  store.inputRegs[0] = t.STATE & 0xffff;
  store.inputRegs[1] = t.CNT_A & 0xffff;
  store.inputRegs[2] = t.CNT_B & 0xffff;
  store.inputRegs[3] = t.ALARM_CODE & 0xffff;
  store.inputRegs[4] = t.scans & 0xffff;
  store.inputRegs[5] = (t.scans >>> 16) & 0xffff;
  const link = plcReadLink(view);
  store.inputRegs[6] = link.readFails;
  store.inputRegs[7] = link.staleMs;
  store.inputRegs[8] = link.maxStaleMs;
  store.inputRegs[9] = link.lastLatencyMs;
  return handleRequest(pdu, store);
}

const srv = await startModbusServer({ port: workerData.port, host: '127.0.0.1', handle, recorder });
parentPort.postMessage({ type: 'ready', port: srv.port });

// Per-source traffic summary for A5 detection (read flood of :1502). Posted to
// the PLC main, which relays it to the station detector over launcher IPC - a
// path independent of the flooded Modbus channel, so it survives the A5 flood.
const WINDOW_MS = 100;
const trafficTimer = setInterval(() => {
  parentPort.postMessage({ type: 'traffic', server: 'hmi', windowMs: WINDOW_MS, bySource: srv.drainTraffic() });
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
