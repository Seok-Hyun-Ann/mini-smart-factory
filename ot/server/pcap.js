// pcap.js - reconstructs a standard pcap from the Modbus ADUs that the station
// and master exchanged. The application layer is wrapped in synthetic
// Ethernet / IPv4 / TCP (port 502) with correct checksums and per-connection
// sequence numbers, so WSL `tcpdump -r` opens it as Modbus/TCP. These are
// REBUILT frames (no on-the-wire capture); README states this.
//
// Two recorders share one frame builder:
//   createPcapRecorder()         - buffers ADUs, write(path) at the end (tests).
//   createPcapStream({path,...})  - appends each frame to disk with a packet /
//                                   byte cap, for live capture under a flood.
import fs from 'node:fs';

const CLIENT_MAC = Buffer.from([0x02, 0, 0, 0, 0, 0x01]);
const SERVER_MAC = Buffer.from([0x02, 0, 0, 0, 0, 0x02]);
const CLIENT_IP = [127, 0, 0, 1];
const SERVER_IP = [127, 0, 0, 1];
const FLAG = { FIN: 1, SYN: 2, RST: 4, PSH: 8, ACK: 16 };

function ipChecksum(buf) {
  let sum = 0;
  const n = buf.length - (buf.length % 2);
  for (let i = 0; i < n; i += 2) sum += buf.readUInt16BE(i);
  if (buf.length % 2) sum += buf[buf.length - 1] << 8; // pad odd trailing byte
  while (sum >> 16) sum = (sum & 0xffff) + (sum >> 16);
  return ~sum & 0xffff;
}

/** 24-byte pcap global header, LINKTYPE_ETHERNET (1). */
export function pcapGlobalHeader() {
  const gh = Buffer.alloc(24);
  gh.writeUInt32LE(0xa1b2c3d4, 0);
  gh.writeUInt16LE(2, 4);
  gh.writeUInt16LE(4, 6);
  gh.writeUInt32LE(65535, 16);
  gh.writeUInt32LE(1, 20);
  return gh;
}

// Builds Ethernet/IPv4/TCP frames with a handshake and seq/ack per connection.
// serverPort is the listening port of the Modbus server being recorded (502 for
// the I/O station, 1502 for the PLC HMI) - it distinguishes client from server.
function createFramer(serverPort = 502) {
  const SERVER_PORT = serverPort;
  const conns = new Map(); // ephemeral port -> { cSeq, sSeq }

  function one(tMs, fromClient, srcPort, dstPort, flags, seq, ack, payload) {
    const srcMac = fromClient ? CLIENT_MAC : SERVER_MAC;
    const dstMac = fromClient ? SERVER_MAC : CLIENT_MAC;
    const srcIp = fromClient ? CLIENT_IP : SERVER_IP;
    const dstIp = fromClient ? SERVER_IP : CLIENT_IP;
    const eth = Buffer.concat([dstMac, srcMac, Buffer.from([0x08, 0x00])]);

    const tcp = Buffer.alloc(20 + payload.length);
    tcp.writeUInt16BE(srcPort, 0);
    tcp.writeUInt16BE(dstPort, 2);
    tcp.writeUInt32BE(seq >>> 0, 4);
    tcp.writeUInt32BE(ack >>> 0, 8);
    tcp.writeUInt8(0x50, 12);
    tcp.writeUInt8(flags, 13);
    tcp.writeUInt16BE(65535, 14);
    payload.copy(tcp, 20);

    const ip = Buffer.alloc(20);
    ip.writeUInt8(0x45, 0);
    ip.writeUInt16BE(20 + tcp.length, 2);
    ip.writeUInt8(64, 8);
    ip.writeUInt8(6, 9);
    Buffer.from(srcIp).copy(ip, 12);
    Buffer.from(dstIp).copy(ip, 16);
    ip.writeUInt16BE(ipChecksum(ip), 10);

    const pseudo = Buffer.alloc(12 + tcp.length);
    Buffer.from(srcIp).copy(pseudo, 0);
    Buffer.from(dstIp).copy(pseudo, 4);
    pseudo.writeUInt8(6, 9);
    pseudo.writeUInt16BE(tcp.length, 10);
    tcp.copy(pseudo, 12);
    tcp.writeUInt16BE(ipChecksum(pseudo), 16);

    const frame = Buffer.concat([eth, ip, tcp]);
    const ph = Buffer.alloc(16);
    ph.writeUInt32LE(Math.floor(tMs / 1000), 0);
    ph.writeUInt32LE((tMs % 1000) * 1000, 4);
    ph.writeUInt32LE(frame.length, 8);
    ph.writeUInt32LE(frame.length, 12);
    return Buffer.concat([ph, frame]);
  }

  // Returns the pcap records (handshake + data) for one ADU event.
  return function frame(ev) {
    const out = [];
    const fromClient = ev.dstPort === SERVER_PORT;
    const ephem = fromClient ? ev.srcPort : ev.dstPort;
    let c = conns.get(ephem);
    if (!c) {
      c = { cSeq: 1000, sSeq: 2000 };
      conns.set(ephem, c);
      out.push(one(ev.tMs, true, ephem, SERVER_PORT, FLAG.SYN, c.cSeq, 0, Buffer.alloc(0)));
      c.cSeq += 1;
      out.push(one(ev.tMs, false, SERVER_PORT, ephem, FLAG.SYN | FLAG.ACK, c.sSeq, c.cSeq, Buffer.alloc(0)));
      c.sSeq += 1;
      out.push(one(ev.tMs, true, ephem, SERVER_PORT, FLAG.ACK, c.cSeq, c.sSeq, Buffer.alloc(0)));
    }
    if (fromClient) {
      out.push(one(ev.tMs, true, ephem, SERVER_PORT, FLAG.PSH | FLAG.ACK, c.cSeq, c.sSeq, ev.bytes));
      c.cSeq += ev.bytes.length;
    } else {
      out.push(one(ev.tMs, false, SERVER_PORT, ephem, FLAG.PSH | FLAG.ACK, c.sSeq, c.cSeq, ev.bytes));
      c.sSeq += ev.bytes.length;
    }
    return out;
  };
}

/** Buffering recorder: collect ADUs, write(path) at the end. */
export function createPcapRecorder({ serverPort = 502 } = {}) {
  const events = [];
  return {
    capture({ srcPort, dstPort, bytes }) {
      events.push({ tMs: Date.now(), srcPort, dstPort, bytes: Buffer.from(bytes) });
    },
    get count() {
      return events.length;
    },
    write(path) {
      const framer = createFramer(serverPort);
      const out = [pcapGlobalHeader()];
      for (const ev of events) for (const rec of framer(ev)) out.push(rec);
      fs.writeFileSync(path, Buffer.concat(out));
      return { path, packets: (out.length - 1), adus: events.length };
    },
  };
}

/**
 * Streaming recorder: append each frame to disk immediately, stop after
 * maxPackets or maxBytes so a flood cannot exhaust memory or disk.
 */
export function createPcapStream({ path, serverPort = 502, maxPackets = 200000, maxBytes = 64 * 1024 * 1024 }) {
  const framer = createFramer(serverPort);
  const fd = fs.openSync(path, 'w');
  fs.writeSync(fd, pcapGlobalHeader());
  let packets = 0;
  let bytes = 0;
  let capped = false;
  let adus = 0;
  return {
    capture({ srcPort, dstPort, bytes: b }) {
      if (capped) return;
      adus++;
      for (const rec of framer({ tMs: Date.now(), srcPort, dstPort, bytes: Buffer.from(b) })) {
        if (packets >= maxPackets || bytes >= maxBytes) {
          capped = true;
          return;
        }
        fs.writeSync(fd, rec);
        packets++;
        bytes += rec.length;
      }
    },
    get count() {
      return adus;
    },
    get capped() {
      return capped;
    },
    close() {
      fs.closeSync(fd);
      return { path, packets, bytes, capped };
    },
  };
}
