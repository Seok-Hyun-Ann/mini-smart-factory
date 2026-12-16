// mb-worker-common.js - TCP framing + dispatch for a Modbus server that runs
// ALONE in a worker thread, so a request flood against it saturates only this
// thread and never the physics / scan loop on the main thread.
import net from 'node:net';
import { splitAdus, parseAdu, buildAdu } from './modbus.js';

/**
 * Start a Modbus/TCP server. `handle(pdu, meta)` returns a response PDU buffer.
 * `recorder` (optional) gets capture({ srcPort, dstPort, bytes }) per ADU.
 * Resolves with { port, close, connectionCount }.
 */
export function startModbusServer({ port, host = '127.0.0.1', handle, recorder = null, tap = null }) {
  const sockets = new Set();
  let server;
  let requests = 0; // total requests handled
  // Per-source traffic accounting for read-based detection (A1 scan / A4 / A5).
  // One bounded summary per window (drainTraffic), so a flood never re-floods the
  // main thread with per-frame messages. Keyed by source port, reset on drain.
  const traffic = new Map();
  function account(srcPort, pdu, respPdu) {
    let s = traffic.get(srcPort);
    if (!s) { s = { req: 0, reads: 0, writes: 0, readAddrs: new Set(), exceptions: 0 }; traffic.set(srcPort, s); }
    s.req++;
    const fc = pdu[0];
    if (fc >= 1 && fc <= 4) { s.reads++; try { s.readAddrs.add(pdu.readUInt16BE(1)); } catch { /* short pdu */ } }
    else if (fc === 5 || fc === 6 || fc === 15 || fc === 16) s.writes++;
    if (respPdu && (respPdu[0] & 0x80)) s.exceptions++;
  }

  return new Promise((resolve, reject) => {
    server = net.createServer((socket) => {
      socket.setNoDelay(true);
      sockets.add(socket);
      const srcPort = socket.remotePort;
      let buf = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        const { frames, rest, error } = splitAdus(buf);
        buf = rest;
        for (const adu of frames) {
          const listenPort = server.address().port;
          const { transactionId, protocolId, unitId, pdu } = parseAdu(adu);
          // Modbus/TCP: protocolId must be 0. Drop a frame that isn't Modbus.
          if (protocolId !== 0) continue;
          requests++;
          recorder?.capture({ srcPort, dstPort: listenPort, bytes: adu });
          tap?.({ srcPort, dstPort: listenPort, bytes: adu, pdu });
          const respPdu = handle(pdu, { srcPort });
          account(srcPort, pdu, respPdu);
          const resp = buildAdu(transactionId, unitId, respPdu);
          recorder?.capture({ srcPort: listenPort, dstPort: srcPort, bytes: resp });
          socket.write(resp);
        }
        // A frame declared an out-of-range MBAP length: the stream can no longer
        // be resynchronised, so drop the connection instead of buffering junk.
        if (error) socket.destroy();
      });
      socket.on('error', () => {});
      socket.on('close', () => sockets.delete(socket));
    });
    server.on('error', reject);
    server.listen(port, host, () => {
      resolve({
        port: server.address().port,
        get connectionCount() {
          return sockets.size;
        },
        get requestCount() {
          return requests;
        },
        // Bounded per-source summary for the last window; resets the counters.
        // { [srcPort]: { req, reads, writes, distinctReadAddrs, exceptions } }
        drainTraffic() {
          const bySource = {};
          for (const [p, s] of traffic) {
            bySource[p] = { req: s.req, reads: s.reads, writes: s.writes, distinctReadAddrs: s.readAddrs.size, exceptions: s.exceptions };
          }
          traffic.clear();
          return bySource;
        },
        close() {
          for (const s of sockets) s.destroy();
          sockets.clear();
          return new Promise((r) => server.close(() => r()));
        },
      });
    });
  });
}
