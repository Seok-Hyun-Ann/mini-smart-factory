// eval-ext.mjs - stage-2 generalization evaluation, separate from eval-v2.json.
// Reuses the frozen prompt v2, baseline v2, features v2 and verdict validator.
//   - busy-normal captures: pick the 2 s window with the most pusher/coil
//     activity while the line runs legitimately (a hard negative). Expected: not
//     attack. This probes false positives beyond the "easy" idle windows.
//   - variant attack captures: 2 s window starting 1 s into the labelled attack.
//     Expected technique comes from labels.csv (never shown to the model).
// labels.csv is read only to place/score windows; it never reaches a model.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCapture, buildWindowV2 } from './features-v2.js';
import { SYSTEM, buildPrompt, PROMPT_VERSION, BASELINE } from './prompt-v2.js';
import { parseVerdict } from './verdict.js';
import { createOllamaClient } from './ollama-v2.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : true]] : a), []));
const WINDOW_MS = 2000;
const list = (s) => (s ? String(s).split(',').map((x) => x.trim()).filter(Boolean) : []);
const OUT = path.resolve(args.out);
const MODELS = list(args.models ?? 'qwen2.5:7b-instruct');

function readLabels(dir) {
  const [, ...lines] = fs.readFileSync(path.join(dir, 'labels.csv'), 'utf8').trim().split(/\r?\n/);
  return lines.filter(Boolean).map((l) => { const c = l.split(','); return { technique: c[1], t0: Number(c[3]), t1: Number(c[4]) }; });
}
const expectedFor = (labels, t0, t1) => { const h = labels.find((l) => l.t0 < t1 && l.t1 > t0); return h ? { attack: true, technique: h.technique } : { attack: false, technique: null }; };

const caps = new Map();
const cap = (d) => { if (!caps.has(d)) caps.set(d, loadCapture(d)); return caps.get(d); };

// busiest legitimate window: most samples with the pusher commanded or extended
function pickBusyWindow(dir) {
  const rows = cap(dir).rows.filter((r) => r.STATE === 1);
  const tA = rows[0].wallMs, tB = rows[rows.length - 1].wallMs;
  let best = { t0: tA, score: -1 };
  for (let t0 = tA; t0 + WINDOW_MS <= tB; t0 += 250) {
    const w = rows.filter((r) => r.wallMs >= t0 && r.wallMs < t0 + WINDOW_MS);
    const score = w.filter((r) => r.SOL_PUSH).length + w.filter((r) => r.LS_PUSH_EXT).length + new Set(w.map((r) => r.CNT_B)).size;
    if (score > best.score) best = { t0, score };
  }
  return best.t0;
}

const windows = [];
for (const d of list(args['busy-normal-dirs']).map((x) => path.resolve(x))) windows.push({ id: `busy-normal/${path.basename(d)}`, group: 'busy-normal', dir: d, t0: pickBusyWindow(d) });
for (const d of list(args['attack-dirs']).map((x) => path.resolve(x))) { const lab = readLabels(d); windows.push({ id: `variant/${path.basename(d)}/attack`, group: 'variant', dir: d, t0: lab[0].t0 + 1000 }); }

const cases = windows.map((w) => {
  const features = buildWindowV2(cap(w.dir), w.t0, WINDOW_MS);
  return { id: w.id, group: w.group, capture: path.basename(w.dir), window: { t0: w.t0, t1: w.t0 + WINDOW_MS }, features, prompt: buildPrompt(features), expected: expectedFor(readLabels(w.dir), w.t0, w.t0 + WINDOW_MS), results: {} };
});

// Optional: dump exactly what each model receives (system + per-window prompt), for review.
if (args['prompt-log']) {
  const log = ['=== SYSTEM ===', SYSTEM, ...cases.flatMap((c) => [`\n=== PROMPT ${cases.indexOf(c) + 1} ===`, c.prompt])].join('\n');
  fs.writeFileSync(path.resolve(args['prompt-log']), log + '\n');
  console.log('prompt log written:', args['prompt-log']);
}
if ('dry-run' in args) {
  for (const c of cases) console.log(c.id, JSON.stringify(c.expected), JSON.stringify({ sources: Object.fromEntries(Object.entries(c.features.traffic.bySource).map(([k, v]) => [k, [v.authorizedMaster, v.requests, Object.keys(v.writes)]])), diff: c.features.fieldCoils.msFieldDiffersFromPlcCommand, chg: c.features.fieldCoils.valueChangesByNonPlcWrites, pc: c.features.processConsistency, sol: c.features.plcTags.booleanOnSamples?.SOL_PUSH, ext: c.features.plcTags.booleanOnSamples?.LS_PUSH_EXT, cntB: c.features.plcTags.CNT_B }));
  process.exit(0);
}

for (const model of MODELS) {
  const client = createOllamaClient({ model, seed: 42 });
  if (!(await client.hasModel())) { console.error(`model ${model} not available`); process.exit(2); }
  for (const c of cases) {
    const { raw, timings } = await client.generate({ system: SYSTEM, prompt: c.prompt });
    const p = parseVerdict(raw);
    const correct = p.ok && p.verdict.attack === c.expected.attack && (!c.expected.attack || p.verdict.technique === c.expected.technique);
    c.results[model] = { raw, timings, valid: p.ok, errors: p.ok ? [] : p.errors, correct };
    console.log(`[${model}] ${c.id} expected=${JSON.stringify(c.expected)} correct=${correct} ${timings.wallMs}ms\n  ${raw}`);
  }
}

const fixture = { promptVersion: PROMPT_VERSION, system: SYSTEM, baseline: BASELINE, windowMs: WINDOW_MS, models: MODELS, options: { temperature: 0, seed: 42, format: 'json' }, recordedAt: new Date().toISOString(), cases };
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(fixture, null, 2) + '\n');
console.log('\nfixture written:', path.relative(process.cwd(), OUT));
