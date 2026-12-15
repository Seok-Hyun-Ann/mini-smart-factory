// Build build/wasm/plc.mjs: runs scripts/build_wasm.sh with bash (Linux/macOS)
// or through WSL (Windows, where MATIEC and emsdk live inside WSL).
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [cmd, args] = process.platform === 'win32'
  ? ['wsl', ['bash', 'scripts/build_wasm.sh']]
  : ['bash', ['scripts/build_wasm.sh']];
const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit' });
if (r.error) {
  console.error(`wasm: cannot run ${cmd}: ${r.error.message}`);
  process.exit(1);
}
process.exit(r.status ?? 1);
