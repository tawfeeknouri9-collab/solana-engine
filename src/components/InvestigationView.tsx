import React, { useMemo, useState } from 'react';
import type { DecisionRecord, EngineStatusResponse, EventEnvelope, EvidenceItem } from './types';
import { StatusLabel } from './StatusLabel';
import { DepthClockTimelineChart, ReserveWaterfallChart, RouteDependencyGraph } from './VisualCharts';

interface InvestigationViewProps {
  status: EngineStatusResponse;
  events: EventEnvelope[];
  decisions: DecisionRecord[];
  onOpenEvidence: (item: EvidenceItem) => void;
}

export function InvestigationView({ status, events, decisions, onOpenEvidence }: InvestigationViewProps) {
  const [eventTypeFilter, setEventTypeFilter] = useState('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyBlockedOrSuperseded, setOnlyBlockedOrSuperseded] = useState(false);

  const eventTypes = useMemo(() => {
    const set = new Set(events.map((e) => e.event_type));
    return ['ALL', ...Array.from(set)];
  }, [events]);

  const filteredEvents = useMemo(() => {
    return events.filter((ev) => {
      if (eventTypeFilter !== 'ALL' && ev.event_type !== eventTypeFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        if (
          !ev.mint.toLowerCase().includes(q) &&
          !ev.pool.toLowerCase().includes(q) &&
          !ev.event_id.toLowerCase().includes(q) &&
          !ev.event_type.toLowerCase().includes(q)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [events, eventTypeFilter, searchQuery]);

  const filteredDecisions = useMemo(() => {
    return decisions.filter((d) => {
      if (onlyBlockedOrSuperseded) {
        if (!d.is_superseded && !['REJECTED', 'SKIP', 'NO_BACKUP', 'EXIT_BLOCKED', 'RESET', 'UNRESOLVED'].includes(d.outcome)) {
          return false;
        }
      }
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        if (
          !d.mint.toLowerCase().includes(q) &&
          !d.pool.toLowerCase().includes(q) &&
          !d.agent.toLowerCase().includes(q) &&
          !d.reason_summary.toLowerCase().includes(q)
        ) {
          return false;
        }
      }
      return true;
    });
  }, [decisions, onlyBlockedOrSuperseded, searchQuery]);

  return (
    <div className="space-y-6">
      {/* Visual diagnostics row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-[#E2E8F0] rounded p-5">
          <ReserveWaterfallChart reserve={status.reserve} />
        </section>
        <section className="bg-white border border-[#E2E8F0] rounded p-5">
          <RouteDependencyGraph routes={status.routes} />
        </section>
      </div>

      {/* Depth Clock */}
      <section className="bg-white border border-[#E2E8F0] rounded p-5">
        <DepthClockTimelineChart cleanClock={status.depth_clock} dupClock={status.depth_clock_duplicate} />
      </section>

      {/* Roundtrip Stress Lab */}
      <section className="bg-white border border-[#E2E8F0] rounded p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-[#0F172A]">Roundtrip Stress Lab (Size Grid)</h3>
            <p className="text-xs text-[#64748B]">
              Threshold: <span className="font-mono text-[#0F172A]">{status.roundtrip.threshold}</span>
              {' · '}Refundable rent tracked separately: <span className="font-mono tabular-nums text-[#0F172A]">{status.roundtrip.refundable_rent_separate_raw}</span> quote
            </p>
          </div>
          <StatusLabel state={status.roundtrip.status} />
        </div>

        <div className="overflow-x-auto border border-[#E2E8F0] rounded">
          <table className="w-full text-xs">
            <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569]">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Size (quote)</th>
                <th className="text-right px-3 py-2 font-medium">Tokens Out</th>
                <th className="text-right px-3 py-2 font-medium">Immediate Net</th>
                <th className="text-right px-3 py-2 font-medium">Holder Shock Net</th>
                <th className="text-right px-3 py-2 font-medium">LP Removal Net</th>
                <th className="text-left px-3 py-2 font-medium">Result</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {status.roundtrip.evaluations.map((ev) => {
                const c0 = ev.cases[0];
                const c1 = ev.cases[1];
                const c2 = ev.cases[2];
                return (
                  <tr key={ev.size_quote_raw} className="hover:bg-[#F8FAFC]">
                    <td className="px-3 py-2 font-mono tabular-nums font-medium text-[#0F172A]">{ev.size_quote_raw}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{ev.tokens_bought_raw}</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {c0?.net_proceeds_raw} <span className="text-[#64748B]">(−{c0?.loss_quote_raw})</span>
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {c1?.net_proceeds_raw} <span className="text-[#64748B]">(−{c1?.loss_quote_raw})</span>
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">
                      {c2?.net_proceeds_raw} <span className="text-[#64748B]">(−{c2?.loss_quote_raw})</span>
                    </td>
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        onClick={() =>
                          onOpenEvidence({
                            title: `Stress Evaluation (${ev.size_quote_raw} quote)`,
                            agent: 'ROUNDTRIP_LAB',
                            outcome: ev.all_passed ? 'ACCEPT' : 'SKIP',
                            reason: ev.failed_inequality ?? 'All three isolated post-buy exit simulations passed loss and daily budget limits.',
                            threshold: status.roundtrip.threshold,
                            policy_version: status.active_policy_version,
                            raw_evidence: ev as unknown as Record<string, unknown>,
                          })
                        }
                        className="inline-flex items-center gap-2 hover:underline"
                      >
                        <StatusLabel state={ev.all_passed ? 'ACCEPT' : 'SKIP'} />
                        {ev.failed_inequality && <span className="text-[11px] font-mono text-[#B91C1C]">{ev.failed_inequality}</span>}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Filter Bar for Event & Decision Investigation */}
      <section className="bg-white border border-[#E2E8F0] rounded p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="text-sm font-semibold text-[#0F172A]">Decisions, Rejections & Block Reasons</h3>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter mint, pool, agent…"
              aria-label="Filter mint, pool, or agent"
              className="px-3 py-1.5 text-xs border border-[#CBD5E1] rounded bg-white text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#0F172A]/20"
            />
            <select
              value={eventTypeFilter}
              onChange={(e) => setEventTypeFilter(e.target.value)}
              aria-label="Filter by event type"
              className="px-2.5 py-1.5 text-xs border border-[#CBD5E1] rounded bg-white text-[#0F172A]"
            >
              {eventTypes.map((t) => (
                <option key={t} value={t}>{t}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setOnlyBlockedOrSuperseded((v) => !v)}
              className={`px-3 py-1.5 text-xs font-medium rounded border whitespace-nowrap ${
                onlyBlockedOrSuperseded ? 'bg-[#0F172A] text-white border-[#0F172A]' : 'bg-white text-[#334155] border-[#CBD5E1]'
              }`}
            >
              Blocks & Corrections Only
            </button>
          </div>
        </div>

        <div className="overflow-x-auto border border-[#E2E8F0] rounded">
          <table className="w-full text-xs">
            <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569]">
              <tr>
                <th className="text-left px-3 py-2 font-medium">Agent</th>
                <th className="text-left px-3 py-2 font-medium">Outcome</th>
                <th className="text-left px-3 py-2 font-medium">Reason (click to inspect evidence)</th>
                <th className="text-left px-3 py-2 font-medium">Policy Version</th>
                <th className="text-left px-3 py-2 font-medium">Correction ID</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {filteredDecisions.map((d) => (
                <tr key={d.decision_id} className={d.is_superseded ? 'bg-[#FEF2F2]/40' : 'hover:bg-[#F8FAFC]'}>
                  <td className="px-3 py-2 font-mono text-[#0F172A] whitespace-nowrap">{d.agent}</td>
                  <td className="px-3 py-2"><StatusLabel state={d.is_superseded ? 'INVALIDATED' : d.outcome} /></td>
                  <td className="px-3 py-2">
                    <button
                      type="button"
                      onClick={() =>
                        onOpenEvidence({
                          title: d.reason_code ?? d.decision_type,
                          agent: d.agent,
                          outcome: d.is_superseded ? 'INVALIDATED' : d.outcome,
                          reason: d.reason_summary,
                          threshold: d.threshold_label ?? 'N/A',
                          event_id: d.event_id,
                          timestamp: d.decision_time,
                          policy_version: d.policy_version,
                          decoder_version: d.decoder_version,
                          correction_id: d.correction_id,
                          raw_evidence: d.raw_evidence,
                        })
                      }
                      className="text-left text-[#1D4ED8] hover:underline"
                    >
                      {d.reason_summary}
                    </button>
                  </td>
                  <td className="px-3 py-2 font-mono text-[#475569] whitespace-nowrap">{d.policy_version}</td>
                  <td className="px-3 py-2 font-mono text-[#64748B] whitespace-nowrap">{d.correction_id ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Ordered Event Envelope Table */}
        <div className="pt-2 space-y-2">
          <h4 className="text-xs font-semibold text-[#475569]">Shared Ordered Event Timeline ({filteredEvents.length} events)</h4>
          <div className="overflow-x-auto border border-[#E2E8F0] rounded">
            <table className="w-full text-xs">
              <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569]">
                <tr>
                  <th className="text-right px-3 py-2 font-medium">Slot</th>
                  <th className="text-left px-3 py-2 font-medium">Ix Path</th>
                  <th className="text-left px-3 py-2 font-medium">Type</th>
                  <th className="text-left px-3 py-2 font-medium">Commitment</th>
                  <th className="text-left px-3 py-2 font-medium">State</th>
                  <th className="text-left px-3 py-2 font-medium">Pool</th>
                  <th className="text-left px-3 py-2 font-medium">Raw Hash</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {filteredEvents.map((ev) => (
                  <tr key={ev.event_id} className="hover:bg-[#F8FAFC]">
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-[#0F172A]">{ev.slot}</td>
                    <td className="px-3 py-2 font-mono text-[#475569]">{ev.instruction_path}</td>
                    <td className="px-3 py-2 font-mono text-[#0F172A]">{ev.event_type}</td>
                    <td className="px-3 py-2 font-mono text-[#475569]">{ev.commitment}</td>
                    <td className="px-3 py-2"><StatusLabel state={ev.status} /></td>
                    <td className="px-3 py-2 font-mono text-[#475569]">{ev.pool.slice(0, 16)}…</td>
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        onClick={() =>
                          onOpenEvidence({
                            title: `Event ${ev.event_id}`,
                            agent: 'EVENT_ENGINE',
                            outcome: ev.status,
                            reason: `Source: ${ev.source} · Commitment: ${ev.commitment} · Available at ${ev.available_at}`,
                            threshold: `min_commitment=${status.active_policy.min_commitment}`,
                            event_id: ev.event_id,
                            timestamp: ev.chain_time,
                            decoder_version: ev.decoder_version,
                            correction_id: ev.invalidated_by,
                            raw_evidence: ev as unknown as Record<string, unknown>,
                          })
                        }
                        className="font-mono text-[#1D4ED8] hover:underline"
                      >
                        {ev.raw_hash.slice(0, 12)}…
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </div>
  );
}
