// cli.js - run an attack from the command line against a live OT server.
//
//   node ot/attack/cli.js --list
//   node ot/attack/cli.js A2 --port 502 [--host 127.0.0.1] [--ms 8000]
//                            [--rate 400] [--labels <csv path>]
//
// --port is the attack's target port: the I/O station (:502) for A1/A2/A3/A4,
// the HMI server (:1502) for A5. A1 also sweeps the HMI, so pass --hmi <1502>.
// The loopback guard (guard.js) blocks any non-loopback host, and the caps bound
// the duration and request count. All five attacks (A1..A5) are runnable.
import { ATTACKS, attackList } from './index.js';
import { assertLoopback } from './guard.js';
import { createLabelLog } from './labels.js';

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) out[a.slice(2)] = argv[i + 1]?.startsWith('--') || argv[i + 1] == null ? true : argv[++i];
    else out._.push(a);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.list || args._.length === 0) {
    console.log('attacks:');
    for (const a of attackList()) {
      console.log(`  ${a.id}  ${a.technique}  ${a.name}${a.implemented ? '' : '  (skeleton)'}`);
      console.log(`       target: ${a.target} | impact: ${a.impact}`);
    }
    return;
  }

  const id = String(args._[0]).toUpperCase();
  const entry = ATTACKS[id];
  if (!entry) throw new Error(`unknown attack '${id}' (try --list)`);
  if (!entry.runLive) throw new Error(`${id} is a skeleton, not runnable yet`);

  const host = args.host ? String(args.host) : '127.0.0.1';
  assertLoopback(host);
  const port = Number(args.port);
  if (!Number.isInteger(port) || port <= 0) throw new Error('--port <n> is required');

  const labels = args.labels ? createLabelLog() : null;
  console.log(`[${id}] ${entry.meta.name} -> ${host}:${port}`);
  const run = entry.runLive({
    host,
    port,
    hmiPort: args.hmi ? Number(args.hmi) : undefined, // A1 sweeps the HMI too
    durationMs: args.ms ? Number(args.ms) : undefined,
    rateHz: args.rate ? Number(args.rate) : undefined,
    labels,
    onWrite: (n) => process.stdout.write(`\r  writes: ${n}  `),
    onProgress: (n) => process.stdout.write(`\r  requests: ${n}  `),
  });

  const onSig = () => run.stop();
  process.on('SIGINT', onSig);
  const result = await run.done;
  process.off('SIGINT', onSig);
  console.log(`\n[${id}] done: ${JSON.stringify(result)}`);
  if (labels) {
    const w = labels.write(String(args.labels));
    console.log(`labels -> ${w.path} (${w.rows} rows)`);
  }
}

main().catch((e) => {
  console.error(String(e.message || e));
  process.exit(1);
});
