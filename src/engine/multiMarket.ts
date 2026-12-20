/**
 * V0.2 Cross-Market Core Primitives (ported from user's multi_market_intelligence script):
 *   - Canonical InstrumentIdentity validation (32-byte Base58 Solana mints + NYSE/NASDAQ/ASX)
 *   - SequenceGuard (strict incremental validation + explicit snapshot resync)
 *   - Conservative OrderBookWalker (rejects crossed/locked/unsorted books; visible-depth partial fills)
 */

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';

export function decodeBase58(value: string): Uint8Array {
  let num = 0n;
  for (let i = 0; i < value.length; i++) {
    const idx = BASE58_ALPHABET.indexOf(value[i]);
    if (idx === -1) {
      throw new Error('Invalid base58 character in Solana mint.');
    }
    num = num * 58n + BigInt(idx);
  }
  const bytes: number[] = [];
  while (num > 0n) {
    bytes.unshift(Number(num & 0xffn));
    num >>= 8n;
  }
  let leadingZeroes = 0;
  for (let i = 0; i < value.length && value[i] === '1'; i++) {
    leadingZeroes++;
  }
  const out = new Uint8Array(leadingZeroes + bytes.length);
  out.set(bytes, leadingZeroes);
  return out;
}

export interface InstrumentIdentity {
  market: 'solana' | 'us_equities' | 'asx_equities';
  canonical_id: string;
  venue?: string | null;
  symbol?: string | null;
  currency?: string | null;
}

export function validateInstrumentIdentity(identity: InstrumentIdentity): void {
  if (!['solana', 'us_equities', 'asx_equities'].includes(identity.market)) {
    throw new Error('Unsupported market.');
  }
  if (!identity.canonical_id || identity.canonical_id.trim() !== identity.canonical_id) {
    throw new Error('Canonical instrument ID is required.');
  }
  if (identity.market === 'solana') {
    if (decodeBase58(identity.canonical_id).length !== 32) {
      throw new Error('Solana mint must decode to exactly 32 bytes.');
    }
    if (identity.venue != null) {
      throw new Error('Solana pool/program identity belongs in separate fields.');
    }
  } else {
    const allowed = identity.market === 'us_equities' ? ['NYSE', 'NASDAQ'] : ['ASX'];
    if (!identity.venue || !allowed.includes(identity.venue)) {
      throw new Error(`Equity venue must be one of ${allowed.join(', ')}.`);
    }
    if (!identity.symbol || !/^[A-Z0-9.-]{1,20}$/.test(identity.symbol.toUpperCase())) {
      throw new Error('A valid exchange symbol is required.');
    }
    const expectedCurrency = identity.market === 'us_equities' ? 'USD' : 'AUD';
    if (identity.currency !== expectedCurrency) {
      throw new Error('Quote currency does not match the configured market.');
    }
  }
}

export interface SequenceResult {
  accepted: boolean;
  reason: 'INVALID_SEQUENCE' | 'SNAPSHOT_REQUIRED' | 'INITIAL_SEQUENCE' | 'OUT_OF_ORDER_OR_DUPLICATE' | 'SEQUENCE_GAP' | 'SEQUENCE_OK';
  expected: number | null;
  received: number;
}

export class SequenceGuard {
  private next: number | null = null;
  private needsSnapshotFlag = false;

  public check(sequence: number): SequenceResult {
    if (!Number.isInteger(sequence) || sequence < 0) {
      return { accepted: false, reason: 'INVALID_SEQUENCE', expected: this.next, received: sequence };
    }
    if (this.needsSnapshotFlag) {
      return { accepted: false, reason: 'SNAPSHOT_REQUIRED', expected: this.next, received: sequence };
    }
    if (this.next === null) {
      return { accepted: true, reason: 'INITIAL_SEQUENCE', expected: null, received: sequence };
    }
    if (sequence < this.next) {
      return { accepted: false, reason: 'OUT_OF_ORDER_OR_DUPLICATE', expected: this.next, received: sequence };
    }
    if (sequence > this.next) {
      this.needsSnapshotFlag = true;
      return { accepted: false, reason: 'SEQUENCE_GAP', expected: this.next, received: sequence };
    }
    return { accepted: true, reason: 'SEQUENCE_OK', expected: this.next, received: sequence };
  }

  public commit(sequence: number): void {
    this.next = sequence + 1;
  }

  public resyncFromSnapshot(snapshotSequence: number): void {
    if (!Number.isInteger(snapshotSequence) || snapshotSequence < 0) {
      throw new Error('Snapshot sequence must be a non-negative integer.');
    }
    this.next = snapshotSequence + 1;
    this.needsSnapshotFlag = false;
  }

  public get needsSnapshot(): boolean {
    return this.needsSnapshotFlag;
  }
}

export interface BookLevel {
  price: number;
  quantity: number;
}

export interface OrderBook {
  instrument_id: string;
  bids: BookLevel[];
  asks: BookLevel[];
  timestamp: number;
  venue?: string;
}

export function walkOrderBook(book: OrderBook, side: 'buy' | 'sell', quantity: number) {
  if (book.bids.length === 0 || book.asks.length === 0) {
    throw new Error('Both bid and ask sides are required.');
  }
  for (const level of [...book.bids, ...book.asks]) {
    if (level.price <= 0 || level.quantity <= 0) {
      throw new Error('Book prices and quantities must be positive.');
    }
  }
  for (let i = 0; i < book.bids.length - 1; i++) {
    if (book.bids[i].price < book.bids[i + 1].price) {
      throw new Error('Bids must be sorted highest to lowest.');
    }
  }
  for (let i = 0; i < book.asks.length - 1; i++) {
    if (book.asks[i].price > book.asks[i + 1].price) {
      throw new Error('Asks must be sorted lowest to highest.');
    }
  }
  if (book.bids[0].price >= book.asks[0].price) {
    throw new Error('Crossed or locked book rejected by conservative policy.');
  }
  if (quantity <= 0) {
    throw new Error('Quantity must be positive.');
  }

  const levels = side === 'buy' ? book.asks : book.bids;
  let remaining = quantity;
  let notional = 0;
  const fills: Array<{ quantity: number; price: number }> = [];

  for (const level of levels) {
    const take = Math.min(remaining, level.quantity);
    if (take > 0) {
      fills.push({ quantity: take, price: level.price });
      notional += take * level.price;
      remaining -= take;
    }
    if (remaining <= 0) break;
  }

  const filled = quantity - remaining;
  return {
    requested: quantity,
    filled,
    remaining,
    average_price: filled > 0 ? notional / filled : null,
    notional,
    fills,
    status: remaining === 0 ? 'FILLED' : filled > 0 ? 'PARTIAL' : 'UNFILLED',
  };
}
