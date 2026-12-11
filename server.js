/* eslint-disable @typescript-eslint/no-require-imports */
'use strict';

const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const APP_DIR = __dirname;

function loadDotEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  let content = '';
  try {
    content = fs.readFileSync(filePath, 'utf8');
  } catch {
    return;
  }

  const lines = content.replace(/\r\n/g, '\n').split('\n');
  for (const rawLine of lines) {
    let trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (trimmed.startsWith('export ')) {
      trimmed = trimmed.slice(7).trim();
    }
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;

    const key = trimmed.slice(0, eqIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    if (process.env[key] !== undefined) continue;

    let value = trimmed.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      const quoteChar = value[0];
      value = value.slice(1, -1);
      if (quoteChar === '"') {
        value = value.replace(/\\n/g, '\n').replace(/\\r/g, '\r');
      }
    }
    process.env[key] = value;
  }
}

function parseCliArgs(argv) {
  let port;
  let hostname;
  let forceBuild = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-p' || arg === '--port') {
      port = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--port=')) {
      port = arg.slice(7);
    } else if (arg === '-H' || arg === '--hostname' || arg === '--host') {
      hostname = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--hostname=')) {
      hostname = arg.slice(11);
    } else if (arg.startsWith('--host=')) {
      hostname = arg.slice(7);
    } else if (arg === '--build') {
      forceBuild = true;
    }
  }

  return { port, hostname, forceBuild };
}

function resolvePort(cliPort) {
  const candidates = [cliPort, process.env.PORT, process.env.SERVER_PORT];
  for (const raw of candidates) {
    if (!raw) continue;
    const parsed = Number(String(raw).trim());
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
      return parsed;
    }
  }
  return 3000;
}

function resolveHostname(cliHost) {
  const raw = cliHost || process.env.HOST || process.env.BIND_HOST || '0.0.0.0';
  const trimmed = String(raw).trim();
  return trimmed || '0.0.0.0';
}

function detectContainerMemoryMb() {
  const pteroMem = Number(process.env.SERVER_MEMORY);
  if (Number.isFinite(pteroMem) && pteroMem >= 128) {
    return Math.round(pteroMem);
  }
  try {
    if (fs.existsSync('/sys/fs/cgroup/memory.max')) {
      const v = Number(fs.readFileSync('/sys/fs/cgroup/memory.max', 'utf8').trim());
      if (Number.isFinite(v) && v > 0) {
        return Math.round(v / 1024 / 1024);
      }
    }
    if (fs.existsSync('/sys/fs/cgroup/memory/memory.limit_in_bytes')) {
      const v = Number(fs.readFileSync('/sys/fs/cgroup/memory/memory.limit_in_bytes', 'utf8').trim());
      const osMb = Math.round(os.totalmem() / 1024 / 1024);
      if (Number.isFinite(v) && v > 0 && Math.round(v / 1024 / 1024) < osMb) {
        return Math.round(v / 1024 / 1024);
      }
    }
  } catch {
  }
  return Math.round(os.totalmem() / 1024 / 1024);
}

function ensureDataDirectory() {
  const dataRoot = process.env.PANEL_DATA_DIR
    ? path.resolve(APP_DIR, process.env.PANEL_DATA_DIR.trim())
    : path.join(APP_DIR, 'data');
  try {
    fs.mkdirSync(path.join(dataRoot, 'servers'), { recursive: true });
  } catch {
  }
}

function ensureDependenciesAndBuild(forceBuild) {
  let nextCliPath;
  try {
    nextCliPath = require.resolve('next/dist/bin/next', { paths: [APP_DIR] });
  } catch {
    console.log('[cmnty] Installing Node.js dependencies (npm install)...');
    const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';
    const installRes = spawnSync(
      npmCmd,
      ['install', '--include=dev', '--no-audit', '--no-fund'],
      { cwd: APP_DIR, stdio: 'inherit', shell: false }
    );
    if (installRes.status !== 0) {
      throw new Error('Failed to install npm dependencies automatically.');
    }
    nextCliPath = require.resolve('next/dist/bin/next', { paths: [APP_DIR] });
  }

  const buildIdPath = path.join(APP_DIR, '.next', 'BUILD_ID');
  const shouldBuild =
    forceBuild ||
    process.env.AUTO_BUILD === 'true' ||
    !fs.existsSync(buildIdPath);

  if (!shouldBuild) {
    return;
  }

  console.log('[cmnty] Building production Next.js bundle (.next)...');
  const memMb = detectContainerMemoryMb();
  const safeHeapMb = Math.max(512, Math.min(1536, Math.floor(memMb * 0.72)));
  const existingNodeOpts = process.env.NODE_OPTIONS || '';
  const buildNodeOpts = existingNodeOpts.includes('--max-old-space-size')
    ? existingNodeOpts
    : `${existingNodeOpts} --max-old-space-size=${safeHeapMb}`.trim();

  const buildRes = spawnSync(process.execPath, [nextCliPath, 'build'], {
    cwd: APP_DIR,
    stdio: 'inherit',
    shell: false,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      NEXT_TELEMETRY_DISABLED: '1',
      NODE_OPTIONS: buildNodeOpts,
    },
  });

  if (buildRes.status !== 0) {
    throw new Error(`Next.js production build failed with exit code ${buildRes.status ?? 'unknown'}.`);
  }
}

async function main() {
  loadDotEnvFile(path.join(APP_DIR, '.env'));

  const cli = parseCliArgs(process.argv.slice(2));
  const port = resolvePort(cli.port);
  const hostname = resolveHostname(cli.hostname);

  if (!process.env.NODE_ENV) {
    process.env.NODE_ENV = 'production';
  }
  process.env.PORT = String(port);
  process.env.NEXT_TELEMETRY_DISABLED = process.env.NEXT_TELEMETRY_DISABLED || '1';

  ensureDataDirectory();

  const dev = process.env.NODE_ENV === 'development';
  if (!dev) {
    ensureDependenciesAndBuild(cli.forceBuild);
  }

  const next = require('next');
  const app = next({
    dev,
    dir: APP_DIR,
    hostname,
    port,
  });

  const handle = app.getRequestHandler();
  await app.prepare();

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error('[cmnty] Unhandled HTTP request error:', err);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end('Internal Server Error');
      }
    });
  });

  let shuttingDown = false;
  function handleShutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[cmnty] Received ${signal}, shutting down panel gracefully...`);

    try {
      if (typeof globalThis.__cmntyGracefulShutdown === 'function') {
        globalThis.__cmntyGracefulShutdown(signal);
      }
    } catch {
    }

    const forceTimer = setTimeout(() => {
      process.exit(0);
    }, 5000);
    forceTimer.unref();

    server.close(() => {
      clearTimeout(forceTimer);
      process.exit(0);
    });
  }

  process.once('SIGTERM', () => handleShutdown('SIGTERM'));
  process.once('SIGINT', () => handleShutdown('SIGINT'));

  server.listen(port, hostname, () => {
    const modeLabel = process.env.P_SERVER_UUID || process.env.SERVER_PORT
      ? 'Pterodactyl Node.js Container'
      : 'Standalone Node.js';
    console.log(`[cmnty] Panel ready on http://${hostname}:${port} (${modeLabel})`);
  });
}

main().catch((err) => {
  console.error('[cmnty] Fatal startup error:', err);
  process.exit(1);
});
