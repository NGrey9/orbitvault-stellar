import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  ExternalLink,
  Flame,
  KeyRound,
  Lock,
  Power,
  Send,
  ShieldAlert,
  ShieldCheck,
  ShieldOff,
  Sparkles,
} from 'lucide-react';
import {
  computeUsagePercent,
  formatXlm,
  isSafeExplorerUrl,
  truncateMiddle,
} from '../lib/format';
import type {
  ActionFeedback,
  AgentSessionView,
  AttackType,
  ServiceCatalogItem,
} from '../lib/types';

interface CommandDeckProps {
  sessions: AgentSessionView[];
  services: ServiceCatalogItem[];
  selectedAgentId: string;
  selectedServiceId: string;
  vaultFrozen: boolean;
  busyAction: string | null;
  feedback: ActionFeedback | null;
  onSelectAgent: (agentId: string) => void;
  onSelectService: (serviceId: string) => void;
  onToggleSessionRevoke: (agent: AgentSessionView) => void;
  onExecutePay: () => void;
  onExecuteEscrow: (tamperPreimage: boolean) => void;
  onExecuteAttack: (attackType: AttackType) => void;
}

export function CommandDeck({
  sessions,
  services,
  selectedAgentId,
  selectedServiceId,
  vaultFrozen,
  busyAction,
  feedback,
  onSelectAgent,
  onSelectService,
  onToggleSessionRevoke,
  onExecutePay,
  onExecuteEscrow,
  onExecuteAttack,
}: CommandDeckProps) {
  const activeAgent =
    sessions.find((s) => s.agentId === selectedAgentId) ?? sessions[0] ?? null;
  const activeService =
    services.find((s) => s.serviceId === selectedServiceId) ?? services[0] ?? null;

  const isServiceAllowed = (agent: AgentSessionView, service: ServiceCatalogItem): boolean => {
    if (agent.allowedServiceIds.includes(service.serviceId)) {
      return true;
    }
    return agent.allowedRecipients.includes(service.recipient);
  };

  const activeUsagePct = activeAgent
    ? computeUsagePercent(activeAgent.windowSpentStroops, activeAgent.windowCapStroops)
    : 0;

  return (
    <aside className="command-deck" aria-label="Agent Command Deck">
      {/* Agent Session Selector */}
      <section className="deck-card">
        <div className="deck-card-header">
          <div className="deck-card-title">
            <Bot size={16} className="icon-cyan" />
            <h2>Delegated AI Agent Session</h2>
          </div>
          <span className="deck-badge mono">{sessions.length} ORBITING</span>
        </div>

        <div className="selector-grid" role="radiogroup" aria-label="Select AI Agent">
          {sessions.map((session) => {
            const selected = session.agentId === activeAgent?.agentId;
            const pct = computeUsagePercent(
              session.windowSpentStroops,
              session.windowCapStroops,
            );
            return (
              <button
                key={session.agentId}
                type="button"
                role="radio"
                aria-checked={selected}
                className={`agent-tile ${selected ? 'tile-selected' : ''} ${
                  session.revoked ? 'tile-revoked' : ''
                }`}
                onClick={() => onSelectAgent(session.agentId)}
              >
                <div className="tile-top">
                  <span className="tile-name">{session.name}</span>
                  <span
                    className={`status-pill ${
                      session.revoked ? 'pill-crimson' : 'pill-emerald'
                    }`}
                  >
                    {session.revoked ? 'REVOKED' : 'ACTIVE'}
                  </span>
                </div>
                <span className="tile-role">{session.role}</span>
                <div className="mini-progress-track" aria-hidden="true">
                  <div
                    className={`mini-progress-fill ${
                      session.revoked || pct >= 85
                        ? 'fill-crimson'
                        : pct >= 55
                          ? 'fill-amber'
                          : 'fill-cyan'
                    }`}
                    style={{ width: `${Math.min(100, Math.max(2, pct))}%` }}
                  />
                </div>
              </button>
            );
          })}
        </div>

        {activeAgent && (
          <div className="agent-telemetry-box">
            <div className="agent-meta-row">
              <div>
                <span className="meta-label">SESSION KEY</span>
                <span className="meta-value mono" title={activeAgent.address}>
                  {truncateMiddle(activeAgent.address, 7, 6)}
                </span>
              </div>
              <div>
                <span className="meta-label">PER-TX CAP</span>
                <span className="meta-value mono text-cyan">
                  {formatXlm(activeAgent.perTxCapStroops)}
                </span>
              </div>
              <button
                type="button"
                className={`btn-session-kill ${
                  activeAgent.revoked ? 'btn-session-restore' : 'btn-session-revoke'
                }`}
                onClick={() => onToggleSessionRevoke(activeAgent)}
                disabled={busyAction !== null}
              >
                <Power size={13} />
                <span>{activeAgent.revoked ? 'Restore Session' : 'Revoke Session'}</span>
              </button>
            </div>

            <div className="budget-meter">
              <div className="budget-meter-labels">
                <span className="meta-label">
                  ROLLING WINDOW ({activeAgent.windowLedgers} ledgers)
                </span>
                <span className="mono budget-meter-nums">
                  {formatXlm(activeAgent.windowSpentStroops, { includeSymbol: false })} /{' '}
                  {formatXlm(activeAgent.windowCapStroops)} ({Math.round(activeUsagePct)}%)
                </span>
              </div>
              <div
                className="progress-track"
                role="progressbar"
                aria-valuenow={Math.round(activeUsagePct)}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label="Rolling window budget spent"
              >
                <div
                  className={`progress-fill ${
                    activeAgent.revoked || activeUsagePct >= 85
                      ? 'fill-crimson'
                      : activeUsagePct >= 55
                        ? 'fill-amber'
                        : 'fill-emerald'
                  }`}
                  style={{ width: `${Math.min(100, activeUsagePct)}%` }}
                />
              </div>
            </div>

            <div className="allowlist-row">
              <span className="meta-label">ALLOWLISTED SERVICES</span>
              <div className="allowlist-chips">
                {services.map((svc) => {
                  const allowed = isServiceAllowed(activeAgent, svc);
                  return (
                    <span
                      key={svc.serviceId}
                      className={`allow-chip ${allowed ? 'allow-chip-ok' : 'allow-chip-blocked'}`}
                    >
                      {allowed ? <ShieldCheck size={11} /> : <ShieldOff size={11} />}
                      <span>{svc.name}</span>
                    </span>
                  );
                })}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* x402 Service Selector + Action Console */}
      <section className="deck-card">
        <div className="deck-card-header">
          <div className="deck-card-title">
            <Sparkles size={16} className="icon-emerald" />
            <h2>x402 Service &amp; Settlement Console</h2>
          </div>
          {activeService && (
            <span className="deck-badge mono">{activeService.endpoint}</span>
          )}
        </div>

        <div className="service-grid" role="radiogroup" aria-label="Select x402 Service">
          {services.map((svc) => {
            const selected = svc.serviceId === activeService?.serviceId;
            const allowed = activeAgent ? isServiceAllowed(activeAgent, svc) : true;
            return (
                <button
                  key={svc.serviceId}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  className={`service-tile ${selected ? 'tile-selected' : ''}`}
                  onClick={() => onSelectService(svc.serviceId)}
                  title={`${svc.name} — ${svc.description}`}
                >
                <div className="tile-top">
                  <span className="tile-name">{svc.name}</span>
                  <span className="service-price mono">{formatXlm(svc.priceStroops)}</span>
                </div>
                <span className="tile-role">
                  {allowed ? 'Allowlisted x402 provider' : 'Not on agent allowlist (#12)'}
                </span>
              </button>
            );
          })}
        </div>

        <div className="action-stack">
          <button
            type="button"
            className="btn-primary-action"
            onClick={onExecutePay}
            disabled={busyAction !== null || !activeAgent || !activeService}
          >
            <Send size={15} />
            <span>
              {busyAction === 'pay'
                ? 'Negotiating HTTP 402 & Settling...'
                : 'Execute x402 Payment'}
            </span>
          </button>

          <div className="action-row-2col">
            <button
              type="button"
              className="btn-escrow-valid"
              onClick={() => onExecuteEscrow(false)}
              disabled={busyAction !== null || !activeAgent || !activeService}
            >
              <KeyRound size={14} />
              <span>
                {busyAction === 'escrow-valid'
                  ? 'Verifying SHA-256...'
                  : 'Run SHA-256 Escrow (Valid Preimage)'}
              </span>
            </button>

            <button
              type="button"
              className="btn-escrow-tamper"
              onClick={() => onExecuteEscrow(true)}
              disabled={busyAction !== null || !activeAgent || !activeService}
            >
              <Lock size={14} />
              <span>
                {busyAction === 'escrow-tamper'
                  ? 'Testing Tamper...'
                  : 'Test Tampered Preimage Attack'}
              </span>
            </button>
          </div>
        </div>
      </section>

      {/* Red Team Policy Guardrail Simulator */}
      <section className="deck-card deck-card-redteam">
        <div className="deck-card-header">
          <div className="deck-card-title">
            <ShieldAlert size={16} className="icon-crimson" />
            <h2>Red Team Policy Guardrail Simulator</h2>
          </div>
          <span className="deck-badge badge-crimson mono">ADVERSARIAL</span>
        </div>

        <p className="redteam-hint">
          Fire real adversarial payloads against Soroban vault invariants and watch the 3D Policy
          Shield deflect them on-chain.
        </p>

        <div className="redteam-grid">
          <button
            type="button"
            className="btn-attack"
            onClick={() => onExecuteAttack('runaway_cap')}
            disabled={busyAction !== null || !activeAgent}
          >
            <Flame size={14} />
            <span>Drain Attack: Exceed Per-Tx Cap (#10)</span>
          </button>

          <button
            type="button"
            className="btn-attack"
            onClick={() => onExecuteAttack('rogue_recipient')}
            disabled={busyAction !== null || !activeAgent}
          >
            <ShieldOff size={14} />
            <span>Rogue Recipient Attack (#12)</span>
          </button>

          <button
            type="button"
            className="btn-attack"
            onClick={() => onExecuteAttack('window_exhaust')}
            disabled={busyAction !== null || !activeAgent}
          >
            <AlertTriangle size={14} />
            <span>Exhaust Rolling Window (#11)</span>
          </button>
        </div>

        {vaultFrozen && (
          <p className="frozen-note mono">
            Note: Global Vault Freeze is active — all outflows currently reject with Error #3
            (VaultFrozen).
          </p>
        )}
      </section>

      {/* Live Action Feedback & Unlocked Deliverable Receipt */}
      <section
        className={`feedback-banner feedback-${feedback?.tone ?? 'info'}`}
        aria-live="polite"
      >
        {feedback ? (
          <>
            <div className="feedback-head">
              <div className="feedback-title-row">
                {feedback.tone === 'error' ? (
                  <ShieldAlert size={16} />
                ) : feedback.tone === 'warning' ? (
                  <AlertTriangle size={16} />
                ) : (
                  <CheckCircle2 size={16} />
                )}
                <strong>{feedback.headline}</strong>
              </div>
              {typeof feedback.errorCode === 'number' && (
                <span className="error-code-pill mono">
                  Error(Contract, #{feedback.errorCode})
                  {feedback.errorName ? ` · ${feedback.errorName}` : ''}
                </span>
              )}
            </div>

            <p className="feedback-detail">{feedback.detail}</p>

            {(feedback.txHash || feedback.proofHash || feedback.deliverableHash) && (
              <div className="feedback-hashes mono">
                {feedback.txHash && (
                  <div className="hash-kv">
                    <span>TX:</span>
                    {feedback.explorerUrl && isSafeExplorerUrl(feedback.explorerUrl) ? (
                      <a
                        href={feedback.explorerUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-explorer-link"
                      >
                        {truncateMiddle(feedback.txHash, 8, 8)}
                        <ExternalLink size={11} />
                      </a>
                    ) : (
                      <span>{truncateMiddle(feedback.txHash, 8, 8)}</span>
                    )}
                  </div>
                )}
                {feedback.proofHash && (
                  <div className="hash-kv">
                    <span>SHA-256 Proof:</span>
                    <span>{truncateMiddle(feedback.proofHash, 10, 8)}</span>
                  </div>
                )}
                {feedback.deliverableHash && (
                  <div className="hash-kv">
                    <span>Deliverable SHA-256:</span>
                    <span>{truncateMiddle(feedback.deliverableHash, 10, 8)}</span>
                  </div>
                )}
              </div>
            )}

            {feedback.deliverable !== undefined && feedback.deliverable !== null && (
              <details className="deliverable-drawer" open>
                <summary>Unlocked x402 Deliverable Payload</summary>
                <pre className="deliverable-pre mono">
                  {typeof feedback.deliverable === 'string'
                    ? feedback.deliverable
                    : JSON.stringify(feedback.deliverable, null, 2)}
                </pre>
              </details>
            )}
          </>
        ) : (
          <div className="feedback-placeholder">
            <Sparkles size={15} className="icon-cyan" />
            <span>
              Ready for telemetry. Select an agent and fire an x402 payment, SHA-256 escrow, or red
              team policy attack.
            </span>
          </div>
        )}
      </section>
    </aside>
  );
}
