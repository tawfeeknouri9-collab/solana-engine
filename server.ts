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
import { discoverRecentCpmmTarget, inspectSolanaReadOnly } from './src/engine/solanaAdapter';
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
