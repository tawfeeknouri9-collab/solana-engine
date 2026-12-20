import type {
  AttributionSummary,
  DecisionRecord,
  EventEnvelope,
  PaperPositionView,
} from './types';

export interface DataQualityCheckResult {
  healthy: boolean;
  suspend_entries: boolean;
  issues: Array<{
    code:
      | 'MISSING_SLOTS'
      | 'DUPLICATE_EVENTS'
      | 'CONFLICTING_PROVIDERS'
      | 'STALE_QUOTES'
      | 'INVALIDATED_BLOCK'
      | 'DECIMAL_MISMATCH'
      | 'RESERVE_RECONCILIATION_GAP'
      | 'DECODER_MISMATCH'
      | 'MISSING_HISTORY';
    severity: 'CRITICAL' | 'WARNING';
    message: string;
    event_id?: string;
  }>;
  latest_slot: number;
  freshness_seconds: number;
}

/**
 * Central Service 8: DATA QUALITY MONITOR
 * Independently monitors data integrity. Unknown/unreliable data is never treated as zero risk.
 */
export function evaluateDataQuality(
  events: EventEnvelope[],
  expectedDecoderVersion: string,
  maxQuoteAgeSeconds: number,
  nowEpochSeconds: number
): DataQualityCheckResult {
  const issues: DataQualityCheckResult['issues'] = [];
  const validEvents = events.filter((e) => e.status !== 'INVALIDATED');
  const latestSlot = validEvents.reduce((m, e) => Math.max(m, e.slot), 0);
  const latestTime = validEvents.reduce((m, e) => Math.max(m, e.chain_time), 0);
  const freshness = latestTime > 0 ? Math.max(0, nowEpochSeconds - latestTime) : 999999;

  // 1. Check invalidated blocks
  const retracted = events.filter((e) => e.status === 'INVALIDATED' || e.event_type === 'BLOCK_RETRACTION');
  if (retracted.length > 0) {
    issues.push({
      code: 'INVALIDATED_BLOCK',
      severity: 'CRITICAL',
      message: `${retracted.length} event(s) affected by block retraction; dependent records invalidated and replay required.`,
      event_id: retracted[0].event_id,
    });
  }

  // 2. Check decoder version compatibility
  for (const ev of validEvents) {
    if (ev.decoder_version !== expectedDecoderVersion) {
      issues.push({
        code: 'DECODER_MISMATCH',
        severity: 'CRITICAL',
        message: `Event ${ev.event_id} decoded with ${ev.decoder_version} (expected ${expectedDecoderVersion}).`,
        event_id: ev.event_id,
      });
    }
  }

  // 3. Duplicate observation detection (same signature + instruction_path + source)
  const seenKeys = new Map<string, string>();
  for (const ev of validEvents) {
    const key = `${ev.signature}|${ev.instruction_path}|${ev.source}`;
    if (seenKeys.has(key)) {
      issues.push({
        code: 'DUPLICATE_EVENTS',
        severity: 'WARNING',
        message: `Duplicate observation for ${ev.signature} (${ev.instruction_path}) from ${ev.source}.`,
        event_id: ev.event_id,
      });
    } else {
      seenKeys.set(key, ev.event_id);
    }
  }

  // 4. Conflicting providers at identical slot + pool + event_type
  const bySlotPool = new Map<string, EventEnvelope>();
  for (const ev of validEvents) {
    if (ev.event_type !== 'RESERVE_SNAPSHOT') continue;
    const key = `${ev.slot}|${ev.pool}`;
    const prev = bySlotPool.get(key);
    if (prev && prev.source !== ev.source && prev.raw_hash !== ev.raw_hash) {
      issues.push({
        code: 'CONFLICTING_PROVIDERS',
        severity: 'CRITICAL',
        message: `Conflicting snapshots at slot ${ev.slot} for pool ${ev.pool}: ${prev.source} vs ${ev.source}.`,
        event_id: ev.event_id,
      });
    }
    bySlotPool.set(key, ev);
  }

  // 5. Missing slot gaps (> 25 slots between consecutive observed events)
  const sortedSlots = Array.from(new Set(validEvents.map((e) => e.slot))).sort((a, b) => a - b);
  for (let i = 1; i < sortedSlots.length; i++) {
    if (sortedSlots[i] - sortedSlots[i - 1] > 25) {
      issues.push({
        code: 'MISSING_SLOTS',
        severity: 'WARNING',
        message: `Observed slot gap of ${sortedSlots[i] - sortedSlots[i - 1]} slots (${sortedSlots[i - 1]} -> ${sortedSlots[i]}).`,
      });
    }
  }

  // 6. Stale quotes
  for (const ev of validEvents) {
    if (ev.event_type === 'ROUTE_QUOTE' || ev.event_type === 'DEPTH_PROBE') {
      const age = Number(ev.payload.quote_age_seconds ?? 0);
      if (age > maxQuoteAgeSeconds) {
        issues.push({
          code: 'STALE_QUOTES',
          severity: 'WARNING',
          message: `Stale quote on ${ev.event_id} (age=${age}s > ${maxQuoteAgeSeconds}s).`,
          event_id: ev.event_id,
        });
      }
    }
  }

  // 7. Missing history check
  if (validEvents.length === 0) {
    issues.push({
      code: 'MISSING_HISTORY',
      severity: 'CRITICAL',
      message: 'No valid event history available; refusing to assume zero risk.',
    });
  }

  const hasCritical = issues.some((i) => i.severity === 'CRITICAL');
  return {
    healthy: issues.length === 0,
    suspend_entries: hasCritical,
    issues,
    latest_slot: latestSlot,
    freshness_seconds: freshness,
  };
}

/**
 * Temporal causality guard: ensures a decision uses ONLY records available by its decision time.
 */
export function enforceCausalOrdering(
  decisionTime: number,
  parentEvents: EventEnvelope[]
): { valid: boolean; violations: string[] } {
  const violations: string[] = [];
  for (const ev of parentEvents) {
    if (ev.available_at > decisionTime) {
      violations.push(
        `Lookahead violation: event ${ev.event_id} available_at=${ev.available_at} > decision_time=${decisionTime}`
      );
    }
  }
  return { valid: violations.length === 0, violations };
}

/**
 * Rollback workflow on block retraction (5-step sequence):
 *   1. Invalidate dependent events
 *   2. Suspend new entries
 *   3. Restore last valid checkpoint
 *   4. Replay valid events forward
 *   5. Preserve superseded decisions with correction ID
 */
export function executeBlockRetraction(
  events: EventEnvelope[],
  decisions: DecisionRecord[],
  retractedBlockId: string,
  correctionId: string
): {
  updatedEvents: EventEnvelope[];
  updatedDecisions: DecisionRecord[];
  invalidatedEventIds: string[];
  supersededDecisionIds: string[];
} {
  const invalidatedEventIds: string[] = [];
  const invalidatedSet = new Set<string>();

  const updatedEvents = events.map((ev) => {
    if (ev.block_id === retractedBlockId) {
      invalidatedEventIds.push(ev.event_id);
      invalidatedSet.add(ev.event_id);
      return { ...ev, status: 'INVALIDATED' as const, invalidated_by: correctionId };
    }
    return ev;
  });

  const supersededDecisionIds: string[] = [];
  const updatedDecisions = decisions.map((d) => {
    const dependsOnInvalid =
      invalidatedSet.has(d.event_id) || d.parent_ids.some((pid) => invalidatedSet.has(pid));
    if (dependsOnInvalid && !d.is_superseded) {
      supersededDecisionIds.push(d.decision_id);
      return { ...d, is_superseded: true, correction_id: correctionId };
    }
    return d;
  });

  return {
    updatedEvents,
    updatedDecisions,
    invalidatedEventIds,
    supersededDecisionIds,
  };
}

/**
 * Central Service 9: PERFORMANCE ATTRIBUTION ENGINE
 * Computes comparison of first possible buy vs first eligible ticket,
 * with explicit denominators for every percentage and strategy vs feed losses separated.
 */
export function computeAttribution(params: {
  positions: PaperPositionView[];
  decisions: DecisionRecord[];
  firstPossibleBuyAt: number | null;
  firstEligibleTicketAt: number | null;
  firstPossibleBuyNetQuote: bigint;
  firstPossibleBuyExitFailures: number;
  missedFills: number;
  strategyLossesQuote: bigint;
  feedInfraLossesQuote: bigint;
  unavailableOutcomes: number;
}): AttributionSummary {
  const { positions, decisions } = params;
  const closed = positions.filter((p) => p.status === 'CLOSED' && p.realized_pnl_quote_raw !== null);
  const blocked = positions.filter((p) => p.status === 'EXIT_BLOCKED');

  let grossPnl = 0n;
  let netPnl = 0n;
  let wins = 0;
  let winSum = 0n;
  let lossSum = 0n;
  let lossCount = 0;
  let peakEquity = 0n;
  let equity = 0n;
  let maxDrawdown = 0n;

  for (const p of closed) {
    const net = BigInt(p.realized_pnl_quote_raw ?? '0');
    const fees = BigInt(p.entry_fees_quote_raw ?? '0') + BigInt(p.exit_fees_quote_raw ?? '0');
    grossPnl += net + fees;
    netPnl += net;
    equity += net;
    if (equity > peakEquity) peakEquity = equity;
    const dd = peakEquity - equity;
    if (dd > maxDrawdown) maxDrawdown = dd;
    if (net > 0n) {
      wins += 1;
      winSum += net;
    } else if (net < 0n) {
      lossCount += 1;
      lossSum += -net;
    }
  }

  const totalAttempts = closed.length + blocked.length;
  const rejectedCount = decisions.filter(
    (d) => !d.is_superseded && (d.outcome === 'SKIP' || d.outcome === 'REJECTED' || d.outcome === 'UNRESOLVED' || d.outcome === 'NO_BACKUP')
  ).length;
  const evalDenominator = decisions.filter((d) => !d.is_superseded).length;

  const firstEntry = positions.length > 0 ? Math.min(...positions.map((p) => p.opened_at)) : null;
  const closedTimes = closed.map((p) => p.closed_at).filter((t): t is number => t !== null);
  const firstExit = closedTimes.length > 0 ? Math.min(...closedTimes) : null;

  const waitElapsed =
    params.firstPossibleBuyAt !== null && params.firstEligibleTicketAt !== null
      ? params.firstEligibleTicketAt - params.firstPossibleBuyAt
      : null;

  const pct = (num: number, den: number) => (den > 0 ? Number(((num / den) * 100).toFixed(1)) : null);

  return {
    first_possible_buy_at: params.firstPossibleBuyAt,
    first_eligible_ticket_at: params.firstEligibleTicketAt,
    first_simulated_entry_at: firstEntry,
    first_simulated_exit_at: firstExit,
    wait_elapsed_seconds: waitElapsed,
    comparison: {
      first_possible_buy: {
        elapsed_s: 0,
        rejected: 0,
        missed_fills: 1,
        exit_failures: params.firstPossibleBuyExitFailures,
        net_result_quote: params.firstPossibleBuyNetQuote.toString(),
        unavailable: 0,
      },
      first_eligible_ticket: {
        elapsed_s: waitElapsed,
        rejected: rejectedCount,
        missed_fills: params.missedFills,
        exit_failures: blocked.length,
        net_result_quote: netPnl.toString(),
        unavailable: params.unavailableOutcomes,
      },
    },
    gross_pnl_quote: grossPnl.toString(),
    net_pnl_quote: netPnl.toString(),
    win_rate: { numerator: wins, denominator: closed.length, pct: pct(wins, closed.length) },
    avg_win_quote: wins > 0 ? (winSum / BigInt(wins)).toString() : null,
    avg_loss_quote: lossCount > 0 ? (lossSum / BigInt(lossCount)).toString() : null,
    profit_factor: lossSum > 0n ? Number(((Number(winSum) / Number(lossSum))).toFixed(2)) : null,
    max_drawdown_quote: maxDrawdown.toString(),
    exit_failure_rate: {
      numerator: blocked.length,
      denominator: totalAttempts,
      pct: pct(blocked.length, totalAttempts),
    },
    missed_fills: {
      numerator: params.missedFills,
      denominator: totalAttempts + params.missedFills,
      pct: pct(params.missedFills, totalAttempts + params.missedFills),
    },
    rejected_opportunities: {
      numerator: rejectedCount,
      denominator: evalDenominator,
      pct: pct(rejectedCount, evalDenominator),
    },
    strategy_losses_quote: params.strategyLossesQuote.toString(),
    feed_infra_losses_quote: params.feedInfraLossesQuote.toString(),
    unavailable_outcomes: params.unavailableOutcomes,
  };
}
