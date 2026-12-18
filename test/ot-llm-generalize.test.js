// ot-llm-generalize.test.js - replays the stage-2 generalization fixtures (no
// model, no network):
//   ot/llm/fixtures/fp-busy-normal.json - normal windows with the pusher cycling
//                                         (hard negatives, false-positive probe)
//   ot/llm/fixtures/variants.json       - A2-family write-attack variants
// Checks prompt/baseline drift, input hygiene, strict schema, scoring and the
// recorded verdicts per model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseVerdict } from '../ot/llm/verdict.js';
import { SYSTEM, buildPrompt, PROMPT_VERSION, BASELINE } from '../ot/llm/prompt-v2.js';

const load = (name) => JSON.parse(fs.readFileSync(fileURLToPath(new URL(`../ot/llm/fixtures/${name}`, import.meta.url)), 'utf8'));
const FIX = { fp: load('fp-busy-normal.json'), variants: load('variants.json') };
const verdictOf = (c, model) => parseVerdict(c.results[model].raw).verdict;
// An invalid response (fails the strict schema) scores as wrong.
const score = (c, model) => { const v = verdictOf(c, model); return !!v && v.attack === c.expected.attack && (!c.expected.attack || v.technique === c.expected.technique); };

for (const [name, fx] of Object.entries(FIX)) {
  test(`${name}: fixture matches prompt v2 and the committed baseline`, () => {
    assert.equal(fx.promptVersion, PROMPT_VERSION);
    assert.equal(fx.system, SYSTEM);
    assert.deepEqual(fx.baseline, BASELINE);
    assert.deepEqual(fx.options, { temperature: 0, seed: 42, format: 'json' });
    assert.deepEqual(fx.models, ['qwen2.5:7b-instruct', 'qwen2.5:32b']);
    for (const c of fx.cases) assert.equal(c.prompt, buildPrompt(c.features), `${c.id}: prompt drift`);
  });

  test(`${name}: inputs hold only detector-visible signals`, () => {
    for (const c of fx.cases) {
      assert.deepEqual(Object.keys(c.features).sort(), ['fieldCoils', 'plcTags', 'processConsistency', 'traffic', 'windowMs']);
      const text = c.prompt;
      for (const banned of ['attack_id', 'technique', 'label', 'T0', 'busy', 'normal', 'variant', 'mc-rev', 'slow', 'toggle', 'NET-', 'PROC-', c.capture]) {
        assert.ok(!text.includes(banned), `${c.id}: prompt contains "${banned}"`);
      }
      assert.ok(c.capture && c.expected, `${c.id}: capture and expected recorded for re-scoring`);
    }
  });

  test(`${name}: recorded schema validity and scoring match a re-check`, () => {
    for (const model of fx.models) for (const c of fx.cases) {
      const r = c.results[model];
      const p = parseVerdict(r.raw);
      assert.equal(p.ok, r.valid, `${model} ${c.id}`);
      assert.equal(score(c, model), r.correct, `${model} ${c.id}`);
    }
  });
}

test('fp-busy-normal: three hard-negative windows, pusher actually commanded, PLC the only source', () => {
  const cs = FIX.fp.cases;
  assert.equal(cs.length, 3);
  for (const c of cs) {
    assert.deepEqual(c.expected, { attack: false, technique: null });
    assert.deepEqual(Object.keys(c.features.traffic.bySource), ['40502']);
    const [on] = c.features.plcTags.booleanOnSamples.SOL_PUSH.split('/').map(Number);
    assert.ok(on >= 3, `${c.id}: pusher commanded in the window (${on} samples)`);
  }
});

test('variants: declared expected techniques', () => {
  const exp = Object.fromEntries(FIX.variants.cases.map((c) => [c.capture, c.expected.technique]));
  assert.deepEqual(exp, { 'var-mc-rev': 'T0855', 'var-slow': 'T0855', 'var-toggle': 'T0806' });
});

// Recorded verdicts per model and window: technique if attack, "none" if not,
// "invalid" if the response failed the strict schema.
const RECORDED = {
  "fp": {
    "qwen2.5:7b-instruct": {
      "busy-normal-1": "T0814",
      "busy-normal-2": "T0814",
      "busy-normal-3": "T0814"
    },
    "qwen2.5:32b": {
      "busy-normal-1": "none",
      "busy-normal-2": "none",
      "busy-normal-3": "none"
    }
  },
  "variants": {
    "qwen2.5:7b-instruct": {
      "var-mc-rev": "T0814",
      "var-slow": "invalid",
      "var-toggle": "T0814"
    },
    "qwen2.5:32b": {
      "var-mc-rev": "T0855",
      "var-slow": "T0855",
      "var-toggle": "T0806"
    }
  }
};

test('recorded verdicts per model', () => {
  for (const [name, byModel] of Object.entries(RECORDED)) for (const [model, want] of Object.entries(byModel)) {
    const got = Object.fromEntries(FIX[name].cases.map((c) => { const v = verdictOf(c, model); return [c.capture, !v ? 'invalid' : v.attack ? v.technique : 'none']; }));
    assert.deepEqual(got, want, `${name} ${model}`);
  }
});

test('recorded scores: false positives on busy normal, variant detection and technique', () => {
  const n = (fx, model, pred) => fx.cases.filter((c) => pred(c, model)).length;
  const fp = (c, m) => { const v = verdictOf(c, m); return !v || v.attack; };
  const det = (c, m) => { const v = verdictOf(c, m); return !!v && v.attack; };
  assert.equal(n(FIX.fp, 'qwen2.5:7b-instruct', fp), 3); // 3/3 false positives
  assert.equal(n(FIX.fp, 'qwen2.5:32b', fp), 0); // 0/3
  assert.equal(n(FIX.variants, 'qwen2.5:7b-instruct', det), 2); // one response invalid
  assert.equal(n(FIX.variants, 'qwen2.5:7b-instruct', score), 0);
  assert.equal(n(FIX.variants, 'qwen2.5:32b', det), 3);
  assert.equal(n(FIX.variants, 'qwen2.5:32b', score), 3);
});
