// modbus.js - Modbus/TCP wire codec (MBAP header + PDU) and a server-side
// request dispatcher. Standard function codes only: 1, 2, 3, 4, 5, 6, 15, 16.
// No sockets, no timers, no factory knowledge here - pure bytes in, bytes out.
//
// Frame:  [ transactionId(2) | protocolId(2)=0 | length(2) | unitId(1) | PDU ]
//   PDU = functionCode(1) + data...   length = unitId + PDU byte count.

export const FC = Object.freeze({
  READ_COILS: 1,
  READ_DISCRETE_INPUTS: 2,
  READ_HOLDING_REGISTERS: 3,
  READ_INPUT_REGISTERS: 4,
  WRITE_SINGLE_COIL: 5,
  WRITE_SINGLE_REGISTER: 6,
  WRITE_MULTIPLE_COILS: 15,
  WRITE_MULTIPLE_REGISTERS: 16,
});

export const EXCEPTION = Object.freeze({
  ILLEGAL_FUNCTION: 1,
  ILLEGAL_DATA_ADDRESS: 2,
  ILLEGAL_DATA_VALUE: 3,
  SERVER_FAILURE: 4,
});

export const MBAP_LEN = 7;

/** Build a full ADU (MBAP + PDU) from a PDU buffer. */
export function buildAdu(transactionId, unitId, pdu) {
  const head = Buffer.alloc(MBAP_LEN);
  head.writeUInt16BE(transactionId & 0xffff, 0);
  head.writeUInt16BE(0, 2); // protocol id
  head.writeUInt16BE(pdu.length + 1, 4); // length = unitId + PDU
  head.writeUInt8(unitId & 0xff, 6);
  return Buffer.concat([head, pdu]);
}

// A Modbus/TCP length field counts unitId(1) + PDU(<=253), so it is 2..254.
// Anything larger is malformed; reject it instead of buffering, so a bogus
// huge length cannot make the server hold a large frame (A4 robustness).
const MAX_MBAP_LEN = 254;

/**
 * Split a byte stream into complete ADUs by the MBAP length field.
 * One TCP 'data' event is not one ADU: returns { frames, rest, error }.
 * error is set if a frame declares an out-of-range length - the caller should
 * drop the connection, since the stream can no longer be resynchronised.
 */
export function splitAdus(buf) {
  const frames = [];
  let off = 0;
  let error = null;
  while (buf.length - off >= MBAP_LEN) {
    const len = buf.readUInt16BE(off + 4); // unitId + PDU
    if (len < 2 || len > MAX_MBAP_LEN) {
      error = 'bad MBAP length';
      break;
    }
    const total = 6 + len; // bytes after the length field start at offset 6
    if (buf.length - off < total) break;
    frames.push(buf.subarray(off, off + total));
    off += total;
  }
  return { frames, rest: buf.subarray(off), error };
}

/** Parse an ADU into { transactionId, protocolId, unitId, pdu }. */
export function parseAdu(adu) {
  return {
    transactionId: adu.readUInt16BE(0),
    protocolId: adu.readUInt16BE(2),
    unitId: adu.readUInt8(6),
    pdu: adu.subarray(MBAP_LEN),
  };
}

// --- PDU builders for a master (client) ---

export function reqReadBits(fc, addr, qty) {
  const pdu = Buffer.alloc(5);
  pdu.writeUInt8(fc, 0);
  pdu.writeUInt16BE(addr, 1);
  pdu.writeUInt16BE(qty, 3);
  return pdu;
}

export function reqReadRegisters(fc, addr, qty) {
  return reqReadBits(fc, addr, qty); // same layout
}

export function reqWriteSingleCoil(addr, value) {
  const pdu = Buffer.alloc(5);
  pdu.writeUInt8(FC.WRITE_SINGLE_COIL, 0);
  pdu.writeUInt16BE(addr, 1);
  pdu.writeUInt16BE(value ? 0xff00 : 0x0000, 3);
  return pdu;
}

export function reqWriteSingleRegister(addr, value) {
  const pdu = Buffer.alloc(5);
  pdu.writeUInt8(FC.WRITE_SINGLE_REGISTER, 0);
  pdu.writeUInt16BE(addr, 1);
  pdu.writeUInt16BE(value & 0xffff, 3);
  return pdu;
}

export function reqWriteMultipleCoils(addr, bools) {
  const nBytes = Math.ceil(bools.length / 8);
  const pdu = Buffer.alloc(6 + nBytes);
  pdu.writeUInt8(FC.WRITE_MULTIPLE_COILS, 0);
  pdu.writeUInt16BE(addr, 1);
  pdu.writeUInt16BE(bools.length, 3);
  pdu.writeUInt8(nBytes, 5);
  bools.forEach((b, i) => {
    if (b) pdu[6 + (i >> 3)] |= 1 << (i & 7);
  });
  return pdu;
}

export function reqWriteMultipleRegisters(addr, values) {
  const pdu = Buffer.alloc(6 + values.length * 2);
  pdu.writeUInt8(FC.WRITE_MULTIPLE_REGISTERS, 0);
  pdu.writeUInt16BE(addr, 1);
  pdu.writeUInt16BE(values.length, 3);
  pdu.writeUInt8(values.length * 2, 5);
  values.forEach((v, i) => pdu.writeUInt16BE(v & 0xffff, 6 + i * 2));
  return pdu;
}

/** Decode a bit-read response (FC1/FC2) PDU into a bool[] of length qty. */
export function parseReadBitsResponse(pdu, qty) {
  if (pdu[0] & 0x80) throw new ModbusException(pdu[0] & 0x7f, pdu[1]);
  const byteCount = pdu.readUInt8(1);
  const out = [];
  for (let i = 0; i < qty; i++) out.push(((pdu[2 + (i >> 3)] >> (i & 7)) & 1) === 1);
  void byteCount;
  return out;
}

/** Decode a register-read response (FC3/FC4) PDU into a number[] of length qty. */
export function parseReadRegistersResponse(pdu, qty) {
  if (pdu[0] & 0x80) throw new ModbusException(pdu[0] & 0x7f, pdu[1]);
  const out = [];
  for (let i = 0; i < qty; i++) out.push(pdu.readUInt16BE(2 + i * 2));
  return out;
}

/** Throw if a write response carries an exception. */
export function checkWriteResponse(pdu) {
  if (pdu[0] & 0x80) throw new ModbusException(pdu[0] & 0x7f, pdu[1]);
}

export class ModbusException extends Error {
  constructor(fc, code) {
    super(`modbus exception fc=${fc} code=${code}`);
    this.fc = fc;
    this.code = code;
  }
}

// --- server-side dispatch ---

function exceptionPdu(fc, code) {
  const pdu = Buffer.alloc(2);
  pdu.writeUInt8((fc | 0x80) & 0xff, 0);
  pdu.writeUInt8(code, 1);
  return pdu;
}

function bitsToBytes(bits) {
  const nBytes = Math.ceil(bits.length / 8);
  const buf = Buffer.alloc(nBytes);
  bits.forEach((b, i) => {
    if (b) buf[i >> 3] |= 1 << (i & 7);
  });
  return buf;
}

/**
 * Handle one request PDU against a store and return a response PDU.
 * store: { coils, discreteInputs, holding, inputRegs } (coils/discreteInputs are
 * Uint8Array of 0/1; holding/inputRegs are Uint16Array), plus optional
 * onCoilWrite(addr, bools) and onRegisterWrite(addr, values) hooks and a
 * syncInputs() called before a read of discrete inputs.
 */
export function handleRequest(pdu, store) {
  const fc = pdu.readUInt8(0);
  try {
    switch (fc) {
      case FC.READ_COILS:
      case FC.READ_DISCRETE_INPUTS: {
        const addr = pdu.readUInt16BE(1);
        const qty = pdu.readUInt16BE(3);
        if (qty < 1 || qty > 2000) return exceptionPdu(fc, EXCEPTION.ILLEGAL_DATA_VALUE);
        const table = fc === FC.READ_COILS ? store.coils : store.discreteInputs;
        if (fc === FC.READ_DISCRETE_INPUTS && store.syncInputs) store.syncInputs();
        if (addr + qty > table.length) return exceptionPdu(fc, EXCEPTION.ILLEGAL_DATA_ADDRESS);
        const bits = [];
        for (let i = 0; i < qty; i++) bits.push(table[addr + i] !== 0);
        const body = bitsToBytes(bits);
        return Buffer.concat([Buffer.from([fc, body.length]), body]);
      }
      case FC.READ_HOLDING_REGISTERS:
      case FC.READ_INPUT_REGISTERS: {
        const addr = pdu.readUInt16BE(1);
        const qty = pdu.readUInt16BE(3);
        if (qty < 1 || qty > 125) return exceptionPdu(fc, EXCEPTION.ILLEGAL_DATA_VALUE);
        const table = fc === FC.READ_HOLDING_REGISTERS ? store.holding : store.inputRegs;
        if (addr + qty > table.length) return exceptionPdu(fc, EXCEPTION.ILLEGAL_DATA_ADDRESS);
        const body = Buffer.alloc(qty * 2);
        for (let i = 0; i < qty; i++) body.writeUInt16BE(table[addr + i], i * 2);
        return Buffer.concat([Buffer.from([fc, body.length]), body]);
      }
      case FC.WRITE_SINGLE_COIL: {
        const addr = pdu.readUInt16BE(1);
        const raw = pdu.readUInt16BE(3);
        if (raw !== 0x0000 && raw !== 0xff00) return exceptionPdu(fc, EXCEPTION.ILLEGAL_DATA_VALUE);
        if (addr >= store.coils.length) return exceptionPdu(fc, EXCEPTION.ILLEGAL_DATA_ADDRESS);
        const val = raw === 0xff00;
        store.coils[addr] = val ? 1 : 0;
        store.onCoilWrite?.(addr, [val]);
        return pdu.subarray(0, 5); // echo request
      }
      case FC.WRITE_SINGLE_REGISTER: {
        const addr = pdu.readUInt16BE(1);
        const val = pdu.readUInt16BE(3);
        if (addr >= store.holding.length) return exceptionPdu(fc, EXCEPTION.ILLEGAL_DATA_ADDRESS);
        store.holding[addr] = val;
        store.onRegisterWrite?.(addr, [val]);
        return pdu.subarray(0, 5);
      }
      case FC.WRITE_MULTIPLE_COILS: {
        const addr = pdu.readUInt16BE(1);
        const qty = pdu.readUInt16BE(3);
        if (qty < 1 || qty > 1968) return exceptionPdu(fc, EXCEPTION.ILLEGAL_DATA_VALUE);
        // Declared byte count must match qty and the bytes must actually be
        // present, or a truncated frame would silently read as all-zero coils.
        const coilBytes = pdu.readUInt8(5);
        if (coilBytes !== Math.ceil(qty / 8) || pdu.length < 6 + coilBytes) {
          return exceptionPdu(fc, EXCEPTION.ILLEGAL_DATA_VALUE);
        }
        if (addr + qty > store.coils.length) return exceptionPdu(fc, EXCEPTION.ILLEGAL_DATA_ADDRESS);
        const bools = [];
        for (let i = 0; i < qty; i++) {
          const b = ((pdu[6 + (i >> 3)] >> (i & 7)) & 1) === 1;
          bools.push(b);
          store.coils[addr + i] = b ? 1 : 0;
        }
        store.onCoilWrite?.(addr, bools);
        const resp = Buffer.alloc(5);
        resp.writeUInt8(fc, 0);
        resp.writeUInt16BE(addr, 1);
        resp.writeUInt16BE(qty, 3);
        return resp;
      }
      case FC.WRITE_MULTIPLE_REGISTERS: {
        const addr = pdu.readUInt16BE(1);
        const qty = pdu.readUInt16BE(3);
        if (qty < 1 || qty > 123) return exceptionPdu(fc, EXCEPTION.ILLEGAL_DATA_VALUE);
        const regBytes = pdu.readUInt8(5);
        if (regBytes !== qty * 2 || pdu.length < 6 + regBytes) {
          return exceptionPdu(fc, EXCEPTION.ILLEGAL_DATA_VALUE);
        }
        if (addr + qty > store.holding.length) return exceptionPdu(fc, EXCEPTION.ILLEGAL_DATA_ADDRESS);
        const values = [];
        for (let i = 0; i < qty; i++) {
          const v = pdu.readUInt16BE(6 + i * 2);
          values.push(v);
          store.holding[addr + i] = v;
        }
        store.onRegisterWrite?.(addr, values);
        const resp = Buffer.alloc(5);
        resp.writeUInt8(fc, 0);
        resp.writeUInt16BE(addr, 1);
        resp.writeUInt16BE(qty, 3);
        return resp;
      }
      default:
        return exceptionPdu(fc, EXCEPTION.ILLEGAL_FUNCTION);
    }
  } catch {
    return exceptionPdu(fc, EXCEPTION.SERVER_FAILURE);
  }
}
