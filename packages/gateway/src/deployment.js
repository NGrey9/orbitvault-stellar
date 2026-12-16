import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
export const DEFAULT_DEPLOYMENT_PATH = path.join(DEFAULT_REPO_ROOT, 'deployments', 'testnet.json');
export const DEFAULT_RPC_URL =
  process.env.STELLAR_RPC_URL || 'https://soroban-testnet.stellar.org';
export const DEFAULT_NETWORK_PASSPHRASE =
  process.env.STELLAR_NETWORK_PASSPHRASE || 'Test SDF Network ; September 2015';

const SECRET_KEY_PATTERN = /(?<![A-Z2-7])S[A-Z2-7]{55}(?![A-Z2-7])/;
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const SENSITIVE_KEY_PATTERN = /(?:secret|seed)/i;

/**
 * Recursively strips any accidental Stellar secret seed string, sensitive keys,
 * and prototype-pollution keys before surfacing deployment metadata over HTTP.
 */
function sanitizeDeployment(value) {
  if (typeof value === 'string') {
    return SECRET_KEY_PATTERN.test(value) ? '[REDACTED]' : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDeployment(item));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (DANGEROUS_KEYS.has(k) || SENSITIVE_KEY_PATTERN.test(k)) {
        continue;
      }
      out[k] = sanitizeDeployment(v);
    }
    return out;
  }
  return value;
}

/**
 * Loads and parses `deployments/testnet.json` if present.
 * Returns `null` safely if the file does not exist or cannot be parsed.
 */
export function loadDeployment(deploymentPath = DEFAULT_DEPLOYMENT_PATH) {
  try {
    if (!fs.existsSync(deploymentPath)) {
      return null;
    }
    const raw = fs.readFileSync(deploymentPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return sanitizeDeployment(parsed);
  } catch {
    return null;
  }
}

/**
 * Performs an optional, fast, non-fatal Soroban RPC `getHealth` check.
 */
export async function probeSorobanRpc(rpcUrl = DEFAULT_RPC_URL, timeoutMs = 2500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'getHealth',
      }),
      signal: controller.signal,
    });
    if (!response.ok) {
      return { reachable: false, status: `http_${response.status}` };
    }
    const payload = await response.json();
    const result = payload?.result;
    return {
      reachable: result?.status === 'healthy',
      status: result?.status || 'unknown',
      latestLedger: result?.latestLedger ?? null,
    };
  } catch (err) {
    return {
      reachable: false,
      status: err?.name === 'AbortError' ? 'timeout' : 'unreachable',
    };
  } finally {
    clearTimeout(timer);
  }
}
