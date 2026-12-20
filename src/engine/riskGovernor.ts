/**
 * Risk Governor & Circuit Breakers (V3.1).
 * Separates locked_budget_quote (unresolved EXIT_BLOCKED cost basis) from realized daily_loss_used
 * so stuck positions never double-charge the daily loss budget.
 * Blocks new entries on PARTIALLY_RECONCILED reserves while keeping exits enabled.
 */

import type { AccountingConfidence, ControlMode, PaperPositionView, PolicyConfig } from './types';

export interface RiskCheckInput {
  mint: string;
  proposedQuoteRaw: bigint;
  freeCashQuoteRaw: bigint;
  dailyLossUsedQuoteRaw: bigint;
  lockedBudgetQuoteRaw?: bigint;
  openPositions: PaperPositionView[];
  controlMode: ControlMode;
  dataQualitySuspend: boolean;
  reconciliationOk: boolean;
  accountingConfidence?: AccountingConfidence;
  fixturesAllCriticalPassed: boolean;
  policy: PolicyConfig;
}

export interface RiskCheckOutput {
  allowed: boolean;
  exits_allowed: boolean;
  breaker_tripped: string | null;
  failed_checks: string[];
  exposure_after_quote_raw: string;
  effective_daily_remaining_raw: string;
}

export function evaluateRiskGovernor(input: RiskCheckInput): RiskCheckOutput {
  const failed: string[] = [];
  let breaker: string | null = null;
  const locked = input.lockedBudgetQuoteRaw ?? 0n;
  const confidence = input.accountingConfidence ?? (input.reconciliationOk ? 'RECONCILED' : 'FAILED');

  if (!input.fixturesAllCriticalPassed) {
    failed.push('FIXTURE_SUITE_CRITICAL_FAILURE');
    breaker = 'FIXTURE_GATE';
  }
  if (input.controlMode !== 'RUNNING') {
    failed.push(`CONTROL_MODE_${input.controlMode}`);
    breaker = breaker ?? `MODE_${input.controlMode}`;
  }
  if (input.dataQualitySuspend) {
    failed.push('DATA_QUALITY_CRITICAL_SUSPEND');
    breaker = breaker ?? 'DATA_QUALITY_BREAKER';
  }
  if (!input.reconciliationOk || confidence !== 'RECONCILED') {
    failed.push(`ACCOUNTING_CONFIDENCE_${confidence}`);
    breaker = breaker ?? 'RECONCILIATION_BREAKER';
  }

  const anyBlockedExit = input.openPositions.some((p) => p.status === 'EXIT_BLOCKED');
  if (input.policy.block_all_on_exit_blocked && anyBlockedExit) {
    failed.push('GLOBAL_HALT_ON_EXIT_BLOCKED');
    breaker = breaker ?? 'EXIT_BLOCKED_GLOBAL_BREAKER';
  }

  // Only one open ticket per mint
  const alreadyOpen = input.openPositions.some(
    (p) => p.mint === input.mint && (p.status === 'OPEN' || p.status === 'EXIT_BLOCKED')
  );
  if (alreadyOpen) {
    failed.push(`DUPLICATE_OPEN_POSITION_FOR_MINT(${input.mint})`);
  }

  const maxTicket = BigInt(input.policy.max_ticket_quote);
  if (input.proposedQuoteRaw > maxTicket) {
    failed.push(`EXCEEDS_MAX_TICKET(${input.proposedQuoteRaw} > ${maxTicket})`);
  }
  if (input.proposedQuoteRaw > input.freeCashQuoteRaw) {
    failed.push(`INSUFFICIENT_FREE_CASH(${input.proposedQuoteRaw} > ${input.freeCashQuoteRaw})`);
  }

  const dailyBudget = BigInt(input.policy.daily_loss_budget_quote);
  const rawRemaining = dailyBudget - input.dailyLossUsedQuoteRaw - locked;
  const effectiveRemaining = rawRemaining > 0n ? rawRemaining : 0n;
  if (effectiveRemaining === 0n) {
    failed.push(`DAILY_LOSS_BUDGET_EXHAUSTED(used=${input.dailyLossUsedQuoteRaw} + locked=${locked} >= ${dailyBudget})`);
    breaker = breaker ?? 'DAILY_LOSS_CIRCUIT_BREAKER';
  }

  const currentExposure = input.openPositions
    .filter((p) => p.status === 'OPEN' || p.status === 'EXIT_BLOCKED')
    .reduce((acc, p) => acc + BigInt(p.cost_basis_quote_raw), 0n);

  return {
    allowed: failed.length === 0,
    exits_allowed: true, // Always allow exit monitoring even when entries are suspended
    breaker_tripped: breaker,
    failed_checks: failed,
    exposure_after_quote_raw: (currentExposure + input.proposedQuoteRaw).toString(),
    effective_daily_remaining_raw: effectiveRemaining.toString(),
  };
}
