import test from 'node:test';
import assert from 'node:assert/strict';
import { requireRawUint, simulateBuy, simulateSell } from './math';
import { runDepthClock, runHandoffTracer, runReserveKeeper, runRoundtripLab, runRouteCartographer } from './agents';
import { buildPrimaryFixtureScenario, FIXTURE_CURVE_PROGRAM, FIXTURE_MINT, FIXTURE_POOL, FIXTURE_QUOTE, FIXTURE_VAULT_Q, FIXTURE_VAULT_T, runFixtureSuite } from './fixtures';
import { DEFAULT_POLICY, validatePolicy } from './policy';
import { computeAttribution, enforceCausalOrdering, executeBlockRetraction } from './services';
import { evaluateRiskGovernor } from './riskGovernor';
import { SequenceGuard, validateInstrumentIdentity, walkOrderBook } from './multiMarket';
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
  assert.equal(suite.total_tests, 18);
  assert.equal(suite.passed_tests, suite.total_tests);
  assert.equal(suite.gate_summary.phase_1_solana.ok, true);
  assert.equal(suite.gate_summary.phase_2_replay.ok, true);
  assert.equal(suite.gate_summary.phase_3_equities.ok, true);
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

