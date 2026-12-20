import React, { useCallback, useEffect, useState } from 'react';
import type { EngineStatusResponse } from './types';
import { StatusLabel } from './StatusLabel';
import { EquitiesOrderBookLab } from './EquitiesOrderBookLab';
import { ClmmTickLab } from './ClmmTickLab';

interface LiveWatchRow {
  slot: number;
  observed_at: number;
  quote_reserve_raw: string;
  token_reserve_raw: string;
  quote_delta_raw: string;
  token_delta_raw: string;
  slot_gap: number | null;
  time_gap_seconds: number | null;
  status: 'COUNTED' | 'DUPLICATE_SLOT' | 'GAP_RESET' | 'DROP_RESET';
  note: string;
}

interface LiveWatchAlert {
  code: string;
  severity: 'ok' | 'warn' | 'risk';
  message: string;
}

interface LiveWatchEval {
  dataset: 'OBSERVED';
  sample_count: number;
  distinct_slots: number;
  duplicate_slots: number;
  gap_resets: number;
  latest_slot: number | null;
  latest_quote_reserve_raw: string | null;
  latest_token_reserve_raw: string | null;
  quote_mint: string | null;
  quote_symbol: string;
  quote_decimals: number;
  token_decimals: number;
  uninterrupted_seconds: number;
  required_stable_seconds: number;
  required_max_gap_seconds: number;
  depth_clock_passed: boolean;
  roundtrip: {
    ticket_quote_display: string;
    fee_bps: number;
    mev_slippage_haircut_bps: number;
    token_out_raw: string;
    sell_proceeds_raw: string;
    mev_haircut_quote_raw: string;
    net_after_mev_raw: string;
    roundtrip_loss_bps: number;
    status: string;
  } | null;
  alerts: LiveWatchAlert[];
  rows: LiveWatchRow[];
  caveat: string;
}

const QUOTE_SYMBOLS: Record<string, string> = {
  So11111111111111111111111111111111111111112: 'WSOL',
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
};

function quoteSym(mint: string | null | undefined, decimals?: number | null): string {
  if (mint && QUOTE_SYMBOLS[mint]) return QUOTE_SYMBOLS[mint];
  if (mint && mint.length >= 8) return `${mint.slice(0, 4)}…`;
  if (decimals === 9) return 'SOL?';
  if (decimals === 6) return 'USD?';
  return 'QUOTE';
}

function fmtRaw(raw: string | null, decimals: number, maxFrac = 4): string {
  if (!raw) return '—';
  try {
    const val = BigInt(raw);
    const neg = val < 0n;
    const abs = neg ? -val : val;
    if (decimals <= 0) return `${neg ? '-' : ''}${abs.toString()}`;
    const scale = 10n ** BigInt(decimals);
    const whole = abs / scale;
    const frac = (abs % scale).toString().padStart(decimals, '0').slice(0, maxFrac).replace(/0+$/, '');
    return `${neg ? '-' : ''}${whole.toString()}${frac ? '.' + frac : ''}`;
  } catch {
    return raw;
  }
}

export function AdaptersConfigView({ status }: { status: EngineStatusResponse }) {
  const [network, setNetwork] = useState<'mainnet-beta' | 'devnet'>('mainnet-beta');
  const [input, setInput] = useState('');
  const [quoteAsset, setQuoteAsset] = useState('So11111111111111111111111111111111111111112');
  const [paperBalance, setPaperBalance] = useState('500');
  const [maxTicket, setMaxTicket] = useState('100');
  const [dataSource, setDataSource] = useState('public-readonly-rpc');
  const [loading, setLoading] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [result, setResult] = useState<Record<string, unknown> | null>(null);

  // Isolated OBSERVED Live Pool Watcher state
  const [quoteVault, setQuoteVault] = useState('');
  const [baseVault, setBaseVault] = useState('');
  const [ticketDisplay, setTicketDisplay] = useState('0.5');
  const [swapFeeBps, setSwapFeeBps] = useState('25');
  const [mevHaircutBps, setMevHaircutBps] = useState('50');
  const [customRpcUrl, setCustomRpcUrl] = useState('');
  const [polling, setPolling] = useState(false);
  const [autoPoll, setAutoPoll] = useState(false);
  const [watchError, setWatchError] = useState<string | null>(null);
  const [watchEval, setWatchEval] = useState<LiveWatchEval | null>(null);

  const parsedFeeBps = (() => {
    const n = Number(swapFeeBps);
    return Number.isInteger(n) && n >= 0 && n <= 1000 ? n : 25;
  })();
  const parsedMevBps = (() => {
    const n = Number(mevHaircutBps);
    return Number.isInteger(n) && n >= 0 && n <= 2000 ? n : 50;
  })();
  const optionalRpcUrl = customRpcUrl.trim().length > 0 ? customRpcUrl.trim() : undefined;

  // Bonding-Curve Migration Decoder state (Pump.fun -> PumpSwap / Raydium CPMM)
  interface MigrationView {
    signature: string;
    verdict: string;
    slot: number | null;
    tx_version: string | number | null;
    destination_amm: string;
    destination_pool_authority: string | null;
    base_mint: string | null;
    quote_mint: string | null;
    base_vault: string | null;
    quote_vault: string | null;
    base_decimals: number | null;
    quote_decimals: number | null;
    base_reserve_raw: string | null;
    quote_reserve_raw: string | null;
    curve_post_base_raw: string | null;
    token_program: string;
    warnings: string[];
    matched_logs: string[];
    reason: string;
  }
  const [migSig, setMigSig] = useState('');
  const [migLoading, setMigLoading] = useState(false);
  const [migError, setMigError] = useState<string | null>(null);
  const [migSkippedNoops, setMigSkippedNoops] = useState<number>(0);
  const [migData, setMigData] = useState<MigrationView | null>(null);

  // Persistent OBSERVED ledger & attribution state
  interface ObservedSummary {
    migrations: Array<{
      signature: string;
      verdict: string;
      slot: number | null;
      destination_amm: string;
      quote_vault: string | null;
      base_vault: string | null;
      quote_mint: string | null;
      quote_reserve_raw: string | null;
      quote_decimals: number | null;
      token_program: string;
      warnings: string[];
    }>;
    trades: Array<{
      trade_id: string;
      status: 'OPEN' | 'CLOSED' | 'EXIT_BLOCKED';
      entry_slot: number;
      exit_slot: number | null;
      quote_mint: string | null;
      quote_decimals: number;
      entry_quote_raw: string;
      exit_proceeds_raw: string | null;
      realized_pnl_raw: string | null;
      depth_clock_passed_at_entry: boolean;
      note: string | null;
    }>;
    attribution: {
      migrations_saved: number;
      confirmed_migrations: number;
      noop_migrations_rejected: number;
      snapshots_saved: number;
      total_trades: number;
      open_trades: number;
      closed_trades: number;
      exit_blocked_trades: number;
      gated_trades: { wins: number; closed: number; open_or_blocked: number; net_pnl_raw: string };
      immediate_trades: { wins: number; closed: number; open_or_blocked: number; net_pnl_raw: string };
      pnl_by_quote: Array<{
        quote_key: string;
        quote_mint: string | null;
        quote_symbol: string;
        quote_decimals: number;
        closed_trades: number;
        gated_closed: number;
        immediate_closed: number;
        net_pnl_raw: string;
        gated_pnl_raw: string;
        immediate_pnl_raw: string;
      }>;
      mixed_quote_currencies: boolean;
      closed_realized_pnl_raw: string;
      invented_exit_cash_raw: '0';
    };
  }
  const [obsSummary, setObsSummary] = useState<ObservedSummary | null>(null);
  const [tradeBusy, setTradeBusy] = useState(false);
  const [tradeMsg, setTradeMsg] = useState<string | null>(null);

  const loadObservedSummary = useCallback(async () => {
    try {
      const res = await fetch('/api/observed/summary');
      const json = (await res.json()) as ObservedSummary;
      setObsSummary(json);
    } catch {
      // Ignore transient poll errors on initial view load
    }
  }, []);

  useEffect(() => {
    void loadObservedSummary();
  }, [loadObservedSummary]);

  const handleInspect = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setResult(null);
    try {
      const res = await fetch('/api/solana/inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ network, input, quoteAsset, rpcUrl: optionalRpcUrl }),
      });
      const json = (await res.json()) as Record<string, unknown>;
      setResult(json);
    } catch (err) {
      setResult({ ok: false, error: err instanceof Error ? err.message : 'Request failed' });
    } finally {
      setLoading(false);
    }
  };

  const loadWatchHistory = useCallback(
    async (qv: string, bv: string) => {
      if (!qv.trim() || !bv.trim()) return;
      try {
        const res = await fetch('/api/solana/watch/history', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            network,
            quoteVault: qv.trim(),
            baseVault: bv.trim(),
            ticketQuoteDisplay: ticketDisplay.trim() || '0.5',
            feeBps: parsedFeeBps,
            mevHaircutBps: parsedMevBps,
          }),
        });
        const json = (await res.json()) as { ok: boolean; evaluation?: LiveWatchEval | null };
        setWatchEval(json.ok && json.evaluation ? json.evaluation : null);
      } catch {
        // Leave watcher clean if saved history cannot be read
      }
    },
    [network, ticketDisplay, parsedFeeBps, parsedMevBps]
  );

  const handleDiscover = async (prefer: 'signature' | 'mint') => {
    setDiscovering(true);
    setResult(null);
    try {
      const res = await fetch('/api/solana/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ network, rpcUrl: optionalRpcUrl }),
      });
      const json = (await res.json()) as Record<string, unknown>;
      setResult(json);
      if (json.ok) {
        const picked = prefer === 'signature' ? json.signature : json.base_mint;
        if (typeof picked === 'string' && picked.length > 0) setInput(picked);
        if (typeof json.quote_mint === 'string' && json.quote_mint.length > 0) setQuoteAsset(json.quote_mint);
        const qv = typeof json.quote_vault === 'string' ? json.quote_vault : '';
        const bv = typeof json.base_vault === 'string' ? json.base_vault : '';
        if (qv) setQuoteVault(qv);
        if (bv) setBaseVault(bv);
        setWatchError(null);
        if (qv && bv) void loadWatchHistory(qv, bv);
        else setWatchEval(null);
      }
    } catch (err) {
      setResult({ ok: false, error: err instanceof Error ? err.message : 'Discovery failed' });
    } finally {
      setDiscovering(false);
    }
  };

  const pollOnce = useCallback(async () => {
    if (!quoteVault.trim() || !baseVault.trim()) return;
    setPolling(true);
    setWatchError(null);
    try {
      const res = await fetch('/api/solana/watch/poll', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          network,
          quoteVault: quoteVault.trim(),
          baseVault: baseVault.trim(),
          ticketQuoteDisplay: ticketDisplay.trim() || '0.5',
          feeBps: parsedFeeBps,
          mevHaircutBps: parsedMevBps,
          rpcUrl: optionalRpcUrl,
        }),
      });
      const json = (await res.json()) as { ok: boolean; error?: string; evaluation?: LiveWatchEval };
      if (!json.ok || !json.evaluation) {
        setWatchError(json.error ?? 'Vault poll failed');
        setAutoPoll(false);
      } else {
        setWatchEval(json.evaluation);
        void loadObservedSummary();
      }
    } catch (err) {
      setWatchError(err instanceof Error ? err.message : 'Poll request failed');
      setAutoPoll(false);
    } finally {
      setPolling(false);
    }
  }, [network, quoteVault, baseVault, ticketDisplay, parsedFeeBps, parsedMevBps, optionalRpcUrl, loadObservedSummary]);

  const resetWatch = async () => {
    setAutoPoll(false);
    setWatchEval(null);
    setWatchError(null);
    await fetch('/api/solana/watch/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ network, quoteVault, baseVault }),
    });
    void loadObservedSummary();
  };

  const discoverMigration = async () => {
    setMigLoading(true);
    setMigError(null);
    setMigData(null);
    setMigSkippedNoops(0);
    try {
      const res = await fetch('/api/solana/migration/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ network, rpcUrl: optionalRpcUrl }),
      });
      const json = (await res.json()) as { ok: boolean; migration?: MigrationView; skipped_noops?: number; error?: string };
      if (!json.ok || !json.migration) {
        setMigError(json.error ?? 'Migration discovery failed');
      } else {
        setMigData(json.migration);
        setMigSig(json.migration.signature);
        setMigSkippedNoops(json.skipped_noops ?? 0);
        void loadObservedSummary();
      }
    } catch (err) {
      setMigError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setMigLoading(false);
    }
  };

  const decodeMigration = async () => {
    if (!migSig.trim()) return;
    setMigLoading(true);
    setMigError(null);
    setMigData(null);
    try {
      const res = await fetch('/api/solana/migration/decode', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ network, signature: migSig.trim(), rpcUrl: optionalRpcUrl }),
      });
      const json = (await res.json()) as { ok: boolean; migration?: MigrationView; error?: string };
      if (!json.ok || !json.migration) {
        setMigError(json.error ?? 'Decode failed');
      } else {
        setMigData(json.migration);
        void loadObservedSummary();
      }
    } catch (err) {
      setMigError(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setMigLoading(false);
    }
  };

  const openObservedBuy = async () => {
    if (!quoteVault.trim() || !baseVault.trim()) return;
    setTradeBusy(true);
    setTradeMsg(null);
    try {
      const res = await fetch('/api/observed/trade/open', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          network,
          quoteVault: quoteVault.trim(),
          baseVault: baseVault.trim(),
          ticketQuoteDisplay: ticketDisplay.trim() || '0.5',
          feeBps: parsedFeeBps,
          mevHaircutBps: parsedMevBps,
          rpcUrl: optionalRpcUrl,
        }),
      });
      const json = (await res.json()) as { ok: boolean; error?: string };
      if (!json.ok) {
        setTradeMsg(json.error ?? 'Simulated buy failed');
      } else {
        setTradeMsg(`Simulated OBSERVED entry saved (${parsedFeeBps} bps fee, zero real wallet swap).`);
        await loadObservedSummary();
        void loadWatchHistory(quoteVault, baseVault);
      }
    } catch (err) {
      setTradeMsg(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setTradeBusy(false);
    }
  };

  const closeObservedTrade = async (tradeId: string) => {
    setTradeBusy(true);
    setTradeMsg(null);
    try {
      const res = await fetch('/api/observed/trade/close', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tradeId, mevHaircutBps: parsedMevBps, rpcUrl: optionalRpcUrl }),
      });
      const json = (await res.json()) as { ok: boolean; error?: string };
      if (!json.ok) {
        setTradeMsg(json.error ?? 'Simulated exit failed');
      } else {
        setTradeMsg(`Simulated exit recorded against live vaults (${parsedMevBps} bps MEV haircut).`);
        await loadObservedSummary();
      }
    } catch (err) {
      setTradeMsg(err instanceof Error ? err.message : 'Request failed');
    } finally {
      setTradeBusy(false);
    }
  };

  const sendMigrationToWatcher = () => {
    if (!migData?.quote_vault || !migData?.base_vault) return;
    setQuoteVault(migData.quote_vault);
    setBaseVault(migData.base_vault);
    if (migData.quote_mint) setQuoteAsset(migData.quote_mint);
    setWatchError(null);
    void loadWatchHistory(migData.quote_vault, migData.base_vault);
  };

  useEffect(() => {
    if (!autoPoll || !quoteVault.trim() || !baseVault.trim()) return;
    const id = window.setInterval(() => {
      void pollOnce();
    }, 10000);
    return () => window.clearInterval(id);
  }, [autoPoll, quoteVault, baseVault, pollOnce]);

  return (
    <div className="space-y-6">
      {/* Read-only intake form requesting the 6 required config parameters */}
      <section className="bg-white border border-[#E2E8F0] rounded p-5 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-[#0F172A]">Read-Only Solana Target Lookup</h2>
          <p className="text-xs text-[#64748B] mt-0.5">
            Provide a mint address or public migration signature. Never enter seed phrases or private keys; no signing or swap submission exists in this application.
          </p>
        </div>

        <form onSubmit={handleInspect} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-[#334155]">Network</span>
            <select
              value={network}
              onChange={(e) => setNetwork(e.target.value as 'mainnet-beta' | 'devnet')}
              className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs"
            >
              <option value="mainnet-beta">mainnet-beta</option>
              <option value="devnet">devnet</option>
            </select>
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-[#334155]">Mint or Migration Signature</span>
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Base58 mint or tx signature"
              className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-[#334155]">Quote Asset Mint</span>
            <input
              type="text"
              value={quoteAsset}
              onChange={(e) => setQuoteAsset(e.target.value)}
              className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-[#334155]">Paper Balance (quote)</span>
            <input
              type="text"
              value={paperBalance}
              onChange={(e) => setPaperBalance(e.target.value)}
              className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs tabular-nums"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-[#334155]">Max Ticket (quote)</span>
            <input
              type="text"
              value={maxTicket}
              onChange={(e) => setMaxTicket(e.target.value)}
              className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs tabular-nums"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-[#334155]">Data Source</span>
            <select
              value={dataSource}
              onChange={(e) => setDataSource(e.target.value)}
              className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs"
            >
              <option value="public-readonly-rpc">public-readonly-rpc</option>
              <option value="fixture-replay">fixture-replay (isolated)</option>
            </select>
          </label>
          <div className="md:col-span-2 lg:col-span-3 flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={loading || discovering || !input.trim()}
              className="px-4 py-2 text-xs font-medium bg-[#0F172A] text-white rounded hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap"
            >
              {loading ? 'Querying Read-Only RPC…' : 'Resolve Target (Read-Only)'}
            </button>
            <button
              type="button"
              disabled={loading || discovering}
              onClick={() => handleDiscover('signature')}
              className="px-3.5 py-2 text-xs font-medium border border-[#CBD5E1] bg-white text-[#0F172A] rounded hover:bg-[#F8FAFC] disabled:opacity-50 whitespace-nowrap"
            >
              {discovering ? 'Fetching Live Target…' : 'Fetch Live CPMM Signature'}
            </button>
            <button
              type="button"
              disabled={loading || discovering}
              onClick={() => handleDiscover('mint')}
              className="px-3.5 py-2 text-xs font-medium border border-[#CBD5E1] bg-white text-[#0F172A] rounded hover:bg-[#F8FAFC] disabled:opacity-50 whitespace-nowrap"
            >
              Fetch Live CPMM Mint
            </button>
            <span className="text-[11px] text-[#64748B]">Fixture results remain strictly separated from live RPC lookups.</span>
          </div>
        </form>

        {result && (
          <pre className="text-xs font-mono bg-[#0F172A] text-[#E2E8F0] p-4 rounded overflow-x-auto">
            {JSON.stringify(result, null, 2)}
          </pre>
        )}
      </section>

      {/* Bonding-Curve Migration Decoder (Pump.fun -> PumpSwap / Raydium CPMM) */}
      <section className="bg-white border border-[#E2E8F0] rounded p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#0F172A]">Bonding-Curve Migration Decoder (Pump.fun → PumpSwap / CPMM)</h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Verifies real <span className="font-mono">Migrate / MigrateV2 / CreatePool</span> handoffs, checks if the curve drained to <span className="font-mono">0</span>, and rejects <span className="font-mono">already migrated</span> no-op transactions.
            </p>
          </div>
          {migData && <StatusLabel state={migData.verdict} />}
        </div>

        <div className="flex flex-col sm:flex-row gap-2.5">
          <input
            type="text"
            value={migSig}
            onChange={(e) => setMigSig(e.target.value)}
            placeholder="Paste Pump.fun migration transaction signature (base58)"
            className="flex-1 px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs"
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={migLoading || !migSig.trim()}
              onClick={() => void decodeMigration()}
              className="px-3.5 py-2 text-xs font-medium bg-[#0F172A] text-white rounded hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap"
            >
              {migLoading ? 'Decoding…' : 'Decode Signature'}
            </button>
            <button
              type="button"
              disabled={migLoading}
              onClick={() => void discoverMigration()}
              className="px-3.5 py-2 text-xs font-medium border border-[#CBD5E1] bg-white text-[#0F172A] rounded hover:bg-[#F8FAFC] disabled:opacity-50 whitespace-nowrap"
            >
              Find Latest Real Graduation
            </button>
          </div>
        </div>

        {migError && (
          <div className="text-xs font-mono text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded px-3 py-2">
            {migError}
          </div>
        )}

        {migData && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="border border-[#E2E8F0] rounded p-3 bg-[#F8FAFC]">
                <div className="text-[11px] text-[#64748B]">Destination AMM</div>
                <div className="text-sm font-semibold font-mono text-[#0F172A] mt-0.5">{migData.destination_amm}</div>
                <div className="text-[11px] text-[#64748B] mt-0.5">
                  Slot {migData.slot?.toLocaleString() ?? '—'} · tx v{migData.tx_version ?? '?'}
                </div>
              </div>
              <div className="border border-[#E2E8F0] rounded p-3 bg-[#F8FAFC]">
                <div className="text-[11px] text-[#64748B]">Curve Post-Balance</div>
                <div className="text-sm font-semibold font-mono text-[#0F172A] tabular-nums mt-0.5">
                  {migData.curve_post_base_raw !== null ? fmtRaw(migData.curve_post_base_raw, migData.base_decimals ?? 6, 2) : '—'}
                </div>
                <div className="text-[11px] text-[#64748B] mt-0.5">
                  {migData.curve_post_base_raw === '0' ? 'Curve cleanly drained' : 'Check curve remainder'}
                </div>
              </div>
              <div className="border border-[#E2E8F0] rounded p-3 bg-[#F8FAFC]">
                <div className="text-[11px] text-[#64748B]">Initial Quote Vault</div>
                <div className="text-sm font-semibold font-mono text-[#0F172A] tabular-nums mt-0.5">
                  {fmtRaw(migData.quote_reserve_raw, migData.quote_decimals ?? 9, 4)}
                </div>
                <div className="text-[11px] text-[#64748B] mt-0.5">
                  Base: {fmtRaw(migData.base_reserve_raw, migData.base_decimals ?? 6, 0)}
                </div>
              </div>
              <div className="border border-[#E2E8F0] rounded p-3 bg-[#F8FAFC]">
                <div className="text-[11px] text-[#64748B]">Token Program</div>
                <div className="text-sm font-semibold font-mono text-[#0F172A] mt-0.5">{migData.token_program}</div>
                <div className="text-[11px] text-[#64748B] mt-0.5">
                  {migSkippedNoops > 0 ? `Skipped ${migSkippedNoops} no-op(s)` : 'Direct decode'}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#334155] bg-[#F8FAFC] border border-[#E2E8F0] rounded px-3 py-2">
              <div className="space-y-0.5 min-w-0">
                <div>{migData.reason}</div>
                {migData.warnings.length > 0 && (
                  <div className="font-mono text-[11px] text-[#B45309]">Warnings: {migData.warnings.join(' · ')}</div>
                )}
              </div>
              {migData.verdict === 'CONFIRMED_MIGRATION' && migData.quote_vault && migData.base_vault && (
                <button
                  type="button"
                  onClick={sendMigrationToWatcher}
                  className="px-3 py-1.5 text-xs font-medium bg-[#0F172A] text-white rounded hover:bg-[#1E293B] whitespace-nowrap shrink-0"
                >
                  Send Vaults to Live Watcher →
                </button>
              )}
            </div>

            {migData.matched_logs.length > 0 && (
              <pre className="text-[11px] font-mono bg-[#0F172A] text-[#E2E8F0] p-3 rounded overflow-x-auto leading-relaxed">
                {migData.matched_logs.join('\n')}
              </pre>
            )}
          </div>
        )}
      </section>

      {/* Isolated OBSERVED Live Pool Watcher */}
      <section className="bg-white border border-[#E2E8F0] rounded p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#0F172A]">Live Pool Watcher (OBSERVED — Isolated)</h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Polls both real on-chain vaults in one batched <span className="font-mono">getMultipleAccounts</span> call. Strictly isolated from the <span className="font-mono">FIXTURE</span> paper ledger.
            </p>
          </div>
          <StatusLabel state={watchEval ? (watchEval.depth_clock_passed ? 'ELIGIBLE' : 'WAITING') : 'UNKNOWN'} />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-[#334155]">Quote Vault Address</span>
            <input
              type="text"
              value={quoteVault}
              onChange={(e) => setQuoteVault(e.target.value)}
              placeholder="Auto-filled by Fetch Live CPMM"
              className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-[#334155]">Base Token Vault Address</span>
            <input
              type="text"
              value={baseVault}
              onChange={(e) => setBaseVault(e.target.value)}
              placeholder="Auto-filled by Fetch Live CPMM"
              className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-[#334155]">Simulated Ticket (quote units)</span>
            <input
              type="text"
              value={ticketDisplay}
              onChange={(e) => setTicketDisplay(e.target.value)}
              placeholder="0.5"
              className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs tabular-nums"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-[#334155]">Swap Fee (bps)</span>
            <input
              type="number"
              min={0}
              max={1000}
              value={swapFeeBps}
              onChange={(e) => setSwapFeeBps(e.target.value)}
              className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs tabular-nums"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-[#334155]">MEV Haircut (bps)</span>
            <input
              type="number"
              min={0}
              max={2000}
              value={mevHaircutBps}
              onChange={(e) => setMevHaircutBps(e.target.value)}
              className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs tabular-nums"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-[#334155]">Custom Read-Only RPC URL (optional)</span>
            <input
              type="text"
              value={customRpcUrl}
              onChange={(e) => setCustomRpcUrl(e.target.value)}
              placeholder="https://… (blank = public RPC)"
              className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <button
            type="button"
            disabled={polling || !quoteVault.trim() || !baseVault.trim()}
            onClick={() => void pollOnce()}
            className="px-3.5 py-2 text-xs font-medium bg-[#0F172A] text-white rounded hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap"
          >
            {polling ? 'Polling Vaults…' : 'Poll Live Snapshot'}
          </button>
          <button
            type="button"
            disabled={!quoteVault.trim() || !baseVault.trim()}
            onClick={() => {
              const next = !autoPoll;
              setAutoPoll(next);
              if (next) void pollOnce();
            }}
            className={`px-3.5 py-2 text-xs font-medium border rounded whitespace-nowrap disabled:opacity-50 ${
              autoPoll
                ? 'border-[#15803D] bg-[#F0FDF4] text-[#15803D]'
                : 'border-[#CBD5E1] bg-white text-[#0F172A] hover:bg-[#F8FAFC]'
            }`}
          >
            {autoPoll ? 'Stop Auto-Poll (10s)' : 'Start Auto-Poll (10s)'}
          </button>
          <button
            type="button"
            disabled={!quoteVault.trim() || !baseVault.trim()}
            onClick={() => void loadWatchHistory(quoteVault, baseVault)}
            className="px-3.5 py-2 text-xs font-medium border border-[#CBD5E1] bg-white text-[#0F172A] rounded hover:bg-[#F8FAFC] disabled:opacity-50 whitespace-nowrap"
          >
            Load Saved History
          </button>
          <button
            type="button"
            onClick={() => void resetWatch()}
            className="px-3.5 py-2 text-xs font-medium border border-[#CBD5E1] bg-white text-[#475569] rounded hover:bg-[#F8FAFC] whitespace-nowrap"
          >
            Clear History
          </button>
          <span className="text-[11px] text-[#64748B]">Auto-poll stops automatically when you leave this tab (battery-safe).</span>
        </div>

        {watchError && (
          <div className="text-xs font-mono text-[#B91C1C] bg-[#FEF2F2] border border-[#FECACA] rounded px-3 py-2">
            {watchError}
          </div>
        )}

        {watchEval && (
          <div className="space-y-3">
            {watchEval.alerts.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {watchEval.alerts.map((al) => (
                  <div
                    key={al.code}
                    className={`border rounded px-3 py-2 text-xs ${
                      al.severity === 'ok'
                        ? 'border-[#BBF7D0] bg-[#F0FDF4] text-[#166534]'
                        : al.severity === 'risk'
                        ? 'border-[#FECACA] bg-[#FEF2F2] text-[#991B1B]'
                        : 'border-[#FDE68A] bg-[#FFFBEB] text-[#92400E]'
                    }`}
                  >
                    <span className="font-mono font-medium mr-1.5">{al.code}</span>
                    <span>{al.message}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="border border-[#E2E8F0] rounded p-3 bg-[#F8FAFC]">
                <div className="text-[11px] text-[#64748B]">Latest Slot</div>
                <div className="text-sm font-semibold font-mono text-[#0F172A] tabular-nums mt-0.5">
                  {watchEval.latest_slot?.toLocaleString() ?? '—'}
                </div>
                <div className="text-[11px] text-[#64748B] mt-0.5">
                  {watchEval.distinct_slots} distinct · {watchEval.duplicate_slots} dup
                </div>
              </div>
              <div className="border border-[#E2E8F0] rounded p-3 bg-[#F8FAFC]">
                <div className="text-[11px] text-[#64748B]">Quote Reserve ({watchEval.quote_symbol})</div>
                <div className="text-sm font-semibold font-mono text-[#0F172A] tabular-nums mt-0.5">
                  {fmtRaw(watchEval.latest_quote_reserve_raw, watchEval.quote_decimals, 4)} {watchEval.quote_symbol}
                </div>
                <div className="text-[11px] text-[#64748B] mt-0.5">
                  Base: {fmtRaw(watchEval.latest_token_reserve_raw, watchEval.token_decimals, 2)} · {watchEval.quote_decimals}-dec quote
                </div>
              </div>
              <div className="border border-[#E2E8F0] rounded p-3 bg-[#F8FAFC]">
                <div className="text-[11px] text-[#64748B]">Round-Trip Loss (incl. MEV)</div>
                <div className="text-sm font-semibold font-mono text-[#0F172A] tabular-nums mt-0.5">
                  {watchEval.roundtrip ? `${(watchEval.roundtrip.roundtrip_loss_bps / 100).toFixed(2)}%` : '—'}
                </div>
                <div className="text-[11px] text-[#64748B] mt-0.5">
                  {watchEval.roundtrip
                    ? `Ticket ${watchEval.roundtrip.ticket_quote_display} → ${fmtRaw(watchEval.roundtrip.net_after_mev_raw, watchEval.quote_decimals, 4)} ${watchEval.quote_symbol}`
                    : '—'}
                </div>
              </div>
              <div className="border border-[#E2E8F0] rounded p-3 bg-[#F8FAFC]">
                <div className="text-[11px] text-[#64748B]">Live Depth Clock</div>
                <div className="text-sm font-semibold font-mono text-[#0F172A] tabular-nums mt-0.5">
                  {watchEval.uninterrupted_seconds}s / {watchEval.required_stable_seconds}s
                </div>
                <div className="text-[11px] text-[#64748B] mt-0.5">
                  Max gap {watchEval.required_max_gap_seconds}s · {watchEval.gap_resets} resets
                </div>
              </div>
            </div>

            <div className="overflow-x-auto border border-[#E2E8F0] rounded">
              <table className="w-full text-xs">
                <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569]">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">Slot</th>
                    <th className="text-left px-3 py-2 font-medium">Quote Reserve</th>
                    <th className="text-left px-3 py-2 font-medium">Quote Δ</th>
                    <th className="text-left px-3 py-2 font-medium">Token Δ</th>
                    <th className="text-left px-3 py-2 font-medium">Gap</th>
                    <th className="text-left px-3 py-2 font-medium">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {watchEval.rows.map((r, i) => (
                    <tr key={`${r.slot}-${r.observed_at}-${i}`} className="hover:bg-[#F8FAFC]">
                      <td className="px-3 py-2 font-mono tabular-nums text-[#0F172A]">{r.slot.toLocaleString()}</td>
                      <td className="px-3 py-2 font-mono tabular-nums text-[#0F172A]">{fmtRaw(r.quote_reserve_raw, watchEval.quote_decimals, 4)}</td>
                      <td className="px-3 py-2 font-mono tabular-nums text-[#475569]">{fmtRaw(r.quote_delta_raw, watchEval.quote_decimals, 6)}</td>
                      <td className="px-3 py-2 font-mono tabular-nums text-[#475569]">{fmtRaw(r.token_delta_raw, watchEval.token_decimals, 2)}</td>
                      <td className="px-3 py-2 font-mono tabular-nums text-[#475569]">{r.time_gap_seconds !== null ? `${r.time_gap_seconds}s` : '—'}</td>
                      <td className="px-3 py-2 whitespace-nowrap"><StatusLabel state={r.status} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <p className="text-[11px] text-[#64748B]">{watchEval.caveat}</p>
          </div>
        )}
      </section>

      {/* Persistent OBSERVED Paper Ledger & Live Attribution */}
      <section className="bg-white border border-[#E2E8F0] rounded p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#0F172A]">Persistent OBSERVED Paper Ledger & Live Attribution</h2>
            <p className="text-xs text-[#64748B] mt-0.5">
              Saved in SQLite across Termux restarts — strictly separate from <span className="font-mono">FIXTURE</span>. Simulated fills only; zero real wallet swaps or invented exit cash.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href="/api/observed/export"
              download="solana_observed_ledger_export.json"
              className="px-3 py-2 text-xs font-medium border border-[#CBD5E1] bg-white text-[#0F172A] rounded hover:bg-[#F8FAFC] whitespace-nowrap"
            >
              Export OBSERVED JSON
            </a>
            <button
              type="button"
              disabled={tradeBusy || !quoteVault.trim() || !baseVault.trim()}
              onClick={() => void openObservedBuy()}
              className="px-3.5 py-2 text-xs font-medium bg-[#0F172A] text-white rounded hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap"
            >
              {tradeBusy ? 'Simulating…' : 'Simulate Paper Buy (Live Vaults)'}
            </button>
          </div>
        </div>

        {tradeMsg && (
          <div className="text-xs font-mono text-[#334155] bg-[#F8FAFC] border border-[#E2E8F0] rounded px-3 py-2">
            {tradeMsg}
          </div>
        )}

        {obsSummary && (
          <>
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="border border-[#E2E8F0] rounded p-3 bg-[#F8FAFC]">
                <div className="text-[11px] text-[#64748B]">Saved Migrations</div>
                <div className="text-sm font-semibold font-mono text-[#0F172A] tabular-nums mt-0.5">
                  {obsSummary.attribution.confirmed_migrations} / {obsSummary.attribution.migrations_saved}
                </div>
                <div className="text-[11px] text-[#64748B] mt-0.5">
                  {obsSummary.attribution.noop_migrations_rejected} no-op(s) rejected
                </div>
              </div>
              <div className="border border-[#E2E8F0] rounded p-3 bg-[#F8FAFC]">
                <div className="text-[11px] text-[#64748B]">Saved Vault Snapshots</div>
                <div className="text-sm font-semibold font-mono text-[#0F172A] tabular-nums mt-0.5">
                  {obsSummary.attribution.snapshots_saved}
                </div>
                <div className="text-[11px] text-[#64748B] mt-0.5">Survives restarts</div>
              </div>
              <div className="border border-[#E2E8F0] rounded p-3 bg-[#F8FAFC]">
                <div className="text-[11px] text-[#64748B]">Gated vs Immediate</div>
                <div className="text-sm font-semibold font-mono text-[#0F172A] tabular-nums mt-0.5">
                  {obsSummary.attribution.gated_trades.wins}/{obsSummary.attribution.gated_trades.closed} · {obsSummary.attribution.immediate_trades.wins}/{obsSummary.attribution.immediate_trades.closed}
                </div>
                <div className="text-[11px] text-[#64748B] mt-0.5">
                  Open: {obsSummary.attribution.open_trades} · Blocked: {obsSummary.attribution.exit_blocked_trades}
                </div>
              </div>
              <div className="border border-[#E2E8F0] rounded p-3 bg-[#F8FAFC]">
                <div className="text-[11px] text-[#64748B]">Closed Simulated PnL</div>
                {obsSummary.attribution.pnl_by_quote.length === 0 ? (
                  <div className="text-sm font-semibold font-mono text-[#0F172A] tabular-nums mt-0.5">0</div>
                ) : obsSummary.attribution.pnl_by_quote.length === 1 ? (
                  <div className="text-sm font-semibold font-mono text-[#0F172A] tabular-nums mt-0.5">
                    {fmtRaw(obsSummary.attribution.pnl_by_quote[0].net_pnl_raw, obsSummary.attribution.pnl_by_quote[0].quote_decimals, 6)}{' '}
                    {obsSummary.attribution.pnl_by_quote[0].quote_symbol}
                  </div>
                ) : (
                  <div className="text-xs font-semibold font-mono text-[#0F172A] tabular-nums mt-0.5 space-y-0.5">
                    {obsSummary.attribution.pnl_by_quote.map((b) => (
                      <div key={b.quote_key}>
                        {fmtRaw(b.net_pnl_raw, b.quote_decimals, 6)} {b.quote_symbol}
                      </div>
                    ))}
                  </div>
                )}
                <div className="text-[11px] text-[#64748B] mt-0.5">
                  {obsSummary.attribution.mixed_quote_currencies ? 'Separated by quote mint' : 'Invented exit cash: 0'}
                </div>
              </div>
            </div>

            {obsSummary.trades.length > 0 && (
              <div className="overflow-x-auto border border-[#E2E8F0] rounded">
                <table className="w-full text-xs">
                  <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569]">
                    <tr>
                      <th className="text-left px-3 py-2 font-medium">Trade</th>
                      <th className="text-left px-3 py-2 font-medium">Entry Mode</th>
                      <th className="text-left px-3 py-2 font-medium">Size</th>
                      <th className="text-left px-3 py-2 font-medium">Proceeds</th>
                      <th className="text-left px-3 py-2 font-medium">Realized PnL</th>
                      <th className="text-left px-3 py-2 font-medium">Status</th>
                      <th className="text-left px-3 py-2 font-medium">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {obsSummary.trades.map((t) => {
                      const sym = quoteSym(t.quote_mint, t.quote_decimals);
                      return (
                        <tr key={t.trade_id} className="hover:bg-[#F8FAFC]">
                          <td className="px-3 py-2 font-mono text-[#0F172A] whitespace-nowrap">
                            {t.trade_id.slice(-8)} · {t.entry_slot.toLocaleString()}
                          </td>
                          <td className="px-3 py-2 font-mono text-[#475569] whitespace-nowrap">
                            {t.depth_clock_passed_at_entry ? 'GATED' : 'IMMEDIATE'}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums text-[#0F172A] whitespace-nowrap">
                            {fmtRaw(t.entry_quote_raw, t.quote_decimals, 4)} {sym}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums text-[#0F172A] whitespace-nowrap">
                            {t.exit_proceeds_raw ? `${fmtRaw(t.exit_proceeds_raw, t.quote_decimals, 4)} ${sym}` : '—'}
                          </td>
                          <td className="px-3 py-2 font-mono tabular-nums text-[#0F172A] whitespace-nowrap">
                            {t.realized_pnl_raw ? `${fmtRaw(t.realized_pnl_raw, t.quote_decimals, 6)} ${sym}` : 'Unresolved'}
                          </td>
                          <td className="px-3 py-2 whitespace-nowrap"><StatusLabel state={t.status} /></td>
                          <td className="px-3 py-2 whitespace-nowrap">
                            {t.status === 'OPEN' ? (
                              <button
                                type="button"
                                disabled={tradeBusy}
                                onClick={() => void closeObservedTrade(t.trade_id)}
                                className="text-[#1D4ED8] hover:underline font-medium"
                              >
                                Simulate Exit
                              </button>
                            ) : (
                              <span className="text-[#94A3B8]">Settled</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {obsSummary.migrations.length > 0 && (
              <div className="space-y-2">
                <div className="text-xs font-medium text-[#334155]">Saved Live Migrations</div>
                <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded">
                  {obsSummary.migrations.slice(0, 5).map((m) => (
                    <div key={m.signature} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs">
                      <div className="min-w-0">
                        <span className="font-mono text-[#0F172A]">{m.signature.slice(0, 12)}…</span>
                        <span className="text-[#64748B] ml-2">
                          {m.destination_amm} · slot {m.slot?.toLocaleString() ?? '—'} · {m.token_program} · {quoteSym(m.quote_mint, m.quote_decimals)}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <StatusLabel state={m.verdict} />
                        {m.verdict === 'CONFIRMED_MIGRATION' && m.quote_vault && m.base_vault && (
                          <button
                            type="button"
                            onClick={() => {
                              setQuoteVault(m.quote_vault!);
                              setBaseVault(m.base_vault!);
                              if (m.quote_mint) setQuoteAsset(m.quote_mint);
                              setWatchError(null);
                              void loadWatchHistory(m.quote_vault!, m.base_vault!);
                            }}
                            className="text-[#1D4ED8] hover:underline whitespace-nowrap"
                          >
                            Watch →
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </>
        )}
      </section>

      {/* Phase 3 Equities Order-Book Lab (isolated FIXTURE mode) */}
      <EquitiesOrderBookLab />

      {/* Solana CLMM Tick-Array Lab (isolated FIXTURE mode) */}
      <ClmmTickLab />

      {/* Multi-Market Adapter Registry */}
      <section className="bg-white border border-[#E2E8F0] rounded overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E2E8F0]">
          <h3 className="text-sm font-semibold text-[#0F172A]">Multi-Market Adapter Registry (Tested vs. Unsupported)</h3>
          <p className="text-xs text-[#64748B]">Core 6 agents remain venue-agnostic. CLMM and equities are FIXTURE TESTED (live decoders/feeds remain pending).</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569]">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium">Adapter</th>
                <th className="text-left px-4 py-2.5 font-medium">Domain</th>
                <th className="text-left px-4 py-2.5 font-medium">Status</th>
                <th className="text-left px-4 py-2.5 font-medium">Notes</th>
                <th className="text-left px-4 py-2.5 font-medium">Outstanding Tests</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {status.adapters.map((a) => (
                <tr key={a.id} className="hover:bg-[#F8FAFC]">
                  <td className="px-4 py-2.5">
                    <div className="font-medium text-[#0F172A]">{a.venue}</div>
                    <div className="font-mono text-[11px] text-[#64748B]">{a.module_path}</div>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-[#475569]">{a.domain}</td>
                  <td className="px-4 py-2.5"><StatusLabel state={a.status} /></td>
                  <td className="px-4 py-2.5 text-[#334155]">{a.notes}</td>
                  <td className="px-4 py-2.5 text-[#475569]">{a.tests_required.join(' · ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Architecture Tree */}
      <section className="bg-white border border-[#E2E8F0] rounded p-5 space-y-2">
        <h3 className="text-sm font-semibold text-[#0F172A]">Multi-Market Architecture Layout</h3>
        <pre className="text-xs font-mono bg-[#F8FAFC] border border-[#E2E8F0] text-[#0F172A] p-4 rounded overflow-x-auto leading-relaxed">
          {status.project_tree}
        </pre>
      </section>
    </div>
  );
}
