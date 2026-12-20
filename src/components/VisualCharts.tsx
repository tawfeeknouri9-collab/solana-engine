import React, { useState } from 'react';
import type { DepthClockResult, ReserveReconciliationResult, RouteAnalysisResult } from '../engine/types';
import { StatusLabel } from './StatusLabel';

export function ReserveWaterfallChart({ reserve }: { reserve: ReserveReconciliationResult }) {
  const maxVal = Math.max(
    1,
    ...reserve.waterfall.map((w) => Math.abs(Number(w.running_quote))),
    ...reserve.waterfall.map((w) => Math.abs(Number(w.delta_quote)))
  );

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-[#0F172A]">Quote Reserve Waterfall</h3>
          <p className="text-xs text-[#64748B]">
            Pricing reserve: <span className="font-mono tabular-nums text-[#0F172A]">{reserve.pricing_quote_raw}</span>
            {' · '}Raw vault: <span className="font-mono tabular-nums text-[#0F172A]">{reserve.raw_vault_quote}</span>
            {' · '}Gap: <span className="font-mono tabular-nums text-[#0F172A]">{reserve.gap_quote_raw}</span>
          </p>
        </div>
        <StatusLabel state={reserve.status} />
      </div>

      <div className="space-y-2 pt-1">
        {reserve.waterfall.map((row, idx) => {
          const delta = Number(row.delta_quote);
          const running = Number(row.running_quote);
          const pct = Math.min(100, (Math.abs(running) / maxVal) * 100);
          let barColor = '#334155';
          if (row.kind === 'SWAP_IN' || row.kind === 'SEED' || row.kind === 'DEPOSIT') barColor = '#15803D';
          if (row.kind === 'WITHDRAWAL' || row.kind === 'SWAP_OUT' || row.kind === 'PROTOCOL_FEE') barColor = '#B45309';
          if (row.kind === 'GAP') barColor = '#B91C1C';
          if (row.kind === 'UNRELATED_TRANSFER') barColor = '#94A3B8';

          return (
            <div key={`${row.label}-${idx}`} className="grid grid-cols-12 items-center gap-3 text-xs">
              <div className="col-span-5 text-[#334155] truncate" title={row.label}>
                {row.label}
              </div>
              <div className="col-span-4 h-5 bg-[#F1F5F9] rounded overflow-hidden relative">
                <div
                  className="h-full rounded-sm transition-all duration-200"
                  style={{ width: `${Math.max(2, pct)}%`, backgroundColor: barColor }}
                />
              </div>
              <div className="col-span-3 text-right font-mono tabular-nums whitespace-nowrap">
                <span className={delta < 0 ? 'text-[#B45309]' : delta > 0 ? 'text-[#15803D]' : 'text-[#64748B]'}>
                  {row.kind === 'OBSERVED' || row.kind === 'RECONCILED'
                    ? running.toLocaleString('en-US')
                    : `${delta > 0 ? '+' : ''}${delta.toLocaleString('en-US')}`}
                </span>
              </div>
            </div>
          );
        })}
      </div>

      {reserve.material_withdrawal_detected && (
        <div className="text-xs text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded px-3 py-2">
          Masked LP withdrawal flagged separately: {reserve.withdrawal_bps} bps removed while buy inflow raised raw quote balance.
        </div>
      )}
    </div>
  );
}

export function RouteDependencyGraph({ routes }: { routes: RouteAnalysisResult }) {
  const [poolRemoved, setPoolRemoved] = useState(false);
  const providers = Array.from(new Set(routes.unique_routes.flatMap((r) => r.providers)));
  const poolId = routes.removed_pool;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-[#0F172A]">Independent Route Dependency Graph</h3>
          <p className="text-xs text-[#64748B]">
            {routes.unique_liquidity_sources} unique vault pair(s)
            {' · '}{routes.collapsed_duplicate_count} duplicate front-end route(s) collapsed
          </p>
        </div>
        <div className="flex items-center gap-2 ml-auto">
          <StatusLabel state={poolRemoved && routes.best_backup_net_proceeds_raw === null ? 'NO_BACKUP' : routes.status} />
          <button
            type="button"
            onClick={() => setPoolRemoved((v) => !v)}
            className={`px-3 py-1.5 text-xs font-medium rounded border transition-colors whitespace-nowrap shrink-0 ${
              poolRemoved
                ? 'bg-[#0F172A] text-white border-[#0F172A]'
                : 'bg-white text-[#0F172A] border-[#CBD5E1] hover:bg-[#F8FAFC]'
            }`}
          >
            {poolRemoved ? 'Restore Pool' : 'Remove Destination Pool'}
          </button>
        </div>
      </div>

      <div className="border border-[#E2E8F0] bg-[#F8FAFC] rounded p-3 overflow-x-auto">
        <svg viewBox="0 0 640 190" className="w-full h-44 min-w-[460px]" role="img" aria-label="Route dependency graph">
          {/* Front-end provider nodes */}
          {(providers.length > 0 ? providers : ['Jupiter-V6', 'OKX-Router', 'Direct-SDK']).map((p, i) => {
            const y = 34 + i * 60;
            return (
              <g key={p}>
                <line
                  x1="150"
                  y1={y}
                  x2="265"
                  y2="94"
                  stroke={poolRemoved ? '#CBD5E1' : '#334155'}
                  strokeWidth="1.5"
                  strokeDasharray={poolRemoved ? '5 4' : undefined}
                />
                <rect x="20" y={y - 18} width="130" height="36" rx="4" fill="#FFFFFF" stroke="#CBD5E1" />
                <text x="85" y={y + 4} textAnchor="middle" fontSize="11" fontFamily="IBM Plex Mono, monospace" fill="#0F172A">
                  {p}
                </text>
              </g>
            );
          })}

          {/* Destination pool single failure point */}
          <rect
            x="265"
            y="60"
            width="155"
            height="68"
            rx="4"
            fill={poolRemoved ? '#FEF2F2' : '#FFFFFF'}
            stroke={poolRemoved ? '#B91C1C' : '#0F172A'}
            strokeWidth={poolRemoved ? '1.8' : '1.5'}
            strokeDasharray={poolRemoved ? '6 3' : undefined}
          />
          <text x="342" y="88" textAnchor="middle" fontSize="11" fontFamily="IBM Plex Mono, monospace" fontWeight="600" fill={poolRemoved ? '#B91C1C' : '#0F172A'}>
            {poolRemoved ? 'POOL REMOVED' : 'CPMM POOL (1)'}
          </text>
          <text x="342" y="106" textAnchor="middle" fontSize="9.5" fontFamily="IBM Plex Mono, monospace" fill="#64748B">
            {poolId.slice(0, 18)}…
          </text>

          {/* Line to final exit */}
          <line
            x1="420"
            y1="94"
            x2="490"
            y2="94"
            stroke={poolRemoved ? '#B91C1C' : '#15803D'}
            strokeWidth="1.5"
            strokeDasharray={poolRemoved ? '5 4' : undefined}
          />

          {/* Exit proceeds node */}
          <rect
            x="490"
            y="64"
            width="130"
            height="60"
            rx="4"
            fill={poolRemoved ? '#FEF2F2' : '#F0FDF4'}
            stroke={poolRemoved ? '#FECACA' : '#BBF7D0'}
          />
          <text x="555" y="89" textAnchor="middle" fontSize="11" fontFamily="IBM Plex Mono, monospace" fontWeight="600" fill={poolRemoved ? '#B91C1C' : '#15803D'}>
            {poolRemoved ? 'NO BACKUP' : '99 quote'}
          </text>
          <text x="555" y="106" textAnchor="middle" fontSize="9.5" fontFamily="IBM Plex Mono, monospace" fill="#475569">
            {poolRemoved ? '0 paths left' : 'VAULT_T → Q'}
          </text>
        </svg>
      </div>

      <p className="text-xs text-[#475569]">
        {poolRemoved
          ? 'Removing the destination pool eliminates every quote simultaneously — three routers share one failure point.'
          : routes.reason}
      </p>
    </div>
  );
}

export function DepthClockTimelineChart({
  cleanClock,
  dupClock,
}: {
  cleanClock: DepthClockResult;
  dupClock: DepthClockResult;
}) {
  const [showDuplicate, setShowDuplicate] = useState(false);
  const active = showDuplicate ? dupClock : cleanClock;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-[#0F172A]">Liquidity Stability Depth Clock</h3>
          <p className="text-xs text-[#64748B]">
            Frozen probe: <span className="font-mono tabular-nums text-[#0F172A]">{active.frozen_probe_size_raw}</span> quote
            {' · '}Max decline: <span className="font-mono tabular-nums text-[#0F172A]">{active.max_decline_quote_raw}</span>
            {' · '}Recovery: <span className="font-mono text-[#0F172A]">{active.recovery_status === 'RECOVERED' ? `${active.recovery_seconds}s` : active.recovery_status}</span>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <div className="flex items-center border border-[#CBD5E1] rounded overflow-hidden bg-white">
            <button
              type="button"
              onClick={() => setShowDuplicate(false)}
              className={`px-2.5 py-1 text-xs font-medium whitespace-nowrap ${!showDuplicate ? 'bg-[#0F172A] text-white' : 'text-[#475569] hover:text-[#0F172A]'}`}
            >
              Valid Sequence
            </button>
            <button
              type="button"
              onClick={() => setShowDuplicate(true)}
              className={`px-2.5 py-1 text-xs font-medium whitespace-nowrap ${showDuplicate ? 'bg-[#0F172A] text-white' : 'text-[#475569] hover:text-[#0F172A]'}`}
            >
              Duplicate Tick Test
            </button>
          </div>
          <StatusLabel state={active.passed ? 'ELIGIBLE' : 'BLOCKED'} />
        </div>
      </div>

      <div className="overflow-x-auto border border-[#E2E8F0] rounded">
        <table className="w-full text-xs">
          <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569]">
            <tr>
              <th className="text-left px-3 py-2 font-medium">t (s)</th>
              <th className="text-left px-3 py-2 font-medium">Source Update</th>
              <th className="text-right px-3 py-2 font-medium">Proceeds</th>
              <th className="text-right px-3 py-2 font-medium">Streak</th>
              <th className="text-right px-3 py-2 font-medium">Samples</th>
              <th className="text-right px-3 py-2 font-medium">Remaining</th>
              <th className="text-left px-3 py-2 font-medium">Status / Reason</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E2E8F0] bg-white">
            {active.timeline.map((row, idx) => (
              <tr key={`${row.timestamp}-${idx}`} className="hover:bg-[#F8FAFC]">
                <td className="px-3 py-2 font-mono tabular-nums text-[#0F172A]">{row.timestamp}s</td>
                <td className="px-3 py-2 font-mono text-[#334155]">{row.source_update_id}</td>
                <td className="px-3 py-2 text-right font-mono tabular-nums text-[#0F172A]">{row.proceeds_raw}</td>
                <td className="px-3 py-2 text-right font-mono tabular-nums">{row.streak_seconds}s</td>
                <td className="px-3 py-2 text-right font-mono tabular-nums">{row.distinct_samples}</td>
                <td className="px-3 py-2 text-right font-mono tabular-nums text-[#64748B]">{row.remaining_seconds}s</td>
                <td className="px-3 py-2">
                  <div className="flex items-center gap-2">
                    <StatusLabel state={row.status} />
                    {row.reset_reason && <span className="text-[#64748B] font-mono text-[11px]">{row.reset_reason}</span>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-[#475569]">
        {active.passed
          ? `First eligible time: ${active.first_eligible_time}s (${active.distinct_samples} distinct updates, uninterrupted ${active.current_streak_seconds}s streak).`
          : `Remains blocked: duplicate source updates never advance the clock (${active.distinct_samples} distinct samples counted, ${active.remaining_seconds}s remaining).`}
      </p>
    </div>
  );
}
