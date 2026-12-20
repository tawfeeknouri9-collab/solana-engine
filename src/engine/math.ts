/**
 * Exact integer constant-product AMM math using BigInt.
 * Zero floating-point drift on reserves, fees, or token quantities.
 */

export interface ConstantProductState {
  quoteReserve: bigint; // x when buying tokens with quote
  tokenReserve: bigint; // y when buying tokens with quote
  feeBps: number;       // 0..9999
}

export interface SwapQuoteResult {
  amountIn: bigint;
  effectiveIn: bigint;
  amountOut: bigint;
  feeRetained: bigint;
  nextReserveIn: bigint;
  nextReserveOut: bigint;
}

export function assertNonNegative(value: bigint, name: string): void {
  if (value < 0n) {
    throw new Error(`${name} must be non-negative, received ${value.toString()}`);
  }
}

export function assertFeeBps(feeBps: number): void {
  if (!Number.isInteger(feeBps) || feeBps < 0 || feeBps >= 10000) {
    throw new Error(`feeBps must be an integer in [0, 9999], received ${feeBps}`);
  }
}

/**
 * Strict validator for raw financial units: rejects booleans, floats (e.g., 100.0 in JS/JSON string),
 * and negative numbers.
 */
export function requireRawUint(value: unknown, name: string): bigint {
  if (typeof value === 'boolean') {
    throw new TypeError(`${name} cannot be a boolean`);
  }
  if (typeof value === 'bigint') {
    if (value < 0n) throw new RangeError(`${name} cannot be negative`);
    return value;
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new TypeError(`${name} must be a non-negative safe integer`);
    }
    return BigInt(value);
  }
  if (typeof value === 'string' && /^[0-9]+$/.test(value)) {
    return BigInt(value);
  }
  throw new TypeError(`${name} must be a non-negative raw integer`);
}

export function requireSignedInt(value: unknown, name: string): bigint {
  if (typeof value === 'boolean') {
    throw new TypeError(`${name} cannot be a boolean`);
  }
  if (typeof value === 'bigint') return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'string' && /^-?[0-9]+$/.test(value)) return BigInt(value);
  throw new TypeError(`${name} must be a signed raw integer`);
}

/**
 * Exact fixture formula:
 *   e = floor(a * (10000 - fee_bps) / 10000)
 *   b = floor(y * e / (x + e))
 * Fee remains in the pool:
 *   new reserves = (x + a, y - b)
 */
export function constantProductSwap(
  reserveIn: bigint,
  reserveOut: bigint,
  amountIn: bigint,
  feeBps: number
): SwapQuoteResult {
  assertNonNegative(reserveIn, 'reserveIn');
  assertNonNegative(reserveOut, 'reserveOut');
  assertNonNegative(amountIn, 'amountIn');
  assertFeeBps(feeBps);

  if (reserveIn === 0n || reserveOut === 0n || amountIn === 0n) {
    return {
      amountIn,
      effectiveIn: 0n,
      amountOut: 0n,
      feeRetained: 0n,
      nextReserveIn: reserveIn,
      nextReserveOut: reserveOut,
    };
  }

  const effectiveIn = (amountIn * BigInt(10000 - feeBps)) / 10000n;
  const feeRetained = amountIn - effectiveIn;
  const denom = reserveIn + effectiveIn;
  const amountOut = denom === 0n ? 0n : (reserveOut * effectiveIn) / denom;

  return {
    amountIn,
    effectiveIn,
    amountOut,
    feeRetained,
    nextReserveIn: reserveIn + amountIn,
    nextReserveOut: reserveOut - amountOut,
  };
}

/**
 * Simulate buying tokens with quote units.
 */
export function simulateBuy(
  state: ConstantProductState,
  quoteIn: bigint
): { swap: SwapQuoteResult; nextState: ConstantProductState } {
  const swap = constantProductSwap(
    state.quoteReserve,
    state.tokenReserve,
    quoteIn,
    state.feeBps
  );
  return {
    swap,
    nextState: {
      quoteReserve: swap.nextReserveIn,
      tokenReserve: swap.nextReserveOut,
      feeBps: state.feeBps,
    },
  };
}

/**
 * Simulate selling tokens back for quote units.
 */
export function simulateSell(
  state: ConstantProductState,
  tokenIn: bigint
): { swap: SwapQuoteResult; nextState: ConstantProductState } {
  const swap = constantProductSwap(
    state.tokenReserve,
    state.quoteReserve,
    tokenIn,
    state.feeBps
  );
  return {
    swap,
    nextState: {
      quoteReserve: swap.nextReserveOut,
      tokenReserve: swap.nextReserveIn,
      feeBps: state.feeBps,
    },
  };
}

/**
 * Proportional liquidity withdrawal from a private pool copy.
 */
export function withdrawLiquidityBps(
  state: ConstantProductState,
  removeBps: number
): ConstantProductState {
  if (!Number.isInteger(removeBps) || removeBps < 0 || removeBps > 10000) {
    throw new Error(`removeBps must be integer in [0, 10000], received ${removeBps}`);
  }
  const keepFactor = BigInt(10000 - removeBps);
  return {
    quoteReserve: (state.quoteReserve * keepFactor) / 10000n,
    tokenReserve: (state.tokenReserve * keepFactor) / 10000n,
    feeBps: state.feeBps,
  };
}

/**
 * Compute loss in basis points rounded up conservatively so limits are never under-enforced.
 */
export function lossBpsCeil(lossQuote: bigint, inputQuote: bigint): number {
  if (inputQuote <= 0n || lossQuote <= 0n) return 0;
  const scaled = (lossQuote * 10000n + inputQuote - 1n) / inputQuote;
  return Number(scaled);
}

/**
 * Deterministic SHA-256 style hex digest safe in both Node and browser environments.
 */
export function deterministicHash(input: string): string {
  // FNV-1a dual-lane 64-bit mixing -> 16-byte reproducible hex digest (pure JS, no WebCrypto async needed)
  let h1 = 0xcbf29ce484222325n;
  let h2 = 0x84222325cbf29ce4n;
  const p1 = 0x100000001b3n;
  const p2 = 0x100000001b5n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i++) {
    const c = BigInt(input.charCodeAt(i));
    h1 = ((h1 ^ c) * p1) & mask;
    h2 = ((h2 ^ (c + BigInt(i))) * p2) & mask;
  }
  return `${h1.toString(16).padStart(16, '0')}${h2.toString(16).padStart(16, '0')}`;
}

/**
 * Format raw integer token amount using decimals without losing integer precision.
 */
export function formatRawAmount(raw: string | bigint, decimals: number): string {
  const n = typeof raw === 'bigint' ? raw : BigInt(raw);
  const neg = n < 0n;
  const abs = neg ? -n : n;
  if (decimals <= 0) {
    return `${neg ? '-' : ''}${abs.toLocaleString('en-US')}`;
  }
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  const frac = (abs % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  return `${neg ? '-' : ''}${whole.toLocaleString('en-US')}${frac ? `.${frac}` : ''}`;
}
