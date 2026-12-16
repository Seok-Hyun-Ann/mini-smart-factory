// labels.js - the attack-label log. One row per attack run: start, end, the
// ATT&CK for ICS technique id, and the target. Written as a CSV on the same
// time axis as the process log and the pcap so a dataset can line them up.
//
// The label records *what the attacker did and when* - it is ground truth for
// the attack, not for the plant. The detector never reads it; only the dataset
// and any later evaluation do.
import fs from 'node:fs';

/**
 * @param {object} [opts]
 * @param {() => number} [opts.clock] - time source in ms. Defaults to wall
 *   clock; in test mode pass a virtual clock (e.g. () => plcState.timeMs) so
 *   labels share the process log's time axis.
 */
export function createLabelLog({ clock = () => Date.now() } = {}) {
  const rows = []; // { attackId, technique, target, tStartMs, tEndMs, note }

  return {
    /** Mark an attack as started; returns a handle to pass to end(). */
    start(attackId, technique, target = '', note = '') {
      const row = { attackId, technique, target, tStartMs: clock(), tEndMs: null, note };
      rows.push(row);
      return row;
    },
    /** Mark an attack row finished. */
    end(row, note) {
      if (!row) return;
      row.tEndMs = clock();
      if (note != null) row.note = note;
    },
    get rows() {
      return rows;
    },
    toCsv() {
      const head = 'attack_id,technique,target,t_start_ms,t_end_ms,note';
      const esc = (s) => {
        const v = String(s ?? '');
        return /[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
      };
      const lines = rows.map((r) =>
        [r.attackId, r.technique, r.target, r.tStartMs, r.tEndMs ?? '', esc(r.note)].join(','),
      );
      return [head, ...lines].join('\n') + '\n';
    },
    write(path) {
      fs.writeFileSync(path, this.toCsv());
      return { path, rows: rows.length };
    },
  };
}
