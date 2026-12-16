// io-station.js - the remote I/O station (field level). A Modbus/TCP server
// that fronts the equipment model (web/src/plant/plant.js). It is the single
// point where field I/O lives:
//   - discrete inputs (FC2, read-only over the wire): the 15 %IX signals -
//     sensors come from the plant, buttons from the local operator panel.
//   - coils (FC1/FC5/FC15): the 7 %QX outputs. The master (PLC) writes them;
//     the plant uses MC_FWD / MC_REV / SOL_PUSH to move.
//   - holding register 0 (FC3/FC6/FC16): ALARM_CODE, written by the PLC.
// A master cannot write the sensor image: discrete inputs have no write code.
// No control logic here - the plant turns coils into motion and motion into
// sensor bits exactly as in stage 0.
import net from 'node:net';
import { INPUTS, OUTPUTS } from '../../plc/plc-bridge.js';
import { createPlant, TICK_MS } from '../../web/src/plant/plant.js';
import { splitAdus, parseAdu, handleRequest, buildAdu } from './modbus.js';

// Which of the 15 %IX inputs the plant drives; the rest are operator buttons.
const PLANT_INPUTS = new Set(['SEN_ENTRY', 'SEN_TYPE_B', 'SEN_DIVERT', 'LS_PUSH_EXT', 'LS_PUSH_RET', 'OL_OK']);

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
 * Create an I/O station around a plant. Does not listen until listen() is
 * called. `recorder` (optional) gets capture({ srcPort, dstPort, bytes }) for
 * every ADU in and out, for the pcap writer.
 */
export function createIoStation({ plant = createPlant(), recorder = null, host = '127.0.0.1' } = {}) {
  const operator = { ...OPERATOR_DEFAULTS };

  const store = {
    coils: new Uint8Array(OUTPUTS.length),
    discreteInputs: new Uint8Array(INPUTS.length),
    holding: new Uint16Array(1), // [0] = ALARM_CODE
    inputRegs: new Uint16Array(0),
    onCoilWrite: null,
    onRegisterWrite: null,
    syncInputs,
  };

  function syncInputs() {
    const sensors = plant.sensors();
    INPUTS.forEach((name, i) => {
      const v = PLANT_INPUTS.has(name) ? sensors[name] : operator[name];
      store.discreteInputs[i] = v ? 1 : 0;
    });
  }
  syncInputs();

  function latestCoils() {
    return { MC_FWD: !!store.coils[0], MC_REV: !!store.coils[1], SOL_PUSH: !!store.coils[2] };
  }

  /** Advance the plant one scan period (10 ms) using the coils last written. */
  function stepPlant() {
    plant.step(latestCoils());
    syncInputs();
  }

  let server = null;
  let listenPort = 0;
  const sockets = new Set();

  function listen(port) {
    return new Promise((resolve, reject) => {
      server = net.createServer((socket) => {
        socket.setNoDelay(true);
        sockets.add(socket);
        let buf = Buffer.alloc(0);
        const srcPort = socket.remotePort;
        socket.on('data', (chunk) => {
          buf = Buffer.concat([buf, chunk]);
          const { frames, rest, error } = splitAdus(buf);
          buf = rest;
          for (const adu of frames) {
            const { transactionId, protocolId, unitId, pdu } = parseAdu(adu);
            if (protocolId !== 0) continue;
            recorder?.capture({ srcPort, dstPort: listenPort, bytes: adu });
            const respPdu = handleRequest(pdu, store);
            const resp = buildAdu(transactionId, unitId, respPdu);
            recorder?.capture({ srcPort: listenPort, dstPort: srcPort, bytes: resp });
            socket.write(resp);
          }
          if (error) socket.destroy();
        });
        socket.on('error', () => {});
        socket.on('close', () => sockets.delete(socket));
      });
      server.on('error', reject);
      server.listen(port, host, () => {
        listenPort = server.address().port;
        resolve(listenPort);
      });
    });
  }

  function close() {
    for (const s of sockets) s.destroy();
    sockets.clear();
    return new Promise((resolve) => (server ? server.close(() => resolve()) : resolve()));
  }

  return {
    plant,
    store,
    get port() {
      return listenPort;
    },
    get connectionCount() {
      return sockets.size;
    },
    listen,
    close,
    stepPlant,
    syncInputs,
    tickMs: TICK_MS,
    /** Set one operator-panel input (not a plant signal). */
    setOperator(name, value) {
      if (!(name in OPERATOR_DEFAULTS)) throw new Error(`io-station: '${name}' is not an operator input`);
      operator[name] = !!value;
      syncInputs();
    },
    setOperators(values) {
      for (const [k, v] of Object.entries(values)) this.setOperator(k, v);
    },
    getOperator() {
      return { ...operator };
    },
    latestCoils,
    /** ALARM_CODE last written by the PLC into holding register 0. */
    get alarmCode() {
      return store.holding[0];
    },
  };
}
