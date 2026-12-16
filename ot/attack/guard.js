// guard.js - safety rails shared by every attack tool.
//
// This repository is public. The attack tools must only ever touch a server
// on the local loopback, and must stop on their own after a bounded time or
// request count. These limits live in code, not in the operator's hands.
//
//   - assertLoopback(host): throws unless host is a loopback address.
//   - CAPS: hard upper bounds every attack clamps itself to.
//   - clampDuration / clampCount: clamp a requested value into the caps.

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '0:0:0:0:0:0:0:1']);

/** Throw unless `host` is a loopback address. Attacks may target nothing else. */
export function assertLoopback(host) {
  if (!LOOPBACK.has(String(host))) {
    throw new Error(
      `attack guard: target host '${host}' is not loopback; attacks may only target 127.0.0.1`,
    );
  }
  return host;
}

// Hard ceilings. An attack never runs longer or sends more than these, whatever
// the caller asks for. A flood (A4/A5) is governed by its duration in normal
// use; the request cap is a safety net above any bounded run (a saturated
// loopback worker tops out near ~200k ADU/s, so 4M requests is ~20 s of flood -
// well past the 6 s default, so the duration, not the cap, ends a normal run).
export const CAPS = Object.freeze({
  maxDurationMs: 60_000, // no attack runs longer than 60 s
  maxRequests: 4_000_000, // absolute request ceiling (runaway safety net)
  minIntervalMs: 0, // floods may send back-to-back (still duration-bounded)
});

export function clampDuration(ms) {
  const n = Number(ms);
  if (!Number.isFinite(n) || n <= 0) return 1_000;
  return Math.min(n, CAPS.maxDurationMs);
}

export function clampCount(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v <= 0) return 1;
  return Math.min(Math.floor(v), CAPS.maxRequests);
}
