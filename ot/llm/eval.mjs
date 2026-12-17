// eval.mjs - run prompt v2 over a set of windows with one or more local models
// and record a replayable fixture.
//
//   node ot/llm/eval.mjs --spike-fixture ot/llm/fixtures/spike-windows.json \
//     --attack-dirs dataset/A2-x,dataset/A2-y --normal-dirs dataset/normal-x,... \
//     --models qwen2.5:7b-instruct,qwen2.5:32b [--out ot/llm/fixtures/eval-v2.json]
//
// Windows (2 s):
//   spike  - the two windows of the v1 spike, re-run with v2 for comparison
//   eval   - attack capture: 1 s after the labelled attack start (inside it);
//            attack capture: the 2 s ending 100 ms before the attack starts,
//            if the line is running throughout (a normal window);
//            normal capture: 1 s after the line first reports STATE=1.
// labels.csv is read only to place windows and score; it never reaches a model.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadCapture, buildWindowV2 } from './features-v2.js';
import { SYSTEM, buildPrompt, PROMPT_VERSION, BASELINE } from './prompt-v2.js';
import { parseVerdict } from './verdict.js';
import { createOllamaClient } from './ollama-v2.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1]]] : a), []));
const WINDOW_MS = 2000;
const list = (s) => (s ? String(s).split(',').map((x) => x.trim()).filter(Boolean) : []);
const OUT = path.resolve(args.out ?? path.join(here, 'fixtures', 'eval-v2.json'));
const MODELS = list(args.models ?? 'qwen2.5:7b-instruct');

function readLabels(dir) {
  const [, ...lines] = fs.readFileSync(path.join(dir, 'labels.csv'), 'utf8').trim().split(/\r?\n/);
  return lines.filter(Boolean).map((l) => { const c = l.split(','); return { technique: c[1], t0: Number(c[3]), t1: Number(c[4]) }; });
}
const expectedFor = (labels, t0, t1) => {
  const hit = labels.find((l) => l.t0 < t1 && l.t1 > t0);
  return hit ? { attack: true, technique: hit.technique } : { attack: false, technique: null };
};
const runningThroughout = (rows, t0, t1) => { const w = rows.filter((r) => r.wallMs >= t0 && r.wallMs < t1); return w.length > 0 && w.every((r) => r.STATE === 1); };

const caps = new Map();
const cap = (dir) => { if (!caps.has(dir)) caps.set(dir, loadCapture(dir)); return caps.get(dir); };

const windows = [];
if (args['spike-fixture']) {
  const spike = JSON.parse(fs.readFileSync(path.resolve(args['spike-fixture']), 'utf8'));
  for (const c of spike.cases) windows.push({ id: `spike/${c.id}`, group: 'spike', dir: path.join(root, 'dataset', c.capture), t0: c.window.t0 });
}
for (const d of list(args['attack-dirs']).map((x) => path.resolve(x))) {
  const lab = readLabels(d);
  windows.push({ id: `eval/${path.basename(d)}/attack`, group: 'eval', dir: d, t0: lab[0].t0 + 1000 });
  const pre = lab[0].t0 - 100 - WINDOW_MS;
  if (runningThroughout(cap(d).rows, pre, pre + WINDOW_MS)) windows.push({ id: `eval/${path.basename(d)}/pre-attack`, group: 'eval', dir: d, t0: pre });
  else console.log(`skip pre-attack window of ${path.basename(d)}: line not running throughout`);
}
for (const d of list(args['normal-dirs']).map((x) => path.resolve(x))) {
  const running = cap(d).rows.find((r) => r.STATE === 1);
  windows.push({ id: `eval/${path.basename(d)}/normal`, group: 'eval', dir: d, t0: running.wallMs + 1000 });
}

const cases = windows.map((w) => {
  const features = buildWindowV2(cap(w.dir), w.t0, WINDOW_MS);
  return { id: w.id, group: w.group, capture: path.basename(w.dir), window: { t0: w.t0, t1: w.t0 + WINDOW_MS }, features, prompt: buildPrompt(features), expected: expectedFor(readLabels(w.dir), w.t0, w.t0 + WINDOW_MS), results: {} };
});

for (const model of MODELS) {
  const client = createOllamaClient({ model, seed: 42 });
  if (!(await client.hasModel())) { console.error(`model ${model} not available at the local endpoint`); process.exit(2); }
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
console.log('fixture written:', path.relative(process.cwd(), OUT));
