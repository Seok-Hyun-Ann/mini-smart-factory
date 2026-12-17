// baseline.mjs - measure normal-operation ranges from one normal capture, for
// prompt v2. Slides a window over the part of the capture where the line is
// running (STATE=1) and records min/max of the window features.
//
//   node ot/llm/baseline.mjs --dir dataset/normal-... [--out ot/llm/baseline-v2.json]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCapture, buildWindowV2, PLC_SOURCE_PORT } from './features-v2.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1]]] : a), []));
const dir = path.resolve(args.dir);
const WINDOW_MS = Number(args['window-ms'] ?? 2000);
const STEP_MS = Number(args['step-ms'] ?? 250);
const OUT = path.resolve(args.out ?? path.join(here, 'baseline-v2.json'));

const cap = loadCapture(dir);
const run = cap.rows.filter((r) => r.STATE === 1);
const tA = run[0].wallMs, tB = run[run.length - 1].wallMs;
const range = () => ({ min: Infinity, max: -Infinity });
const put = (o, v) => { o.min = Math.min(o.min, v); o.max = Math.max(o.max, v); };
const stats = {
  plcRequests: range(), plcFc2: range(), plcFc6: range(), plcFc15: range(), otherSources: range(),
  pusherExtendedWhileNotCommanded: range(), pusherNotExtendedWhileCommanded: range(), pusherBothLimitSwitchesOff: range(),
  msFieldDiffersFromPlcCommand: range(),
};
let windows = 0;
for (let t0 = tA; t0 + WINDOW_MS <= tB; t0 += STEP_MS) {
  const f = buildWindowV2(cap, t0, WINDOW_MS);
  const plc = f.traffic.bySource[PLC_SOURCE_PORT] ?? { requests: 0, functionCodes: {} };
  put(stats.plcRequests, plc.requests);
  put(stats.plcFc2, plc.functionCodes[2] ?? 0);
  put(stats.plcFc6, plc.functionCodes[6] ?? 0);
  put(stats.plcFc15, plc.functionCodes[15] ?? 0);
  put(stats.otherSources, f.traffic.sources - (f.traffic.bySource[PLC_SOURCE_PORT] ? 1 : 0));
  for (const k of ['pusherExtendedWhileNotCommanded', 'pusherNotExtendedWhileCommanded', 'pusherBothLimitSwitchesOff']) put(stats[k], f.processConsistency[k]);
  put(stats.msFieldDiffersFromPlcCommand, Math.max(...Object.values(f.fieldCoils.msFieldDiffersFromPlcCommand)));
  windows++;
}
if (!windows) throw new Error('no running window in the capture');
const baseline = { capture: path.basename(dir), windowMs: WINDOW_MS, stepMs: STEP_MS, windows, ranges: stats };
fs.writeFileSync(OUT, JSON.stringify(baseline, null, 2) + '\n');
console.log(JSON.stringify(baseline, null, 2));
