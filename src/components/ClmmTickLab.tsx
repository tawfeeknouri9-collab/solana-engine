import React, { useState } from 'react';
import { StatusLabel } from './StatusLabel';

type ClmmScenario = 'cross_two_ranges' | 'out_of_range_fee' | 'zero_liquidity_gap_exit';

interface ClmmTrace {
  id: string;
  tick_lower: number;
  tick_upper: number;
  liquidity_raw: string;
  crossed: boolean;
  is_zero_liquidity_gap: boolean;
  amount_in_consumed_raw: string;
  fee_charged_raw: string;
  amount_out_raw: string;
  fee_growth_delta_raw: string;
  fee_growth_after_raw: string;
}

interface ClmmResult {
  dataset: 'FIXTURE_CLMM';
  direction: string;
  status: string;
  fee_bps: number;
  amount_in_requested_raw: string;
  amount_in_consumed_raw: string;
  amount_in_unfilled_raw: string;
  total_fee_raw: string;
  amount_out_raw: string;
  invented_exit_cash_raw: '0';
  ranges_crossed: number;
  zero_liquidity_gaps_hit: number;
  out_of_range_fee_accrued_raw: string;
  traces: ClmmTrace[];
  warnings: string[];
  reason: string;
}

export function ClmmTickLab() {
  const [scenario, setScenario] = useState<ClmmScenario>('zero_liquidity_gap_exit');
  const [feeBps, setFeeBps] = useState('30');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [res, setRes] = useState<ClmmResult | null>(null);

  const run = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch('/api/clmm/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scenario, fee_bps: Number(feeBps) || 30 }),
      });
      const json = (await r.json()) as { ok: boolean; result?: ClmmResult; error?: string };
      if (!json.ok || !json.result) {
        setErr(json.error ?? 'CLMM simulation failed');
      } else {
        setRes(json.result);
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Request failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="bg-white border border-[#E2E8F0] rounded p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-[#0F172A]">CLMM Tick-Array Lab (FIXTURE — Isolated)</h2>
          <p className="text-xs text-[#64748B] mt-0.5">
            Exact integer sqrt-price math covering multi-range crossing, zero out-of-range fee accrual, and zero-liquidity gap exits. Live Whirlpool/DLMM account decoding remains pending.
          </p>
        </div>
        <StatusLabel state={res ? res.status : 'FIXTURE_TESTED'} />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
        <label className="block space-y-1 text-xs md:col-span-2">
          <span className="font-medium text-[#334155]">Fixture Scenario</span>
          <select
            value={scenario}
            onChange={(e) => {
              setScenario(e.target.value as ClmmScenario);
              setRes(null);
            }}
            className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs"
          >
            <option value="cross_two_ranges">FX-22 · Cross two active ranges (skip unreached R3)</option>
            <option value="out_of_range_fee">FX-23 · Out-of-range fee isolation (0 dormant accrual)</option>
            <option value="zero_liquidity_gap_exit">FX-24 · Zero-liquidity gap exit trap (0 invented cash)</option>
          </select>
        </label>
        <div className="flex gap-2 items-end">
          <label className="block space-y-1 text-xs flex-1">
            <span className="font-medium text-[#334155]">Fee (bps)</span>
            <input
              type="number"
              min={0}
              max={1000}
              value={feeBps}
              onChange={(e) => setFeeBps(e.target.value)}
              className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs tabular-nums"
            />
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={() => void run()}
            className="px-3.5 py-2 text-xs font-medium bg-[#0F172A] text-white rounded hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap"
          >
            {busy ? 'Running…' : 'Run CLMM Test'}
          </button>
        </div>
      </div>

      {err && (
        <div className="text-xs font-mono text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded px-3 py-2">
          {err}
        </div>
      )}

      {res && (
        <div className="space-y-3">
          {res.warnings.length > 0 && (
            <div className="space-y-1.5">
              {res.warnings.map((w, i) => (
                <div key={i} className="border border-[#FECACA] bg-[#FEF2F2] text-[#991B1B] rounded px-3 py-2 text-xs">
                  {w}
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="border border-[#E2E8F0] rounded p-3 bg-[#F8FAFC]">
              <div className="text-[11px] text-[#64748B]">Input Consumed / Unfilled</div>
              <div className="text-sm font-semibold font-mono text-[#0F172A] tabular-nums mt-0.5">
                {res.amount_in_consumed_raw} / {res.amount_in_unfilled_raw}
              </div>
              <div className="text-[11px] text-[#64748B] mt-0.5">Requested: {res.amount_in_requested_raw}</div>
            </div>
            <div className="border border-[#E2E8F0] rounded p-3 bg-[#F8FAFC]">
              <div className="text-[11px] text-[#64748B]">Output (raw)</div>
              <div className="text-sm font-semibold font-mono text-[#0F172A] tabular-nums mt-0.5">
                {res.amount_out_raw}
              </div>
              <div className="text-[11px] text-[#64748B] mt-0.5">Invented cash: {res.invented_exit_cash_raw}</div>
            </div>
            <div className="border border-[#E2E8F0] rounded p-3 bg-[#F8FAFC]">
              <div className="text-[11px] text-[#64748B]">Ranges Crossed / Gaps</div>
              <div className="text-sm font-semibold font-mono text-[#0F172A] tabular-nums mt-0.5">
                {res.ranges_crossed} / {res.zero_liquidity_gaps_hit}
              </div>
              <div className="text-[11px] text-[#64748B] mt-0.5">Fee: {res.total_fee_raw} raw</div>
            </div>
            <div className="border border-[#E2E8F0] rounded p-3 bg-[#F8FAFC]">
              <div className="text-[11px] text-[#64748B]">Out-of-Range Fee Growth</div>
              <div className="text-sm font-semibold font-mono text-[#0F172A] tabular-nums mt-0.5">
                {res.out_of_range_fee_accrued_raw}
              </div>
              <div className="text-[11px] text-[#64748B] mt-0.5">Must stay strictly 0</div>
            </div>
          </div>

          <div className="overflow-x-auto border border-[#E2E8F0] rounded">
            <table className="w-full text-xs">
              <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569]">
                <tr>
                  <th className="text-left px-3 py-2 font-medium">Range</th>
                  <th className="text-left px-3 py-2 font-medium">Ticks</th>
                  <th className="text-left px-3 py-2 font-medium">Liquidity</th>
                  <th className="text-left px-3 py-2 font-medium">Consumed</th>
                  <th className="text-left px-3 py-2 font-medium">Fee Δ</th>
                  <th className="text-left px-3 py-2 font-medium">Out (raw)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {res.traces.map((t) => (
                  <tr key={t.id} className={t.is_zero_liquidity_gap ? 'bg-[#FEF2F2]' : ''}>
                    <td className="px-3 py-2 font-mono text-[#0F172A] whitespace-nowrap">{t.id}</td>
                    <td className="px-3 py-2 font-mono text-[#475569] whitespace-nowrap">[{t.tick_lower}, {t.tick_upper})</td>
                    <td className="px-3 py-2 font-mono tabular-nums text-[#0F172A]">{t.liquidity_raw}</td>
                    <td className="px-3 py-2 font-mono tabular-nums text-[#0F172A]">{t.amount_in_consumed_raw}</td>
                    <td className="px-3 py-2 font-mono tabular-nums text-[#0F172A]">{t.fee_growth_delta_raw}</td>
                    <td className="px-3 py-2 font-mono tabular-nums text-[#0F172A]">{t.amount_out_raw}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <p className="text-[11px] text-[#64748B]">{res.reason}</p>
        </div>
      )}
    </section>
  );
}
