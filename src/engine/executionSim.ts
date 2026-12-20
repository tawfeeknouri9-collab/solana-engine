/**
 * Execution Simulator (src/execution/ equivalent):
 * Handles slippage tolerance, network/account fee accounting, and partial-fill checks.
 */

import type { PolicyConfig } from './types';

export interface FeeBreakdown {
  entry_network_cost_raw: bigint;
  exit_network_cost_raw: bigint;
  nonrecoverable_account_cost_raw: bigint;
  refundable_rent_separate_raw: bigint;
  total_nonrefundable_raw: bigint;
}

export function computeFeeBreakdown(policy: PolicyConfig): FeeBreakdown {
  const entry = BigInt(policy.entry_network_cost_quote);
  const exit = BigInt(policy.exit_network_cost_quote);
  const nonrec = BigInt(policy.nonrecoverable_account_cost_quote);
  const rent = BigInt(policy.refundable_rent_quote);
  return {
    entry_network_cost_raw: entry,
    exit_network_cost_raw: exit,
    nonrecoverable_account_cost_raw: nonrec,
    refundable_rent_separate_raw: rent,
    total_nonrefundable_raw: entry + exit + nonrec,
  };
}

export function evaluateSlippageAndPartialFill(params: {
  expectedTokenOut: bigint;
  recheckedTokenOut: bigint;
  tokenMinRequired: bigint;
  fillableFractionBps?: number; // 10000 = 100% fill
}): { status: 'FILLED' | 'PARTIAL_FILL' | 'MISSED'; filledToken: bigint; shortfallToken: bigint } {
  const frac = params.fillableFractionBps ?? 10000;
  const fillable = (params.recheckedTokenOut * BigInt(Math.max(0, Math.min(10000, frac)))) / 10000n;
  if (fillable < params.tokenMinRequired) {
    return {
      status: 'MISSED',
      filledToken: 0n,
      shortfallToken: params.tokenMinRequired - fillable,
    };
  }
  if (frac < 10000) {
    return {
      status: 'PARTIAL_FILL',
      filledToken: fillable,
      shortfallToken: params.expectedTokenOut > fillable ? params.expectedTokenOut - fillable : 0n,
    };
  }
  return {
    status: 'FILLED',
    filledToken: fillable,
    shortfallToken: 0n,
  };
}
