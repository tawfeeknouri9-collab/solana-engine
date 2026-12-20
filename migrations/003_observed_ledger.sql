-- Step 3: Persistent OBSERVED ledger (strictly isolated from FIXTURE tables)
-- Zero private keys, zero wallet signing, simulated paper fills only.

CREATE TABLE IF NOT EXISTS observed_migrations (
  signature TEXT PRIMARY KEY,
  network TEXT NOT NULL,
  verdict TEXT NOT NULL,
  slot INTEGER,
  block_time INTEGER,
  destination_amm TEXT NOT NULL,
  destination_pool_authority TEXT,
  base_mint TEXT,
  quote_mint TEXT,
  base_vault TEXT,
  quote_vault TEXT,
  base_decimals INTEGER,
  quote_decimals INTEGER,
  base_reserve_raw TEXT,
  quote_reserve_raw TEXT,
  curve_post_base_raw TEXT,
  token_program TEXT NOT NULL,
  warnings_json TEXT NOT NULL,
  reason TEXT NOT NULL,
  observed_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS observed_vault_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  network TEXT NOT NULL,
  quote_vault TEXT NOT NULL,
  base_vault TEXT NOT NULL,
  slot INTEGER NOT NULL,
  observed_at INTEGER NOT NULL,
  quote_reserve_raw TEXT NOT NULL,
  token_reserve_raw TEXT NOT NULL,
  quote_decimals INTEGER NOT NULL,
  token_decimals INTEGER NOT NULL,
  quote_mint TEXT,
  base_mint TEXT
);

CREATE INDEX IF NOT EXISTS idx_obs_snaps_pool
  ON observed_vault_snapshots(network, quote_vault, base_vault, id DESC);

CREATE TABLE IF NOT EXISTS observed_paper_trades (
  trade_id TEXT PRIMARY KEY,
  network TEXT NOT NULL,
  quote_vault TEXT NOT NULL,
  base_vault TEXT NOT NULL,
  base_mint TEXT,
  quote_mint TEXT,
  quote_decimals INTEGER NOT NULL,
  token_decimals INTEGER NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('OPEN', 'CLOSED', 'EXIT_BLOCKED')),
  entry_slot INTEGER NOT NULL,
  entry_at INTEGER NOT NULL,
  entry_quote_raw TEXT NOT NULL,
  entry_tokens_raw TEXT NOT NULL,
  entry_fee_bps INTEGER NOT NULL,
  depth_clock_passed_at_entry INTEGER NOT NULL DEFAULT 0,
  exit_slot INTEGER,
  exit_at INTEGER,
  exit_proceeds_raw TEXT,
  mev_haircut_raw TEXT,
  realized_pnl_raw TEXT,
  note TEXT
);
