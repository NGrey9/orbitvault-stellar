#!/usr/bin/env node
/**
 * OrbitVault Live Stellar Testnet Deployer & End-to-End On-Chain Prover
 *
 * Performs a 100% real Stellar Testnet deployment ($0.00 via Friendbot):
 *   1. Generates fresh ephemeral Testnet keypairs (owner, agent, provider, rogue)
 *      — NEVER writes or logs any secret S... seed!
 *   2. Funds owner, agent, and provider via Stellar Testnet Friendbot.
 *   3. Uploads `target/wasm32v1-none/release/orbit_vault.wasm` and instantiates
 *      the Soroban contract to obtain a live Testnet Contract ID (C...).
 *   4. Initializes OrbitVault with native XLM SAC, deposits 50 XLM, and registers
 *      a policy-bounded AI agent session.
 *   5. Executes & verifies 5 real on-chain Testnet proofs:
 *      - Proof 1: `pay_direct` (5 XLM) -> real confirmed TX hash
 *      - Proof 2: `create_escrow` (7 XLM, SHA-256 hash-lock) -> real confirmed TX hash
 *      - Proof 3: `settle_escrow_by_preimage` (on-chain SHA-256 verify + settlement) -> real TX hash
 *      - Proof 4: `simulateTransaction` policy rejections -> Error(Contract, #10) & Error(Contract, #12)
 *      - Proof 5: `revoke_session` (real kill-switch TX) + simulation -> Error(Contract, #8)
 *   6. Writes public-only verifiable proof metadata to `deployments/testnet.json`.
 */

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  Operation,
  StrKey,
  TransactionBuilder,
  hash,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const RPC_URL = process.env.STELLAR_RPC_URL || 'https://soroban-testnet.stellar.org';
const NETWORK_PASSPHRASE =
  process.env.STELLAR_NETWORK_PASSPHRASE || Networks.TESTNET;
const FRIENDBOT_URL =
  process.env.STELLAR_FRIENDBOT_URL || 'https://friendbot.stellar.org';
const WASM_PATH = path.join(
  REPO_ROOT,
  'target',
  'wasm32v1-none',
  'release',
  'orbit_vault.wasm',
);
const DEPLOYMENT_OUTPUT_PATH = path.join(REPO_ROOT, 'deployments', 'testnet.json');
const EXPLORER_BASE = 'https://stellar.expert/explorer/testnet';
const DEFAULT_MAX_INCLUSION_FEE = '100000'; // 0.01 XLM max inclusion fee cap
const SECRET_SEED_PATTERN = /(?<![A-Z2-7])S[A-Z2-7]{55}(?![A-Z2-7])/;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function explorerTxUrl(txHash) {
  return `${EXPLORER_BASE}/tx/${txHash}`;
}

function explorerContractUrl(contractId) {
  return `${EXPLORER_BASE}/contract/${contractId}`;
}

function explorerAccountUrl(publicKey) {
  return `${EXPLORER_BASE}/account/${publicKey}`;
}

function deriveContractId(deployerPublicKey, saltBuffer) {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: hash(Buffer.from(NETWORK_PASSPHRASE, 'utf8')),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({
          address: Address.fromString(deployerPublicKey).toScAddress(),
          salt: saltBuffer,
        }),
      ),
    }),
  );
  return StrKey.encodeContract(hash(preimage.toXDR()));
}

async function fundWithFriendbot(label, publicKey) {
  const url = `${FRIENDBOT_URL}?addr=${encodeURIComponent(publicKey)}`;
  const maxAttempts = 4;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const response = await fetch(url);
      if (response.ok) {
        console.log(`[friendbot] Funded ${label}: ${publicKey}`);
        return;
      }
      const text = await response.text();
      if (response.status === 400 && text.includes('createAccountAlreadyExist')) {
        console.log(`[friendbot] ${label} already funded: ${publicKey}`);
        return;
      }
      throw new Error(`HTTP ${response.status}: ${text.slice(0, 240)}`);
    } catch (err) {
      if (attempt === maxAttempts) {
        throw new Error(`Friendbot failed for ${label} (${publicKey}): ${err.message}`);
      }
      const waitMs = 1500 * attempt;
      console.warn(
        `[friendbot] Retry ${attempt}/${maxAttempts} for ${label} in ${waitMs}ms (${err.message})`,
      );
      await sleep(waitMs);
    }
  }
}

async function submitOperation({
  server,
  signer,
  operation,
  label,
  fee = DEFAULT_MAX_INCLUSION_FEE,
}) {
  const maxSendAttempts = 4;

  for (let attempt = 1; attempt <= maxSendAttempts; attempt += 1) {
    const account = await server.getAccount(signer.publicKey());
    const tx = new TransactionBuilder(account, {
      fee: String(fee),
      networkPassphrase: NETWORK_PASSPHRASE,
    })
      .addOperation(operation)
      .setTimeout(180)
      .build();

    const prepared = await server.prepareTransaction(tx);
    prepared.sign(signer);

    const sent = await server.sendTransaction(prepared);
    if (sent.status === 'TRY_AGAIN_LATER') {
      if (attempt === maxSendAttempts) {
        throw new Error(`[${label}] RPC returned TRY_AGAIN_LATER after ${maxSendAttempts} attempts`);
      }
      const waitMs = 2000 * attempt;
      console.warn(`[${label}] TRY_AGAIN_LATER — retrying in ${waitMs}ms...`);
      await sleep(waitMs);
      continue;
    }

    if (sent.status === 'ERROR') {
      const detail = sent.errorResult
        ? sent.errorResult.result().switch().name
        : 'unknown sendTransaction error';
      if (detail === 'txBadSeq' && attempt < maxSendAttempts) {
        console.warn(`[${label}] txBadSeq — refreshing account sequence and retrying in 2000ms...`);
        await sleep(2000);
        continue;
      }
      throw new Error(`[${label}] sendTransaction failed (${detail})`);
    }

    const result = await server.pollTransaction(sent.hash, {
      attempts: 40,
      sleepStrategy: () => 2000,
    });

    if (result.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new Error(
        `[${label}] Transaction ${sent.hash} did not succeed (status=${result.status})`,
      );
    }

    const record = {
      label,
      txHash: sent.hash,
      ledger: result.ledger,
      explorerUrl: explorerTxUrl(sent.hash),
      returnValue: result.returnValue || null,
    };

    console.log(`[tx] ${label} -> ledger ${result.ledger} | ${sent.hash}`);
    return record;
  }

  throw new Error(`[${label}] Exhausted transaction submission attempts.`);
}

async function simulateExpectedRejection({
  server,
  signer,
  operation,
  label,
  expectedErrorCode,
  expectedErrorName,
}) {
  const account = await server.getAccount(signer.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: String(BASE_FEE),
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(operation)
    .setTimeout(180)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationError(sim)) {
    throw new Error(
      `[${label}] Expected Soroban contract error #${expectedErrorCode} (${expectedErrorName}), but simulation succeeded!`,
    );
  }

  const expectedToken = `Error(Contract, #${expectedErrorCode})`;
  if (!sim.error.includes(expectedToken)) {
    throw new Error(
      `[${label}] Expected "${expectedToken}" in RPC simulation error, got: ${sim.error}`,
    );
  }

  const record = {
    label,
    expectedError: `${expectedToken} (${expectedErrorName})`,
    errorCode: expectedErrorCode,
    errorName: expectedErrorName,
    expectedErrorCode,
    expectedErrorName,
    description: `Soroban RPC rejected invocation with ${expectedToken} (${expectedErrorName})`,
    rpcError: sim.error,
    blocked: true,
    ledger: sim.latestLedger,
  };

  console.log(`[sim-blocked] ${label} -> ${expectedToken} (${expectedErrorName})`);
  return record;
}

async function readVaultStateOnChain({ server, signer, contract }) {
  const account = await server.getAccount(signer.publicKey());
  const tx = new TransactionBuilder(account, {
    fee: String(BASE_FEE),
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(contract.call('get_vault_state'))
    .setTimeout(180)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (!rpc.Api.isSimulationSuccess(sim) || !sim.result?.retval) {
    throw new Error('Failed to simulate get_vault_state on-chain.');
  }
  const raw = scValToNative(sim.result.retval);
  return {
    owner: String(raw.owner),
    token: String(raw.token),
    balanceStroops: BigInt(raw.balance).toString(),
    reservedStroops: BigInt(raw.reserved_balance).toString(),
    availableStroops: (BigInt(raw.balance) - BigInt(raw.reserved_balance)).toString(),
    frozen: Boolean(raw.frozen),
    paymentCount: Number(raw.payment_count),
    escrowCount: Number(raw.escrow_count),
  };
}

async function main() {
  console.log('=== OrbitVault Live Stellar Testnet Deployer & On-Chain Prover ===');
  console.log(`RPC URL: ${RPC_URL}`);

  if (!fs.existsSync(WASM_PATH)) {
    throw new Error(
      `Compiled Soroban WASM not found at ${WASM_PATH}. Run "npm run build:contract" first.`,
    );
  }

  const wasmBuffer = fs.readFileSync(WASM_PATH);
  const wasmHashBuffer = hash(wasmBuffer);
  const wasmHashHex = wasmHashBuffer.toString('hex');
  console.log(`[wasm] Loaded ${wasmBuffer.length} bytes (sha256=${wasmHashHex})`);

  const server = new rpc.Server(RPC_URL);
  const health = await server.getHealth();
  console.log(`[rpc] Healthy (latestLedger=${health.latestLedger})`);

  // Ephemeral Testnet keypairs — secrets stay strictly in memory and are NEVER written or logged
  const owner = Keypair.random();
  const agent = Keypair.random();
  const provider = Keypair.random();
  const rogue = Keypair.random();

  await fundWithFriendbot('owner', owner.publicKey());
  await sleep(400);
  await fundWithFriendbot('agent', agent.publicKey());
  await sleep(400);
  await fundWithFriendbot('provider', provider.publicKey());
  await sleep(400);

  const transactions = [];
  const simulations = [];
  const pushTx = ({ label, txHash, ledger, explorerUrl }, action = label, details = undefined) => {
    transactions.push({
      label,
      action,
      status: 'CONFIRMED',
      txHash,
      ledger,
      explorerUrl,
      ...(details ? { details } : {}),
    });
  };

  // Step 1: Upload OrbitVault WASM
  const uploadTx = await submitOperation({
    server,
    signer: owner,
    label: 'upload_wasm',
    operation: Operation.uploadContractWasm({ wasm: wasmBuffer }),
  });
  pushTx(uploadTx);

  // Step 2: Instantiate OrbitVault contract on Testnet
  const salt = crypto.randomBytes(32);
  const expectedContractId = deriveContractId(owner.publicKey(), salt);
  const createTx = await submitOperation({
    server,
    signer: owner,
    label: 'create_contract',
    operation: Operation.createCustomContract({
      address: Address.fromString(owner.publicKey()),
      wasmHash: wasmHashBuffer,
      salt,
    }),
  });
  pushTx(createTx);

  const contractId = createTx.returnValue
    ? Address.fromScVal(createTx.returnValue).toString()
    : expectedContractId;

  if (!StrKey.isValidContract(contractId)) {
    throw new Error(`Invalid deployed contractId: ${contractId}`);
  }
  console.log(`[contract] Deployed OrbitVault: ${contractId}`);
  console.log(`[explorer] ${explorerContractUrl(contractId)}`);

  const contract = new Contract(contractId);
  const xlmSacId = Asset.native().contractId(NETWORK_PASSPHRASE);

  const ownerScAddr = Address.fromString(owner.publicKey()).toScVal();
  const agentScAddr = Address.fromString(agent.publicKey()).toScVal();
  const providerScAddr = Address.fromString(provider.publicKey()).toScVal();
  const rogueScAddr = Address.fromString(rogue.publicKey()).toScVal();
  const xlmSacScAddr = Address.fromString(xlmSacId).toScVal();

  // Step 3: Initialize vault with native XLM SAC
  const initTx = await submitOperation({
    server,
    signer: owner,
    label: 'initialize',
    operation: contract.call('initialize', ownerScAddr, xlmSacScAddr),
  });
  pushTx(initTx);

  // Step 4: Deposit 50 XLM (500_000_000 stroops)
  const depositAmount = 500_000_000n;
  const depositTx = await submitOperation({
    server,
    signer: owner,
    label: 'deposit_50_xlm',
    operation: contract.call(
      'deposit',
      ownerScAddr,
      nativeToScVal(depositAmount, { type: 'i128' }),
    ),
  });
  pushTx(depositTx);

  // Step 5: Register delegated AI agent session
  // per_tx_cap = 10 XLM, window_cap = 25 XLM, window_ledgers = 200, TTL = +50_000 ledgers
  const currentLedgerInfo = await server.getLatestLedger();
  const sessionExpiresAtLedger = currentLedgerInfo.sequence + 50_000;
  const perTxCap = 100_000_000n; // 10 XLM
  const windowCap = 250_000_000n; // 25 XLM
  const windowLedgers = 200;

  const registerTx = await submitOperation({
    server,
    signer: owner,
    label: 'register_session',
    operation: contract.call(
      'register_session',
      agentScAddr,
      nativeToScVal(perTxCap, { type: 'i128' }),
      nativeToScVal(windowCap, { type: 'i128' }),
      nativeToScVal(windowLedgers, { type: 'u32' }),
      nativeToScVal(sessionExpiresAtLedger, { type: 'u32' }),
      xdr.ScVal.scvVec([providerScAddr]),
    ),
  });
  pushTx(registerTx);

  // Proof 1: Direct policy-enforced x402 payment (5 XLM -> provider)
  const directMemoHash = hash(Buffer.from('orbitvault:testnet:proof1:pay_direct:v1', 'utf8'));
  const payDirectTx = await submitOperation({
    server,
    signer: agent,
    label: 'proof_1_pay_direct_5_xlm',
    operation: contract.call(
      'pay_direct',
      agentScAddr,
      providerScAddr,
      nativeToScVal(50_000_000n, { type: 'i128' }),
      xdr.ScVal.scvBytes(directMemoHash),
    ),
  });
  pushTx(payDirectTx);

  // Proof 2: Create SHA-256 hash-locked escrow (7 XLM -> provider)
  const preimageBuffer = Buffer.from(
    'orbitvault:x402:risk-oracle:deliverable:testnet-proof:v1',
    'utf8',
  );
  const expectedProofHashBuffer = hash(preimageBuffer);
  const taskHashBuffer = hash(
    Buffer.from('orbitvault:x402:risk-oracle:task:testnet-proof:v1', 'utf8'),
  );
  const escrowDeadlineLedger = (await server.getLatestLedger()).sequence + 2000;

  const createEscrowTx = await submitOperation({
    server,
    signer: agent,
    label: 'proof_2_create_escrow_7_xlm',
    operation: contract.call(
      'create_escrow',
      agentScAddr,
      providerScAddr,
      nativeToScVal(70_000_000n, { type: 'i128' }),
      xdr.ScVal.scvBytes(taskHashBuffer),
      xdr.ScVal.scvBytes(expectedProofHashBuffer),
      nativeToScVal(escrowDeadlineLedger, { type: 'u32' }),
    ),
  });
  pushTx(createEscrowTx);

  const escrowId = createEscrowTx.returnValue
    ? BigInt(scValToNative(createEscrowTx.returnValue))
    : 1n;

  // Proof 3: Trustless on-chain SHA-256 preimage settlement
  const settleEscrowTx = await submitOperation({
    server,
    signer: provider,
    label: 'proof_3_settle_escrow_by_preimage',
    operation: contract.call(
      'settle_escrow_by_preimage',
      providerScAddr,
      nativeToScVal(escrowId, { type: 'u64' }),
      xdr.ScVal.scvBytes(preimageBuffer),
    ),
  });
  pushTx(settleEscrowTx);

  // Proof 4a: On-chain Soroban simulation rejecting PerTxCapExceeded (#10) — 50 XLM > 10 XLM cap
  const simCapExceeded = await simulateExpectedRejection({
    server,
    signer: agent,
    label: 'proof_4a_reject_per_tx_cap_50_xlm',
    expectedErrorCode: 10,
    expectedErrorName: 'PerTxCapExceeded',
    operation: contract.call(
      'pay_direct',
      agentScAddr,
      providerScAddr,
      nativeToScVal(500_000_000n, { type: 'i128' }),
      xdr.ScVal.scvBytes(directMemoHash),
    ),
  });
  simulations.push(simCapExceeded);

  // Proof 4b: On-chain Soroban simulation rejecting RecipientNotAllowed (#12) — rogue recipient
  const simRogueRecipient = await simulateExpectedRejection({
    server,
    signer: agent,
    label: 'proof_4b_reject_rogue_recipient',
    expectedErrorCode: 12,
    expectedErrorName: 'RecipientNotAllowed',
    operation: contract.call(
      'pay_direct',
      agentScAddr,
      rogueScAddr,
      nativeToScVal(10_000_000n, { type: 'i128' }),
      xdr.ScVal.scvBytes(directMemoHash),
    ),
  });
  simulations.push(simRogueRecipient);

  // Proof 5a: Instant on-chain kill-switch (`revoke_session`)
  const revokeTx = await submitOperation({
    server,
    signer: owner,
    label: 'proof_5_revoke_session_kill_switch',
    operation: contract.call('revoke_session', agentScAddr),
  });
  pushTx(revokeTx);

  // Proof 5b: On-chain Soroban simulation verifying revoked session cannot spend (#8 SessionRevoked)
  const simSessionRevoked = await simulateExpectedRejection({
    server,
    signer: agent,
    label: 'proof_5_reject_revoked_session',
    expectedErrorCode: 8,
    expectedErrorName: 'SessionRevoked',
    operation: contract.call(
      'pay_direct',
      agentScAddr,
      providerScAddr,
      nativeToScVal(10_000_000n, { type: 'i128' }),
      xdr.ScVal.scvBytes(directMemoHash),
    ),
  });
  simulations.push(simSessionRevoked);

  // Final verified on-chain vault state readback & strict accounting invariant assertions
  const finalVaultState = await readVaultStateOnChain({ server, signer: owner, contract });
  if (
    finalVaultState.balanceStroops !== '380000000' ||
    finalVaultState.reservedStroops !== '0' ||
    finalVaultState.paymentCount !== 1 ||
    finalVaultState.escrowCount !== 1
  ) {
    throw new Error(
      `On-chain accounting invariant mismatch after proofs: ${JSON.stringify(finalVaultState)}`,
    );
  }
  const latestLedger = (await server.getLatestLedger()).sequence;

  const deploymentRecord = {
    network: 'Stellar Testnet',
    networkPassphrase: NETWORK_PASSPHRASE,
    rpcUrl: RPC_URL,
    contractId,
    contractExplorerUrl: explorerContractUrl(contractId),
    wasmHash: wasmHashHex,
    tokenId: xlmSacId,
    xlmSacId,
    tokenSacId: xlmSacId,
    latestLedger,
    deployedAt: new Date().toISOString(),
    accounts: {
      owner: owner.publicKey(),
      agent: agent.publicKey(),
      provider: provider.publicKey(),
      rogue: rogue.publicKey(),
      explorerUrls: {
        owner: explorerAccountUrl(owner.publicKey()),
        agent: explorerAccountUrl(agent.publicKey()),
        provider: explorerAccountUrl(provider.publicKey()),
      },
    },
    policy: {
      depositStroops: depositAmount.toString(),
      perTxCapStroops: perTxCap.toString(),
      windowCapStroops: windowCap.toString(),
      windowLedgers,
      expiresAtLedger: sessionExpiresAtLedger,
    },
    escrowProof: {
      escrowId: escrowId.toString(),
      amountStroops: '70000000',
      taskHash: taskHashBuffer.toString('hex'),
      expectedProofHash: expectedProofHashBuffer.toString('hex'),
      deadlineLedger: escrowDeadlineLedger,
      verifiedOnChain: true,
    },
    finalVaultState,
    transactions,
    simulations,
  };

  const jsonOutput = `${JSON.stringify(deploymentRecord, null, 2)}\n`;
  if (SECRET_SEED_PATTERN.test(jsonOutput)) {
    throw new Error('SECURITY ABORT: Detected Stellar secret seed pattern in deployment output!');
  }

  fs.mkdirSync(path.dirname(DEPLOYMENT_OUTPUT_PATH), { recursive: true });
  fs.writeFileSync(DEPLOYMENT_OUTPUT_PATH, jsonOutput, 'utf8');

  console.log(`\n[done] Wrote public-only live Testnet proof artifact -> ${DEPLOYMENT_OUTPUT_PATH}`);
  console.log(
    `[done] Verified ${transactions.length} on-chain transactions & ${simulations.length} policy rejection simulations.`,
  );
  console.log(`[done] Final on-chain vault balance: ${finalVaultState.balanceStroops} stroops (reserved: ${finalVaultState.reservedStroops})`);
}

main().catch((err) => {
  console.error('\n[deploy-testnet] FAILED:', err?.stack || err?.message || err);
  process.exit(1);
});
