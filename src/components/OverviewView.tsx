import React from 'react';
import { Download } from 'lucide-react';
import type { EngineStatusResponse, EvidenceItem } from './types';
import { StatusLabel } from './StatusLabel';

interface OverviewViewProps {
  status: EngineStatusResponse;
  onControl: (action: 'PAUSE' | 'FLAT' | 'HALT' | 'RESUME') => void;
  controlMessage: string | null;
  onOpenEvidence: (item: EvidenceItem) => void;
  onNavigateInvestigation: () => void;
}

const AGENT_DESCRIPTIONS: Record<string, string> = {
  HANDOFF_TRACER: 'Token identity & curve-to-pool inner instruction link',
  RESERVE_KEEPER: 'Raw integer vault ledger & quote reserve waterfall',
  ROUTE_CARTOGRAPHER: 'Shared vault collapse & destination removal test',
  DEPTH_CLOCK: 'Uninterrupted usable depth & duplicate rejection',
  ROUNDTRIP_LAB: 'Exact-size buy + 3 isolated post-buy stress exits',
  POSITION_DISPATCHER: 'Atomic paper reservations & EXIT_BLOCKED safety',
  POLICY_ENGINE: 'JSON Schema v2.0.0 validation & version pinning',
  DATA_QUALITY_MONITOR: 'Slots, conflicts, stale quotes & rollback guard',
  ATTRIBUTION_ENGINE: 'Denominator-backed stats & feed vs strategy losses',
};

export function OverviewView({
  status,
  onControl,
  controlMessage,
  onOpenEvidence,
  onNavigateInvestigation,
}: OverviewViewProps) {
  const pa = status.paper_account;

  return (
    <div className="space-y-6">
      {/* Dataset separation banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 bg-white border border-[#E2E8F0] rounded px-4 py-3">
        <div className="text-xs text-[#334155]">
          <span className="font-semibold text-[#0F172A]">Active Source:</span>{' '}
          <span className="font-mono">{status.dataset_mode}</span>
          {' · '}Network: <span className="font-mono">{status.network}</span>
          {' · '}Latest slot: <span className="font-mono tabular-nums">{status.latest_slot.toLocaleString('en-US')}</span>
          {' · '}Freshness: <span className="font-mono tabular-nums">{status.data_freshness_seconds}s</span>
          {' · '}Policy: <span className="font-mono">{status.active_policy_version}</span>
        </div>
        <div className="flex items-center gap-2">
          <StatusLabel state={status.provider_health} />
          <a
            href="/api/export"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded hover:bg-[#F8FAFC] whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5" />
            Export Audit JSON
          </a>
        </div>
      </div>

      {/* Primary KPI Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-5 bg-white border border-[#E2E8F0] rounded divide-y lg:divide-y-0 lg:divide-x divide-[#E2E8F0]">
        <div className="p-4">
          <div className="text-xs text-[#64748B]">Paper Free Cash</div>
          <div className="text-xl font-semibold font-mono tabular-nums text-[#0F172A] mt-1">{pa.free_cash}</div>
          <div className="text-[11px] text-[#64748B] mt-0.5">Starting: {pa.starting_balance} quote</div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#64748B]">Reserved Cash</div>
          <div className="text-xl font-semibold font-mono tabular-nums text-[#0F172A] mt-1">{pa.reserved_cash}</div>
          <div className="text-[11px] text-[#64748B] mt-0.5">
            Loss used: {pa.daily_loss_used} · Locked: {pa.locked_budget_quote ?? '0'}
          </div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#64748B]">Open / Blocked Exits</div>
          <div className="text-xl font-semibold font-mono tabular-nums text-[#0F172A] mt-1 flex flex-wrap items-baseline gap-x-1.5">
            <span>{pa.open_positions_count}</span>
            <span className="text-[#B91C1C] text-sm whitespace-nowrap">({pa.blocked_exits_count} blocked)</span>
          </div>
          <div className="text-[11px] text-[#64748B] mt-0.5">No cash invented on trap</div>
        </div>
        <div className="p-4">
          <div className="text-xs text-[#64748B]">Migration State</div>
          <div className="mt-1.5"><StatusLabel state={status.migration_state} /></div>
          <div className="text-[11px] text-[#64748B] mt-1 font-mono truncate">
            {status.handoff.linked_pool ? `${status.handoff.linked_pool.slice(0, 14)}…` : 'Unresolved'}
          </div>
        </div>
        <div className="p-4 col-span-2 lg:col-span-1">
          <div className="text-xs text-[#64748B]">Reconciliation & Fixtures</div>
          <div className="mt-1.5 flex items-center gap-2">
            <StatusLabel state={status.reconciliation_state} />
            <span className="text-xs font-mono tabular-nums text-[#0F172A]">
              {status.fixture_health.passed}/{status.fixture_health.total}
            </span>
          </div>
          <div className="text-[11px] text-[#64748B] mt-1">
            {status.fixture_health.all_critical_passed ? 'All critical invariants passing' : 'Critical failure — entries blocked'}
          </div>
        </div>
      </section>

      {/* Operational Controls */}
      <section className="bg-white border border-[#E2E8F0] rounded px-4 py-3.5 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <span className="text-sm font-semibold text-[#0F172A]">Operational State</span>
          <StatusLabel state={status.control_mode} />
          {controlMessage && <span className="text-xs text-[#475569]">{controlMessage}</span>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onControl('PAUSE')}
            className="px-3 py-1.5 text-xs font-medium bg-white text-[#0F172A] border border-[#CBD5E1] rounded hover:bg-[#F8FAFC] whitespace-nowrap"
          >
            Pause Entries
          </button>
          <button
            type="button"
            onClick={() => onControl('FLAT')}
            className="px-3 py-1.5 text-xs font-medium bg-white text-[#B45309] border border-[#FDE68A] rounded hover:bg-[#FFFBEB] whitespace-nowrap"
          >
            Flatten Paper
          </button>
          <button
            type="button"
            onClick={() => onControl('HALT')}
            className="px-3 py-1.5 text-xs font-medium bg-white text-[#B91C1C] border border-[#FECACA] rounded hover:bg-[#FEF2F2] whitespace-nowrap"
          >
            Halt & Checkpoint
          </button>
          <button
            type="button"
            onClick={() => onControl('RESUME')}
            className="px-3 py-1.5 text-xs font-medium bg-[#0F172A] text-white border border-[#0F172A] rounded hover:bg-[#1E293B] whitespace-nowrap"
          >
            Resume
          </button>
        </div>
      </section>

      {/* Timeline from last curve swap to first eligible ticket */}
      <section className="bg-white border border-[#E2E8F0] rounded p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#0F172A]">Curve-to-Eligible-Ticket Timeline</h2>
            <p className="text-xs text-[#64748B]">
              Distinct lifecycle stages from final curve swap to first verified round-trip ticket. Click any stage for raw evidence.
            </p>
          </div>
          <button
            type="button"
            onClick={onNavigateInvestigation}
            className="text-xs font-medium text-[#1D4ED8] hover:underline whitespace-nowrap"
          >
            Open full investigation →
          </button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
          {[
            { label: 'Last Curve Swap', detail: 'slot 310000100', state: 'CURVE_ACTIVE', reason: 'Final curve swap prior to graduation.', agent: 'HANDOFF_TRACER' },
            { label: 'Lookalike Rejected', detail: 'FAKE ALPHA (t+1s)', state: 'REJECTED', reason: status.handoff.rejected_lookalikes[0]?.failed_checks.join(', ') || 'Missing link', agent: 'HANDOFF_TRACER' },
            { label: 'Pool Linked & Funded', detail: 'ix 0.1.1 → 0.1.2', state: status.handoff.status, reason: status.handoff.reason, agent: 'HANDOFF_TRACER' },
            { label: 'LP Pull Masked', detail: 't=8s (−1,200 quote)', state: 'RESET', reason: 'Depth clock reset at 8s after failed sell probe and LP removal.', agent: 'DEPTH_CLOCK' },
            { label: 'Clock Passed', detail: `t=${status.depth_clock.first_eligible_time ?? '—'}s (3 samples)`, state: status.depth_clock.passed ? 'ELIGIBLE' : 'WAITING', reason: status.depth_clock.threshold, agent: 'DEPTH_CLOCK' },
            { label: 'Roundtrip Ticket', detail: `${status.roundtrip.selected_size_quote_raw ?? '—'} quote max`, state: status.roundtrip.status, reason: status.roundtrip.reason, agent: 'ROUNDTRIP_LAB' },
          ].map((step) => (
            <button
              key={step.label}
              type="button"
              onClick={() =>
                onOpenEvidence({
                  title: step.label,
                  agent: step.agent,
                  outcome: step.state,
                  reason: step.reason,
                  threshold: status.handoff.threshold,
                  policy_version: status.active_policy_version,
                  raw_evidence: { step },
                })
              }
              className="text-left p-3 border border-[#E2E8F0] rounded bg-[#F8FAFC] hover:bg-white hover:border-[#94A3B8] transition-colors space-y-2"
            >
              <div className="text-xs font-medium text-[#0F172A]">{step.label}</div>
              <div className="text-[11px] font-mono text-[#64748B] truncate">{step.detail}</div>
              <StatusLabel state={step.state} />
            </button>
          ))}
        </div>
      </section>

      {/* Six Specialist Agents + Three Central Services */}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold text-[#0F172A]">Six Specialist Agents & Three Central Services</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {Object.entries(status.agent_states).map(([agent, state]) => (
            <div key={agent} className="bg-white border border-[#E2E8F0] rounded p-4 flex flex-col justify-between gap-3">
              <div className="flex items-start justify-between gap-2">
                <div className="text-xs font-mono font-semibold text-[#0F172A]">{agent.replace(/_/g, ' ')}</div>
                <StatusLabel state={state} />
              </div>
              <p className="text-xs text-[#475569] leading-relaxed">{AGENT_DESCRIPTIONS[agent]}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Paper Positions & Unresolved Exits */}
      <section className="bg-white border border-[#E2E8F0] rounded overflow-hidden">
        <div className="px-4 py-3 border-b border-[#E2E8F0] flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#0F172A]">Paper Ledger Positions (Simulated & Isolated)</h2>
          <span className="text-xs text-[#64748B]">Dataset: FIXTURE</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569]">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium">Position ID</th>
                <th className="text-left px-4 py-2.5 font-medium">Mint / Pool</th>
                <th className="text-left px-4 py-2.5 font-medium">Status</th>
                <th className="text-right px-4 py-2.5 font-medium">Tokens</th>
                <th className="text-right px-4 py-2.5 font-medium">Cost Basis</th>
                <th className="text-right px-4 py-2.5 font-medium">Exit Proceeds</th>
                <th className="text-right px-4 py-2.5 font-medium">Realized PnL</th>
                <th className="text-left px-4 py-2.5 font-medium">Evidence</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {status.positions.map((pos) => (
                <tr key={pos.position_id} className="hover:bg-[#F8FAFC]">
                  <td className="px-4 py-2.5 font-mono text-[#0F172A]">{pos.position_id}</td>
                  <td className="px-4 py-2.5 font-mono text-[#475569]">
                    <div>{pos.mint.slice(0, 18)}…</div>
                    <div className="text-[11px] text-[#64748B]">{pos.pool.slice(0, 18)}…</div>
                  </td>
                  <td className="px-4 py-2.5"><StatusLabel state={pos.status} /></td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{pos.qty_token_raw}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{pos.cost_basis_quote_raw}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{pos.exit_proceeds_quote_raw ?? '—'}</td>
                  <td className="px-4 py-2.5 text-right font-mono tabular-nums">{pos.realized_pnl_quote_raw ?? 'Unresolved'}</td>
                  <td className="px-4 py-2.5">
                    <button
                      type="button"
                      onClick={() =>
                        onOpenEvidence({
                          title: `Position ${pos.position_id}`,
                          agent: 'POSITION_DISPATCHER',
                          outcome: pos.status,
                          reason: pos.blocked_reason ?? 'Simulated paper round trip closed cleanly.',
                          threshold: 'exit_route_required=true; invent_cash=false',
                          policy_version: pos.policy_version,
                          timestamp: pos.opened_at,
                          raw_evidence: pos as unknown as Record<string, unknown>,
                        })
                      }
                      className="text-xs font-medium text-[#1D4ED8] hover:underline whitespace-nowrap"
                    >
                      Inspect
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
