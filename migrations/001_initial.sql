-- Solana Intelligence Engine V2 — Initial Schema (SQLite WAL mode)
-- Keeps raw chain observations strictly isolated from simulated paper ledger activity.

CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS policies (
  policy_version TEXT PRIMARY KEY,
  token_mint TEXT,
  activation_time TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 0,
  schema_version TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS raw_responses (
  raw_hash TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  decoder_version TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  received_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  event_id TEXT PRIMARY KEY,
  slot INTEGER NOT NULL,
  block_id TEXT NOT NULL,
  signature TEXT NOT NULL,
  instruction_path TEXT NOT NULL,
  program TEXT NOT NULL,
  mint TEXT NOT NULL,
  pool TEXT NOT NULL,
  source TEXT NOT NULL,
  commitment TEXT NOT NULL,
  chain_time INTEGER NOT NULL,
  received_at INTEGER NOT NULL,
  decoded_at INTEGER NOT NULL,
  available_at INTEGER NOT NULL,
  raw_hash TEXT NOT NULL,
  decoder_version TEXT NOT NULL,
  event_type TEXT NOT NULL,
  dataset TEXT NOT NULL,
  status TEXT NOT NULL,
  invalidated_by TEXT,
  payload_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_events_slot ON events(slot, instruction_path);
CREATE INDEX IF NOT EXISTS idx_events_mint_pool ON events(mint, pool);
CREATE INDEX IF NOT EXISTS idx_events_dataset ON events(dataset, status);

CREATE TABLE IF NOT EXISTS decisions (
  decision_id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  agent TEXT NOT NULL,
  decision_type TEXT NOT NULL,
  outcome TEXT NOT NULL,
  mint TEXT NOT NULL,
  pool TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  decoder_version TEXT NOT NULL,
  parent_ids_json TEXT NOT NULL,
  decision_time INTEGER NOT NULL,
  available_at INTEGER NOT NULL,
  snapshot_hash TEXT,
  reason_code TEXT,
  reason_summary TEXT NOT NULL,
  threshold_label TEXT,
  raw_evidence_json TEXT NOT NULL,
  is_superseded INTEGER NOT NULL DEFAULT 0,
  correction_id TEXT,
  dataset TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_decisions_dataset ON decisions(dataset, agent, decision_time);

CREATE TABLE IF NOT EXISTS corrections (
  correction_id TEXT PRIMARY KEY,
  retracted_block_id TEXT NOT NULL,
  superseded_decision_ids_json TEXT NOT NULL,
  invalidated_event_ids_json TEXT NOT NULL,
  restored_checkpoint_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reserve_checkpoints (
  checkpoint_id TEXT PRIMARY KEY,
  pool TEXT NOT NULL,
  slot INTEGER NOT NULL,
  block_id TEXT NOT NULL,
  quote_reserve_raw TEXT NOT NULL,
  token_reserve_raw TEXT NOT NULL,
  fee_quote_raw TEXT NOT NULL,
  snapshot_hash TEXT NOT NULL,
  reconciled INTEGER NOT NULL,
  gap_raw TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS paper_account (
  account_id TEXT PRIMARY KEY,
  dataset TEXT NOT NULL,
  starting_balance TEXT NOT NULL,
  free_cash TEXT NOT NULL,
  reserved_cash TEXT NOT NULL,
  daily_loss_used TEXT NOT NULL,
  control_mode TEXT NOT NULL,
  last_reconciled_at INTEGER NOT NULL,
  last_reconciled_ok INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS paper_reservations (
  reservation_id TEXT PRIMARY KEY,
  decision_id TEXT NOT NULL UNIQUE,
  mint TEXT NOT NULL,
  pool TEXT NOT NULL,
  snapshot_hash TEXT NOT NULL,
  amount_quote_raw TEXT NOT NULL,
  token_min_raw TEXT NOT NULL,
  expiry_time INTEGER NOT NULL,
  policy_version TEXT NOT NULL,
  status TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  resolved_at INTEGER
);

CREATE TABLE IF NOT EXISTS paper_positions (
  position_id TEXT PRIMARY KEY,
  decision_id TEXT NOT NULL UNIQUE,
  mint TEXT NOT NULL,
  pool TEXT NOT NULL,
  status TEXT NOT NULL,
  qty_token_raw TEXT NOT NULL,
  cost_basis_quote_raw TEXT NOT NULL,
  entry_fees_quote_raw TEXT NOT NULL,
  exit_proceeds_quote_raw TEXT,
  exit_fees_quote_raw TEXT,
  realized_pnl_quote_raw TEXT,
  opened_at INTEGER NOT NULL,
  closed_at INTEGER,
  blocked_reason TEXT,
  policy_version TEXT NOT NULL,
  dataset TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS paper_fills (
  fill_id TEXT PRIMARY KEY,
  position_id TEXT NOT NULL,
  decision_id TEXT NOT NULL,
  side TEXT NOT NULL,
  mint TEXT NOT NULL,
  pool TEXT NOT NULL,
  quote_amount_raw TEXT NOT NULL,
  token_amount_raw TEXT NOT NULL,
  fee_quote_raw TEXT NOT NULL,
  simulated INTEGER NOT NULL DEFAULT 1,
  executed_at INTEGER NOT NULL,
  UNIQUE(decision_id, side)
);

CREATE TABLE IF NOT EXISTS exit_attempts (
  attempt_id TEXT PRIMARY KEY,
  position_id TEXT NOT NULL,
  route_id TEXT,
  proceeds_quote_raw TEXT,
  outcome TEXT NOT NULL,
  reason TEXT NOT NULL,
  attempted_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS replay_checkpoints (
  checkpoint_id TEXT PRIMARY KEY,
  slot INTEGER NOT NULL,
  block_id TEXT NOT NULL,
  state_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS fixture_reports (
  report_id TEXT PRIMARY KEY,
  run_at TEXT NOT NULL,
  total_tests INTEGER NOT NULL,
  passed_tests INTEGER NOT NULL,
  failed_tests INTEGER NOT NULL,
  all_critical_passed INTEGER NOT NULL,
  report_json TEXT NOT NULL
);
