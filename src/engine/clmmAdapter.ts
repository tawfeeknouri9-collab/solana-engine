/**
 * Concentrated Liquidity (CLMM / DLMM) Deterministic Adapter (FIXTURE_TESTED — Isolated).
 * Uses exact BigInt scaled sqrt-price math (SCALE = 10^9) within contiguous tick ranges.
 * Implements all 3 acceptance requirements:
 *   1. Multi-range tick-array crossing
 *   2. Out-of-range fee growth isolation (0 fee accrual outside active range)
 *   3. Zero-liquidity gap exit handling (zero invented exit cash)
 *
 * Strictly isolated from live RPC CPMM pools — live CLMM account decoding remains pending.
 */

export const SQRT_PRICE_SCALE = 1_000_000_000n; // 10^9 fixed-point scale

function floorDiv(a: bigint, b: bigint): bigint {
  if (b <= 0n) throw new Error('Division by zero or negative denominator');
  return a / b;
}

function ceilDiv(a: bigint, b: bigint): bigint {
  if (b <= 0n) throw new Error('Division by zero or negative denominator');
  if (a <= 0n) return 0n;
  return (a + b - 1n) / b;
}

export interface ClmmTickRange {
  id: string;
  tick_lower: number;
  tick_upper: number;
  sqrt_price_lower: bigint; // scaled by SQRT_PRICE_SCALE
  sqrt_price_upper: bigint; // scaled by SQRT_PRICE_SCALE
  liquidity: bigint; // L >= 0 (0 represents a zero-liquidity gap)
  fee_growth_quote_before: bigint;
  fee_growth_token_before: bigint;
}

export interface ClmmRangeTrace {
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

export interface ClmmSwapResult {
  dataset: 'FIXTURE_CLMM';
  direction: 'BUY_TOKEN_WITH_QUOTE' | 'SELL_TOKEN_FOR_QUOTE';
  status: 'FILLED' | 'PARTIAL_GAP_EXIT' | 'EXIT_BLOCKED_GAP';
  fee_bps: number;
  amount_in_requested_raw: string;
  amount_in_consumed_raw: string;
  amount_in_unfilled_raw: string;
  total_fee_raw: string;
  amount_out_raw: string;
  invented_exit_cash_raw: '0';
  start_sqrt_price: string;
  end_sqrt_price: string;
  ranges_crossed: number;
  zero_liquidity_gaps_hit: number;
  out_of_range_fee_accrued_raw: string;
  traces: ClmmRangeTrace[];
  warnings: string[];
  reason: string;
}

function validateRanges(ranges: ClmmTickRange[]): ClmmTickRange[] {
  if (ranges.length === 0) throw new Error('At least one CLMM tick range is required.');
  const sorted = [...ranges].sort((a, b) => a.tick_lower - b.tick_lower);
  for (let i = 0; i < sorted.length; i++) {
    const r = sorted[i];
    if (r.sqrt_price_lower <= 0n || r.sqrt_price_upper <= r.sqrt_price_lower) {
      throw new Error(`Invalid sqrt price bounds in range ${r.id}.`);
    }
    if (r.liquidity < 0n) {
      throw new Error(`Negative liquidity rejected in range ${r.id}.`);
    }
    if (i > 0 && r.tick_lower < sorted[i - 1].tick_upper) {
      throw new Error(`Overlapping CLMM ranges detected between ${sorted[i - 1].id} and ${r.id}.`);
    }
  }
  return sorted;
}

/**
 * Simulates an exact integer CLMM swap across ordered tick ranges.
 * - Quote is asset Y (price = P = Y/X, sqrtPrice = sqrt(Y/X) * SQRT_PRICE_SCALE).
 * - Buying token (Y -> X) moves sqrtPrice UP.
 * - Selling token (X -> Y) moves sqrtPrice DOWN.
 * - Fees accrue ONLY to traversed active ranges (liquidity > 0).
 */
export function simulateClmmSwap(params: {
  ranges: ClmmTickRange[];
  start_sqrt_price: bigint;
  direction: 'BUY_TOKEN_WITH_QUOTE' | 'SELL_TOKEN_FOR_QUOTE';
  amount_in: bigint;
  fee_bps: number;
}): ClmmSwapResult {
  if (params.amount_in <= 0n) throw new Error('CLMM amount_in must be > 0.');
  if (!Number.isInteger(params.fee_bps) || params.fee_bps < 0 || params.fee_bps > 1000) {
    throw new Error('CLMM fee_bps must be an integer between 0 and 1000.');
  }

  const ordered = validateRanges(params.ranges);
  const feeDenom = 10000n;
  const feeBps = BigInt(params.fee_bps);
  const netFactor = feeDenom - feeBps;

  let curSqrt = params.start_sqrt_price;
  let remainingIn = params.amount_in;
  let totalConsumed = 0n;
  let totalFees = 0n;
  let totalOut = 0n;
  let rangesCrossed = 0;
  let gapsHit = 0;
  const warnings: string[] = [];

  const traceById = new Map<string, ClmmRangeTrace>();
  for (const r of ordered) {
    traceById.set(r.id, {
      id: r.id,
      tick_lower: r.tick_lower,
      tick_upper: r.tick_upper,
      liquidity_raw: r.liquidity.toString(),
      crossed: false,
      is_zero_liquidity_gap: r.liquidity === 0n,
      amount_in_consumed_raw: '0',
      fee_charged_raw: '0',
      amount_out_raw: '0',
      fee_growth_delta_raw: '0',
      fee_growth_after_raw:
        params.direction === 'BUY_TOKEN_WITH_QUOTE'
          ? r.fee_growth_quote_before.toString()
          : r.fee_growth_token_before.toString(),
    });
  }

  if (params.direction === 'BUY_TOKEN_WITH_QUOTE') {
    for (const r of ordered) {
      if (remainingIn <= 0n) break;
      if (curSqrt >= r.sqrt_price_upper) continue;
      if (curSqrt < r.sqrt_price_lower) curSqrt = r.sqrt_price_lower;

      const t = traceById.get(r.id)!;
      if (r.liquidity === 0n) {
        gapsHit++;
        warnings.push(`Zero-liquidity gap encountered at range ${r.id} [${r.tick_lower}, ${r.tick_upper}).`);
        // Cannot fill across a gap; stop cleanly without inventing output
        break;
      }

      const deltaSqrtMax = r.sqrt_price_upper - curSqrt;
      // Quote Y needed to reach upper bound (excluding fee): L * (sqrtUpper - curSqrt) / SCALE
      const quoteNeededNet = ceilDiv(r.liquidity * deltaSqrtMax, SQRT_PRICE_SCALE);
      const quoteAvailNet = floorDiv(remainingIn * netFactor, feeDenom);

      if (quoteAvailNet >= quoteNeededNet) {
        // Fully cross this range
        const grossNeeded = ceilDiv(quoteNeededNet * feeDenom, netFactor);
        const grossUsed = grossNeeded > remainingIn ? remainingIn : grossNeeded;
        const feeUsed = grossUsed > quoteNeededNet ? grossUsed - quoteNeededNet : 0n;
        // Token X out: L * (sqrtUpper - curSqrt) * SCALE / (sqrtUpper * curSqrt)
        const tokenOut = floorDiv(
          r.liquidity * deltaSqrtMax * SQRT_PRICE_SCALE,
          r.sqrt_price_upper * curSqrt
        );
        const feeGrowthDelta = floorDiv(feeUsed * SQRT_PRICE_SCALE, r.liquidity);

        remainingIn -= grossUsed;
        totalConsumed += grossUsed;
        totalFees += feeUsed;
        totalOut += tokenOut;
        curSqrt = r.sqrt_price_upper;
        rangesCrossed++;

        t.crossed = true;
        t.amount_in_consumed_raw = grossUsed.toString();
        t.fee_charged_raw = feeUsed.toString();
        t.amount_out_raw = tokenOut.toString();
        t.fee_growth_delta_raw = feeGrowthDelta.toString();
        t.fee_growth_after_raw = (r.fee_growth_quote_before + feeGrowthDelta).toString();
      } else {
        // Partially fill inside this range and finish
        const grossUsed = remainingIn;
        const netIn = floorDiv(grossUsed * netFactor, feeDenom);
        const feeUsed = grossUsed - netIn;
        const deltaSqrt = floorDiv(netIn * SQRT_PRICE_SCALE, r.liquidity);
        const nextSqrt = curSqrt + deltaSqrt > r.sqrt_price_upper ? r.sqrt_price_upper : curSqrt + deltaSqrt;
        const effectiveDelta = nextSqrt - curSqrt;
        const tokenOut =
          effectiveDelta > 0n
            ? floorDiv(r.liquidity * effectiveDelta * SQRT_PRICE_SCALE, nextSqrt * curSqrt)
            : 0n;
        const feeGrowthDelta = floorDiv(feeUsed * SQRT_PRICE_SCALE, r.liquidity);

        remainingIn = 0n;
        totalConsumed += grossUsed;
        totalFees += feeUsed;
        totalOut += tokenOut;
        curSqrt = nextSqrt;
        rangesCrossed++;

        t.crossed = true;
        t.amount_in_consumed_raw = grossUsed.toString();
        t.fee_charged_raw = feeUsed.toString();
        t.amount_out_raw = tokenOut.toString();
        t.fee_growth_delta_raw = feeGrowthDelta.toString();
        t.fee_growth_after_raw = (r.fee_growth_quote_before + feeGrowthDelta).toString();
        break;
      }
    }
  } else {
    // SELL_TOKEN_FOR_QUOTE: walk downward from highest tick to lowest
    for (let i = ordered.length - 1; i >= 0; i--) {
      if (remainingIn <= 0n) break;
      const r = ordered[i];
      if (curSqrt <= r.sqrt_price_lower) continue;
      if (curSqrt > r.sqrt_price_upper) curSqrt = r.sqrt_price_upper;

      const t = traceById.get(r.id)!;
      if (r.liquidity === 0n) {
        gapsHit++;
        warnings.push(`Zero-liquidity gap encountered on exit at range ${r.id} [${r.tick_lower}, ${r.tick_upper}). Zero exit cash invented.`);
        break;
      }

      const deltaSqrtMax = curSqrt - r.sqrt_price_lower;
      // Token X needed to move down to lower bound (excluding fee): L * (cur - lower) * SCALE / (cur * lower)
      const tokenNeededNet = ceilDiv(
        r.liquidity * deltaSqrtMax * SQRT_PRICE_SCALE,
        curSqrt * r.sqrt_price_lower
      );
      const tokenAvailNet = floorDiv(remainingIn * netFactor, feeDenom);

      if (tokenAvailNet >= tokenNeededNet) {
        const grossNeeded = ceilDiv(tokenNeededNet * feeDenom, netFactor);
        const grossUsed = grossNeeded > remainingIn ? remainingIn : grossNeeded;
        const feeUsed = grossUsed > tokenNeededNet ? grossUsed - tokenNeededNet : 0n;
        // Quote Y out: L * (cur - lower) / SCALE
        const quoteOut = floorDiv(r.liquidity * deltaSqrtMax, SQRT_PRICE_SCALE);
        const feeGrowthDelta = floorDiv(feeUsed * SQRT_PRICE_SCALE, r.liquidity);

        remainingIn -= grossUsed;
        totalConsumed += grossUsed;
        totalFees += feeUsed;
        totalOut += quoteOut;
        curSqrt = r.sqrt_price_lower;
        rangesCrossed++;

        t.crossed = true;
        t.amount_in_consumed_raw = grossUsed.toString();
        t.fee_charged_raw = feeUsed.toString();
        t.amount_out_raw = quoteOut.toString();
        t.fee_growth_delta_raw = feeGrowthDelta.toString();
        t.fee_growth_after_raw = (r.fee_growth_token_before + feeGrowthDelta).toString();
      } else {
        const grossUsed = remainingIn;
        const netIn = floorDiv(grossUsed * netFactor, feeDenom);
        const feeUsed = grossUsed - netIn;
        // Next sqrtPrice from X_in: denom = L * SCALE + netIn * curSqrt; next = L * curSqrt * SCALE / denom
        const denom = r.liquidity * SQRT_PRICE_SCALE + netIn * curSqrt;
        const nextSqrtRaw = floorDiv(r.liquidity * curSqrt * SQRT_PRICE_SCALE, denom);
        const nextSqrt = nextSqrtRaw < r.sqrt_price_lower ? r.sqrt_price_lower : nextSqrtRaw;
        const effectiveDelta = curSqrt - nextSqrt;
        const quoteOut = effectiveDelta > 0n ? floorDiv(r.liquidity * effectiveDelta, SQRT_PRICE_SCALE) : 0n;
        const feeGrowthDelta = floorDiv(feeUsed * SQRT_PRICE_SCALE, r.liquidity);

        remainingIn = 0n;
        totalConsumed += grossUsed;
        totalFees += feeUsed;
        totalOut += quoteOut;
        curSqrt = nextSqrt;
        rangesCrossed++;

        t.crossed = true;
        t.amount_in_consumed_raw = grossUsed.toString();
        t.fee_charged_raw = feeUsed.toString();
        t.amount_out_raw = quoteOut.toString();
        t.fee_growth_delta_raw = feeGrowthDelta.toString();
        t.fee_growth_after_raw = (r.fee_growth_token_before + feeGrowthDelta).toString();
        break;
      }
    }
  }

  const traces = ordered.map((r) => traceById.get(r.id)!);
  const outOfRangeFeeAccrued = traces
    .filter((t) => !t.crossed)
    .reduce((acc, t) => acc + BigInt(t.fee_growth_delta_raw), 0n);

  let status: ClmmSwapResult['status'] = 'FILLED';
  let reason = `CLMM swap filled across ${rangesCrossed} active range(s).`;
  if (remainingIn > 0n) {
    if (totalOut === 0n) {
      status = 'EXIT_BLOCKED_GAP';
      reason = 'Zero-liquidity gap blocked swap completely — zero cash invented.';
    } else {
      status = 'PARTIAL_GAP_EXIT';
      reason = `Partial fill across ${rangesCrossed} range(s); stopped before empty liquidity gap with ${remainingIn.toString()} unfilled.`;
    }
  }

  return {
    dataset: 'FIXTURE_CLMM',
    direction: params.direction,
    status,
    fee_bps: params.fee_bps,
    amount_in_requested_raw: params.amount_in.toString(),
    amount_in_consumed_raw: totalConsumed.toString(),
    amount_in_unfilled_raw: remainingIn.toString(),
    total_fee_raw: totalFees.toString(),
    amount_out_raw: totalOut.toString(),
    invented_exit_cash_raw: '0',
    start_sqrt_price: params.start_sqrt_price.toString(),
    end_sqrt_price: curSqrt.toString(),
    ranges_crossed: rangesCrossed,
    zero_liquidity_gaps_hit: gapsHit,
    out_of_range_fee_accrued_raw: outOfRangeFeeAccrued.toString(),
    traces,
    warnings,
    reason,
  };
}

export type ClmmScenarioId = 'cross_two_ranges' | 'out_of_range_fee' | 'zero_liquidity_gap_exit';

export function runClmmScenario(scenario: ClmmScenarioId, feeBps = 30): ClmmSwapResult {
  if (scenario === 'cross_two_ranges') {
    const ranges: ClmmTickRange[] = [
      {
        id: 'R1_BASE',
        tick_lower: 0,
        tick_upper: 100,
        sqrt_price_lower: 1_000_000_000n,
        sqrt_price_upper: 1_200_000_000n,
        liquidity: 100_000n,
        fee_growth_quote_before: 1_000n,
        fee_growth_token_before: 500n,
      },
      {
        id: 'R2_UPPER',
        tick_lower: 100,
        tick_upper: 200,
        sqrt_price_lower: 1_200_000_000n,
        sqrt_price_upper: 1_500_000_000n,
        liquidity: 150_000n,
        fee_growth_quote_before: 2_000n,
        fee_growth_token_before: 900n,
      },
      {
        id: 'R3_FAR_OUT',
        tick_lower: 200,
        tick_upper: 300,
        sqrt_price_lower: 1_500_000_000n,
        sqrt_price_upper: 1_800_000_000n,
        liquidity: 80_000n,
        fee_growth_quote_before: 5_000n,
        fee_growth_token_before: 1_200n,
      },
    ];
    return simulateClmmSwap({
      ranges,
      start_sqrt_price: 1_050_000_000n,
      direction: 'BUY_TOKEN_WITH_QUOTE',
      amount_in: 30_000n, // crosses R1 into R2, never reaches R3
      fee_bps: feeBps,
    });
  }

  if (scenario === 'out_of_range_fee') {
    const ranges: ClmmTickRange[] = [
      {
        id: 'R_DORMANT_LOW',
        tick_lower: -200,
        tick_upper: 0,
        sqrt_price_lower: 700_000_000n,
        sqrt_price_upper: 1_000_000_000n,
        liquidity: 50_000n,
        fee_growth_quote_before: 777n,
        fee_growth_token_before: 333n,
      },
      {
        id: 'R_ACTIVE',
        tick_lower: 0,
        tick_upper: 100,
        sqrt_price_lower: 1_000_000_000n,
        sqrt_price_upper: 1_300_000_000n,
        liquidity: 200_000n,
        fee_growth_quote_before: 1_000n,
        fee_growth_token_before: 500n,
      },
      {
        id: 'R_DORMANT_HIGH',
        tick_lower: 100,
        tick_upper: 300,
        sqrt_price_lower: 1_300_000_000n,
        sqrt_price_upper: 1_700_000_000n,
        liquidity: 90_000n,
        fee_growth_quote_before: 888n,
        fee_growth_token_before: 444n,
      },
    ];
    return simulateClmmSwap({
      ranges,
      start_sqrt_price: 1_100_000_000n,
      direction: 'BUY_TOKEN_WITH_QUOTE',
      amount_in: 10_000n, // stays inside R_ACTIVE; dormant ranges get 0 fee growth!
      fee_bps: feeBps,
    });
  }

  // zero_liquidity_gap_exit: sell hits empty tick gap below R_TOP
  const ranges: ClmmTickRange[] = [
    {
      id: 'R_GAP_EMPTY',
      tick_lower: -100,
      tick_upper: 100,
      sqrt_price_lower: 800_000_000n,
      sqrt_price_upper: 1_100_000_000n,
      liquidity: 0n, // liquidity rug / gap!
      fee_growth_quote_before: 0n,
      fee_growth_token_before: 0n,
    },
    {
      id: 'R_TOP_THIN',
      tick_lower: 100,
      tick_upper: 200,
      sqrt_price_lower: 1_100_000_000n,
      sqrt_price_upper: 1_300_000_000n,
      liquidity: 40_000n,
      fee_growth_quote_before: 200n,
      fee_growth_token_before: 100n,
    },
  ];
  return simulateClmmSwap({
    ranges,
    start_sqrt_price: 1_200_000_000n,
    direction: 'SELL_TOKEN_FOR_QUOTE',
    amount_in: 20_000n, // exhausts R_TOP_THIN then stops cleanly at R_GAP_EMPTY!
    fee_bps: feeBps,
  });
}
