// process-log.js - process log of PLC tags only (no plant ground truth), one
// row per sample interval. the attacker node writes the attack-label CSV on the same
// wall-clock axis. Columns are a sensible default.
import fs from 'node:fs';
import { INPUTS, OUTPUTS } from '../../plc/plc-bridge.js';

// wallMs = epoch ms (same axis as the pcap frame timestamps); tMs = PLC time.
const COLUMNS = ['wallMs', 'tMs', 'STATE', 'CNT_A', 'CNT_B', 'ALARM_CODE', ...OUTPUTS, ...INPUTS];

/** Open a CSV sink. row({ tMs, STATE, CNT_A, CNT_B, ALARM_CODE, outputs:{}, inputs:{} }). */
export function createProcessLog(path) {
  const fd = fs.openSync(path, 'w');
  fs.writeSync(fd, COLUMNS.join(',') + '\n');
  let rows = 0;
  return {
    get columns() {
      return COLUMNS.slice();
    },
    get count() {
      return rows;
    },
    row({ tMs, STATE, CNT_A, CNT_B, ALARM_CODE, outputs = {}, inputs = {} }) {
      const cells = [Date.now(), tMs, STATE, CNT_A, CNT_B, ALARM_CODE];
      for (const n of OUTPUTS) cells.push(outputs[n] ? 1 : 0);
      for (const n of INPUTS) cells.push(inputs[n] ? 1 : 0);
      fs.writeSync(fd, cells.join(',') + '\n');
      rows++;
    },
    close() {
      fs.closeSync(fd);
      return { path, rows };
    },
  };
}
