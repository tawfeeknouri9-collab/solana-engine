import React, { useState } from 'react';
import { StatusLabel } from './StatusLabel';

type Venue = 'NYSE' | 'NASDAQ' | 'ASX';
type TradingState = 'NORMAL' | 'LULD_HALT' | 'OPENING_AUCTION' | 'CLOSING_AUCTION';

interface EquitiesSimResult {
  dataset: 'FIXTURE_PHASE_3';
  venue: Venue;
  symbol: string;
  currency: 'USD' | 'AUD';
  status: string;
  session: {
    venue: Venue;
    timezone: string;
    local_date: string;
    local_time: string;
    weekday: string;
    session: string;
    regular_trading_allowed: boolean;
    reason: string;
  };
  trading_state: TradingState;
  sequence_status: string;
  split_applied: string | null;
  mid_price: number | null;
  spread_bps: number | null;
  average_price: number | null;
  slippage_vs_mid_bps: number | null;
  requested: number;
  filled: number;
  remaining: number;
  notional_local: number;
  notional_usd: number | null;
  fx_timestamp: number | null;
  settlement_cycle: 'T+2';
  settlement_date: string | null;
  fills: Array<{ quantity: number; price: number }>;
  warnings: string[];
  reason: string;
}

const DEFAULT_QTY: Record<Venue, string> = {
  NYSE: '120',
  NASDAQ: '150',
  ASX: '100',
};

export function EquitiesOrderBookLab() {
  const [venue, setVenue] = useState<Venue>('NYSE');
  const [side, setSide] = useState<'buy' | 'sell'>('buy');
  const [quantity, setQuantity] = useState('120');
  const [tradingState, setTradingState] = useState<TradingState>('NORMAL');
  const [applySplit, setApplySplit] = useState(false);
  const [forceAfterHours, setForceAfterHours] = useState(false);
  const [allowExtended, setAllowExtended] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [sim, setSim] = useState<EquitiesSimResult | null>(null);

  const handleVenueChange = (next: Venue) => {
    setVenue(next);
    setQuantity(DEFAULT_QTY[next]);
    if (next === 'ASX') setAllowExtended(false);
    setSim(null);
    setErr(null);
  };

  const runSim = async () => {
    setBusy(true);
    setErr(null);
    try {
      const res = await fetch('/api/equities/simulate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          venue,
          side,
          quantity: Number(quantity) || Number(DEFAULT_QTY[venue]),
          trading_state: tradingState,
          apply_split: applySplit,
          force_after_hours: forceAfterHours,
          allow_extended_hours: allowExtended,
        }),
      });
      const json = (await res.json()) as { ok: boolean; result?: EquitiesSimResult; error?: string };
      if (!json.ok || !json.result) {
        setErr(json.error ?? 'Equities simulation failed');
      } else {
        setSim(json.result);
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
          <h2 className="text-sm font-semibold text-[#0F172A]">Phase 3 Equities Order-Book Lab (FIXTURE — Isolated)</h2>
          <p className="text-xs text-[#64748B] mt-0.5">
            Deterministic L2 replay for NYSE, NASDAQ, and ASX with DST session gates, LULD halts, split adjustment, AUD→USD FX timestamping, and T+2 settlement. No live exchange feed or broker execution connected.
          </p>
        </div>
        <StatusLabel state={sim ? sim.status : 'FIXTURE_TESTED'} />
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
        <label className="block space-y-1 text-xs">
          <span className="font-medium text-[#334155]">Exchange Venue</span>
          <select
            value={venue}
            onChange={(e) => handleVenueChange(e.target.value as Venue)}
            className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs"
          >
            <option value="NYSE">NYSE · AAPL (USD)</option>
            <option value="NASDAQ">NASDAQ · MSFT (USD)</option>
            <option value="ASX">ASX · BHP (AUD)</option>
          </select>
        </label>
        <label className="block space-y-1 text-xs">
          <span className="font-medium text-[#334155]">Side</span>
          <select
            value={side}
            onChange={(e) => setSide(e.target.value as 'buy' | 'sell')}
            className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs"
          >
            <option value="buy">buy</option>
            <option value="sell">sell</option>
          </select>
        </label>
        <label className="block space-y-1 text-xs">
          <span className="font-medium text-[#334155]">Order Quantity (shares)</span>
          <input
            type="number"
            min={1}
            max={100000}
            value={quantity}
            onChange={(e) => setQuantity(e.target.value)}
            className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs tabular-nums"
          />
        </label>
        <label className="block space-y-1 text-xs">
          <span className="font-medium text-[#334155]">Market State</span>
          <select
            value={tradingState}
            onChange={(e) => setTradingState(e.target.value as TradingState)}
            className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs"
          >
            <option value="NORMAL">NORMAL</option>
            <option value="LULD_HALT">LULD_HALT</option>
            <option value="OPENING_AUCTION">OPENING_AUCTION</option>
            <option value="CLOSING_AUCTION">CLOSING_AUCTION</option>
          </select>
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-4 text-xs text-[#334155]">
        <label className="inline-flex items-center gap-1.5 cursor-pointer">
          <input type="checkbox" checked={applySplit} onChange={(e) => setApplySplit(e.target.checked)} />
          <span>Apply 2-for-1 split</span>
        </label>
        <label className="inline-flex items-center gap-1.5 cursor-pointer">
          <input type="checkbox" checked={forceAfterHours} onChange={(e) => setForceAfterHours(e.target.checked)} />
          <span>Test after-hours / closed</span>
        </label>
        {venue !== 'ASX' && (
          <label className="inline-flex items-center gap-1.5 cursor-pointer">
            <input type="checkbox" checked={allowExtended} onChange={(e) => setAllowExtended(e.target.checked)} />
            <span>Allow extended hours (US)</span>
          </label>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => void runSim()}
          className="ml-auto px-3.5 py-2 text-xs font-medium bg-[#0F172A] text-white rounded hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap"
        >
          {busy ? 'Simulating…' : `Run ${venue} Simulation`}
        </button>
      </div>

      {err && (
        <div className="text-xs font-mono text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded px-3 py-2">
          {err}
        </div>
      )}

      {sim && (
        <div className="space-y-3">
          {sim.warnings.length > 0 && (
            <div className="space-y-1.5">
              {sim.warnings.map((w, idx) => (
                <div key={idx} className="border border-[#FDE68A] bg-[#FFFBEB] text-[#92400E] rounded px-3 py-2 text-xs">
                  {w}
                </div>
              ))}
            </div>
          )}

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="border border-[#E2E8F0] rounded p-3 bg-[#F8FAFC]">
              <div className="text-[11px] text-[#64748B]">Session ({sim.session.timezone.split('/')[1]?.replace('_', ' ')})</div>
              <div className="text-sm font-semibold font-mono text-[#0F172A] mt-0.5">{sim.session.local_time}</div>
              <div className="mt-1"><StatusLabel state={sim.session.session} /></div>
            </div>
            <div className="border border-[#E2E8F0] rounded p-3 bg-[#F8FAFC]">
              <div className="text-[11px] text-[#64748B]">Fill & Avg Price</div>
              <div className="text-sm font-semibold font-mono text-[#0F172A] tabular-nums mt-0.5">
                {sim.filled}/{sim.requested} · {sim.average_price !== null ? `${sim.average_price} ${sim.currency}` : '—'}
              </div>
              <div className="text-[11px] text-[#64748B] mt-0.5">
                Seq: {sim.sequence_status}{sim.split_applied ? ` · ${sim.split_applied}` : ''}
              </div>
            </div>
            <div className="border border-[#E2E8F0] rounded p-3 bg-[#F8FAFC]">
              <div className="text-[11px] text-[#64748B]">Spread / Slippage</div>
              <div className="text-sm font-semibold font-mono text-[#0F172A] tabular-nums mt-0.5">
                {sim.spread_bps !== null ? `${sim.spread_bps} bps` : '—'} / {sim.slippage_vs_mid_bps !== null ? `${sim.slippage_vs_mid_bps} bps` : '—'}
              </div>
              <div className="text-[11px] text-[#64748B] mt-0.5">
                Mid: {sim.mid_price !== null ? `${sim.mid_price} ${sim.currency}` : '—'}
              </div>
            </div>
            <div className="border border-[#E2E8F0] rounded p-3 bg-[#F8FAFC]">
              <div className="text-[11px] text-[#64748B]">Notional & Settlement</div>
              <div className="text-sm font-semibold font-mono text-[#0F172A] tabular-nums mt-0.5">
                {sim.notional_usd !== null ? `$${sim.notional_usd.toLocaleString()} USD` : `${sim.notional_local.toLocaleString()} ${sim.currency}`}
              </div>
              <div className="text-[11px] text-[#64748B] mt-0.5">
                {sim.settlement_date ? `${sim.settlement_date} (T+2)` : 'No settlement (blocked)'}
              </div>
            </div>
          </div>

          {sim.fills.length > 0 && (
            <div className="overflow-x-auto border border-[#E2E8F0] rounded">
              <table className="w-full text-xs">
                <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569]">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">Level</th>
                    <th className="text-left px-3 py-2 font-medium">Quantity</th>
                    <th className="text-left px-3 py-2 font-medium">Price ({sim.currency})</th>
                    <th className="text-left px-3 py-2 font-medium">Level Notional ({sim.currency})</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {sim.fills.map((f, i) => (
                    <tr key={i}>
                      <td className="px-3 py-2 font-mono text-[#64748B]">L{i + 1}</td>
                      <td className="px-3 py-2 font-mono tabular-nums text-[#0F172A]">{f.quantity}</td>
                      <td className="px-3 py-2 font-mono tabular-nums text-[#0F172A]">{f.price}</td>
                      <td className="px-3 py-2 font-mono tabular-nums text-[#0F172A]">{(f.quantity * f.price).toFixed(2)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <p className="text-[11px] text-[#64748B]">{sim.reason}</p>
        </div>
      )}
    </section>
  );
}
