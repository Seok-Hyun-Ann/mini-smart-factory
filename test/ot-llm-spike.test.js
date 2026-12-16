// ot-llm-spike.test.js - replays the recorded local-model responses in
// ot/llm/fixtures/ (no model, no network) and checks:
//   - every recorded response passes the strict verdict schema
//   - the fixture's prompt is exactly what the current prompt builder makes
//     from the recorded features (so a prompt change forces a re-record)
//   - the features hold only detector-visible inputs (no labels / ground truth)
//   - the recorded verdicts and their scoring against the labels
// plus deterministic checks of the validator and the traffic summariser.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseVerdict } from '../ot/llm/verdict.js';
import { SYSTEM, buildPrompt, PROMPT_VERSION } from '../ot/llm/prompt.js';
import { trafficSummary } from '../ot/llm/features.js';
import { buildAdu, reqWriteSingleCoil, reqWriteMultipleCoils, reqReadBits } from '../ot/server/modbus.js';

const fixture = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../ot/llm/fixtures/spike-windows.json', import.meta.url)), 'utf8'));
const byId = Object.fromEntries(fixture.cases.map((c) => [c.id, c]));

test('fixture was recorded with the pinned runtime settings and current prompt', () => {
  assert.equal(fixture.model, 'qwen2.5:7b-instruct');
  assert.deepEqual(fixture.options, { temperature: 0, seed: 42, format: 'json' });
  assert.equal(fixture.promptVersion, PROMPT_VERSION);
  assert.equal(fixture.system, SYSTEM);
  for (const c of fixture.cases) assert.equal(c.prompt, buildPrompt(c.features), `${c.id}: prompt drift`);
});

test('features contain only traffic summaries and PLC tags', () => {
  for (const c of fixture.cases) {
    assert.deepEqual(Object.keys(c.features).sort(), ['plcTags', 'traffic', 'windowMs']);
    const text = JSON.stringify(c.features);
    for (const banned of ['attack_id', 'technique', 'label', 'T0', 'box', 'color', 'colour', 'A2']) {
      assert.ok(!text.includes(banned), `${c.id}: features leak "${banned}"`);
    }
    assert.ok(!c.prompt.includes(c.capture), `${c.id}: capture folder name reached the prompt`);
  }
});

test('every recorded model response passes the strict schema', () => {
  assert.equal(fixture.cases.length, 2);
  for (const c of fixture.cases) {
    const r = parseVerdict(c.raw);
    assert.ok(r.ok, `${c.id}: ${r.errors?.join('; ')}`);
    assert.equal(c.valid, true);
  }
});

test('scoring of recorded verdicts against labels matches the fixture', () => {
  for (const c of fixture.cases) {
    const v = parseVerdict(c.raw).verdict;
    const correct = v.attack === c.expected.attack && (!c.expected.attack || v.technique === c.expected.technique);
    assert.equal(correct, c.correct, c.id);
  }
});

test('recorded baseline: attack window flagged as attack, technique wrong (T0814, label T0855)', () => {
  const c = byId['attack-window'];
  const v = parseVerdict(c.raw).verdict;
  assert.deepEqual(c.expected, { attack: true, technique: 'T0855' });
  assert.equal(v.attack, true);
  assert.equal(v.technique, 'T0814');
  assert.equal(c.correct, false);
});

test('recorded baseline: normal window is a false positive (T0814)', () => {
  const c = byId['normal-window'];
  const v = parseVerdict(c.raw).verdict;
  assert.deepEqual(c.expected, { attack: false, technique: null });
  assert.equal(v.attack, true);
  assert.equal(c.correct, false);
});

test('validator rejects coerced or malformed verdicts', () => {
  const good = { attack: true, technique: 'T0855', confidence: 0.9, rationale: 'x' };
  assert.ok(parseVerdict(JSON.stringify(good)).ok);
  assert.ok(parseVerdict(JSON.stringify({ attack: false, technique: null, confidence: 0.2, rationale: 'ok' })).ok);
  const bad = [
    'not json',
    '[]',
    JSON.stringify({ ...good, attack: 'true' }),
    JSON.stringify({ ...good, technique: 'T0855 - Unauthorized Command' }),
    JSON.stringify({ ...good, confidence: 1.5 }),
    JSON.stringify({ ...good, confidence: '0.9' }),
    JSON.stringify({ ...good, rationale: '' }),
    JSON.stringify({ ...good, extra: 1 }),
    JSON.stringify({ attack: false, technique: 'T0855', confidence: 0.1, rationale: 'x' }),
    JSON.stringify({ attack: true, confidence: 0.9, rationale: 'x' }),
  ];
  for (const b of bad) assert.equal(parseVerdict(b).ok, false, b);
});

test('traffic summary groups requests per source with write targets', () => {
  const adu = (pdu) => buildAdu(1, 1, pdu);
  const adus = [
    { tMs: 10, srcPort: 40502, dstPort: 502, adu: adu(reqReadBits(2, 0, 15)) },
    { tMs: 20, srcPort: 40502, dstPort: 502, adu: adu(reqWriteMultipleCoils(0, [1, 0, 0, 1, 0, 0, 1])) },
    { tMs: 30, srcPort: 50000, dstPort: 502, adu: adu(reqWriteSingleCoil(2, true)) },
    { tMs: 40, srcPort: 502, dstPort: 50000, adu: adu(Buffer.from([0x85, 0x02])) },
    { tMs: 99, srcPort: 50000, dstPort: 502, adu: adu(reqWriteSingleCoil(0, false)) }, // outside window
  ];
  const s = trafficSummary(adus, 0, 50);
  assert.equal(s.sources, 2);
  assert.deepEqual(s.bySource[40502].functionCodes, { 2: 1, 15: 1 });
  assert.deepEqual(s.bySource[40502].writes, { 'FC15 coils 0..6 <- 1001001': 1 });
  assert.deepEqual(s.bySource[50000].writes, { 'FC5 coil 2 <- ON': 1 });
  assert.equal(s.bySource[50000].exceptionResponses, 1);
});
