import test from 'node:test';
import assert from 'node:assert/strict';
import { requireRawUint, simulateBuy, simulateSell } from './math';
import { runDepthClock, runHandoffTracer, runReserveKeeper, runRoundtripLab, runRouteCartographer } from './agents';
import { buildPrimaryFixtureScenario, FIXTURE_CURVE_PROGRAM, FIXTURE_MINT, FIXTURE_POOL, FIXTURE_QUOTE, FIXTURE_VAULT_Q, FIXTURE_VAULT_T, runFixtureSuite } from './fixtures';
import { DEFAULT_POLICY, validatePolicy } from './policy';
import { computeAttribution, enforceCausalOrdering, executeBlockRetraction } from './services';
import { evaluateRiskGovernor } from './riskGovernor';
import { SequenceGuard, validateInstrumentIdentity, walkOrderBook } from './multiMarket';
import { evaluateLiveWatchSeries, formatRawAmount } from './liveWatcher';
import {
  EQUITY_FIXTURE_PRESETS,
  checkMarketSession,
  computeTPlus2SettlementDate,
  simulateEquitiesOrder,
} from './equitiesAdapter';
import { runClmmScenario, simulateClmmSwap } from './clmmAdapter';
import {
  decodeMigrationTransaction,
  PUMP_FUN_PROGRAM,
  PUMPSWAP_AMM_PROGRAM,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  WSOL_MINT,
} from './migrationDecoder';
import { EngineDatabase } from '../database/sqlite';

test('FX-01: exact constant-product math (10000/100000, buy 100 -> 990 -> 99, loss 1)', () => {
  const buy = simulateBuy({ quoteReserve: 10000n, tokenReserve: 100000n, feeBps: 0 }, 100n);
  assert.equal(buy.swap.amountOut, 990n);
  assert.equal(buy.nextState.quoteReserve, 10100n);
  assert.equal(buy.nextState.tokenReserve, 99010n);
  const sell = simulateSell(buy.nextState, buy.swap.amountOut);
  assert.equal(sell.swap.amountOut, 99n);
  assert.equal(100n - sell.swap.amountOut, 1n);
});

test('FX-02: depth clock eligible at 21s; duplicate middle update stays blocked', () => {
  const bundle = buildPrimaryFixtureScenario();
  const clean = runDepthClock(bundle.depthObservations, DEFAULT_POLICY);
  assert.equal(clean.passed, true);
  assert.equal(clean.first_eligible_time, 21);

  const dup = runDepthClock(bundle.depthObservationsDuplicate, DEFAULT_POLICY);
  assert.equal(dup.passed, false);
  assert.equal(dup.first_eligible_time, null);
});

test('FX-03: handoff tracer links verified pool and rejects lookalike ticker', () => {
  const bundle = buildPrimaryFixtureScenario();
  const res = runHandoffTracer({
    mint: FIXTURE_MINT,
    quoteMint: FIXTURE_QUOTE,
    curveProgram: FIXTURE_CURVE_PROGRAM,
    events: bundle.events,
    policy: DEFAULT_POLICY,
    decisionTime: bundle.snapshot.timestamp + 10,
    expectedVaultQuote: FIXTURE_VAULT_Q,
    expectedVaultToken: FIXTURE_VAULT_T,
  });
  assert.equal(res.status, 'POOL_LINKED');
  assert.equal(res.linked_pool, FIXTURE_POOL);
  assert.equal(res.rejected_lookalikes.length, 1);
});

test('FX-04: route cartographer collapses 3 routers over 1 vault to NO_BACKUP when required', () => {
  const bundle = buildPrimaryFixtureScenario();
  const strict = runRouteCartographer(FIXTURE_POOL, bundle.routes, { ...DEFAULT_POLICY, require_backup: true });
  assert.equal(strict.status, 'NO_BACKUP');
  assert.equal(strict.unique_liquidity_sources, 1);
  assert.equal(strict.collapsed_duplicate_count, 2);
});

test('FX-05: reserve keeper reports masked LP withdrawal separately from buy inflow', () => {
  const bundle = buildPrimaryFixtureScenario();
  const res = runReserveKeeper({
    pool: FIXTURE_POOL,
    adapter: 'CONSTANT_PRODUCT_V1',
    quoteDecimalsObserved: 0,
    quoteDecimalsExpected: 0,
    tokenDecimalsObserved: 0,
    tokenDecimalsExpected: 0,
    hasTransferHook: false,
    feeScheduleKnown: true,
    previousSnapshotQuote: 0n,
    previousSnapshotToken: 0n,
    observedVaultQuote: 10000n,
    observedVaultToken: 100000n,
    separateFeeQuote: 0n,
    deltas: bundle.deltas,
    materialWithdrawalBps: 500,
  });
  assert.equal(res.status, 'OK');
  assert.equal(res.gap_quote_raw, '0');
  assert.equal(res.material_withdrawal_detected, true);
});

test('FX-06/07: policy validation rejects invalid/CLMM policies and accepts v3.1.0-fixture', () => {
  assert.equal(validatePolicy(DEFAULT_POLICY).valid, true);
  assert.equal(validatePolicy({ policy_version: '', schema_version: '1.0.0', adapter: 'CLMM_UNSUPPORTED' }).valid, false);
});

test('FX-08: temporal causality blocks lookahead events', () => {
  const bundle = buildPrimaryFixtureScenario();
  const futureEv = { ...bundle.events[0], available_at: 2000 };
  assert.equal(enforceCausalOrdering(1000, [futureEv]).valid, false);
});

test('FX-09: block retraction preserves superseded decisions with correction ID', () => {
  const bundle = buildPrimaryFixtureScenario();
  const out = executeBlockRetraction(bundle.events, bundle.decisions, 'blk_310000104', 'corr_unit');
  assert.equal(out.invalidatedEventIds.includes('ev_lp_withdrawal_masked'), true);
  assert.equal(out.supersededDecisionIds.length > 0, true);
});

test('FX-10: roundtrip lab accepts valid CPMM ticket and skips UNSUPPORTED CLMM', () => {
  const bundle = buildPrimaryFixtureScenario();
  const ok = runRoundtripLab(bundle.snapshot, 500n, 0n, DEFAULT_POLICY);
  assert.equal(ok.status, 'ACCEPT');
  assert.equal(ok.selected_size_quote_raw, '100');
  const bad = runRoundtripLab({ ...bundle.snapshot, adapter: 'CLMM_UNSUPPORTED' }, 500n, 0n, DEFAULT_POLICY);
  assert.equal(bad.status, 'SKIP');
});

test('FX-11/12: SQLite WAL interrupted write rollback & EXIT_BLOCKED restart recovery', () => {
  const db = new EngineDatabase(':memory:');
  const interrupted = db.testInterruptedWrite();
  assert.equal(interrupted.rolledBack, true);
  assert.equal(interrupted.orphanedRows, 0);

  const recovery = db.testRestartRecoveryExitBlocked();
  assert.equal(recovery.recoveredStatus, 'EXIT_BLOCKED');
  assert.equal(recovery.inventedCash, '0');
  assert.equal(recovery.duplicateFills, 0);

  const suite = runFixtureSuite(DEFAULT_POLICY, {
    testInterruptedWrite: () => db.testInterruptedWrite(),
    testRestartRecoveryExitBlocked: () => db.testRestartRecoveryExitBlocked(),
    testPartialUniqueIndex: () => db.testPartialUniqueIndex(),
  });
  assert.equal(suite.all_critical_passed, true);
  assert.equal(suite.total_tests, 24);
  assert.equal(suite.passed_tests, suite.total_tests);
  assert.equal(suite.gate_summary.phase_1_solana.ok, true);
  assert.equal(suite.gate_summary.phase_2_replay.ok, true);
  assert.equal(suite.gate_summary.phase_3_equities.ok, true);
  assert.equal(suite.gate_summary.phase_3_equities.total, 4);
  db.db.close();
});

test('FX-13: risk governor blocks duplicate open position & paused mode', () => {
  const db = new EngineDatabase(':memory:');
  const positions = db.getPositions();
  const blocked = evaluateRiskGovernor({
    mint: FIXTURE_MINT,
    proposedQuoteRaw: 100n,
    freeCashQuoteRaw: 300n,
    dailyLossUsedQuoteRaw: 0n,
    openPositions: positions,
    controlMode: 'PAUSED',
    dataQualitySuspend: false,
    reconciliationOk: true,
    fixturesAllCriticalPassed: true,
    policy: DEFAULT_POLICY,
  });
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.breaker_tripped, 'MODE_PAUSED');
  db.db.close();
});

test('V0.2 multi-market: identity validation, sequence gap resync, and crossed book rejection', () => {
  validateInstrumentIdentity({ market: 'solana', canonical_id: '11111111111111111111111111111111' });
  assert.throws(() => validateInstrumentIdentity({ market: 'solana', canonical_id: 'not-a-mint' }));
  assert.throws(() => validateInstrumentIdentity({ market: 'asx_equities', canonical_id: 'BHP', venue: 'NYSE', symbol: 'BHP', currency: 'USD' }));

  const g = new SequenceGuard();
  assert.equal(g.check(10).accepted, true);
  g.commit(10);
  assert.equal(g.check(12).accepted, false);
  assert.equal(g.check(11).reason, 'SNAPSHOT_REQUIRED');
  g.resyncFromSnapshot(12);
  assert.equal(g.check(13).accepted, true);

  assert.throws(() =>
    walkOrderBook(
      {
        instrument_id: 'ABC',
        bids: [{ price: 11, quantity: 2 }],
        asks: [{ price: 10, quantity: 2 }],
        timestamp: 1,
      },
      'buy',
      1
    )
  );
  const partial = walkOrderBook(
    {
      instrument_id: 'ABC',
      bids: [{ price: 10, quantity: 5 }],
      asks: [{ price: 11, quantity: 2 }, { price: 12, quantity: 1 }],
      timestamp: 1,
    },
    'buy',
    4
  );
  assert.equal(partial.status, 'PARTIAL');
  assert.equal(partial.filled, 3);
  assert.equal(partial.remaining, 1);
});

test('Attribution preserves explicit denominators and separates unavailable outcomes', () => {
  const db = new EngineDatabase(':memory:');
  const attr = computeAttribution({
    positions: db.getPositions(),
    decisions: db.getDecisions(),
    firstPossibleBuyAt: 1766200004,
    firstEligibleTicketAt: 1766200021,
    firstPossibleBuyNetQuote: -100n,
    firstPossibleBuyExitFailures: 1,
    missedFills: 0,
    strategyLossesQuote: 1n,
    feedInfraLossesQuote: 0n,
    unavailableOutcomes: 1,
  });
  assert.equal(attr.exit_failure_rate.numerator, 1);
  assert.equal(attr.exit_failure_rate.denominator, 2);
  assert.equal(attr.unavailable_outcomes, 1);
  db.db.close();
});

test('V3.1: strict raw integer validation rejects bool, float, decimal string, and negative', () => {
  assert.equal(requireRawUint('100', 'amount'), 100n);
  assert.equal(requireRawUint(0n, 'amount'), 0n);
  for (const bad of [true, false, 100.5, '100.0', -1, '-5']) {
    assert.throws(() => requireRawUint(bad, 'amount'));
  }
});

test('V3.1: live RPC jitter rule enforces 1.5x interval and forbids synthetic_fixture_mode on mainnet', () => {
  const tight = validatePolicy({
    ...DEFAULT_POLICY,
    network: 'mainnet-beta',
    synthetic_fixture_mode: false,
    sample_interval_seconds: 5,
    max_gap_seconds: 6,
  });
  assert.equal(tight.valid, false);

  const syntheticMainnet = validatePolicy({
    ...DEFAULT_POLICY,
    network: 'mainnet-beta',
    synthetic_fixture_mode: true,
    sample_interval_seconds: 5,
    max_gap_seconds: 8,
  });
  assert.equal(syntheticMainnet.valid, false);

  const safeLive = validatePolicy({
    ...DEFAULT_POLICY,
    network: 'mainnet-beta',
    synthetic_fixture_mode: false,
    sample_interval_seconds: 5,
    max_gap_seconds: 8,
  });
  assert.equal(safeLive.valid, true);
});

test('V3.1: SQLite partial unique index blocks duplicate open position for EXIT_BLOCKED mint', () => {
  const db = new EngineDatabase(':memory:');
  const check = db.testPartialUniqueIndex();
  assert.equal(check.blockedAtDb, true);
  assert.equal(db.getLockedBudgetQuote(), 100n);
  db.db.close();
});

test('V3.1: locked budget is separated from daily loss used; deterministic MEV haircut applies', () => {
  const bundle = buildPrimaryFixtureScenario();
  const risk = evaluateRiskGovernor({
    mint: FIXTURE_MINT,
    proposedQuoteRaw: 100n,
    freeCashQuoteRaw: 300n,
    dailyLossUsedQuoteRaw: 1n,
    lockedBudgetQuoteRaw: 50n,
    openPositions: [],
    controlMode: 'RUNNING',
    dataQualitySuspend: false,
    reconciliationOk: true,
    accountingConfidence: 'RECONCILED',
    fixturesAllCriticalPassed: true,
    policy: DEFAULT_POLICY,
  });
  assert.equal(risk.allowed, true);
  assert.equal(risk.exits_allowed, true);
  assert.equal(risk.effective_daily_remaining_raw, '49');

  const exhausted = evaluateRiskGovernor({
    mint: FIXTURE_MINT,
    proposedQuoteRaw: 100n,
    freeCashQuoteRaw: 300n,
    dailyLossUsedQuoteRaw: 1n,
    lockedBudgetQuoteRaw: 100n,
    openPositions: [],
    controlMode: 'RUNNING',
    dataQualitySuspend: false,
    reconciliationOk: true,
    accountingConfidence: 'RECONCILED',
    fixturesAllCriticalPassed: true,
    policy: DEFAULT_POLICY,
  });
  assert.equal(exhausted.allowed, false);
  assert.equal(exhausted.breaker_tripped, 'DAILY_LOSS_CIRCUIT_BREAKER');
  assert.equal(exhausted.effective_daily_remaining_raw, '0');
  assert.equal(exhausted.exits_allowed, true);

  const partialRecon = evaluateRiskGovernor({
    mint: FIXTURE_MINT,
    proposedQuoteRaw: 100n,
    freeCashQuoteRaw: 300n,
    dailyLossUsedQuoteRaw: 1n,
    lockedBudgetQuoteRaw: 50n,
    openPositions: [],
    controlMode: 'RUNNING',
    dataQualitySuspend: false,
    reconciliationOk: true,
    accountingConfidence: 'PARTIALLY_RECONCILED',
    fixturesAllCriticalPassed: true,
    policy: DEFAULT_POLICY,
  });
  assert.equal(partialRecon.allowed, false);
  assert.equal(partialRecon.exits_allowed, true);

  const mevLab = runRoundtripLab(
    bundle.snapshot,
    500n,
    0n,
    { ...DEFAULT_POLICY, mev_slippage_haircut_bps: 200 },
    null,
    100n
  );
  const haircut = BigInt(mevLab.evaluations[0]?.cases[0]?.mev_haircut_quote_raw ?? '0');
  assert.equal(haircut > 0n, true);
  assert.equal(mevLab.threshold.includes('locked=100'), true);
});

test('Live Watcher: rejects duplicate slots, resets on 1.5x jitter gap, computes exact 9/6-dec round-trip', () => {
  const base = {
    quote_decimals: 9,
    token_decimals: 6,
    quote_mint: 'So11111111111111111111111111111111111111112',
    base_mint: 'MintLive11111111111111111111111111111111111',
    quote_vault: 'QVault1111111111111111111111111111111111111',
    base_vault: 'BVault1111111111111111111111111111111111111',
  };
  const evalClean = evaluateLiveWatchSeries({
    samples: [
      { ...base, slot: 100, observed_at: 1000, quote_reserve_raw: '1000000000000', token_reserve_raw: '5000000000000' },
      { ...base, slot: 100, observed_at: 1005, quote_reserve_raw: '1000000000000', token_reserve_raw: '5000000000000' }, // dup slot
      { ...base, slot: 112, observed_at: 1010, quote_reserve_raw: '1005000000000', token_reserve_raw: '4975000000000' },
      { ...base, slot: 124, observed_at: 1020, quote_reserve_raw: '1008000000000', token_reserve_raw: '4960000000000' },
      { ...base, slot: 136, observed_at: 1030, quote_reserve_raw: '1010000000000', token_reserve_raw: '4950000000000' },
    ],
    ticketQuoteRaw: 500000000n, // 0.5 WSOL
    feeBps: 25,
    mevHaircutBps: 50,
    sampleIntervalSeconds: 10,
    stableSeconds: 30,
  });
  assert.equal(evalClean.dataset, 'OBSERVED');
  assert.equal(evalClean.duplicate_slots, 1);
  assert.equal(evalClean.distinct_slots, 4);
  assert.equal(evalClean.required_max_gap_seconds, 15);
  assert.equal(evalClean.depth_clock_passed, true);
  assert.equal(evalClean.roundtrip?.status, 'FEASIBLE');
  assert.equal(evalClean.roundtrip?.ticket_quote_display, '0.5');
  assert.equal((evalClean.roundtrip?.roundtrip_loss_bps ?? 0) > 90, true);
  assert.equal(formatRawAmount('1010000000000', 9), '1010');

  const evalGap = evaluateLiveWatchSeries({
    samples: [
      { ...base, slot: 100, observed_at: 1000, quote_reserve_raw: '1000000000000', token_reserve_raw: '5000000000000' },
      { ...base, slot: 150, observed_at: 1020, quote_reserve_raw: '1000000000000', token_reserve_raw: '5000000000000' }, // gap 20 > 15
    ],
    sampleIntervalSeconds: 10,
    stableSeconds: 30,
  });
  assert.equal(evalGap.gap_resets, 1);
  assert.equal(evalGap.depth_clock_passed, false);
});

test('Migration Decoder: confirms Pump.fun -> PumpSwap graduation, catches MigrateV2 no-op trap, and blocks unresolved/failed txs', () => {
  // 1. Confirmed graduation shape modeled from live mainnet-beta slot 483823762
  const realGrad = decodeMigrationTransaction(
    {
      slot: 483823762,
      blockTime: 1797774514,
      version: 0,
      transaction: {
        message: {
          accountKeys: ['curveDrainAcct', 'baseVaultAcct', 'quoteVaultAcct'],
          instructions: [{ programId: PUMP_FUN_PROGRAM }],
        },
      },
      meta: {
        err: null,
        fee: 5000,
        logMessages: [
          'Program log: Instruction: Migrate',
          'Program log: Instruction: TransferChecked',
          'Program log: Instruction: CreatePool',
          'Program log: Instruction: InitializeMint2',
        ],
        innerInstructions: [
          { index: 0, instructions: [{ programId: PUMPSWAP_AMM_PROGRAM }, { programId: TOKEN_2022_PROGRAM_ID }, { programId: TOKEN_PROGRAM_ID }] },
        ],
        postTokenBalances: [
          { accountIndex: 0, mint: 'GradMint111pump', owner: 'CurveAuth', uiTokenAmount: { decimals: 6, amount: '0' } },
          { accountIndex: 1, mint: 'GradMint111pump', owner: 'PoolAuth', uiTokenAmount: { decimals: 6, amount: '206900000000000' } },
          { accountIndex: 2, mint: WSOL_MINT, owner: 'PoolAuth', uiTokenAmount: { decimals: 9, amount: '238983830' } },
        ],
      },
    },
    'sig_grad_ok',
    'mainnet-beta'
  );
  assert.equal(realGrad.verdict, 'CONFIRMED_MIGRATION');
  assert.equal(realGrad.destination_amm, 'PUMPSWAP');
  assert.equal(realGrad.curve_post_base_raw, '0');
  assert.equal(realGrad.base_vault, 'baseVaultAcct');
  assert.equal(realGrad.quote_vault, 'quoteVaultAcct');
  assert.equal(realGrad.token_program, 'MIXED');
  assert.equal(realGrad.warnings.includes('TOKEN_2022_PROGRAM_VERIFY_EXTENSIONS'), true);
  assert.equal(realGrad.warnings.includes('LOW_INITIAL_QUOTE_LIQUIDITY'), true);

  // 2. Real mainnet-beta trap: err=null MigrateV2 logging "Bonding curve already migrated"
  const noop = decodeMigrationTransaction(
    {
      slot: 483823763,
      meta: {
        err: null,
        logMessages: ['Program log: Instruction: MigrateV2', 'Program log: Bonding curve already migrated'],
      },
      transaction: { message: { instructions: [{ programId: PUMP_FUN_PROGRAM }] } },
    },
    'sig_noop',
    'mainnet-beta'
  );
  assert.equal(noop.verdict, 'ALREADY_MIGRATED_NOOP');
  assert.equal(noop.warnings.includes('DUPLICATE_MIGRATION_NOOP'), true);

  // 3. Failed tx rejected
  const failed = decodeMigrationTransaction({ slot: 1, meta: { err: { InstructionError: [0, 'Custom'] } } }, 'sig_fail');
  assert.equal(failed.verdict, 'NOT_A_MIGRATION');

  // 4. Migration log without verified destination AMM vault pair -> UNRESOLVED_MIGRATION
  const unresolved = decodeMigrationTransaction(
    {
      slot: 2,
      meta: { err: null, logMessages: ['Program log: Instruction: CreatePool'], postTokenBalances: [] },
      transaction: { message: { instructions: [{ programId: PUMP_FUN_PROGRAM }] } },
    },
    'sig_unresolved'
  );
  assert.equal(unresolved.verdict, 'UNRESOLVED_MIGRATION');
});

test('Step 3: persistent OBSERVED ledger isolates from FIXTURE, enforces zero invented cash on EXIT_BLOCKED, and tracks attribution', () => {
  const db = new EngineDatabase(':memory:');
  const fixtureCountBefore = db.getPositions().length;

  db.saveObservedMigration({
    dataset: 'OBSERVED',
    signature: 'sig_obs_mig_1',
    network: 'mainnet-beta',
    verdict: 'CONFIRMED_MIGRATION',
    slot: 500,
    block_time: 1797774600,
    tx_version: 0,
    fee_lamports: 5000,
    curve_program: PUMP_FUN_PROGRAM,
    destination_amm: 'PUMPSWAP',
    destination_program: PUMPSWAP_AMM_PROGRAM,
    destination_pool_authority: 'PoolAuth',
    base_mint: 'MintObs',
    quote_mint: WSOL_MINT,
    base_vault: 'BV_OBS',
    quote_vault: 'QV_OBS',
    base_decimals: 6,
    quote_decimals: 9,
    base_reserve_raw: '206900000000000',
    quote_reserve_raw: '50000000000',
    curve_post_base_raw: '0',
    token_program: 'SPL_TOKEN',
    matched_logs: [],
    warnings: [],
    reason: 'Verified test graduation',
  });

  db.appendObservedSnapshot('mainnet-beta', {
    slot: 501,
    observed_at: 1000,
    quote_reserve_raw: '50000000000',
    token_reserve_raw: '206900000000000',
    quote_decimals: 9,
    token_decimals: 6,
    quote_mint: WSOL_MINT,
    base_mint: 'MintObs',
    quote_vault: 'QV_OBS',
    base_vault: 'BV_OBS',
  });

  // Closed immediate trade (simulated loss)
  db.openObservedPaperTrade({
    trade_id: 'tr_imm_1',
    network: 'mainnet-beta',
    quote_vault: 'QV_OBS',
    base_vault: 'BV_OBS',
    base_mint: 'MintObs',
    quote_mint: WSOL_MINT,
    quote_decimals: 9,
    token_decimals: 6,
    status: 'OPEN',
    entry_slot: 501,
    entry_at: 1000,
    entry_quote_raw: '500000000',
    entry_tokens_raw: '2000000000',
    entry_fee_bps: 25,
    depth_clock_passed_at_entry: false,
    note: 'Immediate',
  });
  db.closeObservedPaperTrade({
    trade_id: 'tr_imm_1',
    status: 'CLOSED',
    exit_slot: 505,
    exit_at: 1010,
    exit_proceeds_raw: '495000000',
    mev_haircut_raw: '2500000',
    realized_pnl_raw: '-5000000',
    note: 'Closed',
  });

  // Gated trade trapped in EXIT_BLOCKED (zero cash invented)
  db.openObservedPaperTrade({
    trade_id: 'tr_gate_blk',
    network: 'mainnet-beta',
    quote_vault: 'QV_OBS',
    base_vault: 'BV_OBS',
    base_mint: 'MintObs',
    quote_mint: WSOL_MINT,
    quote_decimals: 9,
    token_decimals: 6,
    status: 'OPEN',
    entry_slot: 510,
    entry_at: 1030,
    entry_quote_raw: '500000000',
    entry_tokens_raw: '2000000000',
    entry_fee_bps: 25,
    depth_clock_passed_at_entry: true,
    note: 'Gated',
  });
  db.closeObservedPaperTrade({
    trade_id: 'tr_gate_blk',
    status: 'EXIT_BLOCKED',
    exit_slot: 520,
    exit_at: 1040,
    exit_proceeds_raw: null,
    mev_haircut_raw: null,
    realized_pnl_raw: null,
    note: 'EXIT_BLOCKED',
  });

  const attr = db.getObservedAttribution();
  assert.equal(attr.confirmed_migrations, 1);
  assert.equal(attr.snapshots_saved, 1);
  assert.equal(attr.closed_trades, 1);
  assert.equal(attr.exit_blocked_trades, 1);
  assert.equal(attr.immediate_trades.closed, 1);
  assert.equal(attr.gated_trades.open_or_blocked, 1);
  assert.equal(attr.closed_realized_pnl_raw, '-5000000');
  assert.equal(attr.invented_exit_cash_raw, '0');

  // Resetting FIXTURE must NOT erase OBSERVED records
  db.resetFixtureDatabase();
  assert.equal(db.getPositions().length, fixtureCountBefore);
  assert.equal(db.getObservedAttribution().migrations_saved, 1);
  assert.equal(db.getObservedAttribution().total_trades, 2);
  db.db.close();
});

test('Live monitoring refinement: separates WSOL and USDC PnL buckets and emits risk alerts', () => {
  const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';
  const db = new EngineDatabase(':memory:');

  // Closed WSOL trade (9 dec)
  db.openObservedPaperTrade({
    trade_id: 'tr_wsol',
    network: 'mainnet-beta',
    quote_vault: 'QV_W',
    base_vault: 'BV_W',
    base_mint: 'MintW',
    quote_mint: WSOL_MINT,
    quote_decimals: 9,
    token_decimals: 6,
    status: 'OPEN',
    entry_slot: 600,
    entry_at: 2000,
    entry_quote_raw: '100000000',
    entry_tokens_raw: '5000000',
    entry_fee_bps: 25,
    depth_clock_passed_at_entry: true,
    note: 'WSOL trade',
  });
  db.closeObservedPaperTrade({
    trade_id: 'tr_wsol',
    status: 'CLOSED',
    exit_slot: 605,
    exit_at: 2010,
    exit_proceeds_raw: '99000000',
    mev_haircut_raw: '495000',
    realized_pnl_raw: '-1000000',
    note: 'Closed WSOL',
  });

  // Closed USDC trade (6 dec)
  db.openObservedPaperTrade({
    trade_id: 'tr_usdc',
    network: 'mainnet-beta',
    quote_vault: 'QV_U',
    base_vault: 'BV_U',
    base_mint: 'MintU',
    quote_mint: USDC_MINT,
    quote_decimals: 6,
    token_decimals: 6,
    status: 'OPEN',
    entry_slot: 610,
    entry_at: 2020,
    entry_quote_raw: '50000',
    entry_tokens_raw: '100000',
    entry_fee_bps: 25,
    depth_clock_passed_at_entry: false,
    note: 'USDC trade',
  });
  db.closeObservedPaperTrade({
    trade_id: 'tr_usdc',
    status: 'CLOSED',
    exit_slot: 615,
    exit_at: 2030,
    exit_proceeds_raw: '49400',
    mev_haircut_raw: '248',
    realized_pnl_raw: '-600',
    note: 'Closed USDC',
  });

  const attr = db.getObservedAttribution();
  assert.equal(attr.mixed_quote_currencies, true);
  assert.equal(attr.closed_realized_pnl_raw, 'MIXED');
  assert.equal(attr.pnl_by_quote.length, 2);
  const wsolBucket = attr.pnl_by_quote.find((b) => b.quote_symbol === 'WSOL');
  const usdcBucket = attr.pnl_by_quote.find((b) => b.quote_symbol === 'USDC');
  assert.ok(wsolBucket && usdcBucket);
  assert.equal(wsolBucket.net_pnl_raw, '-1000000');
  assert.equal(wsolBucket.gated_closed, 1);
  assert.equal(usdcBucket.net_pnl_raw, '-600');
  assert.equal(usdcBucket.immediate_closed, 1);
  db.db.close();

  // Verify live watch alerts on low-liquidity WSOL pool with duplicate slot & high round-trip loss
  const ev = evaluateLiveWatchSeries({
    samples: [
      {
        slot: 700,
        observed_at: 1000,
        quote_reserve_raw: '2000000000', // 2 WSOL (< 10 WSOL -> LOW_LIQUIDITY)
        token_reserve_raw: '1000000000',
        quote_decimals: 9,
        token_decimals: 6,
        quote_mint: WSOL_MINT,
        base_mint: 'MintLow',
        quote_vault: 'QVL',
        base_vault: 'BVL',
      },
      {
        slot: 700, // duplicate slot
        observed_at: 1005,
        quote_reserve_raw: '2000000000',
        token_reserve_raw: '1000000000',
        quote_decimals: 9,
        token_decimals: 6,
        quote_mint: WSOL_MINT,
        base_mint: 'MintLow',
        quote_vault: 'QVL',
        base_vault: 'BVL',
      },
    ],
    ticketQuoteRaw: 500000000n, // 0.5 WSOL ticket
    feeBps: 150, // 1.50% per leg
    mevHaircutBps: 100, // +1.0% MEV haircut -> >300 bps total round-trip loss
  });
  assert.equal(ev.quote_symbol, 'WSOL');
  assert.ok(ev.roundtrip && ev.roundtrip.roundtrip_loss_bps >= 300);
  const codes = ev.alerts.map((a) => a.code);
  assert.ok(codes.includes('LOW_LIQUIDITY'));
  assert.ok(codes.includes('DUPLICATE_SLOTS_SEEN'));
  assert.ok(codes.includes('HIGH_ROUNDTRIP_LOSS'));
});

test('Step 4: Phase 3 equities adapters (NYSE, NASDAQ, ASX) enforce sessions, halts, splits, FX, and T+2', () => {
  // 1. NYSE LULD halt blocks & 2:1 split halves prices cleanly
  const halt = simulateEquitiesOrder({ ...EQUITY_FIXTURE_PRESETS.NYSE, trading_state: 'LULD_HALT' });
  assert.equal(halt.status, 'BLOCKED_HALT');

  const split = simulateEquitiesOrder({
    ...EQUITY_FIXTURE_PRESETS.NYSE,
    split_ratio: { new_shares: 2, old_shares: 1 },
    quantity: 160,
  });
  assert.equal(split.status, 'FILLED');
  assert.equal(split.average_price, 106.26); // 212.52 / 2
  assert.equal(split.notional_usd, 17001.6);

  // 2. NASDAQ extended-hours blocked unless enabled; sequence gap resyncs cleanly
  const afterBlocked = simulateEquitiesOrder({
    ...EQUITY_FIXTURE_PRESETS.NASDAQ,
    timestamp: 1781643600, // 2026-06-16 17:00 EDT
    allow_extended_hours: false,
  });
  assert.equal(afterBlocked.status, 'BLOCKED_SESSION');
  assert.equal(afterBlocked.session.session, 'AFTER_HOURS');

  const afterAllowed = simulateEquitiesOrder({
    ...EQUITY_FIXTURE_PRESETS.NASDAQ,
    timestamp: 1781643600,
    allow_extended_hours: true,
  });
  assert.equal(afterAllowed.status, 'PARTIAL');
  assert.equal(afterAllowed.sequence_status, 'RESYNCED_FROM_SNAPSHOT');
  assert.equal(afterAllowed.filled, 100);

  // 3. ASX Sydney session, AUD->USD FX timestamp, weekend-skipping T+2
  const asx = simulateEquitiesOrder(EQUITY_FIXTURE_PRESETS.ASX);
  assert.equal(asx.status, 'FILLED');
  assert.equal(asx.currency, 'AUD');
  assert.equal(asx.settlement_date, '2026-06-23'); // Fri 2026-06-19 -> Tue 2026-06-23
  assert.equal(asx.fx_timestamp, EQUITY_FIXTURE_PRESETS.ASX.fx_aud_to_usd?.observed_at);
  assert.ok(asx.notional_usd !== null && asx.notional_usd > 0);

  // 4. Weekend & holiday checks
  assert.equal(checkMarketSession('NYSE', 1781965800).session, 'MARKET_CLOSED'); // Saturday
  assert.equal(computeTPlus2SettlementDate('2026-12-24', 'NYSE'), '2026-12-29'); // Skips Dec 25 holiday + weekend!
});

test('Step 5: CLMM tick-array adapter crosses ranges, isolates out-of-range fees, and blocks zero-liquidity gaps', () => {
  const cross = runClmmScenario('cross_two_ranges', 30);
  assert.equal(cross.status, 'FILLED');
  assert.equal(cross.ranges_crossed, 2);
  assert.equal(cross.traces[0].crossed, true);
  assert.equal(cross.traces[1].crossed, true);
  assert.equal(cross.traces[2].crossed, false);
  assert.equal(cross.traces[2].fee_growth_delta_raw, '0');
  assert.ok(BigInt(cross.amount_out_raw) > 0n);

  const feeIso = runClmmScenario('out_of_range_fee', 30);
  assert.equal(feeIso.out_of_range_fee_accrued_raw, '0');
  assert.ok(BigInt(feeIso.traces[1].fee_growth_delta_raw) > 0n);
  assert.equal(feeIso.traces[0].fee_growth_delta_raw, '0');
  assert.equal(feeIso.traces[2].fee_growth_delta_raw, '0');

  const gap = runClmmScenario('zero_liquidity_gap_exit', 30);
  assert.equal(gap.status, 'PARTIAL_GAP_EXIT');
  assert.equal(gap.zero_liquidity_gaps_hit, 1);
  assert.equal(gap.invented_exit_cash_raw, '0');
  assert.ok(BigInt(gap.amount_in_unfilled_raw) > 0n);

  // Overlapping ranges must be rejected
  assert.throws(() =>
    simulateClmmSwap({
      ranges: [
        { id: 'A', tick_lower: 0, tick_upper: 100, sqrt_price_lower: 1_000_000_000n, sqrt_price_upper: 1_200_000_000n, liquidity: 10n, fee_growth_quote_before: 0n, fee_growth_token_before: 0n },
        { id: 'B', tick_lower: 50, tick_upper: 150, sqrt_price_lower: 1_100_000_000n, sqrt_price_upper: 1_300_000_000n, liquidity: 10n, fee_growth_quote_before: 0n, fee_growth_token_before: 0n },
      ],
      start_sqrt_price: 1_050_000_000n,
      direction: 'BUY_TOKEN_WITH_QUOTE',
      amount_in: 100n,
      fee_bps: 30,
    })
  );
});


