import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const devUrl = 'http://127.0.0.1:5179';

async function runBuildElectron() {
  await new Promise((resolve, reject) => {
    const p = spawn(process.execPath, [path.join(rootDir, 'scripts/build-electron.mjs')], {
      cwd: rootDir,
      stdio: 'inherit',
    });
    p.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`build-electron exited ${code}`))));
  });
}

async function waitForServer(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for Vite dev server at ${url}`);
}

await runBuildElectron();

const viteProc = spawn(
  process.execPath,
  [path.join(rootDir, 'node_modules/vite/bin/vite.js'), '--port', '5179', '--strictPort'],
  {
    cwd: rootDir,
    stdio: 'inherit',
  },
);

const cleanup = () => {
  if (!viteProc.killed) {
    viteProc.kill();
  }
};

process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);

try {
  await waitForServer(devUrl);
  const electronProc = spawn(
    process.execPath,
    [path.join(rootDir, 'node_modules/electron/cli.js'), '.'],
    {
      cwd: rootDir,
      stdio: 'inherit',
      env: {
        ...process.env,
        VITE_DEV_SERVER_URL: devUrl,
      },
    },
  );

  electronProc.on('exit', (code) => {
    cleanup();
    process.exit(code ?? 0);
  });
} catch (err) {
  console.error(err);
  cleanup();
  process.exit(1);
}
