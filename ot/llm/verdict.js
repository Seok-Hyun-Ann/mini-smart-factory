// verdict.js - strict validation of the model's JSON verdict. No coercion: a
// string "true", a technique with extra text, or an out-of-range confidence
// is rejected.
const TECH = /^T\d{4}(\+T\d{4})*$/;

/** Parse + validate a raw model response string. Returns {ok, verdict} or {ok:false, errors}. */
export function parseVerdict(raw) {
  let v;
  try { v = JSON.parse(raw); } catch (e) { return { ok: false, errors: [`not JSON: ${e.message}`] }; }
  const errors = [];
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return { ok: false, errors: ['not an object'] };
  const keys = ['attack', 'technique', 'confidence', 'rationale'];
  for (const k of keys) if (!(k in v)) errors.push(`missing ${k}`);
  for (const k of Object.keys(v)) if (!keys.includes(k)) errors.push(`unexpected key ${k}`);
  if (typeof v.attack !== 'boolean') errors.push('attack must be boolean');
  if (v.technique !== null && !(typeof v.technique === 'string' && TECH.test(v.technique))) errors.push('technique must be null or T0xxx');
  if (v.attack === false && v.technique !== null) errors.push('technique must be null when attack is false');
  if (typeof v.confidence !== 'number' || !(v.confidence >= 0 && v.confidence <= 1)) errors.push('confidence must be a number in 0..1');
  if (typeof v.rationale !== 'string' || v.rationale.trim() === '') errors.push('rationale must be a non-empty string');
  return errors.length ? { ok: false, errors } : { ok: true, verdict: v };
}
