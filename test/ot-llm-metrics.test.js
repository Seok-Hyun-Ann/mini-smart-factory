// ot-llm-metrics.test.js - replay tests for the stage-3 generalization eval.
// Pure replay: reads the recorded fixtures (eval-s3-fast.json + eval-s3-32b.json)
// and the prompt log, recomputes the metrics, and pins the numbers. No model, no
// network - CI cannot run an LLM, so the recorded raw responses are the ground
// truth here and these tests fix them in place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { scoreFixture, ACCEPTED } from '../ot/llm/metrics.mjs';
import { parseVerdict } from '../ot/llm/verdict.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fx = (f) => JSON.parse(fs.readFileSync(path.join(here, '..', 'ot', 'llm', 'fixtures', f), 'utf8'));
const FAST = fx('eval-s3-fast.json');
const BIG = fx('eval-s3-32b.json');
const merged = (model) => ({ cases: [...FAST.cases, ...BIG.cases].filter((c) => c.results?.[model]), models: [model] });

// pinned aggregate scores per model (recomputed from recorded raw responses)
const EXPECTED = {
  'qwen2.5:7b-instruct': { tp: 9, fp: 2, fn: 3, tn: 2, techOK: 2, techTotal: 12, a5: 0, invalid: 0 },
  'gemma4:e4b': { tp: 12, fp: 0, fn: 0, tn: 4, techOK: 7, techTotal: 12, a5: 0, invalid: 0 },
  'qwen2.5:32b': { tp: 12, fp: 0, fn: 0, tn: 4, techOK: 11, techTotal: 12, a5: 0, invalid: 0 },
};

test('fixtures: pinned prompt version and models', () => {
  for (const f of [FAST, BIG]) {
    assert.equal(f.promptVersion, FAST.promptVersion, 'both fixtures share one prompt version');
    assert.equal(f.options.temperature, 0);
    assert.equal(f.options.seed, 42);
  }
  assert.deepEqual(FAST.models, ['qwen2.5:7b-instruct', 'gemma4:e4b']);
  assert.deepEqual(BIG.models, ['qwen2.5:32b']);
});

for (const [model, want] of Object.entries(EXPECTED)) {
  test(`recomputed metrics match the pinned numbers: ${model}`, () => {
    const r = scoreFixture(merged(model), model);
    assert.equal(r.tp, want.tp, 'true positives');
    assert.equal(r.fp, want.fp, 'false positives');
    assert.equal(r.fn, want.fn, 'false negatives');
    assert.equal(r.tn, want.tn, 'true negatives');
    assert.equal(r.techOK, want.techOK, 'technique correct');
    assert.equal(r.techTotal, want.techTotal, 'representable attack windows');
    assert.equal(r.a5.flagged, want.a5, 'A5 windows flagged as attack (blind spot)');
    assert.equal(r.invalid, want.invalid, 'invalid responses');
  });
}

test('attack detection improves with model size; all miss A5', () => {
  const f1 = (m) => scoreFixture(merged(m), m).f1;
  assert.ok(f1('gemma4:e4b') === 1 && f1('qwen2.5:32b') === 1, 'e4b and 32b detect A1-A4 perfectly');
  assert.ok(f1('qwen2.5:7b-instruct') < 1, '7b is not perfect on detection');
  // technique accuracy is monotone in model size
  const techAcc = (m) => { const r = scoreFixture(merged(m), m); return r.techOK / r.techTotal; };
  assert.ok(techAcc('qwen2.5:7b-instruct') < techAcc('gemma4:e4b'), '7b < e4b on technique');
  assert.ok(techAcc('gemma4:e4b') < techAcc('qwen2.5:32b'), 'e4b < 32b on technique');
  for (const m of Object.keys(EXPECTED)) assert.equal(scoreFixture(merged(m), m).a5.total, 3, 'three A5 windows present');
});

test('every recorded response is strict-schema valid', () => {
  for (const f of [FAST, BIG]) for (const c of f.cases) for (const m of Object.keys(c.results)) {
    const p = parseVerdict(c.results[m].raw);
    assert.ok(p.ok, `${m} ${c.id} must be schema-valid: ${p.errors?.join(', ')}`);
  }
});

test('prompt log carries only detector-visible signals - no labels, folders, or rule results', () => {
  const log = fs.readFileSync(path.join(here, '..', 'ot', 'llm', 'fixtures', 'eval-s3.prompts.txt'), 'utf8');
  // split off the system prompt (it legitimately lists the six technique IDs)
  const perWindow = log.slice(log.indexOf('=== PROMPT 1 ==='));
  for (const bad of ['s3-A', 's3-N', 's3-busy', 'dataset/', 'labels', 'NET-', 'PROC-', 'T0846', 'T0861', 'T0855', 'T0806', 'T0814', 'T0815', 'expected', 'technique"']) {
    assert.ok(!perWindow.includes(bad), `per-window prompts must not contain "${bad}"`);
  }
});

test('expected labels match the attack families in the fixtures', () => {
  for (const f of [FAST, BIG]) for (const c of f.cases) {
    const m = c.capture.match(/A([1-5])/);
    if (m && c.expected.attack) assert.ok(ACCEPTED[`A${m[1]}`].has(c.expected.technique), `${c.capture} label ${c.expected.technique} is in A${m[1]} set`);
  }
});
