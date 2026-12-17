// ot-llm-eval.test.js - replays the prompt-v2 evaluation fixture
// (ot/llm/fixtures/eval-v2.json; no model, no network) and checks the schema,
// prompt/baseline drift, input hygiene and the recorded scores per model, plus
// deterministic unit checks of the v2 feature builders.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseVerdict } from '../ot/llm/verdict.js';
import { SYSTEM, buildPrompt, PROMPT_VERSION, BASELINE } from '../ot/llm/prompt-v2.js';
import { trafficSummaryV2, fieldCoilReconstruction, consistency } from '../ot/llm/features-v2.js';
import { reqWriteSingleCoil, reqWriteMultipleCoils } from '../ot/server/modbus.js';

const fixture = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../ot/llm/fixtures/eval-v2.json', import.meta.url)), 'utf8'));

const score = (c, model) => {
  const v = parseVerdict(c.results[model].raw).verdict;
  return v.attack === c.expected.attack && (!c.expected.attack || v.technique === c.expected.technique);
};
const tally = (model, group) => {
  const cs = fixture.cases.filter((c) => c.group === group);
  return { n: cs.length, correct: cs.filter((c) => score(c, model)).length, verdicts: cs.map((c) => { const v = parseVerdict(c.results[model].raw).verdict; return `${c.id}:${v.attack ? v.technique : 'none'}`; }) };
};

test('fixture matches the current prompt v2 and measured baseline', () => {
  assert.equal(fixture.promptVersion, PROMPT_VERSION);
  assert.equal(fixture.system, SYSTEM);
  assert.deepEqual(fixture.baseline, BASELINE);
  assert.deepEqual(fixture.options, { temperature: 0, seed: 42, format: 'json' });
  for (const c of fixture.cases) assert.equal(c.prompt, buildPrompt(c.features), `${c.id}: prompt drift`);
});

test('baseline was measured on a capture not used for evaluation', () => {
  for (const c of fixture.cases) assert.notEqual(c.capture, BASELINE.capture);
  const evalCaps = new Set(fixture.cases.filter((c) => c.group === 'eval').map((c) => c.capture));
  for (const c of fixture.cases.filter((x) => x.group === 'spike')) assert.ok(!evalCaps.has(c.capture), 'eval windows come from captures other than the spike ones');
});

test('evaluation set size: >= 2 attack windows and >= 3 normal windows', () => {
  const ev = fixture.cases.filter((c) => c.group === 'eval');
  assert.ok(ev.filter((c) => c.expected.attack).length >= 2);
  assert.ok(ev.filter((c) => !c.expected.attack).length >= 3);
});

test('features contain only detector-visible inputs', () => {
  for (const c of fixture.cases) {
    assert.deepEqual(Object.keys(c.features).sort(), ['fieldCoils', 'plcTags', 'processConsistency', 'traffic', 'windowMs']);
    const text = JSON.stringify(c.features);
    for (const banned of ['attack_id', 'technique', 'label', 'T0', 'box', 'colour', 'A2']) assert.ok(!text.includes(banned), `${c.id}: features leak "${banned}"`);
    assert.ok(!c.prompt.includes(c.capture), `${c.id}: capture name reached the prompt`);
  }
});

test('every recorded response passes the strict schema and scoring matches', () => {
  for (const model of fixture.models) {
    for (const c of fixture.cases) {
      const r = c.results[model];
      assert.ok(r, `${model} ${c.id}: missing result`);
      const p = parseVerdict(r.raw);
      assert.equal(p.ok, r.valid, `${model} ${c.id}`);
      assert.ok(p.ok, `${model} ${c.id}: ${p.errors?.join('; ')}`);
      assert.equal(score(c, model), r.correct, `${model} ${c.id}`);
    }
  }
});

// Recorded verdicts (attack technique, or none) per model and window group.
// Strict score = attack flag right AND, for attack windows, technique right.
const RECORDED_SCORES = {
  "qwen2.5:7b-instruct": {
    "spike": [
      "spike/attack-window:T0814",
      "spike/normal-window:none"
    ],
    "eval": [
      "eval/A2-20261217-030955/attack:T0814",
      "eval/A2-20261217-030955/pre-attack:none",
      "eval/A2-20261217-031022/attack:T0814",
      "eval/A2-20261217-031022/pre-attack:none",
      "eval/A2-20261217-031048/attack:T0814",
      "eval/A2-20261217-031048/pre-attack:none",
      "eval/normal-20261217-031011/normal:none",
      "eval/normal-20261217-031038/normal:none",
      "eval/normal-20261217-031104/normal:none"
    ]
  },
  "qwen2.5:32b": {
    "spike": [
      "spike/attack-window:T0855",
      "spike/normal-window:none"
    ],
    "eval": [
      "eval/A2-20261217-030955/attack:T0855",
      "eval/A2-20261217-030955/pre-attack:none",
      "eval/A2-20261217-031022/attack:T0855",
      "eval/A2-20261217-031022/pre-attack:none",
      "eval/A2-20261217-031048/attack:T0806",
      "eval/A2-20261217-031048/pre-attack:none",
      "eval/normal-20261217-031011/normal:none",
      "eval/normal-20261217-031038/normal:none",
      "eval/normal-20261217-031104/normal:none"
    ]
  }
};

test('recorded verdicts per model and window group', () => {
  for (const [model, groups] of Object.entries(RECORDED_SCORES)) {
    for (const [group, expect] of Object.entries(groups)) assert.deepEqual(tally(model, group).verdicts, expect, `${model} ${group}`);
  }
});

test('recorded strict scores on the held-out eval windows', () => {
  assert.equal(tally('qwen2.5:7b-instruct', 'eval').n, 9);
  assert.equal(tally('qwen2.5:7b-instruct', 'eval').correct, 6); // every attack window labelled T0814
  assert.equal(tally('qwen2.5:32b', 'eval').correct, 8); // one attack window labelled T0806
});

test('field coil reconstruction: last write wins, divergence measured against the PLC command', () => {
  const plc = (t, bits) => ({ tMs: t, src: 40502, pdu: reqWriteMultipleCoils(0, bits) });
  const foreign = (t, addr, v) => ({ tMs: t, src: 50000, pdu: reqWriteSingleCoil(addr, v) });
  const reqs = [
    plc(0, [1, 0, 0, 1, 0, 0, 1]),
    foreign(100, 2, true), // SOL_PUSH forced on
    plc(130, [1, 0, 0, 1, 0, 0, 1]), // PLC rewrites: back to off
    foreign(150, 2, true),
    foreign(150, 0, false), // MC_FWD forced off
    plc(200, [1, 0, 0, 1, 0, 0, 1]),
  ];
  const r = fieldCoilReconstruction(reqs, 50, 250);
  assert.deepEqual(r.msFieldDiffersFromPlcCommand, { MC_FWD: 50, MC_REV: 0, SOL_PUSH: 80 });
  assert.deepEqual(r.valueChangesByNonPlcWrites, { MC_FWD: 1, MC_REV: 0, SOL_PUSH: 2 });
  const t = trafficSummaryV2(reqs, 0, 250);
  assert.equal(t.bySource[40502].authorizedMaster, true);
  assert.equal(t.bySource[50000].authorizedMaster, false);
  assert.deepEqual(t.bySource[50000].writes, { 'FC5 coil 2 <- ON': 2, 'FC5 coil 0 <- OFF': 1 });
});

test('process consistency counters', () => {
  const row = (wallMs, SOL_PUSH, LS_PUSH_EXT, LS_PUSH_RET) => ({ wallMs, SOL_PUSH, LS_PUSH_EXT, LS_PUSH_RET });
  const rows = [row(0, 0, 0, 1), row(100, 1, 0, 1), row(200, 1, 0, 0), row(300, 0, 1, 0), row(400, 0, 1, 0), row(500, 0, 0, 1)];
  assert.deepEqual(consistency(rows, 0, 500), { samples: 5, pusherExtendedWhileNotCommanded: 2, pusherNotExtendedWhileCommanded: 2, pusherBothLimitSwitchesOff: 1 });
});
