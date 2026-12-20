import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { createServer as createViteServer } from 'vite';
import { ADAPTER_REGISTRY, MULTI_MARKET_TREE } from './src/engine/adapters';
import {
  runDepthClock,
  runHandoffTracer,
  runReserveKeeper,
  runRoundtripLab,
  runRouteCartographer,
} from './src/engine/agents';
import {
  buildPrimaryFixtureScenario,
  FIXTURE_CURVE_PROGRAM,
  FIXTURE_MINT,
  FIXTURE_POOL,
  FIXTURE_QUOTE,
  FIXTURE_VAULT_Q,
  FIXTURE_VAULT_T,
  FIXTURE_DECODER,
  runFixtureSuite,
} from './src/engine/fixtures';
import { validatePolicy } from './src/engine/policy';
import { evaluateRiskGovernor } from './src/engine/riskGovernor';
import { computeAttribution, evaluateDataQuality } from './src/engine/services';
import { evaluateLiveWatchSeries, type LiveWatchSample } from './src/engine/liveWatcher';
import { runClmmScenario, type ClmmScenarioId } from './src/engine/clmmAdapter';
import {
  EQUITY_FIXTURE_PRESETS,
  simulateEquitiesOrder,
  type EquityVenue,
  type VenueTradingState,
} from './src/engine/equitiesAdapter';
import { simulateBuy, simulateSell } from './src/engine/math';
import {
  discoverRecentCpmmTarget,
  discoverRecentMigration,
  fetchAndDecodeMigration,
  inspectSolanaReadOnly,
  pollLiveVaults,
} from './src/engine/solanaAdapter';
import type { ControlMode } from './src/engine/types';
import { EngineDatabase } from './src/database/sqlite';

const PORT = Number(process.env.PORT || 3000);
const DB_PATH = process.env.SQLITE_PATH || path.resolve(process.cwd(), 'data/intelligence_v2.db');
const REPORT_PATH = path.resolve(process.cwd(), 'reports/fixture_report.json');

const store = new EngineDatabase(DB_PATH);

// Ensure initial fixture report exists on startup
let latestFixtureReport = store.getLatestFixtureReport();
if (!latestFixtureReport) {
  latestFixtureReport = runFixtureSuite(store.getActivePolicy(), {
    testInterruptedWrite: () => store.testInterruptedWrite(),
    testRestartRecoveryExitBlocked: () => store.testRestartRecoveryExitBlocked(),
    testPartialUniqueIndex: () => store.testPartialUniqueIndex(),
  });
  store.saveFixtureReport(latestFixtureReport);
  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
  fs.writeFileSync(REPORT_PATH, JSON.stringify(latestFixtureReport, null, 2));
}

function buildEngineSnapshot() {
  const policy = store.getActivePolicy();
  const events = store.getEvents();
  const decisions = store.getDecisions();
  const positions = store.getPositions();
  const account = store.getAccount();
  const bundle = buildPrimaryFixtureScenario();
  const fixtureReport = store.getLatestFixtureReport() ?? latestFixtureReport!;

  const nowEpoch = 1766200025; // Deterministic anchor for fixture freshness
  const dq = evaluateDataQuality(events, FIXTURE_DECODER, policy.max_quote_age_seconds, nowEpoch);

  const handoff = runHandoffTracer({
    mint: FIXTURE_MINT,
    quoteMint: FIXTURE_QUOTE,
    curveProgram: FIXTURE_CURVE_PROGRAM,
    events,
    policy,
    decisionTime: nowEpoch,
    expectedVaultQuote: FIXTURE_VAULT_Q,
    expectedVaultToken: FIXTURE_VAULT_T,
    tokenSafety: { mintAuthorityActive: false, freezeAuthorityActive: false, hasTransferHook: false },
  });

  const reserve = runReserveKeeper({
    pool: FIXTURE_POOL,
    adapter: policy.adapter,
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
    materialWithdrawalBps: policy.material_withdrawal_bps,
  });

  const routes = runRouteCartographer(FIXTURE_POOL, bundle.routes, policy);
  const depthClock = runDepthClock(bundle.depthObservations, policy);
  const depthClockDuplicate = runDepthClock(bundle.depthObservationsDuplicate, policy);

  const lockedBudget = store.getLockedBudgetQuote();

  const roundtrip = runRoundtripLab(
    { ...bundle.snapshot, fee_bps: policy.fee_bps, adapter: policy.adapter },
    BigInt(account.free_cash),
    BigInt(account.daily_loss_used),
    policy,
    null,
    lockedBudget
  );

  const risk = evaluateRiskGovernor({
    mint: FIXTURE_MINT,
    proposedQuoteRaw: BigInt(roundtrip.selected_size_quote_raw ?? policy.min_ticket_quote),
    freeCashQuoteRaw: BigInt(account.free_cash),
    dailyLossUsedQuoteRaw: BigInt(account.daily_loss_used),
    lockedBudgetQuoteRaw: lockedBudget,
    openPositions: positions,
    controlMode: account.control_mode,
    dataQualitySuspend: dq.suspend_entries,
    reconciliationOk: reserve.status === 'OK',
    accountingConfidence: reserve.accounting_confidence,
    fixturesAllCriticalPassed: fixtureReport.all_critical_passed,
    policy,
  });

  const attribution = computeAttribution({
    positions,
    decisions,
    firstPossibleBuyAt: 1766200004,
    firstEligibleTicketAt: 1766200021,
    firstPossibleBuyNetQuote: -100n, // Simulated immediate buy trapped on pool drain
    firstPossibleBuyExitFailures: 1,
    missedFills: 0,
    strategyLossesQuote: 1n,
    feedInfraLossesQuote: 0n,
    unavailableOutcomes: positions.filter((p) => p.status === 'EXIT_BLOCKED').length,
  });

  const blockedExits = positions.filter((p) => p.status === 'EXIT_BLOCKED');
  const openPositions = positions.filter((p) => p.status === 'OPEN' || p.status === 'EXIT_BLOCKED');

  return {
    network: policy.network,
    dataset_mode: 'FIXTURE (isolated from observed markets)',
    provider_health: dq.suspend_entries ? 'DEGRADED' : 'HEALTHY',
    latest_slot: dq.latest_slot,
    data_freshness_seconds: dq.freshness_seconds,
    active_policy_version: policy.policy_version,
    active_policy: policy,
    control_mode: account.control_mode,
    migration_state: handoff.status,
    paper_account: {
      starting_balance: account.starting_balance,
      free_cash: account.free_cash,
      reserved_cash: account.reserved_cash,
      daily_loss_used: account.daily_loss_used,
      locked_budget_quote: lockedBudget.toString(),
      open_positions_count: openPositions.length,
      blocked_exits_count: blockedExits.length,
      last_reconciled_at: account.last_reconciled_at,
      last_reconciled_ok: reserve.status === 'OK' && account.last_reconciled_ok,
    },
    agent_states: {
      HANDOFF_TRACER: handoff.status,
      RESERVE_KEEPER: reserve.status,
      ROUTE_CARTOGRAPHER: routes.status,
      DEPTH_CLOCK: depthClock.passed ? 'ELIGIBLE' : 'WAITING',
      ROUNDTRIP_LAB: roundtrip.status,
      POSITION_DISPATCHER: blockedExits.length > 0 ? 'EXIT_BLOCKED' : account.control_mode,
      POLICY_ENGINE: 'VALIDATED',
      DATA_QUALITY_MONITOR: dq.suspend_entries ? 'SUSPENDED' : 'NOMINAL',
      ATTRIBUTION_ENGINE: 'ACTIVE',
    },
    reconciliation_state: reserve.status,
    fixture_health: {
      passed: fixtureReport.passed_tests,
      total: fixtureReport.total_tests,
      all_critical_passed: fixtureReport.all_critical_passed,
      gate_summary: fixtureReport.gate_summary,
      run_at: fixtureReport.run_at,
    },
    latest_events: events.slice(-6),
    handoff,
    reserve,
    routes,
    depth_clock: depthClock,
    depth_clock_duplicate: depthClockDuplicate,
    roundtrip,
    risk,
    data_quality: dq,
    attribution,
    positions,
    corrections: store.getCorrections(),
    adapters: ADAPTER_REGISTRY,
    project_tree: MULTI_MARKET_TREE,
  };
}

function isLocalControlRequest(req: express.Request): boolean {
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    return (
      parsed.hostname === 'localhost' ||
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname.endsWith('.run.app')
    );
  } catch {
    return false;
  }
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // Primary status endpoint per spec
  app.get('/status', (_req, res) => {
    res.json(buildEngineSnapshot());
  });
  app.get('/api/status', (_req, res) => {
    res.json(buildEngineSnapshot());
  });

  // Investigation endpoints
  app.get('/api/events', (req, res) => {
    const event_type = typeof req.query.event_type === 'string' ? req.query.event_type : undefined;
    const mint = typeof req.query.mint === 'string' ? req.query.mint : undefined;
    const pool = typeof req.query.pool === 'string' ? req.query.pool : undefined;
    res.json({ events: store.getEvents({ event_type, mint, pool }) });
  });

  app.get('/api/decisions', (_req, res) => {
    res.json({ decisions: store.getDecisions() });
  });

  app.get('/api/policies', (_req, res) => {
    res.json({ policies: store.getPolicies(), active: store.getActivePolicy() });
  });

  app.post('/api/policies', (req, res) => {
    if (!isLocalControlRequest(req)) {
      res.status(403).json({ error: 'Control endpoint rejected external origin.' });
      return;
    }
    const validation = validatePolicy(req.body?.policy);
    if (!validation.valid || !validation.policy) {
      res.status(400).json({ valid: false, errors: validation.errors });
      return;
    }
    try {
      store.savePolicy(validation.policy, Boolean(req.body?.activate));
      res.json({ valid: true, policy: validation.policy, active: store.getActivePolicy() });
    } catch (err) {
      res.status(409).json({ valid: false, errors: [err instanceof Error ? err.message : 'Policy conflict'] });
    }
  });

  app.get('/api/fixtures/latest', (_req, res) => {
    res.json(store.getLatestFixtureReport());
  });

  app.post('/api/fixtures/run', (req, res) => {
    if (!isLocalControlRequest(req)) {
      res.status(403).json({ error: 'Control endpoint rejected external origin.' });
      return;
    }
    const report = runFixtureSuite(store.getActivePolicy(), {
      testInterruptedWrite: () => store.testInterruptedWrite(),
      testRestartRecoveryExitBlocked: () => store.testRestartRecoveryExitBlocked(),
      testPartialUniqueIndex: () => store.testPartialUniqueIndex(),
    });
    store.saveFixtureReport(report);
    fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
    fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2));
    res.json(report);
  });

  app.post('/api/control', (req, res) => {
    if (!isLocalControlRequest(req)) {
      res.status(403).json({ error: 'Control endpoint rejected external origin.' });
      return;
    }
    const action = String(req.body?.action || '').toUpperCase();
    const map: Record<string, ControlMode> = {
      PAUSE: 'PAUSED',
      FLAT: 'FLAT',
      HALT: 'HALTED',
      RESUME: 'RUNNING',
    };
    const nextMode = map[action];
    if (!nextMode) {
      res.status(400).json({ ok: false, error: 'Action must be PAUSE, FLAT, HALT, or RESUME.' });
      return;
    }
    const snap = buildEngineSnapshot();
    const reconOk = snap.reconciliation_state === 'OK';
    const result = store.setControlMode(nextMode, reconOk);
    res.status(result.ok ? 200 : 409).json({
      ...result,
      stuck_exits: action === 'FLAT' ? snap.positions.filter((p) => p.status === 'EXIT_BLOCKED') : [],
      reconciliation_state: snap.reconciliation_state,
    });
  });

  app.post('/api/replay/retract', (req, res) => {
    if (!isLocalControlRequest(req)) {
      res.status(403).json({ error: 'Control endpoint rejected external origin.' });
      return;
    }
    const blockId = String(req.body?.block_id || 'blk_310000104');
    const out = store.applyBlockRetraction(blockId);
    res.json(out);
  });

  app.post('/api/replay/reset', (req, res) => {
    if (!isLocalControlRequest(req)) {
      res.status(403).json({ error: 'Control endpoint rejected external origin.' });
      return;
    }
    store.resetFixtureDatabase();
    res.json({ ok: true });
  });

  app.post('/api/solana/inspect', async (req, res) => {
    const network = req.body?.network === 'devnet' ? 'devnet' : 'mainnet-beta';
    const input = String(req.body?.input || '');
    const quoteAsset = String(req.body?.quoteAsset || 'So11111111111111111111111111111111111111112');
    const rpcUrl = typeof req.body?.rpcUrl === 'string' ? req.body.rpcUrl : undefined;
    const out = await inspectSolanaReadOnly({ network, input, quoteAsset, rpcUrl });
    res.json(out);
  });

  app.post('/api/solana/discover', async (req, res) => {
    const network = req.body?.network === 'devnet' ? 'devnet' : 'mainnet-beta';
    const rpcUrl = typeof req.body?.rpcUrl === 'string' ? req.body.rpcUrl : undefined;
    const out = await discoverRecentCpmmTarget(network, rpcUrl);
    res.json(out);
  });

  function parseQuoteDisplayToRaw(display: unknown, decimals: number): bigint | undefined {
    if (typeof display !== 'string' && typeof display !== 'number') return undefined;
    const clean = String(display).trim();
    if (!/^\d+(\.\d+)?$/.test(clean)) return undefined;
    const [whole, frac = ''] = clean.split('.');
    const padded = frac.padEnd(decimals, '0').slice(0, decimals);
    return BigInt(whole) * 10n ** BigInt(decimals) + (padded.length > 0 ? BigInt(padded) : 0n);
  }

  app.post('/api/solana/watch/poll', async (req, res) => {
    const network = req.body?.network === 'devnet' ? 'devnet' : 'mainnet-beta';
    const quoteVault = String(req.body?.quoteVault || '').trim();
    const baseVault = String(req.body?.baseVault || '').trim();
    const rpcUrl = typeof req.body?.rpcUrl === 'string' ? req.body.rpcUrl : undefined;
    const feeBps = Number.isInteger(req.body?.feeBps) && req.body.feeBps >= 0 && req.body.feeBps <= 1000 ? req.body.feeBps : 25;
    const mevHaircutBps = Number.isInteger(req.body?.mevHaircutBps) && req.body.mevHaircutBps >= 0 && req.body.mevHaircutBps <= 2000 ? req.body.mevHaircutBps : 50;

    const poll = await pollLiveVaults({ network, quoteVault, baseVault, rpcUrl });
    if (!poll.ok || poll.slot === null || !poll.quote_reserve_raw || !poll.token_reserve_raw) {
      res.status(400).json({ ok: false, error: poll.error ?? 'Vault poll failed', poll });
      return;
    }

    const sample: LiveWatchSample = {
      slot: poll.slot,
      observed_at: poll.observed_at,
      quote_reserve_raw: poll.quote_reserve_raw,
      token_reserve_raw: poll.token_reserve_raw,
      quote_decimals: poll.quote_decimals ?? 9,
      token_decimals: poll.base_decimals ?? 6,
      quote_mint: poll.quote_mint,
      base_mint: poll.base_mint,
      quote_vault: quoteVault,
      base_vault: baseVault,
    };
    store.appendObservedSnapshot(network, sample);
    const history = store.getObservedSnapshots(network, quoteVault, baseVault, 30);

    const ticketQuoteRaw = parseQuoteDisplayToRaw(req.body?.ticketQuoteDisplay ?? '0.5', sample.quote_decimals);
    const evaluation = evaluateLiveWatchSeries({
      samples: history,
      ticketQuoteRaw,
      feeBps,
      mevHaircutBps,
      sampleIntervalSeconds: 10,
      stableSeconds: 30,
    });

    res.json({ ok: true, poll, evaluation });
  });

  app.post('/api/solana/watch/history', (req, res) => {
    const network = req.body?.network === 'devnet' ? 'devnet' : 'mainnet-beta';
    const quoteVault = String(req.body?.quoteVault || '').trim();
    const baseVault = String(req.body?.baseVault || '').trim();
    const feeBps = Number.isInteger(req.body?.feeBps) && req.body.feeBps >= 0 && req.body.feeBps <= 1000 ? req.body.feeBps : 25;
    const mevHaircutBps = Number.isInteger(req.body?.mevHaircutBps) && req.body.mevHaircutBps >= 0 && req.body.mevHaircutBps <= 2000 ? req.body.mevHaircutBps : 50;

    if (!quoteVault || !baseVault) {
      res.status(400).json({ ok: false, error: 'quoteVault and baseVault are required.' });
      return;
    }

    const history = store.getObservedSnapshots(network, quoteVault, baseVault, 30);
    if (history.length === 0) {
      res.json({ ok: true, evaluation: null, snapshots: 0 });
      return;
    }
    const qDec = history[history.length - 1].quote_decimals ?? 9;
    const ticketQuoteRaw = parseQuoteDisplayToRaw(req.body?.ticketQuoteDisplay ?? '0.5', qDec);
    const evaluation = evaluateLiveWatchSeries({
      samples: history,
      ticketQuoteRaw,
      feeBps,
      mevHaircutBps,
      sampleIntervalSeconds: 10,
      stableSeconds: 30,
    });
    res.json({ ok: true, evaluation, snapshots: history.length });
  });

  app.post('/api/solana/watch/reset', (req, res) => {
    const network = req.body?.network === 'devnet' ? 'devnet' : 'mainnet-beta';
    const quoteVault = String(req.body?.quoteVault || '').trim();
    const baseVault = String(req.body?.baseVault || '').trim();
    if (quoteVault && baseVault) {
      store.clearObservedSnapshots(network, quoteVault, baseVault);
    } else {
      store.clearObservedSnapshots();
    }
    res.json({ ok: true });
  });

  app.post('/api/solana/migration/discover', async (req, res) => {
    const network = req.body?.network === 'devnet' ? 'devnet' : 'mainnet-beta';
    const rpcUrl = typeof req.body?.rpcUrl === 'string' ? req.body.rpcUrl : undefined;
    const out = await discoverRecentMigration({ network, rpcUrl });
    if (out.ok && out.migration) {
      store.saveObservedMigration(out.migration);
    }
    res.json(out);
  });

  app.post('/api/solana/migration/decode', async (req, res) => {
    const network = req.body?.network === 'devnet' ? 'devnet' : 'mainnet-beta';
    const signature = String(req.body?.signature || '');
    const rpcUrl = typeof req.body?.rpcUrl === 'string' ? req.body.rpcUrl : undefined;
    const out = await fetchAndDecodeMigration({ network, signature, rpcUrl });
    if (out.ok && out.migration) {
      store.saveObservedMigration(out.migration);
    }
    res.status(out.ok ? 200 : 400).json(out);
  });

  // Persistent OBSERVED paper ledger & live attribution endpoints (strictly isolated from FIXTURE)
  app.get('/api/observed/summary', (_req, res) => {
    res.json({
      migrations: store.getObservedMigrations(20),
      trades: store.getObservedPaperTrades(30),
      attribution: store.getObservedAttribution(),
    });
  });

  app.post('/api/observed/trade/open', async (req, res) => {
    if (!isLocalControlRequest(req)) {
      res.status(403).json({ ok: false, error: 'Control endpoint rejected external origin.' });
      return;
    }
    const network = req.body?.network === 'devnet' ? 'devnet' : 'mainnet-beta';
    const quoteVault = String(req.body?.quoteVault || '').trim();
    const baseVault = String(req.body?.baseVault || '').trim();
    const rpcUrl = typeof req.body?.rpcUrl === 'string' ? req.body.rpcUrl : undefined;
    const feeBps = Number.isInteger(req.body?.feeBps) && req.body.feeBps >= 0 && req.body.feeBps <= 1000 ? req.body.feeBps : 25;

    const poll = await pollLiveVaults({ network, quoteVault, baseVault, rpcUrl });
    if (!poll.ok || poll.slot === null || !poll.quote_reserve_raw || !poll.token_reserve_raw) {
      res.status(400).json({ ok: false, error: poll.error ?? 'Could not poll vaults for simulated entry.' });
      return;
    }
    const qRes = BigInt(poll.quote_reserve_raw);
    const tRes = BigInt(poll.token_reserve_raw);
    if (qRes <= 0n || tRes <= 0n) {
      res.status(400).json({ ok: false, error: 'Pool reserves are empty; simulated entry blocked.' });
      return;
    }

    const qDec = poll.quote_decimals ?? 9;
    const tDec = poll.base_decimals ?? 6;
    const entryQuoteRaw = parseQuoteDisplayToRaw(req.body?.ticketQuoteDisplay ?? '0.5', qDec);
    if (!entryQuoteRaw || entryQuoteRaw <= 0n) {
      res.status(400).json({ ok: false, error: 'Provide a positive simulated ticket size.' });
      return;
    }

    store.appendObservedSnapshot(network, {
      slot: poll.slot,
      observed_at: poll.observed_at,
      quote_reserve_raw: poll.quote_reserve_raw,
      token_reserve_raw: poll.token_reserve_raw,
      quote_decimals: qDec,
      token_decimals: tDec,
      quote_mint: poll.quote_mint,
      base_mint: poll.base_mint,
      quote_vault: quoteVault,
      base_vault: baseVault,
    });
    const history = store.getObservedSnapshots(network, quoteVault, baseVault, 30);
    const mevBps = Number.isInteger(req.body?.mevHaircutBps) && req.body.mevHaircutBps >= 0 && req.body.mevHaircutBps <= 2000 ? req.body.mevHaircutBps : 50;
    const evalState = evaluateLiveWatchSeries({ samples: history, ticketQuoteRaw: entryQuoteRaw, feeBps, mevHaircutBps: mevBps, sampleIntervalSeconds: 10, stableSeconds: 30 });

    const buy = simulateBuy({ quoteReserve: qRes, tokenReserve: tRes, feeBps }, entryQuoteRaw);
    const tradeId = `obs_tr_${Date.now()}`;
    store.openObservedPaperTrade({
      trade_id: tradeId,
      network,
      quote_vault: quoteVault,
      base_vault: baseVault,
      base_mint: poll.base_mint,
      quote_mint: poll.quote_mint,
      quote_decimals: qDec,
      token_decimals: tDec,
      status: 'OPEN',
      entry_slot: poll.slot,
      entry_at: poll.observed_at,
      entry_quote_raw: entryQuoteRaw.toString(),
      entry_tokens_raw: buy.swap.amountOut.toString(),
      entry_fee_bps: feeBps,
      depth_clock_passed_at_entry: evalState.depth_clock_passed,
      note: evalState.depth_clock_passed
        ? 'SIMULATED buy after live Depth Clock passed (not a real wallet fill).'
        : 'SIMULATED immediate buy before Depth Clock passed (for attribution comparison).',
    });

    res.json({
      ok: true,
      trade: store.getObservedPaperTradeById(tradeId),
      attribution: store.getObservedAttribution(),
    });
  });

  app.post('/api/observed/trade/close', async (req, res) => {
    if (!isLocalControlRequest(req)) {
      res.status(403).json({ ok: false, error: 'Control endpoint rejected external origin.' });
      return;
    }
    const tradeId = String(req.body?.tradeId || '').trim();
    const trade = store.getObservedPaperTradeById(tradeId);
    if (!trade) {
      res.status(404).json({ ok: false, error: 'Observed paper trade not found.' });
      return;
    }
    if (trade.status !== 'OPEN') {
      res.status(409).json({ ok: false, error: `Trade is already ${trade.status}.` });
      return;
    }

    const mevBps = Number.isInteger(req.body?.mevHaircutBps) && req.body.mevHaircutBps >= 0 && req.body.mevHaircutBps <= 2000 ? req.body.mevHaircutBps : 50;
    const rpcUrl = typeof req.body?.rpcUrl === 'string' && req.body.rpcUrl.trim().length > 0 ? req.body.rpcUrl.trim() : undefined;
    const poll = await pollLiveVaults({ network: trade.network, quoteVault: trade.quote_vault, baseVault: trade.base_vault, rpcUrl });
    const nowSec = Math.floor(Date.now() / 1000);

    if (!poll.ok || poll.slot === null || !poll.quote_reserve_raw || !poll.token_reserve_raw || BigInt(poll.quote_reserve_raw) <= 0n || BigInt(poll.token_reserve_raw) <= 0n) {
      // Honest trap handling: zero cash invented when exit route is empty or unavailable
      store.closeObservedPaperTrade({
        trade_id: trade.trade_id,
        status: 'EXIT_BLOCKED',
        exit_slot: poll.slot,
        exit_at: nowSec,
        exit_proceeds_raw: null,
        mev_haircut_raw: null,
        realized_pnl_raw: null,
        note: `EXIT_BLOCKED: ${poll.error ?? 'Pool reserves empty'}. Zero cash invented.`,
      });
      res.json({ ok: true, trade: store.getObservedPaperTradeById(tradeId), attribution: store.getObservedAttribution() });
      return;
    }

    const sell = simulateSell(
      { quoteReserve: BigInt(poll.quote_reserve_raw), tokenReserve: BigInt(poll.token_reserve_raw), feeBps: trade.entry_fee_bps },
      BigInt(trade.entry_tokens_raw)
    );
    const proceeds = sell.swap.amountOut;
    const haircut = proceeds > 0n ? (proceeds * BigInt(mevBps) + 9999n) / 10000n : 0n;
    const netProceeds = proceeds > haircut ? proceeds - haircut : 0n;
    const realizedPnl = netProceeds - BigInt(trade.entry_quote_raw);

    store.closeObservedPaperTrade({
      trade_id: trade.trade_id,
      status: 'CLOSED',
      exit_slot: poll.slot,
      exit_at: poll.observed_at,
      exit_proceeds_raw: netProceeds.toString(),
      mev_haircut_raw: haircut.toString(),
      realized_pnl_raw: realizedPnl.toString(),
      note: `SIMULATED exit at slot ${poll.slot} with ${trade.entry_fee_bps} bps fee + ${mevBps} bps MEV haircut.`,
    });

    res.json({ ok: true, trade: store.getObservedPaperTradeById(tradeId), attribution: store.getObservedAttribution() });
  });

  app.get('/api/observed/export', (_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename="solana_observed_ledger_export.json"');
    res.send(
      JSON.stringify(
        {
          exported_at: new Date().toISOString(),
          dataset_mode: 'OBSERVED',
          note: 'Strictly isolated from FIXTURE data. Simulated paper fills only; zero real wallet swaps.',
          attribution: store.getObservedAttribution(),
          migrations: store.getObservedMigrations(200),
          snapshots: store.getAllObservedSnapshots(500),
          paper_trades: store.getObservedPaperTrades(500),
        },
        null,
        2
      )
    );
  });

  app.get('/api/equities/presets', (_req, res) => {
    res.json({
      dataset: 'FIXTURE_PHASE_3',
      note: 'Deterministic isolated equities fixtures only — no live exchange feed or broker execution.',
      presets: Object.entries(EQUITY_FIXTURE_PRESETS).map(([venue, p]) => ({
        venue,
        label: p.label,
        symbol: p.identity.symbol,
        currency: p.identity.currency,
        default_quantity: p.quantity,
        default_timestamp: p.timestamp,
      })),
    });
  });

  app.post('/api/equities/simulate', (req, res) => {
    const venueRaw = String(req.body?.venue || 'NYSE').toUpperCase();
    if (venueRaw !== 'NYSE' && venueRaw !== 'NASDAQ' && venueRaw !== 'ASX') {
      res.status(400).json({ ok: false, error: 'Venue must be NYSE, NASDAQ, or ASX.' });
      return;
    }
    const venue = venueRaw as EquityVenue;
    const preset = EQUITY_FIXTURE_PRESETS[venue];
    const side = req.body?.side === 'sell' ? 'sell' : 'buy';
    const qtyNum = Number(req.body?.quantity);
    const quantity = Number.isFinite(qtyNum) && qtyNum > 0 && qtyNum <= 100000 ? Math.floor(qtyNum) : preset.quantity;
    const tradingStateRaw = String(req.body?.trading_state || preset.trading_state || 'NORMAL').toUpperCase();
    const allowedStates: VenueTradingState[] = ['NORMAL', 'LULD_HALT', 'OPENING_AUCTION', 'CLOSING_AUCTION'];
    const trading_state: VenueTradingState = allowedStates.includes(tradingStateRaw as VenueTradingState)
      ? (tradingStateRaw as VenueTradingState)
      : 'NORMAL';
    const applySplit = Boolean(req.body?.apply_split);
    const extendedHours = Boolean(req.body?.allow_extended_hours);
    const forceAfterHours = Boolean(req.body?.force_after_hours);

    const ts =
      forceAfterHours && venue !== 'ASX'
        ? 1781643600 // Tue 17:00 EDT (after-hours)
        : forceAfterHours && venue === 'ASX'
        ? 1781857800 // Fri 18:30 AEST (closed)
        : preset.timestamp;

    const result = simulateEquitiesOrder({
      ...preset,
      timestamp: ts,
      side,
      quantity,
      trading_state,
      split_ratio: applySplit ? { new_shares: 2, old_shares: 1 } : undefined,
      allow_extended_hours: extendedHours,
    });
    res.json({ ok: true, result });
  });

  app.post('/api/clmm/simulate', (req, res) => {
    const scenarioRaw = String(req.body?.scenario || 'cross_two_ranges');
    const allowed: ClmmScenarioId[] = ['cross_two_ranges', 'out_of_range_fee', 'zero_liquidity_gap_exit'];
    const scenario: ClmmScenarioId = allowed.includes(scenarioRaw as ClmmScenarioId)
      ? (scenarioRaw as ClmmScenarioId)
      : 'cross_two_ranges';
    const feeRaw = Number(req.body?.fee_bps);
    const feeBps = Number.isInteger(feeRaw) && feeRaw >= 0 && feeRaw <= 1000 ? feeRaw : 30;
    const result = runClmmScenario(scenario, feeBps);
    res.json({ ok: true, result });
  });

  app.get('/api/export', (_req, res) => {
    const snap = buildEngineSnapshot();
    res.setHeader('Content-Type', 'application/json');
    res.setHeader('Content-Disposition', 'attachment; filename="solana_intelligence_v2_export.json"');
    res.send(
      JSON.stringify(
        {
          exported_at: new Date().toISOString(),
          dataset_mode: snap.dataset_mode,
          active_policy: snap.active_policy,
          rejected_launches: snap.handoff.rejected_lookalikes,
          unresolved_exits: snap.positions.filter((p) => p.status === 'EXIT_BLOCKED'),
          events: store.getEvents(),
          decisions: store.getDecisions(),
          corrections: snap.corrections,
          attribution: snap.attribution,
          fixture_report: store.getLatestFixtureReport(),
        },
        null,
        2
      )
    );
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Solana Intelligence Engine V2 listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
