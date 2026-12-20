-- Solana Intelligence Engine V3.1 — Structural Safety Upgrades
-- Enforces one-open-ticket-per-mint at the SQLite level, adds durable order lifecycle state machine,
-- and separates locked_budget_quote from realized daily_loss_used to prevent double-charging.

CREATE UNIQUE INDEX IF NOT EXISTS idx_one_open_position_per_mint
  ON paper_positions(mint)
  WHERE status IN ('OPEN', 'EXIT_BLOCKED');

CREATE TABLE IF NOT EXISTS paper_orders (
  order_id TEXT PRIMARY KEY,
  decision_id TEXT NOT NULL UNIQUE,
  execution_id TEXT UNIQUE,
  mint TEXT NOT NULL,
  pool TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN (
    'PROPOSED',
    'VALIDATED',
    'RESERVED',
    'RECHECK_PENDING',
    'MISSED',
    'OPEN',
    'EXIT_PENDING',
    'CLOSED',
    'EXIT_BLOCKED'
  )),
  input_quote_raw TEXT NOT NULL,
  token_min_raw TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_paper_orders_mint_state ON paper_orders(mint, state);

CREATE TABLE IF NOT EXISTS dependency_edges (
  parent_id TEXT NOT NULL,
  child_id TEXT NOT NULL,
  edge_type TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  PRIMARY KEY (parent_id, child_id)
);
