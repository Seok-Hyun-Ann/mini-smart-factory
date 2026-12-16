// index.js - the attack registry. Every attack exposes META and runLive; the
// test-mode drivers (connect*) exist for the attacks the deterministic tests
// use (A1/A2/A3). A4/A5 are run-mode floods (runLive only). `targetPort` says
// which server port runLive expects: 'station' (:502) or 'hmi' (:1502).
import { META as A1, connectA1, runLive as runA1Live } from './a1.js';
import { META as A2, connectA2, runLive as runA2Live } from './a2.js';
import { META as A3, connectA3, runLive as runA3Live } from './a3.js';
import { META as A4, runLive as runA4Live } from './a4.js';
import { META as A5, runLive as runA5Live } from './a5.js';

export const ATTACKS = Object.freeze({
  A1: { meta: A1, connect: connectA1, runLive: runA1Live, targetPort: 'station' }, // also sweeps hmi via hmiPort
  A2: { meta: A2, connect: connectA2, runLive: runA2Live, targetPort: 'station' },
  A3: { meta: A3, connect: connectA3, runLive: runA3Live, targetPort: 'station' },
  A4: { meta: A4, runLive: runA4Live, targetPort: 'station' },
  A5: { meta: A5, runLive: runA5Live, targetPort: 'hmi' },
});

/** Metadata for all attacks, for a UI list or README table. */
export function attackList() {
  return Object.values(ATTACKS).map((a) => ({ ...a.meta, targetPort: a.targetPort, implemented: !!a.runLive }));
}

export { connectA1, connectA2, connectA3, runA1Live, runA2Live, runA3Live, runA4Live, runA5Live };
