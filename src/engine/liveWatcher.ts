/**
 * Pure, decoupled Live Pool Watcher evaluation engine (OBSERVED dataset only).
 * Feeds real atomic vault reserve snapshots into exact integer CPMM round-trip math,
 * duplicate-slot-safe Depth Clock tracking, and V3.1 live 1.5x RPC jitter checks.
 * Strictly isolated from FIXTURE data and SQLite paper ledger.
 */

import { requireRawUint, simulateBuy, simulateSell } from './math';

function ceilDiv(a: bigint, b: bigint): bigint {
  if (b <= 0n) throw new Error('ceilDiv denominator must be > 0');
  if (a <= 0n) return 0n;
  return (a + b - 1n) / b;
}

export interface LiveWatchSample {
  slot: number;
  observed_at: number; // unix seconds
  quote_reserve_raw: string;
  token_reserve_raw: string;
  quote_decimals: number;
  token_decimals: number;
  quote_mint: string | null;
  base_mint: string | null;
  quote_vault: string;
  base_vault: string;
}

export interface LiveWatchRow {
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

export interface LiveRoundtripQuote {
  ticket_quote_raw: string;
  ticket_quote_display: string;
  fee_bps: number;
  mev_slippage_haircut_bps: number;
  token_out_raw: string;
  sell_proceeds_raw: string;
  mev_haircut_quote_raw: string;
  net_after_mev_raw: string;
  roundtrip_loss_bps: number;
  status: 'FEASIBLE' | 'SKIP_EMPTY_POOL' | 'SKIP_TICKET_INVALID';
}

export interface LiveWatchAlert {
  code:
    | 'DEPTH_CLOCK_ELIGIBLE'
    | 'LOW_LIQUIDITY'
    | 'RESERVE_DROP_RESET'
    | 'RPC_JITTER_GAP'
    | 'HIGH_ROUNDTRIP_LOSS'
    | 'DUPLICATE_SLOTS_SEEN';
  severity: 'ok' | 'warn' | 'risk';
  message: string;
}

export const KNOWN_QUOTE_SYMBOLS: Record<string, string> = {
  So11111111111111111111111111111111111111112: 'WSOL',
  EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v: 'USDC',
  Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB: 'USDT',
};

export function resolveQuoteSymbol(quoteMint: string | null | undefined, quoteDecimals?: number | null): string {
  if (quoteMint && KNOWN_QUOTE_SYMBOLS[quoteMint]) return KNOWN_QUOTE_SYMBOLS[quoteMint];
  if (quoteMint && quoteMint.length >= 8) return `${quoteMint.slice(0, 4)}…`;
  if (quoteDecimals === 9) return 'SOL?';
  if (quoteDecimals === 6) return 'USD?';
  return 'QUOTE';
}

export interface LiveWatchEvaluation {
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
  roundtrip: LiveRoundtripQuote | null;
  alerts: LiveWatchAlert[];
  rows: LiveWatchRow[];
  caveat: string;
}

/**
 * Formats a raw integer token amount into a compact decimal string without floating-point precision loss.
 */
export function formatRawAmount(raw: string | bigint, decimals: number, maxFrac = 4): string {
  const val = typeof raw === 'bigint' ? raw : BigInt(raw);
  const neg = val < 0n;
  const abs = neg ? -val : val;
  if (decimals <= 0) return `${neg ? '-' : ''}${abs.toString()}`;
  const scale = 10n ** BigInt(decimals);
  const whole = abs / scale;
  const frac = (abs % scale).toString().padStart(decimals, '0').slice(0, maxFrac).replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole.toString()}${frac ? '.' + frac : ''}`;
}

/**
 * Evaluates a chronological list of OBSERVED vault snapshots.
 */
export function evaluateLiveWatchSeries(params: {
  samples: LiveWatchSample[];
  ticketQuoteRaw?: bigint;
  feeBps?: number;
  mevHaircutBps?: number;
  sampleIntervalSeconds?: number;
  stableSeconds?: number;
  minReserveDropBps?: number;
}): LiveWatchEvaluation {
  const sampleInterval = params.sampleIntervalSeconds ?? 10;
  const requiredMaxGap = Math.ceil(sampleInterval * 1.5); // V3.1 live 1.5x RPC jitter rule
  const requiredStable = params.stableSeconds ?? 30;
  const feeBps = params.feeBps ?? 25; // Raydium CPMM default swap fee 0.25%
  const mevBps = params.mevHaircutBps ?? 50; // conservative 0.50% MEV haircut
  const dropResetBps = params.minReserveDropBps ?? 1000; // reset Depth Clock on >=10% reserve drop

  const sorted = [...params.samples].sort((a, b) => a.observed_at - b.observed_at || a.slot - b.slot);
  const rows: LiveWatchRow[] = [];

  let prev: LiveWatchSample | null = null;
  let anchorTime: number | null = null;
  let uninterruptedSeconds = 0;
  let distinctSlots = 0;
  let duplicateSlots = 0;
  let gapResets = 0;

  for (const s of sorted) {
    const qCur = requireRawUint(s.quote_reserve_raw, 'quote_reserve_raw');
    const tCur = requireRawUint(s.token_reserve_raw, 'token_reserve_raw');

    if (!prev) {
      distinctSlots = 1;
      anchorTime = s.observed_at;
      rows.push({
        slot: s.slot,
        observed_at: s.observed_at,
        quote_reserve_raw: qCur.toString(),
        token_reserve_raw: tCur.toString(),
        quote_delta_raw: '0',
        token_delta_raw: '0',
        slot_gap: null,
        time_gap_seconds: null,
        status: 'COUNTED',
        note: 'Initial OBSERVED snapshot baseline',
      });
      prev = s;
      continue;
    }

    const qPrev = BigInt(prev.quote_reserve_raw);
    const tPrev = BigInt(prev.token_reserve_raw);
    const qDelta = qCur - qPrev;
    const tDelta = tCur - tPrev;
    const slotGap = s.slot - prev.slot;
    const timeGap = s.observed_at - prev.observed_at;

    if (slotGap <= 0) {
      duplicateSlots++;
      rows.push({
        slot: s.slot,
        observed_at: s.observed_at,
        quote_reserve_raw: qCur.toString(),
        token_reserve_raw: tCur.toString(),
        quote_delta_raw: qDelta.toString(),
        token_delta_raw: tDelta.toString(),
        slot_gap: slotGap,
        time_gap_seconds: timeGap,
        status: 'DUPLICATE_SLOT',
        note: 'Duplicate or older slot ignored by Depth Clock',
      });
      continue;
    }

    distinctSlots++;

    if (timeGap > requiredMaxGap) {
      gapResets++;
      anchorTime = s.observed_at;
      uninterruptedSeconds = 0;
      rows.push({
        slot: s.slot,
        observed_at: s.observed_at,
        quote_reserve_raw: qCur.toString(),
        token_reserve_raw: tCur.toString(),
        quote_delta_raw: qDelta.toString(),
        token_delta_raw: tDelta.toString(),
        slot_gap: slotGap,
        time_gap_seconds: timeGap,
        status: 'GAP_RESET',
        note: `Gap ${timeGap}s > ${requiredMaxGap}s (1.5x interval)`,
      });
      prev = s;
      continue;
    }

    if (qPrev > 0n && qDelta < 0n) {
      const dropBps = Number((-qDelta * 10000n) / qPrev);
      if (dropBps >= dropResetBps) {
        gapResets++;
        anchorTime = s.observed_at;
        uninterruptedSeconds = 0;
        rows.push({
          slot: s.slot,
          observed_at: s.observed_at,
          quote_reserve_raw: qCur.toString(),
          token_reserve_raw: tCur.toString(),
          quote_delta_raw: qDelta.toString(),
          token_delta_raw: tDelta.toString(),
          slot_gap: slotGap,
          time_gap_seconds: timeGap,
          status: 'DROP_RESET',
          note: `Quote reserve drop ${dropBps} bps >= ${dropResetBps} bps`,
        });
        prev = s;
        continue;
      }
    }

    uninterruptedSeconds = anchorTime !== null ? s.observed_at - anchorTime : 0;
    rows.push({
      slot: s.slot,
      observed_at: s.observed_at,
      quote_reserve_raw: qCur.toString(),
      token_reserve_raw: tCur.toString(),
      quote_delta_raw: qDelta.toString(),
      token_delta_raw: tDelta.toString(),
      slot_gap: slotGap,
      time_gap_seconds: timeGap,
      status: 'COUNTED',
      note: 'Continuous OBSERVED sample counted',
    });
    prev = s;
  }

  const latest = sorted[sorted.length - 1] ?? null;
  const qDec = latest?.quote_decimals ?? 9;
  const tDec = latest?.token_decimals ?? 6;

  let roundtrip: LiveRoundtripQuote | null = null;
  if (latest) {
    const qRes = BigInt(latest.quote_reserve_raw);
    const tRes = BigInt(latest.token_reserve_raw);
    const defaultTicket = 10n ** BigInt(Math.max(0, qDec - 1)); // 0.1 quote unit default
    const ticket = params.ticketQuoteRaw ?? defaultTicket;

    if (qRes <= 0n || tRes <= 0n) {
      roundtrip = {
        ticket_quote_raw: ticket.toString(),
        ticket_quote_display: formatRawAmount(ticket, qDec),
        fee_bps: feeBps,
        mev_slippage_haircut_bps: mevBps,
        token_out_raw: '0',
        sell_proceeds_raw: '0',
        mev_haircut_quote_raw: '0',
        net_after_mev_raw: '0',
        roundtrip_loss_bps: 10000,
        status: 'SKIP_EMPTY_POOL',
      };
    } else if (ticket <= 0n) {
      roundtrip = {
        ticket_quote_raw: ticket.toString(),
        ticket_quote_display: '0',
        fee_bps: feeBps,
        mev_slippage_haircut_bps: mevBps,
        token_out_raw: '0',
        sell_proceeds_raw: '0',
        mev_haircut_quote_raw: '0',
        net_after_mev_raw: '0',
        roundtrip_loss_bps: 0,
        status: 'SKIP_TICKET_INVALID',
      };
    } else {
      const buy = simulateBuy({ quoteReserve: qRes, tokenReserve: tRes, feeBps }, ticket);
      const sell = simulateSell(buy.nextState, buy.swap.amountOut);
      const proceeds = sell.swap.amountOut;
      const mevHaircut = ceilDiv(proceeds * BigInt(mevBps), 10000n);
      const net = proceeds > mevHaircut ? proceeds - mevHaircut : 0n;
      const loss = ticket > net ? ticket - net : 0n;
      const lossBps = Number(ceilDiv(loss * 10000n, ticket));
      roundtrip = {
        ticket_quote_raw: ticket.toString(),
        ticket_quote_display: formatRawAmount(ticket, qDec),
        fee_bps: feeBps,
        mev_slippage_haircut_bps: mevBps,
        token_out_raw: buy.swap.amountOut.toString(),
        sell_proceeds_raw: proceeds.toString(),
        mev_haircut_quote_raw: mevHaircut.toString(),
        net_after_mev_raw: net.toString(),
        roundtrip_loss_bps: lossBps,
        status: 'FEASIBLE',
      };
    }
  }

  const depthClockPassed = distinctSlots >= 3 && uninterruptedSeconds >= requiredStable;
  const latestQuoteMint = latest?.quote_mint ?? null;
  const quoteSymbol = resolveQuoteSymbol(latestQuoteMint, qDec);

  const alerts: LiveWatchAlert[] = [];
  if (depthClockPassed) {
    alerts.push({
      code: 'DEPTH_CLOCK_ELIGIBLE',
      severity: 'ok',
      message: `Depth Clock passed (${uninterruptedSeconds}s across ${distinctSlots} distinct slots).`,
    });
  }
  if (rows.some((r) => r.status === 'DROP_RESET')) {
    alerts.push({
      code: 'RESERVE_DROP_RESET',
      severity: 'risk',
      message: 'Reserve drop ≥10% reset the live Depth Clock.',
    });
  }
  if (rows.some((r) => r.status === 'GAP_RESET')) {
    alerts.push({
      code: 'RPC_JITTER_GAP',
      severity: 'warn',
      message: `RPC polling gap exceeded ${requiredMaxGap}s (1.5× interval).`,
    });
  }
  if (duplicateSlots > 0) {
    alerts.push({
      code: 'DUPLICATE_SLOTS_SEEN',
      severity: 'warn',
      message: `${duplicateSlots} duplicate or older slot(s) filtered out.`,
    });
  }
  if (latest && quoteSymbol === 'WSOL' && BigInt(latest.quote_reserve_raw) < 10n * 10n ** BigInt(qDec)) {
    alerts.push({
      code: 'LOW_LIQUIDITY',
      severity: 'warn',
      message: `Low quote depth: ${formatRawAmount(latest.quote_reserve_raw, qDec, 4)} WSOL (< 10 WSOL).`,
    });
  }
  if (roundtrip && roundtrip.status === 'FEASIBLE' && roundtrip.roundtrip_loss_bps >= 300) {
    alerts.push({
      code: 'HIGH_ROUNDTRIP_LOSS',
      severity: 'risk',
      message: `Round-trip cost ${(roundtrip.roundtrip_loss_bps / 100).toFixed(2)}% (≥ 3.00% incl. MEV haircut).`,
    });
  }

  return {
    dataset: 'OBSERVED',
    sample_count: sorted.length,
    distinct_slots: distinctSlots,
    duplicate_slots: duplicateSlots,
    gap_resets: gapResets,
    latest_slot: latest?.slot ?? null,
    latest_quote_reserve_raw: latest?.quote_reserve_raw ?? null,
    latest_token_reserve_raw: latest?.token_reserve_raw ?? null,
    quote_mint: latestQuoteMint,
    quote_symbol: quoteSymbol,
    quote_decimals: qDec,
    token_decimals: tDec,
    uninterrupted_seconds: uninterruptedSeconds,
    required_stable_seconds: requiredStable,
    required_max_gap_seconds: requiredMaxGap,
    depth_clock_passed: depthClockPassed,
    roundtrip,
    alerts,
    rows: rows.slice(-20).reverse(), // newest first for UI readability
    caveat: `Direct CPMM vault math on OBSERVED read-only balances (${feeBps} bps swap fee + ${mevBps} bps MEV haircut; simulated only, zero real wallet swaps).`,
  };
}
