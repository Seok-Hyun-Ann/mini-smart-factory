// modbus-client.js - a minimal Modbus/TCP master (client). One outstanding
// transaction per call, matched by transaction id; late responses (arriving
// after a timeout) are dropped so a stale read is never accepted as fresh.
// Reassembles the stream by MBAP length.
import net from 'node:net';
import {
  FC,
  buildAdu,
  splitAdus,
  parseAdu,
  reqReadBits,
  reqReadRegisters,
  reqWriteMultipleCoils,
  reqWriteSingleCoil,
  reqWriteSingleRegister,
  reqWriteMultipleRegisters,
  parseReadBitsResponse,
  parseReadRegistersResponse,
  checkWriteResponse,
} from './modbus.js';

export function createMaster({ unitId = 1, defaultTimeoutMs = 1000, recorder = null, localPort: fixedLocalPort = 0 } = {}) {
  let socket = null;
  let buf = Buffer.alloc(0);
  let nextTid = 1;
  const pending = new Map(); // tid -> { resolve, reject, timer }
  let localPort = 0;
  let remotePort = 0;

  function connect(port, host = '127.0.0.1') {
    return new Promise((resolve, reject) => {
      const opts = { port, host };
      // A fixed source port gives the PLC a stable wire identity, so a detector
      // can allow coil writes only from the PLC (see ot/modbus-map.md).
      if (fixedLocalPort) {
        opts.localPort = fixedLocalPort;
        opts.localAddress = '127.0.0.1';
      }
      socket = net.connect(opts, () => {
        socket.setNoDelay(true);
        localPort = socket.localPort;
        remotePort = port;
        resolve();
      });
      socket.on('error', (e) => {
        if (pending.size === 0) reject(e);
        for (const [, p] of pending) {
          clearTimeout(p.timer);
          p.reject(e);
        }
        pending.clear();
      });
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        const { frames, rest } = splitAdus(buf);
        buf = rest;
        for (const adu of frames) {
          recorder?.capture({ srcPort: remotePort, dstPort: localPort, bytes: adu });
          const { transactionId, pdu } = parseAdu(adu);
          const p = pending.get(transactionId);
          if (!p) continue; // late or unknown: drop
          pending.delete(transactionId);
          clearTimeout(p.timer);
          p.resolve(pdu);
        }
      });
    });
  }

  function transact(pdu, timeoutMs) {
    return new Promise((resolve, reject) => {
      if (!socket || socket.destroyed) return reject(new Error('not connected'));
      const tid = nextTid;
      nextTid = (nextTid % 0xffff) + 1;
      const adu = buildAdu(tid, unitId, pdu);
      const timer = setTimeout(() => {
        pending.delete(tid); // drop a response that arrives later
        reject(new Error('modbus timeout'));
      }, timeoutMs ?? defaultTimeoutMs);
      pending.set(tid, { resolve, reject, timer });
      recorder?.capture({ srcPort: localPort, dstPort: remotePort, bytes: adu });
      socket.write(adu);
    });
  }

  function close() {
    for (const [, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new Error('closed'));
    }
    pending.clear();
    return new Promise((resolve) => {
      if (!socket || socket.destroyed) return resolve();
      socket.once('close', () => resolve());
      socket.end(() => socket.destroy());
    });
  }

  return {
    connect,
    close,
    get localPort() {
      return localPort;
    },
    async readDiscreteInputs(addr, qty, timeoutMs) {
      const pdu = await transact(reqReadBits(FC.READ_DISCRETE_INPUTS, addr, qty), timeoutMs);
      return parseReadBitsResponse(pdu, qty);
    },
    async readCoils(addr, qty, timeoutMs) {
      const pdu = await transact(reqReadBits(FC.READ_COILS, addr, qty), timeoutMs);
      return parseReadBitsResponse(pdu, qty);
    },
    async readHoldingRegisters(addr, qty, timeoutMs) {
      const pdu = await transact(reqReadRegisters(FC.READ_HOLDING_REGISTERS, addr, qty), timeoutMs);
      return parseReadRegistersResponse(pdu, qty);
    },
    async readInputRegisters(addr, qty, timeoutMs) {
      const pdu = await transact(reqReadRegisters(FC.READ_INPUT_REGISTERS, addr, qty), timeoutMs);
      return parseReadRegistersResponse(pdu, qty);
    },
    async writeMultipleCoils(addr, bools, timeoutMs) {
      checkWriteResponse(await transact(reqWriteMultipleCoils(addr, bools), timeoutMs));
    },
    async writeSingleCoil(addr, value, timeoutMs) {
      checkWriteResponse(await transact(reqWriteSingleCoil(addr, value), timeoutMs));
    },
    async writeSingleRegister(addr, value, timeoutMs) {
      checkWriteResponse(await transact(reqWriteSingleRegister(addr, value), timeoutMs));
    },
    async writeMultipleRegisters(addr, values, timeoutMs) {
      checkWriteResponse(await transact(reqWriteMultipleRegisters(addr, values), timeoutMs));
    },
  };
}
