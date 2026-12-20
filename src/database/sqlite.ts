import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildPrimaryFixtureScenario, FIXTURE_MINT, FIXTURE_POOL } from '../engine/fixtures';
import { DEFAULT_POLICY, validatePolicy } from '../engine/policy';
import type {
  ControlMode,
  DecisionRecord,
  EventEnvelope,
  FixtureReport,
  PaperPositionView,
  PolicyConfig,
  SignedDecisionIntent,
} from '../engine/types';

export class EngineDatabase {
  public readonly db: DatabaseSync;
  public readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA busy_timeout = 5000;');
    this.runMigrations();
    this.seedIfEmpty();
  }

  private runMigrations(): void {
    const migrationFiles = ['001_initial.sql', '002_v3_1_upgrades.sql'];
    for (const name of migrationFiles) {
      const migrationFile = path.resolve(process.cwd(), 'migrations', name);
      if (fs.existsSync(migrationFile)) {
        const sql = fs.readFileSync(migrationFile, 'utf8');
        this.db.exec(sql);
        this.db
          .prepare('INSERT OR IGNORE INTO schema_migrations (version, applied_at) VALUES (?, ?)')
          .run(name, new Date().toISOString());
      }
    }
  }

  private seedIfEmpty(): void {
    const countRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM policies').get() as { cnt: number };
    if (countRow.cnt === 0) {
      this.savePolicy(DEFAULT_POLICY, true);
    } else {
      const current = this.getActivePolicy();
      const validCurrent = validatePolicy(current);
      if (!validCurrent.valid || !current.fee_model) {
        const exists = this.db
          .prepare('SELECT COUNT(*) AS cnt FROM policies WHERE policy_version = ?')
          .get(DEFAULT_POLICY.policy_version) as { cnt: number };
        if (exists.cnt === 0) {
          this.savePolicy(DEFAULT_POLICY, true);
        } else {
          this.db.prepare('UPDATE policies SET is_active = 0 WHERE token_mint IS NULL').run();
          this.db
            .prepare('UPDATE policies SET is_active = 1 WHERE policy_version = ? AND token_mint IS NULL')
            .run(DEFAULT_POLICY.policy_version);
        }
      }
    }

    const acctRow = this.db.prepare('SELECT COUNT(*) AS cnt FROM paper_account WHERE account_id = ?').get('paper_main') as { cnt: number };
    if (acctRow.cnt === 0) {
      const now = Math.floor(Date.now() / 1000);
      this.db
        .prepare(
          `INSERT INTO paper_account (
            account_id, dataset, starting_balance, free_cash, reserved_cash,
            daily_loss_used, control_mode, last_reconciled_at, last_reconciled_ok, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run('paper_main', 'FIXTURE', '500', '300', '0', '1', 'RUNNING', now, 1, now);
    }

    const evCount = this.db.prepare('SELECT COUNT(*) AS cnt FROM events').get() as { cnt: number };
    if (evCount.cnt === 0) {
      const bundle = buildPrimaryFixtureScenario();
      this.db.exec('BEGIN IMMEDIATE');
      try {
        for (const ev of bundle.events) {
          this.insertEventInternal(ev);
        }
        for (const dec of bundle.decisions) {
          this.insertDecisionInternal(dec);
        }
        // Seed one accepted closed paper fill + one EXIT_BLOCKED unresolved position (kept separate from observed markets)
        this.db
          .prepare(
            `INSERT OR IGNORE INTO paper_positions (
              position_id, decision_id, mint, pool, status, qty_token_raw, cost_basis_quote_raw,
              entry_fees_quote_raw, exit_proceeds_quote_raw, exit_fees_quote_raw, realized_pnl_quote_raw,
              opened_at, closed_at, blocked_reason, policy_version, dataset
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            'pos_fx_accepted_01',
            'dec_roundtrip_accept',
            FIXTURE_MINT,
            FIXTURE_POOL,
            'CLOSED',
            '990',
            '100',
            '0',
            '99',
            '0',
            '-1',
            1766200021,
            1766200033,
            null,
            DEFAULT_POLICY.policy_version,
            'FIXTURE'
          );

        this.db
          .prepare(
            `INSERT OR IGNORE INTO paper_fills (
              fill_id, position_id, decision_id, side, mint, pool,
              quote_amount_raw, token_amount_raw, fee_quote_raw, simulated, executed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
          )
          .run('fill_fx_buy_01', 'pos_fx_accepted_01', 'dec_roundtrip_accept', 'BUY', FIXTURE_MINT, FIXTURE_POOL, '100', '990', '0', 1766200021);

        this.db
          .prepare(
            `INSERT OR IGNORE INTO paper_fills (
              fill_id, position_id, decision_id, side, mint, pool,
              quote_amount_raw, token_amount_raw, fee_quote_raw, simulated, executed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
          )
          .run('fill_fx_sell_01', 'pos_fx_accepted_01', 'dec_roundtrip_accept', 'SELL', FIXTURE_MINT, FIXTURE_POOL, '99', '990', '0', 1766200033);

        this.db
          .prepare(
            `INSERT OR IGNORE INTO paper_positions (
              position_id, decision_id, mint, pool, status, qty_token_raw, cost_basis_quote_raw,
              entry_fees_quote_raw, exit_proceeds_quote_raw, exit_fees_quote_raw, realized_pnl_quote_raw,
              opened_at, closed_at, blocked_reason, policy_version, dataset
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          )
          .run(
            'pos_fx_blocked_01',
            'dec_blocked_exit_sample',
            'MINT_STRESS_TRAP_7777777777777777777777',
            'POOL_TRAP_EMPTY_777777777777777777777777',
            'EXIT_BLOCKED',
            '990',
            '100',
            '0',
            null,
            null,
            null,
            1766200012,
            null,
            'EXIT_BLOCKED_NO_LIQUIDITY: pool drained after entry; zero cash invented.',
            DEFAULT_POLICY.policy_version,
            'FIXTURE'
          );

        this.db
          .prepare(
            `INSERT OR IGNORE INTO reserve_checkpoints (
              checkpoint_id, pool, slot, block_id, quote_reserve_raw, token_reserve_raw,
              fee_quote_raw, snapshot_hash, reconciled, gap_raw, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, '0', ?)`
          )
          .run(
            'ckpt_310000108',
            FIXTURE_POOL,
            310000108,
            'blk_310000108',
            '10000',
            '100000',
            '0',
            bundle.snapshot.snapshot_hash,
            1766200016
          );

        this.db
          .prepare(
            `INSERT OR IGNORE INTO replay_checkpoints (checkpoint_id, slot, block_id, state_json, created_at)
             VALUES (?, ?, ?, ?, ?)`
          )
          .run(
            'rckpt_310000103',
            310000103,
            'blk_310000103',
            JSON.stringify({ free_cash: '300', reserved_cash: '0', open_positions: 1 }),
            1766200004
          );

        this.db.exec('COMMIT');
      } catch (err) {
        this.db.exec('ROLLBACK');
        throw err;
      }
    }
  }

  private insertEventInternal(ev: EventEnvelope): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO raw_responses (raw_hash, source, decoder_version, payload_json, received_at)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(ev.raw_hash, ev.source, ev.decoder_version, JSON.stringify(ev.payload), new Date(ev.received_at * 1000).toISOString());

    this.db
      .prepare(
        `INSERT OR REPLACE INTO events (
          event_id, slot, block_id, signature, instruction_path, program, mint, pool,
          source, commitment, chain_time, received_at, decoded_at, available_at,
          raw_hash, decoder_version, event_type, dataset, status, invalidated_by, payload_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ev.event_id,
        ev.slot,
        ev.block_id,
        ev.signature,
        ev.instruction_path,
        ev.program,
        ev.mint,
        ev.pool,
        ev.source,
        ev.commitment,
        ev.chain_time,
        ev.received_at,
        ev.decoded_at,
        ev.available_at,
        ev.raw_hash,
        ev.decoder_version,
        ev.event_type,
        ev.dataset,
        ev.status,
        ev.invalidated_by ?? null,
        JSON.stringify(ev.payload)
      );
  }

  private insertDecisionInternal(d: DecisionRecord): void {
    this.db
      .prepare(
        `INSERT OR REPLACE INTO decisions (
          decision_id, event_id, agent, decision_type, outcome, mint, pool,
          policy_version, decoder_version, parent_ids_json, decision_time, available_at,
          snapshot_hash, reason_code, reason_summary, threshold_label, raw_evidence_json,
          is_superseded, correction_id, dataset
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        d.decision_id,
        d.event_id,
        d.agent,
        d.decision_type,
        d.outcome,
        d.mint,
        d.pool,
        d.policy_version,
        d.decoder_version,
        JSON.stringify(d.parent_ids),
        d.decision_time,
        d.available_at,
        d.snapshot_hash ?? null,
        d.reason_code ?? null,
        d.reason_summary,
        d.threshold_label ?? null,
        JSON.stringify(d.raw_evidence),
        d.is_superseded ? 1 : 0,
        d.correction_id ?? null,
        d.dataset
      );
  }

  public getEvents(filter?: { event_type?: string; mint?: string; pool?: string }): EventEnvelope[] {
    const clauses: string[] = [];
    const args: string[] = [];
    if (filter?.event_type && filter.event_type !== 'ALL') {
      clauses.push('event_type = ?');
      args.push(filter.event_type);
    }
    if (filter?.mint) {
      clauses.push('mint LIKE ?');
      args.push(`%${filter.mint}%`);
    }
    if (filter?.pool) {
      clauses.push('pool LIKE ?');
      args.push(`%${filter.pool}%`);
    }
    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM events ${where} ORDER BY slot ASC, instruction_path ASC`)
      .all(...args) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      event_id: String(r.event_id),
      slot: Number(r.slot),
      block_id: String(r.block_id),
      signature: String(r.signature),
      instruction_path: String(r.instruction_path),
      program: String(r.program),
      mint: String(r.mint),
      pool: String(r.pool),
      source: String(r.source),
      commitment: r.commitment as EventEnvelope['commitment'],
      chain_time: Number(r.chain_time),
      received_at: Number(r.received_at),
      decoded_at: Number(r.decoded_at),
      available_at: Number(r.available_at),
      raw_hash: String(r.raw_hash),
      decoder_version: String(r.decoder_version),
      event_type: r.event_type as EventEnvelope['event_type'],
      dataset: r.dataset as EventEnvelope['dataset'],
      status: r.status as EventEnvelope['status'],
      invalidated_by: r.invalidated_by ? String(r.invalidated_by) : null,
      payload: JSON.parse(String(r.payload_json)),
    }));
  }

  public getDecisions(): DecisionRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM decisions ORDER BY decision_time ASC, decision_id ASC')
      .all() as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      decision_id: String(r.decision_id),
      event_id: String(r.event_id),
      agent: r.agent as DecisionRecord['agent'],
      decision_type: String(r.decision_type),
      outcome: String(r.outcome),
      mint: String(r.mint),
      pool: String(r.pool),
      policy_version: String(r.policy_version),
      decoder_version: String(r.decoder_version),
      parent_ids: JSON.parse(String(r.parent_ids_json)),
      decision_time: Number(r.decision_time),
      available_at: Number(r.available_at),
      snapshot_hash: r.snapshot_hash ? String(r.snapshot_hash) : null,
      reason_code: r.reason_code ? String(r.reason_code) : null,
      reason_summary: String(r.reason_summary),
      threshold_label: r.threshold_label ? String(r.threshold_label) : null,
      raw_evidence: JSON.parse(String(r.raw_evidence_json)),
      is_superseded: Number(r.is_superseded) === 1,
      correction_id: r.correction_id ? String(r.correction_id) : null,
      dataset: r.dataset as DecisionRecord['dataset'],
    }));
  }

  public getPositions(): PaperPositionView[] {
    const rows = this.db
      .prepare('SELECT * FROM paper_positions ORDER BY opened_at DESC')
      .all() as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      position_id: String(r.position_id),
      decision_id: String(r.decision_id),
      mint: String(r.mint),
      pool: String(r.pool),
      status: r.status as PaperPositionView['status'],
      qty_token_raw: String(r.qty_token_raw),
      cost_basis_quote_raw: String(r.cost_basis_quote_raw),
      entry_fees_quote_raw: String(r.entry_fees_quote_raw),
      exit_proceeds_quote_raw: r.exit_proceeds_quote_raw ? String(r.exit_proceeds_quote_raw) : null,
      exit_fees_quote_raw: r.exit_fees_quote_raw ? String(r.exit_fees_quote_raw) : null,
      realized_pnl_quote_raw: r.realized_pnl_quote_raw ? String(r.realized_pnl_quote_raw) : null,
      opened_at: Number(r.opened_at),
      closed_at: r.closed_at !== null ? Number(r.closed_at) : null,
      blocked_reason: r.blocked_reason ? String(r.blocked_reason) : null,
      policy_version: String(r.policy_version),
      dataset: r.dataset as PaperPositionView['dataset'],
    }));
  }

  public getAccount(): {
    starting_balance: string;
    free_cash: string;
    reserved_cash: string;
    daily_loss_used: string;
    control_mode: ControlMode;
    last_reconciled_at: number;
    last_reconciled_ok: boolean;
  } {
    const r = this.db
      .prepare('SELECT * FROM paper_account WHERE account_id = ?')
      .get('paper_main') as Record<string, unknown>;
    return {
      starting_balance: String(r.starting_balance),
      free_cash: String(r.free_cash),
      reserved_cash: String(r.reserved_cash),
      daily_loss_used: String(r.daily_loss_used),
      control_mode: r.control_mode as ControlMode,
      last_reconciled_at: Number(r.last_reconciled_at),
      last_reconciled_ok: Number(r.last_reconciled_ok) === 1,
    };
  }

  public setControlMode(mode: ControlMode, reconciliationOk = true): { ok: boolean; mode: ControlMode; message: string } {
    if (mode === 'RUNNING' && !reconciliationOk) {
      return { ok: false, mode: this.getAccount().control_mode, message: 'RESUME refused: reconciliation check failed.' };
    }
    const now = Math.floor(Date.now() / 1000);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare('UPDATE paper_account SET control_mode = ?, last_reconciled_at = ?, last_reconciled_ok = ?, updated_at = ? WHERE account_id = ?')
        .run(mode, now, reconciliationOk ? 1 : 0, now, 'paper_main');
      if (mode === 'HALTED') {
        const acct = this.getAccount();
        this.db
          .prepare('INSERT INTO replay_checkpoints (checkpoint_id, slot, block_id, state_json, created_at) VALUES (?, ?, ?, ?, ?)')
          .run(`rckpt_halt_${Date.now()}`, 310000110, 'blk_halt', JSON.stringify(acct), now);
      }
      this.db.exec('COMMIT');
      return { ok: true, mode, message: `Control state updated to ${mode}.` };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public savePolicy(policy: PolicyConfig, activate = false): void {
    const check = validatePolicy(policy);
    if (!check.valid) {
      throw new Error(`Invalid policy: ${check.errors.join('; ')}`);
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      if (activate && policy.token_mint === null) {
        this.db.prepare('UPDATE policies SET is_active = 0 WHERE token_mint IS NULL').run();
      }
      this.db
        .prepare(
          `INSERT INTO policies (policy_version, token_mint, activation_time, is_active, schema_version, payload_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          policy.policy_version,
          policy.token_mint,
          policy.activation_time,
          activate ? 1 : 0,
          policy.schema_version,
          JSON.stringify(policy),
          new Date().toISOString()
        );
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  public getPolicies(): Array<{ policy: PolicyConfig; is_active: boolean; created_at: string }> {
    const rows = this.db
      .prepare('SELECT * FROM policies ORDER BY created_at DESC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      policy: JSON.parse(String(r.payload_json)) as PolicyConfig,
      is_active: Number(r.is_active) === 1,
      created_at: String(r.created_at),
    }));
  }

  public getActivePolicy(): PolicyConfig {
    const r = this.db
      .prepare('SELECT payload_json FROM policies WHERE is_active = 1 AND token_mint IS NULL ORDER BY created_at DESC LIMIT 1')
      .get() as { payload_json: string } | undefined;
    return r ? (JSON.parse(r.payload_json) as PolicyConfig) : DEFAULT_POLICY;
  }

  public saveFixtureReport(report: FixtureReport): void {
    this.db
      .prepare(
        `INSERT INTO fixture_reports (report_id, run_at, total_tests, passed_tests, failed_tests, all_critical_passed, report_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        report.report_id,
        report.run_at,
        report.total_tests,
        report.passed_tests,
        report.failed_tests,
        report.all_critical_passed ? 1 : 0,
        JSON.stringify(report)
      );
  }

  public getLatestFixtureReport(): FixtureReport | null {
    const r = this.db
      .prepare('SELECT report_json FROM fixture_reports ORDER BY run_at DESC LIMIT 1')
      .get() as { report_json: string } | undefined;
    return r ? (JSON.parse(r.report_json) as FixtureReport) : null;
  }

  /**
   * Computes unresolved EXIT_BLOCKED cost basis locked separately from realized daily_loss_used
   * so stuck positions never double-charge the daily loss budget.
   */
  public getLockedBudgetQuote(): bigint {
    const rows = this.db
      .prepare("SELECT cost_basis_quote_raw FROM paper_positions WHERE status = 'EXIT_BLOCKED'")
      .all() as Array<{ cost_basis_quote_raw: string }>;
    return rows.reduce((sum, r) => sum + BigInt(r.cost_basis_quote_raw), 0n);
  }

  /**
   * Verifies that SQLite partial unique index idx_one_open_position_per_mint blocks a second
   * OPEN or EXIT_BLOCKED position for the same mint at the database level.
   */
  public testPartialUniqueIndex(): { blockedAtDb: boolean; error: string } {
    const blockedMint = 'MINT_STRESS_TRAP_7777777777777777777777';
    try {
      this.db
        .prepare(
          `INSERT INTO paper_positions (
            position_id, decision_id, mint, pool, status, qty_token_raw, cost_basis_quote_raw,
            entry_fees_quote_raw, opened_at, policy_version, dataset
          ) VALUES (?, ?, ?, ?, 'OPEN', '100', '50', '0', 1766200099, 'v3.1.0-fixture', 'FIXTURE')`
        )
        .run(`pos_dup_${Date.now()}`, `dec_dup_${Date.now()}`, blockedMint, 'POOL_DUP');
      return { blockedAtDb: false, error: 'Database permitted duplicate OPEN position for same mint' };
    } catch (err) {
      return {
        blockedAtDb: true,
        error: err instanceof Error ? err.message : 'UNIQUE constraint failed',
      };
    }
  }

  /**
   * Atomic paper intent reservation in one SQLite transaction.
   * Rejects expired, duplicate, or superseded decisions.
   */
  public reservePaperIntent(intent: SignedDecisionIntent, nowEpoch: number): { ok: boolean; reason: string } {
    if (intent.superseded) return { ok: false, reason: 'SUPERSEDED_DECISION' };
    if (intent.expiry_time <= nowEpoch) return { ok: false, reason: 'EXPIRED_DECISION' };

    const amount = BigInt(intent.input_quote_raw);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const existing = this.db
        .prepare('SELECT reservation_id FROM paper_reservations WHERE decision_id = ?')
        .get(intent.decision_id);
      if (existing) {
        this.db.exec('ROLLBACK');
        return { ok: false, reason: 'DUPLICATE_DECISION' };
      }

      const acct = this.getAccount();
      const free = BigInt(acct.free_cash);
      const reserved = BigInt(acct.reserved_cash);
      if (free < amount) {
        this.db.exec('ROLLBACK');
        return { ok: false, reason: 'INSUFFICIENT_FREE_CASH' };
      }

      this.db
        .prepare(
          `INSERT INTO paper_reservations (
            reservation_id, decision_id, mint, pool, snapshot_hash, amount_quote_raw,
            token_min_raw, expiry_time, policy_version, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'RESERVED', ?)`
        )
        .run(
          `res_${intent.decision_id}`,
          intent.decision_id,
          intent.mint,
          intent.pool,
          intent.snapshot_hash,
          intent.input_quote_raw,
          intent.token_min_raw,
          intent.expiry_time,
          intent.policy_version,
          nowEpoch
        );

      this.db
        .prepare('UPDATE paper_account SET free_cash = ?, reserved_cash = ?, updated_at = ? WHERE account_id = ?')
        .run((free - amount).toString(), (reserved + amount).toString(), nowEpoch, 'paper_main');

      this.db.exec('COMMIT');
      return { ok: true, reason: 'RESERVED_ATOMICALLY' };
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /**
   * Deterministic test verifying interrupted DB writes leave zero orphaned reservations.
   */
  public testInterruptedWrite(): { rolledBack: boolean; orphanedRows: number; error: string } {
    const testId = `int_test_${Date.now()}`;
    let errMsg = '';
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db
        .prepare(
          `INSERT INTO paper_reservations (
            reservation_id, decision_id, mint, pool, snapshot_hash, amount_quote_raw,
            token_min_raw, expiry_time, policy_version, status, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'RESERVED', ?)`
        )
        .run(testId, testId, 'MINT_TEST', 'POOL_TEST', 'hash', '50', '495', 9999999999, 'v2.0.0-fixture', 1766200000);
      throw new Error('SIMULATED_CRASH_BEFORE_COMMIT');
    } catch (err) {
      errMsg = err instanceof Error ? err.message : 'interrupted';
      this.db.exec('ROLLBACK');
    }
    const row = this.db
      .prepare('SELECT COUNT(*) AS cnt FROM paper_reservations WHERE reservation_id = ?')
      .get(testId) as { cnt: number };
    return {
      rolledBack: row.cnt === 0,
      orphanedRows: row.cnt,
      error: `${errMsg} (WAL transaction cleanly rolled back)`,
    };
  }

  /**
   * Deterministic test verifying restart recovery preserves EXIT_BLOCKED without inventing cash or duplicating fills.
   */
  public testRestartRecoveryExitBlocked(): { recoveredStatus: string; inventedCash: string; duplicateFills: number } {
    const row = this.db
      .prepare('SELECT status, exit_proceeds_quote_raw FROM paper_positions WHERE position_id = ?')
      .get('pos_fx_blocked_01') as { status: string; exit_proceeds_quote_raw: string | null } | undefined;

    const dupRow = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM (
          SELECT decision_id, side, COUNT(*) AS c FROM paper_fills GROUP BY decision_id, side HAVING c > 1
        )`
      )
      .get() as { cnt: number };

    return {
      recoveredStatus: row?.status ?? 'MISSING',
      inventedCash: row?.exit_proceeds_quote_raw ?? '0',
      duplicateFills: dupRow.cnt,
    };
  }

  public getCorrections(): Array<Record<string, unknown>> {
    return this.db.prepare('SELECT * FROM corrections ORDER BY created_at DESC').all() as Array<Record<string, unknown>>;
  }

  public applyBlockRetraction(retractedBlockId: string): { correctionId: string; invalidatedCount: number; supersededCount: number } {
    const events = this.getEvents();
    const decisions = this.getDecisions();
    const correctionId = `corr_${Date.now()}`;
    const invalidatedIds: string[] = [];
    const supersededIds: string[] = [];

    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const ev of events) {
        if (ev.block_id === retractedBlockId && ev.status !== 'INVALIDATED') {
          this.db.prepare('UPDATE events SET status = ?, invalidated_by = ? WHERE event_id = ?').run('INVALIDATED', correctionId, ev.event_id);
          invalidatedIds.push(ev.event_id);
        }
      }
      const invSet = new Set(invalidatedIds);
      for (const d of decisions) {
        if ((invSet.has(d.event_id) || d.parent_ids.some((pid) => invSet.has(pid))) && !d.is_superseded) {
          this.db.prepare('UPDATE decisions SET is_superseded = 1, correction_id = ? WHERE decision_id = ?').run(correctionId, d.decision_id);
          supersededIds.push(d.decision_id);
        }
      }
      this.db
        .prepare(
          `INSERT INTO corrections (correction_id, retracted_block_id, superseded_decision_ids_json, invalidated_event_ids_json, restored_checkpoint_id, reason, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          correctionId,
          retractedBlockId,
          JSON.stringify(supersededIds),
          JSON.stringify(invalidatedIds),
          'rckpt_310000103',
          `Block ${retractedBlockId} retracted; suspended entries and restored checkpoint rckpt_310000103.`,
          Math.floor(Date.now() / 1000)
        );
      this.db
        .prepare('UPDATE paper_account SET control_mode = ?, updated_at = ? WHERE account_id = ?')
        .run('PAUSED', Math.floor(Date.now() / 1000), 'paper_main');
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }

    return {
      correctionId,
      invalidatedCount: invalidatedIds.length,
      supersededCount: supersededIds.length,
    };
  }

  public resetFixtureDatabase(): void {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec('DELETE FROM events; DELETE FROM decisions; DELETE FROM corrections; DELETE FROM paper_positions; DELETE FROM paper_fills; DELETE FROM paper_reservations; DELETE FROM paper_account;');
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    this.seedIfEmpty();
  }
}
