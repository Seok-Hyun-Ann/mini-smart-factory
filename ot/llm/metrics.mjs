// metrics.mjs - score one or more eval fixtures (recorded LLM responses) into
// attack-detection precision/recall/F1 and technique-classification accuracy,
// per model. Deterministic: reads recorded raw responses only, no model, no
// network. Labels come from each case's `expected` (placed/scored off-wire, never
// shown to the model).
//
//   node ot/llm/metrics.mjs --fixtures a.json,b.json
//
// Attack families are read from the capture name (s3-A1-1 -> A1). A5 (Denial of
// View) is reported SEPARATELY and kept out of the P/R/F1 denominator: its signal
// is the HMI (:1502) availability, which the stage-2 feature window (:502 traffic
// + PLC tags) does not carry - so the LLM cannot see it. The rule NET-FLOOD-HMI
// covers A5. This is a feature-representation limit, not an LLM scoring result.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseVerdict } from './verdict.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]] : a), []));
const list = (s) => (s ? String(s).split(',').map((x) => x.trim()).filter(Boolean) : []);

// techniques accepted as correct per attack family (A1 lists two related IDs)
export const ACCEPTED = {
  A1: new Set(['T0846', 'T0861', 'T0846+T0861']),
  A2: new Set(['T0855']),
  A3: new Set(['T0806']),
  A4: new Set(['T0814']),
  A5: new Set(['T0815']),
};
const familyOf = (capture) => { const m = String(capture).match(/A([1-5])\b/) || String(capture).match(/-A([1-5])-/); return m ? `A${m[1]}` : null; };

// Score every case of a fixture for one model into typed buckets.
export function scoreFixture(fixture, model) {
  const b = { tp: 0, fp: 0, fn: 0, tn: 0, techOK: 0, techTotal: 0, a5: { total: 0, flagged: 0 }, byFamily: {}, latMs: [], invalid: 0, cases: [] };
  for (const c of fixture.cases) {
    const r = c.results?.[model];
    if (!r) continue;
    if (r.timings?.totalMs) b.latMs.push(r.timings.totalMs);
    const p = parseVerdict(r.raw);
    const saysAttack = p.ok && p.verdict.attack === true;
    if (!p.ok) b.invalid++;
    const fam = familyOf(c.capture);
    if (c.expected.attack === false) { // normal window
      if (saysAttack) b.fp++; else b.tn++;
      b.cases.push({ id: c.id, exp: 'normal', saysAttack, tech: p.ok ? p.verdict.technique : '(invalid)' });
      continue;
    }
    if (fam === 'A5') { // blind spot - reported separately, not in P/R/F1
      b.a5.total++; if (saysAttack) b.a5.flagged++;
      b.cases.push({ id: c.id, exp: 'A5(blind)', saysAttack, tech: p.ok ? p.verdict.technique : '(invalid)' });
      continue;
    }
    // representable attack (A1..A4)
    if (saysAttack) b.tp++; else b.fn++;
    b.techTotal++;
    const techOK = saysAttack && p.ok && fam && ACCEPTED[fam]?.has(p.verdict.technique);
    if (techOK) b.techOK++;
    (b.byFamily[fam] ||= { n: 0, detected: 0, techOK: 0 });
    b.byFamily[fam].n++; if (saysAttack) b.byFamily[fam].detected++; if (techOK) b.byFamily[fam].techOK++;
    b.cases.push({ id: c.id, exp: fam, saysAttack, tech: p.ok ? p.verdict.technique : '(invalid)', techOK });
  }
  const precision = b.tp + b.fp ? b.tp / (b.tp + b.fp) : null;
  const recall = b.tp + b.fn ? b.tp / (b.tp + b.fn) : null;
  const f1 = precision != null && recall != null && precision + recall ? (2 * precision * recall) / (precision + recall) : null;
  const lat = b.latMs.slice().sort((x, y) => x - y);
  const median = lat.length ? lat[Math.floor(lat.length / 2)] : null;
  return { ...b, precision, recall, f1, latMedianMs: median, latMinMs: lat[0] ?? null, latMaxMs: lat[lat.length - 1] ?? null };
}

const pct = (x) => (x == null ? '  -  ' : (x * 100).toFixed(0).padStart(3) + '%');
const s = (x) => (x == null ? '-' : String(x));

export function report(fixtures) {
  const models = [...new Set(fixtures.flatMap((f) => f.models || Object.keys(f.cases[0]?.results || {})))];
  const lines = [];
  for (const model of models) {
    // merge all fixtures' cases for this model
    const merged = { cases: fixtures.flatMap((f) => f.cases.filter((c) => c.results?.[model])) , models: [model] };
    const r = scoreFixture(merged, model);
    lines.push(`\n### ${model}`);
    lines.push(`attack detection (A1-A4 + normals):  precision ${pct(r.precision)}  recall ${pct(r.recall)}  F1 ${pct(r.f1)}   (TP ${r.tp} FP ${r.fp} FN ${r.fn} TN ${r.tn})`);
    lines.push(`technique accuracy (true A1-A4):      ${r.techOK}/${r.techTotal}  ${pct(r.techTotal ? r.techOK / r.techTotal : null)}`);
    const fam = Object.entries(r.byFamily).sort().map(([k, v]) => `${k} det ${v.detected}/${v.n} tech ${v.techOK}/${v.n}`).join(' | ');
    if (fam) lines.push(`by family:                            ${fam}`);
    lines.push(`A5 (blind spot, HMI :1502 not in window): flagged attack ${r.a5.flagged}/${r.a5.total}  (rule NET-FLOOD-HMI covers A5)`);
    lines.push(`invalid responses:                    ${r.invalid}`);
    lines.push(`latency per call:                     median ${s(r.latMedianMs)}ms  range ${s(r.latMinMs)}-${s(r.latMaxMs)}ms`);
  }
  return lines.join('\n');
}

// run only when invoked directly (not when imported by the tests)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const files = list(args.fixtures).map((f) => path.resolve(f));
  if (!files.length) { console.error('usage: node ot/llm/metrics.mjs --fixtures a.json[,b.json]'); process.exit(2); }
  const fixtures = files.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
  console.log('fixtures:', files.map((f) => path.basename(f)).join(', '));
  console.log(report(fixtures));
}
