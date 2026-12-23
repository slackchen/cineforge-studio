import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

function runNode(scriptRelPath, args = []) {
  const res = spawnSync(process.execPath, [path.join(rootDir, scriptRelPath), ...args], {
    cwd: rootDir,
    stdio: 'inherit',
  });
  if (res.status !== 0) {
    process.exit(res.status ?? 1);
  }
}

runNode('scripts/build-electron.mjs');
runNode('node_modules/vite/bin/vite.js', ['build']);
