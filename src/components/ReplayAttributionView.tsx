import React from 'react';
import { RotateCcw, ShieldAlert } from 'lucide-react';
import type { EngineStatusResponse } from './types';
import { StatusLabel } from './StatusLabel';

interface ReplayAttributionViewProps {
  status: EngineStatusResponse;
  onSimulateRetraction: () => void;
  onResetReplay: () => void;
  replayNotice: string | null;
}

export function ReplayAttributionView({
  status,
  onSimulateRetraction,
  onResetReplay,
  replayNotice,
}: ReplayAttributionViewProps) {
  const attr = status.attribution;

  const fmtRate = (r: { numerator: number; denominator: number; pct: number | null }) =>
    r.denominator > 0 ? `${r.pct}% (${r.numerator}/${r.denominator})` : 'N/A (0/0)';

  return (
    <div className="space-y-6">
      {/* Rollback & Replay Actions */}
      <section className="bg-white border border-[#E2E8F0] rounded p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-[#0F172A]">Block Retraction & Rollback Simulator</h2>
          <p className="text-xs text-[#64748B] mt-0.5">
            Retracting <span className="font-mono">blk_310000104</span> executes the 5-step sequence: invalidate dependent events, pause entries, restore checkpoint, replay forward, preserve superseded decisions with a correction ID.
          </p>
          {replayNotice && <p className="text-xs text-[#1D4ED8] mt-1.5 font-medium">{replayNotice}</p>}
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onSimulateRetraction}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#B91C1C] bg-white border border-[#FECACA] rounded hover:bg-[#FEF2F2] whitespace-nowrap"
          >
            <ShieldAlert className="w-3.5 h-3.5" />
            Retract Block 310000104
          </button>
          <button
            type="button"
            onClick={onResetReplay}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0F172A] bg-white border border-[#CBD5E1] rounded hover:bg-[#F8FAFC] whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            Reset Fixture State
          </button>
        </div>
      </section>

      {/* First Possible Buy vs First Eligible Ticket */}
      <section className="bg-white border border-[#E2E8F0] rounded overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E2E8F0]">
          <h3 className="text-sm font-semibold text-[#0F172A]">First Possible Buy vs. First Verified Eligible Ticket</h3>
          <p className="text-xs text-[#64748B]">Identical size, observation horizon, and cost assumptions. Unavailable outcomes kept separate from losses.</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569]">
              <tr>
                <th className="text-left px-5 py-2.5 font-medium">Execution Path</th>
                <th className="text-right px-4 py-2.5 font-medium">Wait Elapsed</th>
                <th className="text-right px-4 py-2.5 font-medium">Rejected</th>
                <th className="text-right px-4 py-2.5 font-medium">Missed Fills</th>
                <th className="text-right px-4 py-2.5 font-medium">Exit Failures</th>
                <th className="text-right px-4 py-2.5 font-medium">Unavailable</th>
                <th className="text-right px-5 py-2.5 font-medium">Net Simulated Result</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              <tr>
                <td className="px-5 py-3 font-medium text-[#0F172A]">First Possible Buy (Unfiltered)</td>
                <td className="px-4 py-3 text-right font-mono tabular-nums">0s</td>
                <td className="px-4 py-3 text-right font-mono tabular-nums">{attr.comparison.first_possible_buy.rejected}</td>
                <td className="px-4 py-3 text-right font-mono tabular-nums">{attr.comparison.first_possible_buy.missed_fills}</td>
                <td className="px-4 py-3 text-right font-mono tabular-nums text-[#B91C1C]">{attr.comparison.first_possible_buy.exit_failures}</td>
                <td className="px-4 py-3 text-right font-mono tabular-nums">{attr.comparison.first_possible_buy.unavailable}</td>
                <td className="px-5 py-3 text-right font-mono tabular-nums text-[#B91C1C]">{attr.comparison.first_possible_buy.net_result_quote} quote</td>
              </tr>
              <tr className="bg-[#F0FDF4]/40">
                <td className="px-5 py-3 font-medium text-[#0F172A]">First Eligible Ticket (6-Agent Gated)</td>
                <td className="px-4 py-3 text-right font-mono tabular-nums">{attr.comparison.first_eligible_ticket.elapsed_s ?? '—'}s</td>
                <td className="px-4 py-3 text-right font-mono tabular-nums">{attr.comparison.first_eligible_ticket.rejected}</td>
                <td className="px-4 py-3 text-right font-mono tabular-nums">{attr.comparison.first_eligible_ticket.missed_fills}</td>
                <td className="px-4 py-3 text-right font-mono tabular-nums">{attr.comparison.first_eligible_ticket.exit_failures}</td>
                <td className="px-4 py-3 text-right font-mono tabular-nums">{attr.comparison.first_eligible_ticket.unavailable}</td>
                <td className="px-5 py-3 text-right font-mono tabular-nums text-[#0F172A]">{attr.comparison.first_eligible_ticket.net_result_quote} quote</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* Performance Attribution Metrics with Denominators */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Win Rate', value: fmtRate(attr.win_rate), sub: 'Closed trades only' },
          { label: 'Exit Failure Rate', value: fmtRate(attr.exit_failure_rate), sub: 'EXIT_BLOCKED / total attempts' },
          { label: 'Missed Fills Rate', value: fmtRate(attr.missed_fills), sub: 'Post-latency min token miss' },
          { label: 'Rejected Opportunities', value: fmtRate(attr.rejected_opportunities), sub: 'Gated by agent rules' },
          { label: 'Gross / Net Sim PnL', value: `${attr.gross_pnl_quote} / ${attr.net_pnl_quote}`, sub: 'Quote integer units' },
          { label: 'Max Drawdown', value: `${attr.max_drawdown_quote} quote`, sub: 'Realized equity curve' },
          { label: 'Strategy Losses', value: `${attr.strategy_losses_quote} quote`, sub: 'Market / rounding drag' },
          { label: 'Feed / Infra Losses', value: `${attr.feed_infra_losses_quote} quote`, sub: 'Separate from strategy losses' },
        ].map((m) => (
          <div key={m.label} className="bg-white border border-[#E2E8F0] rounded p-4">
            <div className="text-xs text-[#64748B]">{m.label}</div>
            <div className="text-base font-semibold font-mono tabular-nums text-[#0F172A] mt-1">{m.value}</div>
            <div className="text-[11px] text-[#64748B] mt-0.5">{m.sub}</div>
          </div>
        ))}
      </section>

      {/* Data Quality Issues & Audit Corrections */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <section className="bg-white border border-[#E2E8F0] rounded p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-[#0F172A]">Data Quality Monitor</h3>
            <StatusLabel state={status.data_quality.suspend_entries ? 'SUSPENDED' : status.data_quality.healthy ? 'HEALTHY' : 'DEGRADED'} />
          </div>
          {status.data_quality.issues.length === 0 ? (
            <p className="text-xs text-[#475569]">No critical integrity or reconciliation failures detected.</p>
          ) : (
            <ul className="space-y-2 text-xs">
              {status.data_quality.issues.map((issue, idx) => (
                <li key={idx} className="p-2.5 border border-[#E2E8F0] bg-[#F8FAFC] rounded flex items-start justify-between gap-2">
                  <div>
                    <div className="font-mono font-medium text-[#0F172A]">{issue.code}</div>
                    <div className="text-[#475569] mt-0.5">{issue.message}</div>
                  </div>
                  <StatusLabel state={issue.severity === 'CRITICAL' ? 'BLOCKED' : 'STRESSED'} />
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="bg-white border border-[#E2E8F0] rounded p-5 space-y-3">
          <h3 className="text-sm font-semibold text-[#0F172A]">Correction & Rollback Audit Log</h3>
          {status.corrections.length === 0 ? (
            <p className="text-xs text-[#64748B]">No block retractions applied yet. Click &ldquo;Retract Block 310000104&rdquo; to verify audit preservation.</p>
          ) : (
            <div className="space-y-2 text-xs">
              {status.corrections.map((c, idx) => (
                <div key={idx} className="p-3 border border-[#FECACA] bg-[#FEF2F2]/60 rounded space-y-1">
                  <div className="font-mono font-semibold text-[#991B1B]">{String(c.correction_id)}</div>
                  <div className="text-[#0F172A]">{String(c.reason)}</div>
                  <div className="font-mono text-[11px] text-[#64748B]">
                    Retracted: {String(c.retracted_block_id)} · Checkpoint: {String(c.restored_checkpoint_id)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
