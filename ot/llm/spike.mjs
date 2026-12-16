// spike.mjs - send one window from an attack capture and one from a normal
// capture to the local model, validate the verdicts, and record everything as
// a replayable fixture.
//
//   node ot/llm/spike.mjs --attack-dir dataset/A2-... --normal-dir dataset/normal-...
//
// labels.csv is read only to choose the attack window and to score the result;
// it never reaches the model.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildWindow, readProcessCsv } from './features.js';
import { SYSTEM, buildPrompt, PROMPT_VERSION } from './prompt.js';
import { parseVerdict } from './verdict.js';
import { createOllamaClient } from './ollama.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, arr) => (v.startsWith('--') ? [...a, [v.slice(2), arr[i + 1]]] : a), []));
const WINDOW_MS = Number(args['window-ms'] ?? 2000);
const OUT = path.resolve(args.out ?? path.join(here, 'fixtures', 'spike-windows.json'));

function readLabels(dir) {
  const [, ...lines] = fs.readFileSync(path.join(dir, 'labels.csv'), 'utf8').trim().split(/\r?\n/);
  return lines.filter(Boolean).map((l) => { const c = l.split(','); return { attack: c[0], technique: c[1], t0: Number(c[3]), t1: Number(c[4]) }; });
}

function expectedFor(labels, t0, t1) {
  const hit = labels.find((l) => l.t0 < t1 && l.t1 > t0);
  return hit ? { attack: true, technique: hit.technique } : { attack: false, technique: null };
}

function pickWindows() {
  const a = path.resolve(args['attack-dir']);
  const n = path.resolve(args['normal-dir']);
  const lab = readLabels(a);
  if (!lab.length) throw new Error('attack capture has no label rows');
  // attack window: fully inside the labelled interval, 1 s after it starts
  const aT0 = lab[0].t0 + 1000;
  if (aT0 + WINDOW_MS > lab[0].t1) throw new Error('labelled interval too short for the window');
  // normal window: 1 s after the line first reports STATE=1 (running)
  const running = readProcessCsv(path.join(n, 'process.csv')).find((r) => r.STATE === 1);
  if (!running) throw new Error('normal capture never reached STATE=1');
  const nT0 = running.wallMs + 1000;
  return [
    { id: 'attack-window', dir: a, t0: aT0, labels: lab },
    { id: 'normal-window', dir: n, t0: nT0, labels: readLabels(n) },
  ];
}

const client = createOllamaClient({ model: args.model ?? 'qwen2.5:7b-instruct', seed: Number(args.seed ?? 42) });
if (!(await client.hasModel())) { console.error(`model ${client.model} not available at the local endpoint`); process.exit(2); }

const cases = [];
for (const w of pickWindows()) {
  const features = buildWindow(w.dir, w.t0, WINDOW_MS);
  const prompt = buildPrompt(features);
  const { raw, timings } = await client.generate({ system: SYSTEM, prompt });
  const parsed = parseVerdict(raw);
  const expected = expectedFor(w.labels, w.t0, w.t0 + WINDOW_MS);
  const c = {
    id: w.id,
    capture: path.basename(w.dir),
    window: { t0: w.t0, t1: w.t0 + WINDOW_MS },
    features,
    prompt,
    raw,
    timings,
    valid: parsed.ok,
    errors: parsed.ok ? [] : parsed.errors,
    expected,
    correct: parsed.ok && parsed.verdict.attack === expected.attack && (!expected.attack || parsed.verdict.technique === expected.technique),
  };
  cases.push(c);
  console.log(`\n[${c.id}] ${c.capture} expected=${JSON.stringify(expected)} correct=${c.correct}`);
  console.log(' raw:', raw);
  console.log(' timings:', JSON.stringify(timings));
  if (!parsed.ok) console.log(' INVALID:', parsed.errors.join('; '));
}

const fixture = {
  model: client.model,
  options: { ...client.options, format: 'json' },
  promptVersion: PROMPT_VERSION,
  system: SYSTEM,
  windowMs: WINDOW_MS,
  recordedAt: new Date().toISOString(),
  cases,
};
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, JSON.stringify(fixture, null, 2) + '\n');
console.log('\nfixture written:', path.relative(process.cwd(), OUT));
