#!/usr/bin/env node
/**
 * OrbitVault 1-Command Cross-Platform Dev Launcher
 * Starts the x402 Paywall Gateway (default port 4020) and Vite Web Dashboard (default port 5173)
 * concurrently with unified prefixed logs and clean SIGINT/SIGTERM shutdown on Windows, macOS, and Linux.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const GATEWAY_PORT = process.env.PORT || '4020';
const WEB_PORT = process.env.WEB_PORT || '5173';

const gatewayEntry = path.join(REPO_ROOT, 'packages', 'gateway', 'src', 'server.js');
const webDir = path.join(REPO_ROOT, 'apps', 'web');

function resolveViteBin() {
  const candidates = [
    path.join(REPO_ROOT, 'node_modules', 'vite', 'bin', 'vite.js'),
    path.join(webDir, 'node_modules', 'vite', 'bin', 'vite.js'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error('Could not locate Vite CLI (vite/bin/vite.js). Run "npm install" first.');
}

function prefixStream(stream, tag, target) {
  let buffered = '';
  stream.on('data', (chunk) => {
    buffered += chunk.toString('utf8');
    const lines = buffered.split(/\r?\n/);
    buffered = lines.pop() ?? '';
    for (const line of lines) {
      if (line.length > 0) {
        target.write(`${tag} ${line}\n`);
      }
    }
  });
  stream.on('end', () => {
    if (buffered.length > 0) {
      target.write(`${tag} ${buffered}\n`);
      buffered = '';
    }
  });
}

const viteBin = resolveViteBin();
const children = [];
let shuttingDown = false;

function shutdown(exitCode = 0) {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;

  for (const child of children) {
    if (!child.killed && child.exitCode === null) {
      try {
        child.kill('SIGTERM');
      } catch {
        // Ignore already-exited child errors
      }
    }
  }

  const forceTimer = setTimeout(() => {
    for (const child of children) {
      if (!child.killed && child.exitCode === null) {
        try {
          child.kill('SIGKILL');
        } catch {
          // Ignore cleanup errors
        }
      }
    }
    process.exit(exitCode);
  }, 3000);
  forceTimer.unref();

  let remaining = children.filter((c) => c.exitCode === null).length;
  if (remaining === 0) {
    process.exit(exitCode);
    return;
  }

  for (const child of children) {
    if (child.exitCode === null) {
      child.once('exit', () => {
        remaining -= 1;
        if (remaining <= 0) {
          clearTimeout(forceTimer);
          process.exit(exitCode);
        }
      });
    }
  }
}

function launchService({ name, tag, script, args, cwd, env }) {
  const child = spawn(process.execPath, [script, ...args], {
    cwd,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  prefixStream(child.stdout, tag, process.stdout);
  prefixStream(child.stderr, tag, process.stderr);

  child.on('error', (err) => {
    console.error(`${tag} Failed to start ${name}: ${err.message}`);
    shutdown(1);
  });

  child.on('exit', (code, signal) => {
    if (!shuttingDown) {
      console.error(
        `${tag} ${name} exited unexpectedly (code=${code ?? 'null'}, signal=${signal ?? 'null'})`,
      );
      shutdown(code && code !== 0 ? code : 1);
    }
  });

  children.push(child);
  return child;
}

console.log('=== OrbitVault Dev Launcher ===');
console.log(`  Gateway API : http://localhost:${GATEWAY_PORT}`);
console.log(`  Web Console : http://localhost:${WEB_PORT}`);
console.log('  Press Ctrl+C to stop both services.\n');

launchService({
  name: 'gateway',
  tag: '[gateway]',
  script: gatewayEntry,
  args: [],
  cwd: path.join(REPO_ROOT, 'packages', 'gateway'),
  env: { PORT: GATEWAY_PORT },
});

launchService({
  name: 'web',
  tag: '[web]    ',
  script: viteBin,
  args: ['--port', WEB_PORT],
  cwd: webDir,
  env: { VITE_GATEWAY_PORT: GATEWAY_PORT },
});

process.on('SIGINT', () => {
  console.log('\n[dev] Caught SIGINT; stopping OrbitVault services...');
  shutdown(0);
});

process.on('SIGTERM', () => {
  console.log('\n[dev] Caught SIGTERM; stopping OrbitVault services...');
  shutdown(0);
});
