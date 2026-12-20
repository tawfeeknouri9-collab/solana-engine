/**
 * Phase 3 Equities Order-Book Adapters (NYSE / NASDAQ / ASX).
 * Strictly isolated from Solana CPMM and live paper ledger.
 * Deterministic FIXTURE simulation only — no live exchange feed or broker execution.
 */

import {
  SequenceGuard,
  validateInstrumentIdentity,
  walkOrderBook,
  type InstrumentIdentity,
  type OrderBook,
} from './multiMarket';

export type EquityVenue = 'NYSE' | 'NASDAQ' | 'ASX';
export type VenueTradingState = 'NORMAL' | 'LULD_HALT' | 'OPENING_AUCTION' | 'CLOSING_AUCTION';
export type SessionStatus = 'REGULAR_OPEN' | 'PRE_MARKET' | 'AFTER_HOURS' | 'MARKET_CLOSED';

export interface MarketSessionCheck {
  venue: EquityVenue;
  timezone: string;
  local_date: string;
  local_time: string;
  weekday: string;
  session: SessionStatus;
  regular_trading_allowed: boolean;
  reason: string;
}

export interface FxConversionSnapshot {
  from_currency: 'AUD' | 'USD';
  to_currency: 'USD';
  rate: number;
  observed_at: number;
  source: 'FIXTURE_FX_SNAPSHOT';
}

export interface EquitiesOrderSimulationInput {
  identity: InstrumentIdentity;
  book: OrderBook;
  side: 'buy' | 'sell';
  quantity: number;
  timestamp: number; // unix seconds
  sequence?: number;
  previous_sequence?: number;
  resync_snapshot_sequence?: number;
  trading_state?: VenueTradingState;
  split_ratio?: { new_shares: number; old_shares: number }; // e.g. 2:1 forward split
  allow_extended_hours?: boolean;
  fx_aud_to_usd?: FxConversionSnapshot;
}

export interface EquitiesOrderSimulationResult {
  dataset: 'FIXTURE_PHASE_3';
  venue: EquityVenue;
  symbol: string;
  currency: 'USD' | 'AUD';
  status: 'FILLED' | 'PARTIAL' | 'UNFILLED' | 'BLOCKED_SESSION' | 'BLOCKED_HALT' | 'BLOCKED_SEQUENCE' | 'BLOCKED_INVALID_BOOK';
  session: MarketSessionCheck;
  trading_state: VenueTradingState;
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

const US_HOLIDAYS = new Set([
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25',
  '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
]);

const ASX_HOLIDAYS = new Set([
  '2026-01-01', '2026-01-26', '2026-04-03', '2026-04-06', '2026-04-25',
  '2026-06-08', '2026-12-25', '2026-12-28',
]);

function localClockParts(timestampSec: number, timeZone: string): {
  dateStr: string;
  timeStr: string;
  weekday: string;
  minutesSinceMidnight: number;
} {
  const dt = new Date(timestampSec * 1000);
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    weekday: 'short',
    hour12: false,
  });
  const parts = fmt.formatToParts(dt);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const year = get('year');
  const month = get('month');
  const day = get('day');
  const rawHour = Number(get('hour'));
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(get('minute'));
  const weekday = get('weekday');
  return {
    dateStr: `${year}-${month}-${day}`,
    timeStr: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`,
    weekday,
    minutesSinceMidnight: hour * 60 + minute,
  };
}

/**
 * Checks exchange regular/extended session hours using real IANA DST rules
 * (America/New_York for NYSE/NASDAQ, Australia/Sydney for ASX).
 */
export function checkMarketSession(venue: EquityVenue, timestampSec: number): MarketSessionCheck {
  const timeZone = venue === 'ASX' ? 'Australia/Sydney' : 'America/New_York';
  const { dateStr, timeStr, weekday, minutesSinceMidnight } = localClockParts(timestampSec, timeZone);

  if (weekday === 'Sat' || weekday === 'Sun') {
    return {
      venue,
      timezone: timeZone,
      local_date: dateStr,
      local_time: timeStr,
      weekday,
      session: 'MARKET_CLOSED',
      regular_trading_allowed: false,
      reason: `Closed for weekend (${weekday}).`,
    };
  }

  const holidaySet = venue === 'ASX' ? ASX_HOLIDAYS : US_HOLIDAYS;
  if (holidaySet.has(dateStr)) {
    return {
      venue,
      timezone: timeZone,
      local_date: dateStr,
      local_time: timeStr,
      weekday,
      session: 'MARKET_CLOSED',
      regular_trading_allowed: false,
      reason: `Closed for ${venue} holiday (${dateStr}).`,
    };
  }

  if (venue === 'ASX') {
    // ASX continuous trading: 10:00 - 16:00 AEST/AEDT
    if (minutesSinceMidnight >= 600 && minutesSinceMidnight < 960) {
      return {
        venue,
        timezone: timeZone,
        local_date: dateStr,
        local_time: timeStr,
        weekday,
        session: 'REGULAR_OPEN',
        regular_trading_allowed: true,
        reason: 'ASX regular session open (10:00–16:00 Sydney local).',
      };
    }
    return {
      venue,
      timezone: timeZone,
      local_date: dateStr,
      local_time: timeStr,
      weekday,
      session: 'MARKET_CLOSED',
      regular_trading_allowed: false,
      reason: `Outside ASX continuous session (10:00–16:00 Sydney local; got ${timeStr}).`,
    };
  }

  // NYSE / NASDAQ: Pre 04:00-09:30, Regular 09:30-16:00, After 16:00-20:00 ET
  if (minutesSinceMidnight >= 570 && minutesSinceMidnight < 960) {
    return {
      venue,
      timezone: timeZone,
      local_date: dateStr,
      local_time: timeStr,
      weekday,
      session: 'REGULAR_OPEN',
      regular_trading_allowed: true,
      reason: `${venue} regular session open (09:30–16:00 ET).`,
    };
  }
  if (minutesSinceMidnight >= 240 && minutesSinceMidnight < 570) {
    return {
      venue,
      timezone: timeZone,
      local_date: dateStr,
      local_time: timeStr,
      weekday,
      session: 'PRE_MARKET',
      regular_trading_allowed: false,
      reason: `${venue} pre-market session (04:00–09:30 ET); regular-hours gate active.`,
    };
  }
  if (minutesSinceMidnight >= 960 && minutesSinceMidnight < 1200) {
    return {
      venue,
      timezone: timeZone,
      local_date: dateStr,
      local_time: timeStr,
      weekday,
      session: 'AFTER_HOURS',
      regular_trading_allowed: false,
      reason: `${venue} after-hours session (16:00–20:00 ET); regular-hours gate active.`,
    };
  }
  return {
    venue,
    timezone: timeZone,
    local_date: dateStr,
    local_time: timeStr,
    weekday,
    session: 'MARKET_CLOSED',
    regular_trading_allowed: false,
    reason: `${venue} closed (got ${timeStr} ET).`,
  };
}

/**
 * Adjusts an L2 order book deterministically for a stock split (e.g., 2-for-1).
 * Preserves level notional value (price / ratio, quantity * ratio).
 */
export function adjustOrderBookForSplit(
  book: OrderBook,
  ratio: { new_shares: number; old_shares: number }
): OrderBook {
  if (ratio.new_shares <= 0 || ratio.old_shares <= 0) {
    throw new Error('Split ratio values must be positive.');
  }
  const factor = ratio.new_shares / ratio.old_shares;
  const adjust = (lvl: { price: number; quantity: number }) => ({
    price: Number((lvl.price / factor).toFixed(4)),
    quantity: Math.floor(lvl.quantity * factor),
  });
  return {
    ...book,
    bids: book.bids.map(adjust),
    asks: book.asks.map(adjust),
  };
}

/**
 * Computes conservative T+2 business-day settlement date skipping weekends & exchange holidays.
 */
export function computeTPlus2SettlementDate(localTradeDate: string, venue: EquityVenue): string {
  const holidaySet = venue === 'ASX' ? ASX_HOLIDAYS : US_HOLIDAYS;
  const [y, m, d] = localTradeDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  let added = 0;
  while (added < 2) {
    dt.setUTCDate(dt.getUTCDate() + 1);
    const day = dt.getUTCDay();
    const iso = dt.toISOString().slice(0, 10);
    if (day !== 0 && day !== 6 && !holidaySet.has(iso)) {
      added++;
    }
  }
  return dt.toISOString().slice(0, 10);
}

/**
 * Runs a complete conservative Phase 3 equities simulation over NYSE, NASDAQ, or ASX.
 */
export function simulateEquitiesOrder(input: EquitiesOrderSimulationInput): EquitiesOrderSimulationResult {
  validateInstrumentIdentity(input.identity);
  const venue = input.identity.venue as EquityVenue;
  const symbol = (input.identity.symbol ?? input.identity.canonical_id).toUpperCase();
  const currency = input.identity.currency as 'USD' | 'AUD';
  const tradingState: VenueTradingState = input.trading_state ?? 'NORMAL';
  const session = checkMarketSession(venue, input.timestamp);
  const warnings: string[] = [];

  const splitApplied = input.split_ratio
    ? `${input.split_ratio.new_shares}-for-${input.split_ratio.old_shares}`
    : null;
  const effectiveBook = input.split_ratio
    ? adjustOrderBookForSplit(input.book, input.split_ratio)
    : input.book;

  const baseResult = (
    status: EquitiesOrderSimulationResult['status'],
    reason: string,
    sequenceStatus = 'OK'
  ): EquitiesOrderSimulationResult => ({
    dataset: 'FIXTURE_PHASE_3',
    venue,
    symbol,
    currency,
    status,
    session,
    trading_state: tradingState,
    sequence_status: sequenceStatus,
    split_applied: splitApplied,
    mid_price: null,
    spread_bps: null,
    average_price: null,
    slippage_vs_mid_bps: null,
    requested: input.quantity,
    filled: 0,
    remaining: input.quantity,
    notional_local: 0,
    notional_usd: null,
    fx_timestamp: null,
    settlement_cycle: 'T+2',
    settlement_date: null,
    fills: [],
    warnings,
    reason,
  });

  // 1. Sequence check (with optional snapshot resync)
  let seqStatus = 'NOT_CHECKED';
  if (input.sequence !== undefined) {
    const guard = new SequenceGuard();
    if (input.previous_sequence !== undefined) {
      guard.commit(input.previous_sequence);
    }
    const check = guard.check(input.sequence);
    if (!check.accepted) {
      if (check.reason === 'SEQUENCE_GAP' && input.resync_snapshot_sequence !== undefined) {
        guard.resyncFromSnapshot(input.resync_snapshot_sequence);
        warnings.push(`Sequence gap (${check.expected} → ${input.sequence}) resynced from snapshot #${input.resync_snapshot_sequence}.`);
        seqStatus = 'RESYNCED_FROM_SNAPSHOT';
      } else {
        return baseResult('BLOCKED_SEQUENCE', `Order book sequence rejected: ${check.reason}.`, check.reason);
      }
    } else {
      seqStatus = check.reason;
    }
  }

  // 2. Trading halt / auction check (NYSE LULD & opening/closing auctions)
  if (tradingState !== 'NORMAL') {
    return baseResult(
      'BLOCKED_HALT',
      `${venue} execution blocked during ${tradingState}.`,
      seqStatus
    );
  }

  // 3. Market hours gate
  const extendedAllowed = Boolean(input.allow_extended_hours) && venue !== 'ASX';
  const sessionPermitted =
    session.regular_trading_allowed ||
    (extendedAllowed && (session.session === 'PRE_MARKET' || session.session === 'AFTER_HOURS'));
  if (!sessionPermitted) {
    return baseResult('BLOCKED_SESSION', session.reason, seqStatus);
  }
  if (!session.regular_trading_allowed && extendedAllowed) {
    warnings.push(`Extended-hours simulation (${session.session}) — wider spreads expected.`);
  }

  // 4. Conservative L2 order-book walk
  let walked: ReturnType<typeof walkOrderBook>;
  try {
    walked = walkOrderBook(effectiveBook, input.side, input.quantity);
  } catch (err) {
    return baseResult(
      'BLOCKED_INVALID_BOOK',
      err instanceof Error ? err.message : 'Invalid order book.',
      seqStatus
    );
  }

  const bestBid = effectiveBook.bids[0].price;
  const bestAsk = effectiveBook.asks[0].price;
  const mid = (bestBid + bestAsk) / 2;
  const spreadBps = Math.round(((bestAsk - bestBid) / mid) * 10000);
  const slippageBps =
    walked.average_price !== null
      ? Math.round((Math.abs(walked.average_price - mid) / mid) * 10000)
      : null;

  if (walked.status === 'PARTIAL') {
    warnings.push(`Partial visible-depth fill: ${walked.filled}/${walked.requested} shares.`);
  }

  // 5. FX conversion timestamping (ASX AUD → USD)
  let notionalUsd: number | null = currency === 'USD' ? Number(walked.notional.toFixed(2)) : null;
  let fxTimestamp: number | null = null;
  if (currency === 'AUD') {
    if (input.fx_aud_to_usd && input.fx_aud_to_usd.rate > 0) {
      notionalUsd = Number((walked.notional * input.fx_aud_to_usd.rate).toFixed(2));
      fxTimestamp = input.fx_aud_to_usd.observed_at;
    } else {
      warnings.push('AUD→USD FX snapshot missing; local AUD notional preserved without guessing USD.');
    }
  }

  const settlementDate = computeTPlus2SettlementDate(session.local_date, venue);

  const orderStatus: 'FILLED' | 'PARTIAL' | 'UNFILLED' =
    walked.status === 'FILLED' ? 'FILLED' : walked.status === 'PARTIAL' ? 'PARTIAL' : 'UNFILLED';

  return {
    dataset: 'FIXTURE_PHASE_3',
    venue,
    symbol,
    currency,
    status: orderStatus,
    session,
    trading_state: tradingState,
    sequence_status: seqStatus,
    split_applied: splitApplied,
    mid_price: Number(mid.toFixed(4)),
    spread_bps: spreadBps,
    average_price: walked.average_price !== null ? Number(walked.average_price.toFixed(4)) : null,
    slippage_vs_mid_bps: slippageBps,
    requested: walked.requested,
    filled: walked.filled,
    remaining: walked.remaining,
    notional_local: Number(walked.notional.toFixed(2)),
    notional_usd: notionalUsd,
    fx_timestamp: fxTimestamp,
    settlement_cycle: 'T+2',
    settlement_date: settlementDate,
    fills: walked.fills,
    warnings,
    reason:
      walked.status === 'FILLED'
        ? `Simulated ${walked.filled} share ${input.side} on ${venue} (${settlementDate} T+2).`
        : `Simulated partial fill ${walked.filled}/${walked.requested} on ${venue} (${settlementDate} T+2).`,
  };
}

/**
 * Built-in deterministic FIXTURE presets for NYSE, NASDAQ, and ASX.
 */
export const EQUITY_FIXTURE_PRESETS: Record<
  EquityVenue,
  EquitiesOrderSimulationInput & { label: string }
> = {
  NYSE: {
    label: 'NYSE · AAPL L2 Replay (Regular Open, optional LULD/Split)',
    identity: {
      market: 'us_equities',
      canonical_id: 'AAPL',
      venue: 'NYSE',
      symbol: 'AAPL',
      currency: 'USD',
    },
    // Tuesday 2026-06-16 14:30:00 UTC = 10:30 EDT (Regular open)
    timestamp: 1781620200,
    side: 'buy',
    quantity: 120,
    previous_sequence: 100,
    sequence: 101,
    trading_state: 'NORMAL',
    book: {
      instrument_id: 'AAPL',
      venue: 'NYSE',
      timestamp: 1781620200,
      bids: [
        { price: 212.48, quantity: 100 },
        { price: 212.45, quantity: 200 },
      ],
      asks: [
        { price: 212.52, quantity: 80 },
        { price: 212.56, quantity: 150 },
      ],
    },
  },
  NASDAQ: {
    label: 'NASDAQ · MSFT Sequence Gap Resync & Partial Fill',
    identity: {
      market: 'us_equities',
      canonical_id: 'MSFT',
      venue: 'NASDAQ',
      symbol: 'MSFT',
      currency: 'USD',
    },
    // Tuesday 2026-06-16 15:00:00 UTC = 11:00 EDT (Regular open)
    timestamp: 1781622000,
    side: 'buy',
    quantity: 150,
    previous_sequence: 50,
    sequence: 53, // gap!
    resync_snapshot_sequence: 54,
    trading_state: 'NORMAL',
    book: {
      instrument_id: 'MSFT',
      venue: 'NASDAQ',
      timestamp: 1781622000,
      bids: [
        { price: 428.10, quantity: 80 },
        { price: 428.00, quantity: 120 },
      ],
      asks: [
        { price: 428.20, quantity: 60 },
        { price: 428.35, quantity: 40 },
      ],
    },
  },
  ASX: {
    label: 'ASX · BHP Sydney Session + AUD FX + T+2 Settlement',
    identity: {
      market: 'asx_equities',
      canonical_id: 'BHP',
      venue: 'ASX',
      symbol: 'BHP',
      currency: 'AUD',
    },
    // Friday 2026-06-19 02:30:00 UTC = 12:30 AEST (Regular open, T+2 skips weekend!)
    timestamp: 1781836200,
    side: 'buy',
    quantity: 100,
    previous_sequence: 10,
    sequence: 11,
    trading_state: 'NORMAL',
    fx_aud_to_usd: {
      from_currency: 'AUD',
      to_currency: 'USD',
      rate: 0.665,
      observed_at: 1781836200,
      source: 'FIXTURE_FX_SNAPSHOT',
    },
    book: {
      instrument_id: 'BHP',
      venue: 'ASX',
      timestamp: 1781836200,
      bids: [
        { price: 44.18, quantity: 90 },
        { price: 44.15, quantity: 150 },
      ],
      asks: [
        { price: 44.22, quantity: 60 },
        { price: 44.26, quantity: 120 },
      ],
    },
  },
};
