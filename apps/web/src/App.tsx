import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import {
  executeDemoAttack,
  executeDemoEscrow,
  executeDemoPay,
  executeKillSwitch,
  executeReset,
  fetchDeployment,
  fetchVaultState,
} from './lib/api';
import { formatXlm } from './lib/format';
import type {
  ActionFeedback,
  AgentSessionView,
  AttackType,
  DeploymentProof,
  OrbitalImpulse,
  VaultStateResponse,
} from './lib/types';
import { AuditLogPanel } from './components/AuditLogPanel';
import { CommandDeck } from './components/CommandDeck';
import { OrbitalVaultCanvas } from './components/OrbitalVaultCanvas';
import { TestnetProofCard } from './components/TestnetProofCard';
import { TopTelemetryHeader } from './components/TopTelemetryHeader';

export function App() {
  const [vaultState, setVaultState] = useState<VaultStateResponse | null>(null);
  const [deployment, setDeployment] = useState<DeploymentProof | null>(null);
  const [selectedAgentId, setSelectedAgentId] = useState<string>('');
  const [selectedServiceId, setSelectedServiceId] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [impulse, setImpulse] = useState<OrbitalImpulse | null>(null);
  const [feedback, setFeedback] = useState<ActionFeedback | null>(null);

  const counterRef = useRef<number>(1);
  const nextId = () => {
    counterRef.current += 1;
    return counterRef.current;
  };

  const syncSelections = useCallback((state: VaultStateResponse) => {
    setSelectedAgentId((prev) =>
      state.sessions.some((s) => s.agentId === prev)
        ? prev
        : (state.sessions[0]?.agentId ?? ''),
    );
    setSelectedServiceId((prev) =>
      state.services.some((s) => s.serviceId === prev)
        ? prev
        : (state.services[0]?.serviceId ?? ''),
    );
  }, []);

  const loadInitialTelemetry = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [state, dep] = await Promise.all([
        fetchVaultState(),
        fetchDeployment().catch(() => null),
      ]);
      setVaultState(state);
      setDeployment(dep);
      syncSelections(state);
    } catch (err) {
      setLoadError(
        err instanceof Error
          ? err.message
          : 'Unable to reach OrbitVault Gateway API at /api/vault/state',
      );
    } finally {
      setLoading(false);
    }
  }, [syncSelections]);

  useEffect(() => {
    void loadInitialTelemetry();
  }, [loadInitialTelemetry]);

  const activeAgent =
    vaultState?.sessions.find((s) => s.agentId === selectedAgentId) ??
    vaultState?.sessions[0] ??
    null;
  const activeService =
    vaultState?.services.find((s) => s.serviceId === selectedServiceId) ??
    vaultState?.services[0] ??
    null;

  const handleExecutePay = async () => {
    if (!activeAgent || !activeService) {
      return;
    }
    setBusyAction('pay');
    try {
      const result = await executeDemoPay(activeAgent.agentId, activeService.serviceId);
      setVaultState(result.state);
      syncSelections(result.state);

      const actionId = nextId();
      if (result.blocked) {
        const codeTag =
          typeof result.errorCode === 'number'
            ? `Error #${result.errorCode}${result.errorName ? ` ${result.errorName}` : ''}`
            : 'Policy Blocked';
        setImpulse({
          id: actionId,
          kind: 'blocked',
          agentId: activeAgent.agentId,
          serviceId: activeService.serviceId,
          label: `SHIELD DEFLECTED: ${codeTag}`,
          detail: result.reason,
        });
        setFeedback({
          id: actionId,
          tone: 'error',
          headline: `x402 Payment Rejected by Soroban Policy`,
          detail:
            result.reason ??
            'Policy invariant prevented outbound transfer from the OrbitVault core.',
          errorCode: result.errorCode,
          errorName: result.errorName,
          txHash: result.txHash,
          explorerUrl: result.explorerUrl,
        });
      } else {
        setImpulse({
          id: actionId,
          kind: 'payment',
          agentId: activeAgent.agentId,
          serviceId: activeService.serviceId,
          label: `SETTLED: ${formatXlm(activeService.priceStroops)} -> ${activeService.name}`,
          detail: result.deliverableHash ? `SHA-256 verified` : undefined,
        });
        setFeedback({
          id: actionId,
          tone: 'success',
          headline: `HTTP 402 -> Soroban Settled -> 200 Unlocked (${activeService.name})`,
          detail:
            result.reason ??
            `${activeAgent.name} settled ${formatXlm(activeService.priceStroops)} directly via OrbitVault and unlocked the verified x402 deliverable.`,
          txHash: result.txHash,
          explorerUrl: result.explorerUrl,
          proofHash: result.proofHash,
          deliverableHash: result.deliverableHash,
          deliverable: result.deliverable,
          x402Challenge: result.x402Challenge,
        });
      }
    } catch (err) {
      const actionId = nextId();
      setFeedback({
        id: actionId,
        tone: 'error',
        headline: 'Payment Request Failed',
        detail: err instanceof Error ? err.message : 'Unexpected gateway error',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleExecuteEscrow = async (tamperPreimage: boolean) => {
    if (!activeAgent || !activeService) {
      return;
    }
    setBusyAction(tamperPreimage ? 'escrow-tamper' : 'escrow-valid');
    try {
      const result = await executeDemoEscrow(
        activeAgent.agentId,
        activeService.serviceId,
        tamperPreimage,
      );
      setVaultState(result.state);
      syncSelections(result.state);

      const actionId = nextId();
      if (result.blocked) {
        if (result.errorCode === 18) {
          const name = result.errorName ?? 'InvalidPreimage';
          setImpulse({
            id: actionId,
            kind: 'blocked',
            agentId: activeAgent.agentId,
            serviceId: activeService.serviceId,
            label: `TAMPER BLOCKED: Error #18 ${name}`,
            detail: 'Escrow refunded safely to Vault Core',
          });
          setFeedback({
            id: actionId,
            tone: 'error',
            headline: `Tampered Preimage Rejected — Escrow Refunded Safely`,
            detail:
              result.reason ??
              `SHA-256 preimage mismatch rejected by Soroban contract (Error #18 ${name}); reserved XLM unlocked back to available treasury balance.`,
            errorCode: 18,
            errorName: name,
            txHash: result.txHash,
            explorerUrl: result.explorerUrl,
            proofHash: result.proofHash,
          });
        } else {
          const codeTag =
            typeof result.errorCode === 'number'
              ? `Error #${result.errorCode}${result.errorName ? ` ${result.errorName}` : ''}`
              : 'Policy Blocked';
          setImpulse({
            id: actionId,
            kind: 'blocked',
            agentId: activeAgent.agentId,
            serviceId: activeService.serviceId,
            label: `SHIELD DEFLECTED: ${codeTag}`,
            detail: result.reason,
          });
          setFeedback({
            id: actionId,
            tone: 'error',
            headline: `Escrow Creation Rejected by Soroban Policy`,
            detail:
              result.reason ??
              'Policy invariant prevented escrow creation before any funds were reserved.',
            errorCode: result.errorCode,
            errorName: result.errorName,
            txHash: result.txHash,
            explorerUrl: result.explorerUrl,
            proofHash: result.proofHash,
          });
        }
      } else {
        setImpulse({
          id: actionId,
          kind: 'escrow',
          agentId: activeAgent.agentId,
          serviceId: activeService.serviceId,
          label: `SHA-256 ESCROW SETTLED: ${formatXlm(activeService.priceStroops)}`,
          detail: `Preimage verified -> ${activeService.name}`,
        });
        setFeedback({
          id: actionId,
          tone: 'success',
          headline: `SHA-256 Hash-Locked Escrow Settled Atomically`,
          detail:
            result.reason ??
            `Locked ${formatXlm(activeService.priceStroops)} for ${activeService.name}, verified SHA-256 preimage on-chain, and released funds atomically.`,
          txHash: result.txHash,
          explorerUrl: result.explorerUrl,
          proofHash: result.proofHash,
          deliverableHash: result.deliverableHash,
          deliverable: result.deliverable,
        });
      }
    } catch (err) {
      const actionId = nextId();
      setFeedback({
        id: actionId,
        tone: 'error',
        headline: 'Escrow Execution Failed',
        detail: err instanceof Error ? err.message : 'Unexpected gateway error',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleExecuteAttack = async (attackType: AttackType) => {
    if (!activeAgent) {
      return;
    }
    setBusyAction(`attack-${attackType}`);
    try {
      const result = await executeDemoAttack(activeAgent.agentId, attackType);
      setVaultState(result.state);
      syncSelections(result.state);

      const actionId = nextId();
      const code = result.errorCode;
      const name = result.errorName ?? 'PolicyViolation';
      setImpulse({
        id: actionId,
        kind: 'blocked',
        agentId: activeAgent.agentId,
        serviceId: activeService?.serviceId,
        label:
          typeof code === 'number'
            ? `POLICY SHIELD BLOCKED: Error #${code} ${name}`
            : `POLICY SHIELD BLOCKED: ${name}`,
        detail: result.reason,
      });
      setFeedback({
        id: actionId,
        tone: 'error',
        headline: `Adversarial Attack Blocked by Soroban Policy Engine`,
        detail:
          result.reason ??
          `Attack (${attackType}) deflected with zero funds lost.`,
        errorCode: code,
        errorName: name,
        txHash: result.txHash,
        explorerUrl: result.explorerUrl,
      });
    } catch (err) {
      const actionId = nextId();
      setFeedback({
        id: actionId,
        tone: 'error',
        headline: 'Attack Simulation Failed',
        detail: err instanceof Error ? err.message : 'Unexpected gateway error',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleFreeze = async () => {
    if (!vaultState) {
      return;
    }
    const nextAction = vaultState.vault.frozen ? 'unfreeze' : 'freeze';
    setBusyAction('freeze');
    try {
      const result = await executeKillSwitch(nextAction);
      setVaultState(result.state);
      syncSelections(result.state);

      const actionId = nextId();
      if (nextAction === 'freeze') {
        setImpulse({
          id: actionId,
          kind: 'blocked',
          label: 'GLOBAL KILL-SWITCH ENGAGED',
          detail: 'All agent outflows frozen (#3 VaultFrozen)',
        });
      }
      setFeedback({
        id: actionId,
        tone: nextAction === 'freeze' ? 'warning' : 'info',
        headline:
          nextAction === 'freeze'
            ? 'Global Vault Freeze Engaged'
            : 'Global Vault Freeze Lifted',
        detail:
          result.reason ??
          (nextAction === 'freeze'
            ? 'Vault core locked. Every delegated agent payment and escrow creation is halted until owner unfreezes.'
            : 'Vault core restored to normal operational telemetry.'),
      });
    } catch (err) {
      setFeedback({
        id: nextId(),
        tone: 'error',
        headline: 'Kill-Switch Toggle Failed',
        detail: err instanceof Error ? err.message : 'Unexpected gateway error',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleSessionRevoke = async (agent: AgentSessionView) => {
    const nextAction = agent.revoked ? 'restore' : 'revoke';
    setBusyAction(`session-${agent.agentId}`);
    try {
      const result = await executeKillSwitch(nextAction, agent.agentId);
      setVaultState(result.state);
      syncSelections(result.state);

      const actionId = nextId();
      if (nextAction === 'revoke') {
        setImpulse({
          id: actionId,
          kind: 'blocked',
          agentId: agent.agentId,
          label: `SESSION REVOKED: ${agent.name}`,
          detail: 'Future calls reject with Error #8 SessionRevoked',
        });
      }
      setFeedback({
        id: actionId,
        tone: nextAction === 'revoke' ? 'warning' : 'success',
        headline:
          nextAction === 'revoke'
            ? `Agent Session Revoked (${agent.name})`
            : `Agent Session Restored (${agent.name})`,
        detail:
          result.reason ??
          (nextAction === 'revoke'
            ? `${agent.name} delegated session key revoked instantly on-chain.`
            : `${agent.name} delegated session key reactivated within policy guardrails.`),
      });
    } catch (err) {
      setFeedback({
        id: nextId(),
        tone: 'error',
        headline: 'Session Toggle Failed',
        detail: err instanceof Error ? err.message : 'Unexpected gateway error',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleResetSandbox = async () => {
    setBusyAction('reset');
    try {
      const fresh = await executeReset();
      setVaultState(fresh);
      syncSelections(fresh);
      setImpulse(null);
      setFeedback({
        id: nextId(),
        tone: 'info',
        headline: 'Sandbox Telemetry Reset',
        detail:
          'Balances, rolling budgets, session statuses, and local audit feed reset cleanly. Live Testnet deployment proofs preserved.',
      });
    } catch (err) {
      setFeedback({
        id: nextId(),
        tone: 'error',
        headline: 'Reset Failed',
        detail: err instanceof Error ? err.message : 'Unexpected gateway error',
      });
    } finally {
      setBusyAction(null);
    }
  };

  if (loading && !vaultState) {
    return (
      <main className="app-shell app-state-screen">
        <div className="state-card">
          <div className="orbital-spinner" aria-hidden="true" />
          <h1>Initializing OrbitVault Mission Control</h1>
          <p>Connecting to Stellar Soroban policy gateway &amp; telemetry feed...</p>
        </div>
      </main>
    );
  }

  if (loadError || !vaultState) {
    return (
      <main className="app-shell app-state-screen">
        <div className="state-card state-card-error" role="alert">
          <AlertTriangle size={28} className="icon-crimson" />
          <h1>Gateway Telemetry Unavailable</h1>
          <p>{loadError ?? 'Vault state could not be loaded.'}</p>
          <button
            type="button"
            className="btn-primary-action"
            onClick={() => void loadInitialTelemetry()}
          >
            <RefreshCw size={15} />
            <span>Retry Connection</span>
          </button>
        </div>
      </main>
    );
  }

  return (
    <div className="app-shell">
      <TopTelemetryHeader
        vault={vaultState.vault}
        deployment={deployment}
        busyAction={busyAction}
        onToggleFreeze={() => void handleToggleFreeze()}
        onResetSandbox={() => void handleResetSandbox()}
      />

      <main className="mission-main">
        <div className="mission-hero-grid">
          <OrbitalVaultCanvas
            vault={vaultState.vault}
            sessions={vaultState.sessions}
            services={vaultState.services}
            selectedAgentId={selectedAgentId}
            selectedServiceId={selectedServiceId}
            onSelectAgent={setSelectedAgentId}
            onSelectService={setSelectedServiceId}
            impulse={impulse}
          />

          <CommandDeck
            sessions={vaultState.sessions}
            services={vaultState.services}
            selectedAgentId={selectedAgentId}
            selectedServiceId={selectedServiceId}
            vaultFrozen={vaultState.vault.frozen}
            busyAction={busyAction}
            feedback={feedback}
            onSelectAgent={setSelectedAgentId}
            onSelectService={setSelectedServiceId}
            onToggleSessionRevoke={(agent) => void handleToggleSessionRevoke(agent)}
            onExecutePay={() => void handleExecutePay()}
            onExecuteEscrow={(tamper) => void handleExecuteEscrow(tamper)}
            onExecuteAttack={(attack) => void handleExecuteAttack(attack)}
          />
        </div>

        <div className="mission-dock-grid">
          <TestnetProofCard deployment={deployment} />
          <AuditLogPanel events={vaultState.events} escrows={vaultState.escrows} />
        </div>
      </main>
    </div>
  );
}

export default App;
