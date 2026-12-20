import {
  deterministicHash,
  lossBpsCeil,
  simulateBuy,
  simulateSell,
  withdrawLiquidityBps,
} from './math';
import { meetsCommitment } from './policy';
import type {
  DepthClockEvent,
  DepthClockResult,
  DepthObservation,
  EventEnvelope,
  HandoffStatus,
  PolicyConfig,
  PoolSnapshot,
  ReserveDelta,
  ReserveReconciliationResult,
  RoundtripEvaluation,
  RoundtripLabResult,
  RouteAnalysisResult,
  RouteQuote,
  StressCaseResult,
  WaterfallRow,
} from './types';

export interface HandoffEvaluationInput {
  mint: string;
  quoteMint: string;
  curveProgram: string;
  events: EventEnvelope[];
  policy: PolicyConfig;
  decisionTime: number;
  expectedVaultQuote?: string;
  expectedVaultToken?: string;
  tokenSafety?: {
    mintAuthorityActive: boolean;
    freezeAuthorityActive: boolean;
    hasTransferHook: boolean;
    permanentDelegateActive?: boolean;
    mutableFeeConfig?: boolean;
  };
}

export interface HandoffEvaluationResult {
  status: HandoffStatus;
  linked_pool: string | null;
  stages: Array<{
    stage: 'CURVE_SWAP' | 'MIGRATION_INIT' | 'POOL_CREATE' | 'POOL_FUND' | 'FIRST_SWAP';
    event_id: string | null;
    slot: number | null;
    instruction_path: string | null;
    present: boolean;
  }>;
  rejected_lookalikes: Array<{
    pool: string;
    event_id: string;
    ticker: string;
    failed_checks: string[];
    raw_hash: string;
  }>;
  failed_checks: string[];
  reason: string;
  threshold: string;
}

/**
 * Agent 1: HANDOFF TRACER
 * Owns token identity. Follows curve exit inner instructions to destination pool initialization.
 * Rejects lookalike symbols/icons/socials and fails unsafe mint/freeze/transfer-hook configs.
 */
export function runHandoffTracer(input: HandoffEvaluationInput): HandoffEvaluationResult {
  const { mint, quoteMint, curveProgram, events, policy, decisionTime } = input;
  const visible = events
    .filter((e) => e.available_at <= decisionTime && e.status !== 'INVALIDATED')
    .filter((e) => meetsCommitment(e.commitment, policy.min_commitment))
    .sort((a, b) => a.slot - b.slot || a.instruction_path.localeCompare(b.instruction_path));

  const rejected_lookalikes: HandoffEvaluationResult['rejected_lookalikes'] = [];
  for (const ev of visible) {
    if (ev.event_type === 'LOOKALIKE_POOL') {
      const checks: string[] = [];
      if (ev.mint !== mint) checks.push(`mint_mismatch(${ev.mint} != ${mint})`);
      if (!ev.payload.inner_instruction_parent) checks.push('missing_curve_inner_instruction_link');
      if (ev.payload.quote_mint !== quoteMint) checks.push(`quote_mismatch(${String(ev.payload.quote_mint)} != ${quoteMint})`);
      if (!policy.supported_programs.includes(ev.program)) checks.push(`unsupported_program(${ev.program})`);
      rejected_lookalikes.push({
        pool: ev.pool,
        event_id: ev.event_id,
        ticker: String(ev.payload.ticker ?? 'UNKNOWN'),
        failed_checks: checks.length > 0 ? checks : ['missing_bidirectional_migration_proof'],
        raw_hash: ev.raw_hash,
      });
    }
  }

  const curveSwap = visible.find((e) => e.event_type === 'CURVE_SWAP' && e.mint === mint) ?? null;
  const migrationInit = visible.find((e) => e.event_type === 'MIGRATION_INIT' && e.mint === mint) ?? null;
  const poolCreate = visible.find((e) => e.event_type === 'POOL_CREATE' && e.mint === mint) ?? null;
  const poolFund = visible.find((e) => e.event_type === 'POOL_FUND' && e.mint === mint) ?? null;
  const firstSwap = visible.find((e) => e.event_type === 'FIRST_SWAP' && e.mint === mint) ?? null;

  const stages: HandoffEvaluationResult['stages'] = [
    { stage: 'CURVE_SWAP', event_id: curveSwap?.event_id ?? null, slot: curveSwap?.slot ?? null, instruction_path: curveSwap?.instruction_path ?? null, present: !!curveSwap },
    { stage: 'MIGRATION_INIT', event_id: migrationInit?.event_id ?? null, slot: migrationInit?.slot ?? null, instruction_path: migrationInit?.instruction_path ?? null, present: !!migrationInit },
    { stage: 'POOL_CREATE', event_id: poolCreate?.event_id ?? null, slot: poolCreate?.slot ?? null, instruction_path: poolCreate?.instruction_path ?? null, present: !!poolCreate },
    { stage: 'POOL_FUND', event_id: poolFund?.event_id ?? null, slot: poolFund?.slot ?? null, instruction_path: poolFund?.instruction_path ?? null, present: !!poolFund },
    { stage: 'FIRST_SWAP', event_id: firstSwap?.event_id ?? null, slot: firstSwap?.slot ?? null, instruction_path: firstSwap?.instruction_path ?? null, present: !!firstSwap },
  ];

  const threshold = `min_commitment=${policy.min_commitment}; bidirectional_inner_ix_link=true; supported_adapter=${policy.adapter}`;

  if (curveSwap && !migrationInit && !poolCreate) {
    return {
      status: 'CURVE_ACTIVE',
      linked_pool: null,
      stages,
      rejected_lookalikes,
      failed_checks: [],
      reason: 'Token is still trading on its bonding curve; no migration instruction committed yet.',
      threshold,
    };
  }

  if (migrationInit && !poolCreate) {
    return {
      status: 'MIGRATION_SEEN',
      linked_pool: null,
      stages,
      rejected_lookalikes,
      failed_checks: [],
      reason: 'Migration initiated; waiting for destination pool creation instruction.',
      threshold,
    };
  }

  if (!poolCreate) {
    return {
      status: 'UNRESOLVED',
      linked_pool: null,
      stages,
      rejected_lookalikes,
      failed_checks: ['no_verified_migration_or_curve_event'],
      reason: 'No committed curve exit or pool creation event found for target mint.',
      threshold,
    };
  }

  const failed: string[] = [];
  if (!policy.supported_programs.includes(curveProgram)) {
    failed.push(`unsupported_curve_program(${curveProgram})`);
  }
  if (!policy.supported_programs.includes(poolCreate.program)) {
    failed.push(`unsupported_pool_program(${poolCreate.program})`);
  }
  if (poolCreate.payload.quote_mint && poolCreate.payload.quote_mint !== quoteMint) {
    failed.push(`quote_asset_mismatch(${String(poolCreate.payload.quote_mint)})`);
  }
  if (!migrationInit) {
    failed.push('missing_migration_init_event');
  } else {
    const parentSig = String(poolCreate.payload.migration_signature ?? '');
    const linkedPoolOnMigration = String(migrationInit.payload.destination_pool ?? '');
    if (parentSig !== migrationInit.signature) {
      failed.push('pool_create_signature_not_linked_to_migration');
    }
    if (linkedPoolOnMigration !== poolCreate.pool) {
      failed.push('migration_destination_pool_mismatch');
    }
    if (!poolCreate.payload.inner_instruction_parent) {
      failed.push('missing_inner_instruction_trace');
    }
  }
  if (input.expectedVaultQuote && poolCreate.payload.vault_quote !== input.expectedVaultQuote) {
    failed.push('vault_quote_account_mismatch');
  }
  if (input.expectedVaultToken && poolCreate.payload.vault_token !== input.expectedVaultToken) {
    failed.push('vault_token_account_mismatch');
  }
  if (input.tokenSafety) {
    if (input.tokenSafety.mintAuthorityActive) failed.push('mint_authority_active');
    if (input.tokenSafety.freezeAuthorityActive) failed.push('freeze_authority_active');
    if (input.tokenSafety.hasTransferHook) failed.push('unsupported_transfer_hook');
    if (input.tokenSafety.permanentDelegateActive) failed.push('permanent_delegate_active');
    if (input.tokenSafety.mutableFeeConfig) failed.push('mutable_fee_config');
  }

  if (failed.length > 0) {
    return {
      status: 'UNRESOLVED',
      linked_pool: null,
      stages,
      rejected_lookalikes,
      failed_checks: failed,
      reason: `Pool ${poolCreate.pool} failed identity/safety checks: ${failed.join(', ')}`,
      threshold,
    };
  }

  return {
    status: 'POOL_LINKED',
    linked_pool: poolCreate.pool,
    stages,
    rejected_lookalikes,
    failed_checks: [],
    reason: `Bidirectional migration link verified from ${migrationInit!.event_id} to ${poolCreate.pool}.`,
    threshold,
  };
}

export interface ReserveKeeperInput {
  pool: string;
  adapter: PoolSnapshot['adapter'];
  quoteDecimalsObserved: number;
  quoteDecimalsExpected: number;
  tokenDecimalsObserved: number;
  tokenDecimalsExpected: number;
  hasTransferHook: boolean;
  feeScheduleKnown: boolean;
  previousSnapshotQuote: bigint;
  previousSnapshotToken: bigint;
  observedVaultQuote: bigint;
  observedVaultToken: bigint;
  separateFeeQuote: bigint;
  deltas: ReserveDelta[];
  materialWithdrawalBps: number;
  feeModel?: PolicyConfig['fee_model'];
  partialReconstructionOnly?: boolean;
}

/**
 * Agent 2: RESERVE KEEPER
 * Reconciles raw integer vault balances against previous snapshot + signed deltas.
 * Produces quote reserve waterfall separating buys from LP withdrawals.
 * V3.1: separates entries_allowed vs exits_allowed so partial recon never blinds open-position exits.
 */
export function runReserveKeeper(input: ReserveKeeperInput): ReserveReconciliationResult {
  const feeModel = input.feeModel ?? 'RETAINED_IN_INPUT';
  const threshold = `adapter=CONSTANT_PRODUCT_V1; fee_model=${feeModel}; gap=0; material_withdrawal_bps>=${input.materialWithdrawalBps}`;

  if (input.adapter !== 'CONSTANT_PRODUCT_V1') {
    return {
      pool: input.pool,
      status: 'UNSUPPORTED',
      expected_quote_raw: '0',
      observed_quote_raw: input.observedVaultQuote.toString(),
      gap_quote_raw: '0',
      expected_token_raw: '0',
      observed_token_raw: input.observedVaultToken.toString(),
      gap_token_raw: '0',
      pricing_quote_raw: '0',
      raw_vault_quote: input.observedVaultQuote.toString(),
      separate_fees_quote: input.separateFeeQuote.toString(),
      waterfall: [],
      material_withdrawal_detected: false,
      withdrawal_bps: 0,
      accounting_confidence: 'UNKNOWN',
      fee_model: feeModel,
      entries_allowed: false,
      exits_allowed: false,
      reason: `Pool adapter ${input.adapter} requires tick traversal and active range decoding; marked UNSUPPORTED.`,
      threshold,
    };
  }

  if (input.hasTransferHook || !input.feeScheduleKnown) {
    return {
      pool: input.pool,
      status: 'UNSUPPORTED',
      expected_quote_raw: '0',
      observed_quote_raw: input.observedVaultQuote.toString(),
      gap_quote_raw: '0',
      expected_token_raw: '0',
      observed_token_raw: input.observedVaultToken.toString(),
      gap_token_raw: '0',
      pricing_quote_raw: '0',
      raw_vault_quote: input.observedVaultQuote.toString(),
      separate_fees_quote: input.separateFeeQuote.toString(),
      waterfall: [],
      material_withdrawal_detected: false,
      withdrawal_bps: 0,
      accounting_confidence: 'UNKNOWN',
      fee_model: feeModel,
      entries_allowed: false,
      exits_allowed: false,
      reason: input.hasTransferHook
        ? 'Unsupported Token-2022 transfer hook detected.'
        : 'Fee schedule is unknown; refusing pricing assumptions.',
      threshold,
    };
  }

  if (
    input.quoteDecimalsObserved !== input.quoteDecimalsExpected ||
    input.tokenDecimalsObserved !== input.tokenDecimalsExpected
  ) {
    return {
      pool: input.pool,
      status: 'DECIMAL_MISMATCH',
      expected_quote_raw: input.previousSnapshotQuote.toString(),
      observed_quote_raw: input.observedVaultQuote.toString(),
      gap_quote_raw: '0',
      expected_token_raw: input.previousSnapshotToken.toString(),
      observed_token_raw: input.observedVaultToken.toString(),
      gap_token_raw: '0',
      pricing_quote_raw: '0',
      raw_vault_quote: input.observedVaultQuote.toString(),
      separate_fees_quote: input.separateFeeQuote.toString(),
      waterfall: [],
      material_withdrawal_detected: false,
      withdrawal_bps: 0,
      accounting_confidence: 'FAILED',
      fee_model: feeModel,
      entries_allowed: false,
      exits_allowed: false,
      reason: `Decimal mismatch: quote (${input.quoteDecimalsObserved} vs ${input.quoteDecimalsExpected}), token (${input.tokenDecimalsObserved} vs ${input.tokenDecimalsExpected}).`,
      threshold,
    };
  }

  let runningQuote = input.previousSnapshotQuote;
  let runningToken = input.previousSnapshotToken;
  let maxWithdrawalQuote = 0n;
  let baseForWithdrawal = input.previousSnapshotQuote;
  const waterfall: WaterfallRow[] = [];

  if (input.previousSnapshotQuote > 0n) {
    waterfall.push({
      label: 'Opening Snapshot',
      kind: 'SEED',
      delta_quote: input.previousSnapshotQuote.toString(),
      running_quote: runningQuote.toString(),
    });
  }

  for (const d of input.deltas) {
    if (d.kind === 'SEED' && input.previousSnapshotQuote === 0n) {
      runningQuote += d.quote_delta_raw;
      runningToken += d.token_delta_raw;
      baseForWithdrawal = runningQuote > 0n ? runningQuote : baseForWithdrawal;
      waterfall.push({
        label: d.label,
        kind: d.kind,
        delta_quote: d.quote_delta_raw.toString(),
        running_quote: runningQuote.toString(),
        event_id: d.event_id,
      });
      continue;
    }

    if (d.kind === 'UNRELATED_TRANSFER') {
      // Tracked separately so pricing reserves never silently absorb unrelated transfers
      waterfall.push({
        label: `${d.label} (non-pricing)`,
        kind: d.kind,
        delta_quote: '0',
        running_quote: runningQuote.toString(),
        event_id: d.event_id,
      });
      continue;
    }

    if (d.kind === 'WITHDRAWAL' && d.quote_delta_raw < 0n) {
      maxWithdrawalQuote += -d.quote_delta_raw;
    }

    runningQuote += d.quote_delta_raw;
    runningToken += d.token_delta_raw;
    if (d.kind === 'DEPOSIT' && baseForWithdrawal === 0n && runningQuote > 0n) {
      baseForWithdrawal = runningQuote;
    }
    waterfall.push({
      label: d.label,
      kind: d.kind,
      delta_quote: d.quote_delta_raw.toString(),
      running_quote: runningQuote.toString(),
      event_id: d.event_id,
    });
  }

  const gapQuote = input.observedVaultQuote - runningQuote;
  const gapToken = input.observedVaultToken - runningToken;
  const pricingQuote = input.observedVaultQuote - input.separateFeeQuote;

  waterfall.push({
    label: 'Reconciled Expected',
    kind: 'RECONCILED',
    delta_quote: '0',
    running_quote: runningQuote.toString(),
  });
  waterfall.push({
    label: 'Observed Vault Balance',
    kind: 'OBSERVED',
    delta_quote: gapQuote.toString(),
    running_quote: input.observedVaultQuote.toString(),
  });

  if (gapQuote !== 0n) {
    waterfall.push({
      label: 'Inventory Gap',
      kind: 'GAP',
      delta_quote: gapQuote.toString(),
      running_quote: input.observedVaultQuote.toString(),
    });
  }

  const withdrawalBps =
    baseForWithdrawal > 0n ? Number((maxWithdrawalQuote * 10000n) / baseForWithdrawal) : 0;
  const materialWithdrawal = withdrawalBps >= input.materialWithdrawalBps;

  if (gapQuote !== 0n || gapToken !== 0n) {
    return {
      pool: input.pool,
      status: 'INVENTORY_GAP',
      expected_quote_raw: runningQuote.toString(),
      observed_quote_raw: input.observedVaultQuote.toString(),
      gap_quote_raw: gapQuote.toString(),
      expected_token_raw: runningToken.toString(),
      observed_token_raw: input.observedVaultToken.toString(),
      gap_token_raw: gapToken.toString(),
      pricing_quote_raw: pricingQuote.toString(),
      raw_vault_quote: input.observedVaultQuote.toString(),
      separate_fees_quote: input.separateFeeQuote.toString(),
      waterfall,
      material_withdrawal_detected: materialWithdrawal,
      withdrawal_bps: withdrawalBps,
      accounting_confidence: input.partialReconstructionOnly ? 'PARTIALLY_RECONCILED' : 'FAILED',
      fee_model: feeModel,
      entries_allowed: false,
      exits_allowed: true, // Never blind exit monitoring for existing positions
      reason: `INVENTORY_GAP: observed vault differs from reconstructed ledger (quote gap=${gapQuote.toString()}, token gap=${gapToken.toString()}). Entries blocked; exit monitoring remains active.`,
      threshold,
    };
  }

  return {
    pool: input.pool,
    status: 'OK',
    expected_quote_raw: runningQuote.toString(),
    observed_quote_raw: input.observedVaultQuote.toString(),
    gap_quote_raw: '0',
    expected_token_raw: runningToken.toString(),
    observed_token_raw: input.observedVaultToken.toString(),
    gap_token_raw: '0',
    pricing_quote_raw: pricingQuote.toString(),
    raw_vault_quote: input.observedVaultQuote.toString(),
    separate_fees_quote: input.separateFeeQuote.toString(),
    waterfall,
    material_withdrawal_detected: materialWithdrawal,
    withdrawal_bps: withdrawalBps,
    accounting_confidence: input.partialReconstructionOnly ? 'PARTIALLY_RECONCILED' : 'RECONCILED',
    fee_model: feeModel,
    entries_allowed: !input.partialReconstructionOnly,
    exits_allowed: true,
    reason: input.partialReconstructionOnly
      ? 'PARTIALLY_RECONCILED: new entries suspended, conservative exit monitoring remains active.'
      : materialWithdrawal
        ? `Reserves reconciled (gap=0), but material LP withdrawal detected (${withdrawalBps} bps >= ${input.materialWithdrawalBps} bps).`
        : 'Reserves reconciled cleanly against previous snapshot and signed deltas (gap=0).',
    threshold,
  };
}

/**
 * Agent 3: ROUTE CARTOGRAPHER
 * Collapses duplicate paths sharing the same underlying vault pair,
 * removes destination pool, and determines whether an independent backup exit exists.
 */
export function runRouteCartographer(
  destinationPool: string,
  quotes: RouteQuote[],
  policy: PolicyConfig
): RouteAnalysisResult {
  const threshold = `require_backup=${policy.require_backup}; max_quote_age=${policy.max_quote_age_seconds}s`;

  const responding = quotes.filter((q) => q.provider_responded);
  if (quotes.length === 0 || responding.length === 0) {
    return {
      status: 'UNKNOWN',
      unique_liquidity_sources: 0,
      collapsed_duplicate_count: 0,
      unique_routes: [],
      best_backup_net_proceeds_raw: null,
      backup_passed: false,
      reason: 'Missing provider response; route independence cannot be determined (UNKNOWN).',
      threshold,
      removed_pool: destinationPool,
    };
  }

  const fresh = responding.filter((q) => q.quote_age_seconds <= policy.max_quote_age_seconds);
  if (fresh.length === 0) {
    return {
      status: 'UNKNOWN',
      unique_liquidity_sources: 0,
      collapsed_duplicate_count: 0,
      unique_routes: [],
      best_backup_net_proceeds_raw: null,
      backup_passed: false,
      reason: `All ${responding.length} quote responses exceeded max_quote_age=${policy.max_quote_age_seconds}s.`,
      threshold,
      removed_pool: destinationPool,
    };
  }

  // Collapse routes with identical underlying vault path fingerprint
  const byFingerprint = new Map<string, RouteAnalysisResult['unique_routes'][number]>();
  const uniquePools = new Set<string>();
  let collapsed = 0;

  for (const q of fresh) {
    const fingerprint = q.legs
      .map((l) => `${l.market_address}:${l.vault_in}>${l.vault_out}:${l.input_asset}>${l.output_asset}`)
      .join('|');
    const poolIds = Array.from(new Set(q.legs.map((l) => l.pool_id)));
    poolIds.forEach((p) => uniquePools.add(p));
    const dependsOnDest = poolIds.includes(destinationPool);

    const existing = byFingerprint.get(fingerprint);
    if (existing) {
      collapsed += 1;
      if (!existing.providers.includes(q.provider)) {
        existing.providers.push(q.provider);
      }
      if (BigInt(q.min_output_quote_raw) > BigInt(existing.min_output_raw)) {
        existing.min_output_raw = q.min_output_quote_raw;
        existing.quoted_output_raw = q.quoted_output_quote_raw;
        existing.quote_age_seconds = q.quote_age_seconds;
      }
    } else {
      byFingerprint.set(fingerprint, {
        fingerprint,
        pool_ids: poolIds,
        providers: [q.provider],
        quoted_output_raw: q.quoted_output_quote_raw,
        min_output_raw: q.min_output_quote_raw,
        quote_age_seconds: q.quote_age_seconds,
        is_split: q.is_split || poolIds.length > 1,
        depends_on_destination: dependsOnDest,
        legs: q.legs,
      });
    }
  }

  const uniqueRoutes = Array.from(byFingerprint.values());
  const backups = uniqueRoutes.filter((r) => !r.depends_on_destination);

  let bestBackup: string | null = null;
  for (const b of backups) {
    if (bestBackup === null || BigInt(b.min_output_raw) > BigInt(bestBackup)) {
      bestBackup = b.min_output_raw;
    }
  }

  if (backups.length === 0) {
    const status = policy.require_backup ? 'NO_BACKUP' : 'SINGLE_POOL';
    return {
      status,
      unique_liquidity_sources: uniquePools.size,
      collapsed_duplicate_count: collapsed,
      unique_routes: uniqueRoutes,
      best_backup_net_proceeds_raw: null,
      backup_passed: !policy.require_backup,
      reason: policy.require_backup
        ? `NO_BACKUP: ${fresh.length} quotes collapsed to ${uniqueRoutes.length} route(s); removing ${destinationPool} leaves 0 independent exits.`
        : `SINGLE_POOL: ${fresh.length} quotes depend on ${destinationPool} (${collapsed} duplicate front-end route(s) collapsed). Re-run on every inventory change.`,
      threshold,
      removed_pool: destinationPool,
    };
  }

  return {
    status: 'BACKUP_AVAILABLE',
    unique_liquidity_sources: uniquePools.size,
    collapsed_duplicate_count: collapsed,
    unique_routes: uniqueRoutes,
    best_backup_net_proceeds_raw: bestBackup,
    backup_passed: true,
    reason: `Found ${backups.length} independent backup exit route(s) after removing ${destinationPool}; best min proceeds=${bestBackup}.`,
    threshold,
    removed_pool: destinationPool,
  };
}

/**
 * Agent 4: DEPTH CLOCK
 * Measures uninterrupted usable liquidity across consecutive distinct source updates.
 * Duplicate responses never advance the clock. Freezes first valid probe size per streak.
 */
export function runDepthClock(
  observations: DepthObservation[],
  policy: PolicyConfig
): DepthClockResult {
  const threshold = `stable_seconds>=${policy.stable_seconds}s; min_samples>=${policy.min_samples}; max_gap<${policy.max_gap_seconds}s`;
  const sorted = [...observations].sort((a, b) => a.timestamp - b.timestamp);

  let streakStart: number | null = null;
  let lastValidTime: number | null = null;
  let distinctCount = 0;
  let seenSourceIds = new Set<string>();
  let frozenProbeSize = '0';
  let firstEligibleTime: number | null = null;
  let resetCount = 0;
  let lastResetReason: string | null = null;

  let peakProceeds = 0n;
  let maxDecline = 0n;
  let declineStartTime: number | null = null;
  let recoverySeconds: number | null = null;
  let recoveryStatus: DepthClockResult['recovery_status'] = 'NONE';

  const timeline: DepthClockEvent[] = [];

  for (const obs of sorted) {
    const proceeds = BigInt(obs.estimated_sell_proceeds_raw);
    const prevStreak = lastValidTime !== null && streakStart !== null ? lastValidTime - streakStart : 0;

    // Reset triggers
    let resetReason: string | null = null;
    if (!obs.sell_probe_ok) resetReason = 'FAILED_SELL_PROBE';
    else if (!obs.pool_linked) resetReason = 'BROKEN_POOL_LINK';
    else if (obs.material_withdrawal) resetReason = 'MATERIAL_WITHDRAWAL';
    else if (obs.stale_source || obs.quote_age_seconds > policy.max_quote_age_seconds) resetReason = 'STALE_SOURCE';
    else if (!obs.reconciled) resetReason = 'RECONCILIATION_FAILURE';
    else if (streakStart !== null && obs.probe_size_quote_raw !== frozenProbeSize) resetReason = 'PROBE_SIZE_CHANGED';

    if (resetReason) {
      resetCount += 1;
      lastResetReason = resetReason;
      streakStart = null;
      lastValidTime = null;
      distinctCount = 0;
      seenSourceIds = new Set<string>();
      frozenProbeSize = obs.probe_size_quote_raw;
      timeline.push({
        timestamp: obs.timestamp,
        source_update_id: obs.source_update_id,
        probe_size_quote_raw: obs.probe_size_quote_raw,
        proceeds_raw: obs.estimated_sell_proceeds_raw,
        status: 'RESET',
        streak_seconds: 0,
        distinct_samples: 0,
        remaining_seconds: policy.stable_seconds,
        reset_reason: resetReason,
        previous_streak_seconds: prevStreak,
      });
      continue;
    }

    // Track decline and recovery on valid quotes
    if (proceeds > peakProceeds) {
      peakProceeds = proceeds;
      if (declineStartTime !== null && recoveryStatus === 'OPEN') {
        recoverySeconds = obs.timestamp - declineStartTime;
        recoveryStatus = 'RECOVERED';
      }
    } else if (peakProceeds > 0n && proceeds < peakProceeds) {
      const dd = peakProceeds - proceeds;
      if (dd > maxDecline) maxDecline = dd;
      if (recoveryStatus !== 'OPEN') {
        declineStartTime = obs.timestamp;
        recoveryStatus = 'OPEN';
      }
    }

    // Duplicate response check: never advances elapsed time or sample count
    if (seenSourceIds.has(obs.source_update_id)) {
      const currentElapsed = streakStart !== null && lastValidTime !== null ? lastValidTime - streakStart : 0;
      timeline.push({
        timestamp: obs.timestamp,
        source_update_id: obs.source_update_id,
        probe_size_quote_raw: frozenProbeSize,
        proceeds_raw: obs.estimated_sell_proceeds_raw,
        status: 'DUPLICATE_IGNORED',
        streak_seconds: currentElapsed,
        distinct_samples: distinctCount,
        remaining_seconds: Math.max(0, policy.stable_seconds - currentElapsed),
        reset_reason: 'DUPLICATE_SOURCE_UPDATE',
        previous_streak_seconds: currentElapsed,
      });
      continue;
    }

    // Gap check: gap must be strictly below max_gap_seconds
    if (lastValidTime !== null && obs.timestamp - lastValidTime >= policy.max_gap_seconds) {
      resetCount += 1;
      lastResetReason = `GAP_EXCEEDED(${obs.timestamp - lastValidTime}s >= ${policy.max_gap_seconds}s)`;
      streakStart = obs.timestamp;
      lastValidTime = obs.timestamp;
      distinctCount = 1;
      seenSourceIds = new Set([obs.source_update_id]);
      frozenProbeSize = obs.probe_size_quote_raw;
      timeline.push({
        timestamp: obs.timestamp,
        source_update_id: obs.source_update_id,
        probe_size_quote_raw: frozenProbeSize,
        proceeds_raw: obs.estimated_sell_proceeds_raw,
        status: 'GAP_RESET',
        streak_seconds: 0,
        distinct_samples: 1,
        remaining_seconds: policy.stable_seconds,
        reset_reason: lastResetReason,
        previous_streak_seconds: prevStreak,
      });
      continue;
    }

    // First valid observation of a streak
    if (streakStart === null) {
      streakStart = obs.timestamp;
      frozenProbeSize = obs.probe_size_quote_raw;
      distinctCount = 1;
    } else {
      distinctCount += 1;
    }
    lastValidTime = obs.timestamp;
    seenSourceIds.add(obs.source_update_id);

    const elapsed = lastValidTime - streakStart;
    const remaining = Math.max(0, policy.stable_seconds - elapsed);
    const passedNow = elapsed >= policy.stable_seconds && distinctCount >= policy.min_samples;
    if (passedNow && firstEligibleTime === null) {
      firstEligibleTime = obs.timestamp;
    }

    timeline.push({
      timestamp: obs.timestamp,
      source_update_id: obs.source_update_id,
      probe_size_quote_raw: frozenProbeSize,
      proceeds_raw: obs.estimated_sell_proceeds_raw,
      status: passedNow ? 'PASSED' : 'COUNTED',
      streak_seconds: elapsed,
      distinct_samples: distinctCount,
      remaining_seconds: remaining,
      reset_reason: null,
      previous_streak_seconds: prevStreak,
    });
  }

  const finalStreak = streakStart !== null && lastValidTime !== null ? lastValidTime - streakStart : 0;
  const passed = firstEligibleTime !== null;

  return {
    passed,
    first_eligible_time: firstEligibleTime,
    frozen_probe_size_raw: frozenProbeSize,
    current_streak_seconds: finalStreak,
    distinct_samples: distinctCount,
    remaining_seconds: Math.max(0, policy.stable_seconds - finalStreak),
    max_decline_quote_raw: maxDecline.toString(),
    recovery_seconds: recoverySeconds,
    recovery_status: recoveryStatus,
    reset_count: resetCount,
    last_reset_reason: lastResetReason,
    timeline,
    threshold,
  };
}

/**
 * Build candidate ticket sizes descending from min(freeCash, maxTicket) down to minTicket.
 */
export function buildTicketGrid(
  freeCash: bigint,
  policy: PolicyConfig
): bigint[] {
  const minT = BigInt(policy.min_ticket_quote);
  const maxT = BigInt(policy.max_ticket_quote);
  const ceiling = freeCash < maxT ? freeCash : maxT;
  if (ceiling < minT) return [];
  const steps = Math.max(1, policy.ticket_grid_steps);
  if (steps === 1 || ceiling === minT) return [ceiling];

  const sizes: bigint[] = [];
  const span = ceiling - minT;
  for (let i = 0; i < steps; i++) {
    const val = ceiling - (span * BigInt(i)) / BigInt(steps - 1);
    if (sizes.length === 0 || sizes[sizes.length - 1] !== val) {
      sizes.push(val);
    }
  }
  return sizes;
}

/**
 * Agent 5: ROUNDTRIP LAB
 * Tests exact-size buy + 3 isolated sell stress cases from the same post-buy snapshot:
 *   1. Immediate sell
 *   2. Competing holder unloads SHOCK_UNITS
 *   3. Proportional liquidity withdrawal of REMOVE_BPS
 * Plus optional independent backup exit quote comparison.
 */
export function runRoundtripLab(
  snapshot: PoolSnapshot,
  freeCashQuote: bigint,
  dailyLossUsedQuote: bigint,
  policy: PolicyConfig,
  alternateExitProceedsQuote?: bigint | null,
  lockedBudgetQuote: bigint = 0n
): RoundtripLabResult {
  const maxLossQuote = BigInt(policy.max_loss_quote);
  const rawDailyRemaining = BigInt(policy.daily_loss_budget_quote) - dailyLossUsedQuote - lockedBudgetQuote;
  const dailyBudgetRemaining = rawDailyRemaining > 0n ? rawDailyRemaining : 0n;
  const entryCost = BigInt(policy.entry_network_cost_quote) + BigInt(policy.nonrecoverable_account_cost_quote);
  const exitCost = BigInt(policy.exit_network_cost_quote);
  const totalFixedCosts = entryCost + exitCost;
  const shockUnits = BigInt(policy.shock_units_token);
  const mevHaircutBps = BigInt(policy.mev_slippage_haircut_bps);

  const threshold = `loss_quote<=${maxLossQuote.toString()}; loss_bps<=${policy.max_loss_bps}; daily_remaining=${dailyBudgetRemaining.toString()}; locked=${lockedBudgetQuote.toString()}; mev_bps=${policy.mev_slippage_haircut_bps}; fee_model=${policy.fee_model}`;

  if (snapshot.adapter !== 'CONSTANT_PRODUCT_V1' || snapshot.has_transfer_hook || !snapshot.fee_schedule_known) {
    return {
      status: 'SKIP',
      selected_size_quote_raw: null,
      token_min_raw: null,
      evaluations: [],
      failed_inequality: `adapter=${snapshot.adapter} (unpriceable)`,
      reason: 'Pool cannot be safely priced by CONSTANT_PRODUCT_V1 adapter.',
      threshold,
      refundable_rent_separate_raw: policy.refundable_rent_quote,
      snapshot_hash: snapshot.snapshot_hash,
    };
  }

  const grid = buildTicketGrid(freeCashQuote, policy);
  if (grid.length === 0) {
    return {
      status: 'SKIP',
      selected_size_quote_raw: null,
      token_min_raw: null,
      evaluations: [],
      failed_inequality: `min(free_cash=${freeCashQuote.toString()}, max_ticket=${policy.max_ticket_quote}) < min_ticket=${policy.min_ticket_quote}`,
      reason: 'Insufficient free paper cash to evaluate minimum ticket size.',
      threshold,
      refundable_rent_separate_raw: policy.refundable_rent_quote,
      snapshot_hash: snapshot.snapshot_hash,
    };
  }

  const evaluations: RoundtripEvaluation[] = [];

  for (const size of grid) {
    const initialPool = {
      quoteReserve: snapshot.quote_reserve_raw,
      tokenReserve: snapshot.token_reserve_raw,
      feeBps: snapshot.fee_bps,
    };

    const { swap: buySwap, nextState: postBuy } = simulateBuy(initialPool, size);
    const tokenMin = policy.paper_latency_ms === 0 && snapshot.fee_bps === 0
      ? buySwap.amountOut
      : (buySwap.amountOut * 9950n) / 10000n;

    const evaluateCase = (
      caseId: StressCaseResult['case_id'],
      label: string,
      sellProceeds: bigint,
      priceable: boolean
    ): StressCaseResult => {
      if (!priceable) {
        return {
          case_id: caseId,
          label,
          input_quote_raw: size.toString(),
          tokens_bought_raw: buySwap.amountOut.toString(),
          sell_proceeds_raw: '0',
          mev_haircut_quote_raw: '0',
          total_costs_quote_raw: totalFixedCosts.toString(),
          net_proceeds_raw: '0',
          loss_quote_raw: size.toString(),
          loss_bps: 10000,
          priceable: false,
          passed_loss_quote: false,
          passed_loss_bps: false,
          passed_daily_budget: false,
          passed: false,
          failed_inequality: `${caseId}: exit unpriceable`,
          post_buy_quote_raw: postBuy.quoteReserve.toString(),
          post_buy_token_raw: postBuy.tokenReserve.toString(),
        };
      }

      // Deterministic MEV / adverse execution haircut (rounded up conservatively)
      const mevHaircut = mevHaircutBps > 0n ? (sellProceeds * mevHaircutBps + 9999n) / 10000n : 0n;
      const netProceeds = sellProceeds - mevHaircut - totalFixedCosts;
      const lossQuote = size > netProceeds ? size - netProceeds : 0n;
      const lossBps = lossBpsCeil(lossQuote, size);
      const passedQuote = lossQuote <= maxLossQuote;
      const passedBps = lossBps <= policy.max_loss_bps;
      const passedDaily = lossQuote <= dailyBudgetRemaining;

      let failedInequality: string | null = null;
      if (!passedQuote) failedInequality = `loss_quote ${lossQuote.toString()} > max_loss_quote ${maxLossQuote.toString()}`;
      else if (!passedBps) failedInequality = `loss_bps ${lossBps} > max_loss_bps ${policy.max_loss_bps}`;
      else if (!passedDaily) failedInequality = `loss_quote ${lossQuote.toString()} > daily_remaining ${dailyBudgetRemaining.toString()}`;

      return {
        case_id: caseId,
        label,
        input_quote_raw: size.toString(),
        tokens_bought_raw: buySwap.amountOut.toString(),
        sell_proceeds_raw: sellProceeds.toString(),
        mev_haircut_quote_raw: mevHaircut.toString(),
        total_costs_quote_raw: totalFixedCosts.toString(),
        net_proceeds_raw: netProceeds.toString(),
        loss_quote_raw: lossQuote.toString(),
        loss_bps: lossBps,
        priceable: true,
        passed_loss_quote: passedQuote,
        passed_loss_bps: passedBps,
        passed_daily_budget: passedDaily,
        passed: passedQuote && passedBps && passedDaily,
        failed_inequality: failedInequality,
        post_buy_quote_raw: postBuy.quoteReserve.toString(),
        post_buy_token_raw: postBuy.tokenReserve.toString(),
      };
    };

    // Case 1: Immediate sell on private copy of postBuy
    const immediateSell = simulateSell({ ...postBuy }, buySwap.amountOut);
    const caseImmediate = evaluateCase(
      'IMMEDIATE',
      'Immediate Round Trip',
      immediateSell.swap.amountOut,
      buySwap.amountOut > 0n
    );

    // Case 2: Competing holder unloads SHOCK_UNITS before our sale (restored snapshot)
    const afterShock = shockUnits > 0n
      ? simulateSell({ ...postBuy }, shockUnits).nextState
      : { ...postBuy };
    const shockSell = simulateSell(afterShock, buySwap.amountOut);
    const caseShock = evaluateCase(
      'SHOCK_UNLOAD',
      `After Holder Shock (${shockUnits.toString()} units)`,
      shockSell.swap.amountOut,
      buySwap.amountOut > 0n && afterShock.quoteReserve > 0n
    );

    // Case 3: Proportional LP withdrawal of REMOVE_BPS before our sale (restored snapshot)
    const afterRemove = withdrawLiquidityBps({ ...postBuy }, policy.remove_bps);
    const removeSell = simulateSell(afterRemove, buySwap.amountOut);
    const caseRemove = evaluateCase(
      'LP_REMOVAL',
      `After LP Withdrawal (${policy.remove_bps} bps)`,
      removeSell.swap.amountOut,
      buySwap.amountOut > 0n && afterRemove.quoteReserve > 0n && afterRemove.tokenReserve > 0n
    );

    const cases: StressCaseResult[] = [caseImmediate, caseShock, caseRemove];

    // Optional independent backup pool comparison (separate simulation, never summed)
    if (alternateExitProceedsQuote !== undefined && alternateExitProceedsQuote !== null) {
      cases.push(
        evaluateCase(
          'BACKUP_EXIT',
          'Alternate Pool Exit (Independent)',
          alternateExitProceedsQuote,
          alternateExitProceedsQuote > 0n
        )
      );
    }

    const coreCases = [caseImmediate, caseShock, caseRemove];
    const firstFailed = coreCases.find((c) => !c.passed) ?? null;

    evaluations.push({
      size_quote_raw: size.toString(),
      tokens_bought_raw: buySwap.amountOut.toString(),
      token_min_raw: tokenMin.toString(),
      post_buy_quote_raw: postBuy.quoteReserve.toString(),
      post_buy_token_raw: postBuy.tokenReserve.toString(),
      cases,
      all_passed: firstFailed === null,
      failed_inequality: firstFailed ? `${firstFailed.case_id}: ${firstFailed.failed_inequality}` : null,
    });
  }

  const best = evaluations.find((e) => e.all_passed) ?? null;
  if (!best) {
    const smallest = evaluations[evaluations.length - 1];
    return {
      status: 'SKIP',
      selected_size_quote_raw: null,
      token_min_raw: null,
      evaluations,
      failed_inequality: smallest?.failed_inequality ?? 'all_sizes_failed',
      reason: `SKIP: no ticket size down to ${policy.min_ticket_quote} passed all 3 stress cases.`,
      threshold,
      refundable_rent_separate_raw: policy.refundable_rent_quote,
      snapshot_hash: snapshot.snapshot_hash,
    };
  }

  return {
    status: 'ACCEPT',
    selected_size_quote_raw: best.size_quote_raw,
    token_min_raw: best.token_min_raw,
    evaluations,
    failed_inequality: null,
    reason: `Largest passing ticket is ${best.size_quote_raw} quote units (min tokens=${best.token_min_raw}) across immediate, shock, and LP-removal cases.`,
    threshold,
    refundable_rent_separate_raw: policy.refundable_rent_quote,
    snapshot_hash: snapshot.snapshot_hash,
  };
}

export function computeSnapshotHash(pool: string, slot: number, quote: bigint, token: bigint, feeBps: number): string {
  return deterministicHash(`${pool}|${slot}|${quote.toString()}|${token.toString()}|${feeBps}`);
}
