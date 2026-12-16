import { useMemo, useState } from 'react';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  KeyRound,
  Power,
  Send,
  ShieldAlert,
  Terminal,
} from 'lucide-react';
import {
  formatTelemetryTime,
  formatXlm,
  isSafeExplorerUrl,
  truncateMiddle,
} from '../lib/format';
import type { EscrowView, TelemetryEvent, TelemetryEventCategory } from '../lib/types';

interface AuditLogPanelProps {
  events: TelemetryEvent[];
  escrows: EscrowView[];
}

type AuditFilter = 'all' | TelemetryEventCategory | 'escrows_table';

export function AuditLogPanel({ events, escrows }: AuditLogPanelProps) {
  const [filter, setFilter] = useState<AuditFilter>('all');
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const orderedEvents = useMemo(() => {
    const filtered =
      filter === 'all' || filter === 'escrows_table'
        ? events
        : events.filter((evt) => evt.category === filter);
    return [...filtered].sort((a, b) => {
      const ta = Date.parse(a.timestamp);
      const tb = Date.parse(b.timestamp);
      if (Number.isFinite(ta) && Number.isFinite(tb) && tb !== ta) {
        return tb - ta;
      }
      return 0;
    });
  }, [events, filter]);

  const orderedEscrows = useMemo(
    () =>
      [...escrows].sort((a, b) => {
        const na = Number(a.escrowId);
        const nb = Number(b.escrowId);
        if (Number.isFinite(na) && Number.isFinite(nb) && nb !== na) {
          return nb - na;
        }
        return 0;
      }),
    [escrows],
  );

  const blockedCount = useMemo(
    () => events.filter((e) => e.category === 'attack').length,
    [events],
  );

  const renderCategoryIcon = (category: TelemetryEventCategory) => {
    switch (category) {
      case 'attack':
        return <ShieldAlert size={14} className="icon-crimson" />;
      case 'escrow':
        return <KeyRound size={14} className="icon-amber" />;
      case 'kill_switch':
        return <Power size={14} className="icon-amber" />;
      case 'payment':
        return <Send size={14} className="icon-emerald" />;
      default:
        return <Terminal size={14} className="icon-cyan" />;
    }
  };

  return (
    <section className="dock-panel" aria-label="Live Policy and Escrow Audit Log">
      <div className="panel-header">
        <div className="panel-title-wrap">
          <Activity size={17} className="icon-emerald" />
          <div>
            <h2>Live Policy &amp; Escrow Audit Log</h2>
            <p className="panel-subtitle">
              Real-time settlements, SHA-256 hash-locks, blocked attacks &amp; kill-switches
            </p>
          </div>
        </div>
        <div className="audit-counts mono">
          <span className="status-pill pill-cyan">{events.length} EVENTS</span>
          {blockedCount > 0 && (
            <span className="status-pill pill-crimson">{blockedCount} BLOCKED</span>
          )}
        </div>
      </div>

      <div className="audit-filter-bar" role="group" aria-label="Filter Audit Events">
        {(
          [
            ['all', 'All'],
            ['payment', 'Payments'],
            ['escrow', 'Escrows'],
            ['attack', 'Blocked'],
            ['kill_switch', 'Kill-Switch'],
            ['escrows_table', `Hash-Locks (${escrows.length})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={filter === key}
            className={`filter-pill ${filter === key ? 'filter-pill-active' : ''}`}
            onClick={() => setFilter(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {filter === 'escrows_table' ? (
        <div className="escrow-ledger-list">
          {escrows.length === 0 ? (
            <div className="empty-audit-state">
              <KeyRound size={22} className="icon-amber" />
              <p>
                No SHA-256 escrows created yet. Click{' '}
                <strong>Run SHA-256 Escrow (Valid Preimage)</strong> above to hash-lock and settle
                an atomic delivery escrow.
              </p>
            </div>
          ) : (
            orderedEscrows.map((escrow) => (
              <article key={String(escrow.escrowId)} className="escrow-record-card">
                <div className="escrow-record-head">
                  <div className="escrow-id-group">
                    <span className="mono escrow-id-badge">ESCROW #{escrow.escrowId}</span>
                    <span className="mono text-amber">{formatXlm(escrow.amountStroops)}</span>
                  </div>
                  <span
                    className={`status-pill mono ${
                      escrow.status === 'Settled'
                        ? 'pill-emerald'
                        : escrow.status === 'Refunded'
                          ? 'pill-crimson'
                          : 'pill-amber'
                    }`}
                  >
                    {escrow.status.toUpperCase()}
                  </span>
                </div>

                <div className="escrow-hash-grid mono">
                  <div>
                    <span className="meta-label">TASK HASH</span>
                    <span>{truncateMiddle(escrow.taskHash, 10, 8)}</span>
                  </div>
                  <div>
                    <span className="meta-label">EXPECTED SHA-256 PROOF</span>
                    <span>{truncateMiddle(escrow.expectedProofHash, 10, 8)}</span>
                  </div>
                  <div>
                    <span className="meta-label">PROVIDER</span>
                    <span>{truncateMiddle(escrow.provider, 8, 6)}</span>
                  </div>
                </div>
              </article>
            ))
          )}
        </div>
      ) : orderedEvents.length === 0 ? (
        <div className="empty-audit-state">
          <Terminal size={22} className="icon-cyan" />
          <p>No telemetry events in this filter yet.</p>
        </div>
      ) : (
        <div className="audit-feed">
          {orderedEvents.map((evt) => {
            const hasReceiptDetails = Boolean(
              evt.proofHash ||
                evt.deliverableHash ||
                evt.txHash ||
                evt.preimage ||
                evt.deliverable,
            );
            const isExpanded = Boolean(expandedIds[evt.id]);
            const safeUrl =
              evt.explorerUrl && isSafeExplorerUrl(evt.explorerUrl) ? evt.explorerUrl : null;

            return (
              <article
                key={evt.id}
                className={`audit-row audit-severity-${evt.severity}`}
              >
                <div className="audit-row-main">
                  <div className="audit-row-top">
                    <div className="audit-row-title">
                      {renderCategoryIcon(evt.category)}
                      <strong>{evt.title}</strong>
                      {typeof evt.errorCode === 'number' && (
                        <span className="error-code-pill mono">
                          #{evt.errorCode} {evt.errorName ?? ''}
                        </span>
                      )}
                    </div>

                    <div className="audit-row-right mono">
                      {evt.amountStroops && (
                        <span className="audit-amount">{formatXlm(evt.amountStroops)}</span>
                      )}
                      <span className="audit-time">{formatTelemetryTime(evt.timestamp)}</span>
                    </div>
                  </div>

                  {evt.message && <p className="audit-message">{evt.message}</p>}

                  <div className="audit-row-footer">
                    <div className="audit-tags mono">
                      {evt.agentId && <span className="mini-tag">agent:{evt.agentId}</span>}
                      {evt.serviceId && <span className="mini-tag">svc:{evt.serviceId}</span>}
                      {evt.txHash &&
                        (safeUrl ? (
                          <a
                            href={safeUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-explorer-link"
                          >
                            tx:{truncateMiddle(evt.txHash, 6, 5)}
                            <ExternalLink size={10} />
                          </a>
                        ) : (
                          <span className="mini-tag" title={evt.txHash}>
                            tx:{truncateMiddle(evt.txHash, 6, 5)}
                          </span>
                        ))}
                    </div>

                    {hasReceiptDetails && (
                      <button
                        type="button"
                        className="btn-receipt-toggle"
                        onClick={() => toggleExpand(evt.id)}
                        aria-expanded={isExpanded}
                      >
                        {isExpanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                        <span>SHA-256 Receipt</span>
                      </button>
                    )}
                  </div>

                  {isExpanded && hasReceiptDetails && (
                    <div className="receipt-drawer mono">
                      {evt.txHash && (
                        <div className="receipt-line">
                          <span>TX Hash</span>
                          <span>{evt.txHash}</span>
                        </div>
                      )}
                      {evt.proofHash && (
                        <div className="receipt-line">
                          <span>Proof SHA-256</span>
                          <span>{evt.proofHash}</span>
                        </div>
                      )}
                      {evt.deliverableHash && (
                        <div className="receipt-line">
                          <span>Deliverable SHA-256</span>
                          <span>{evt.deliverableHash}</span>
                        </div>
                      )}
                      {evt.preimage && (
                        <div className="receipt-line">
                          <span>Verified Preimage</span>
                          <span>{evt.preimage}</span>
                        </div>
                      )}
                      {evt.deliverable !== undefined && evt.deliverable !== null && (
                        <pre className="receipt-json">
                          {typeof evt.deliverable === 'string'
                            ? evt.deliverable
                            : JSON.stringify(evt.deliverable, null, 2)}
                        </pre>
                      )}
                    </div>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </section>
  );
}
