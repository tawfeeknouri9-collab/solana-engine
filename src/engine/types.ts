export type CommitmentLevel = 'processed' | 'confirmed' | 'finalized';

export type DatasetKind = 'FIXTURE' | 'OBSERVED';

export type AgentName =
  | 'HANDOFF_TRACER'
  | 'RESERVE_KEEPER'
  | 'ROUTE_CARTOGRAPHER'
  | 'DEPTH_CLOCK'
  | 'ROUNDTRIP_LAB'
  | 'POSITION_DISPATCHER'
  | 'POLICY_ENGINE'
  | 'DATA_QUALITY_MONITOR'
  | 'ATTRIBUTION_ENGINE';

export type ObservationState =
  | 'STABLE'
  | 'STRESSED'
  | 'BLOCKED'
  | 'PROVISIONAL'
  | 'INVALIDATED';

export type ControlMode = 'RUNNING' | 'PAUSED' | 'FLAT' | 'HALTED';

export type HandoffStatus =
  | 'CURVE_ACTIVE'
  | 'MIGRATION_SEEN'
  | 'POOL_LINKED'
  | 'UNRESOLVED';

export type PoolAdapterType = 'CONSTANT_PRODUCT_V1' | 'CLMM_UNSUPPORTED' | 'UNKNOWN_ADAPTER';

export type FeeModel = 'RETAINED_IN_INPUT' | 'EXTERNAL_VAULT' | 'SPLIT_LP_PROTOCOL';

export type AccountingConfidence = 'RECONCILED' | 'PARTIALLY_RECONCILED' | 'UNKNOWN' | 'FAILED';

export type OrderLifecycleState =
  | 'PROPOSED'
  | 'VALIDATED'
  | 'RESERVED'
  | 'RECHECK_PENDING'
  | 'MISSED'
  | 'OPEN'
  | 'EXIT_PENDING'
  | 'CLOSED'
  | 'EXIT_BLOCKED';

export type FixtureGate = 'PHASE_1_SOLANA' | 'PHASE_2_REPLAY' | 'PHASE_3_EQUITIES';

export type PolicyPrecedenceScope = 'global' | 'market' | 'instrument' | 'emergency';

export interface EventEnvelope {
  event_id: string;
  slot: number;
  block_id: string;
  signature: string;
  instruction_path: string;
  program: string;
  mint: string;
  pool: string;
  source: string;
  commitment: CommitmentLevel;
  chain_time: number;
  received_at: number;
  decoded_at: number;
  available_at: number;
  raw_hash: string;
  decoder_version: string;
  event_type:
    | 'CURVE_SWAP'
    | 'MIGRATION_INIT'
    | 'POOL_CREATE'
    | 'POOL_FUND'
    | 'FIRST_SWAP'
    | 'RESERVE_SNAPSHOT'
    | 'DEPOSIT'
    | 'WITHDRAWAL'
    | 'SWAP_BUY'
    | 'SWAP_SELL'
    | 'PROTOCOL_FEE'
    | 'UNRELATED_TRANSFER'
    | 'ROUTE_QUOTE'
    | 'DEPTH_PROBE'
    | 'BLOCK_RETRACTION'
    | 'LOOKALIKE_POOL';
  dataset: DatasetKind;
  status: ObservationState;
  invalidated_by?: string | null;
  payload: Record<string, unknown>;
}

export interface DecisionRecord {
  decision_id: string;
  event_id: string;
  agent: AgentName;
  decision_type: string;
  outcome: string;
  mint: string;
  pool: string;
  policy_version: string;
  decoder_version: string;
  parent_ids: string[];
  decision_time: number;
  available_at: number;
  snapshot_hash?: string | null;
  reason_code?: string | null;
  reason_summary: string;
  threshold_label?: string | null;
  raw_evidence: Record<string, unknown>;
  is_superseded: boolean;
  correction_id?: string | null;
  dataset: DatasetKind;
}

export interface PolicyConfig {
  policy_version: string;
  schema_version: '2.0.0';
  token_mint: string | null;
  activation_time: string;
  network: 'mainnet-beta' | 'devnet' | 'fixture';
  adapter: PoolAdapterType;
  min_commitment: CommitmentLevel;
  require_backup: boolean;
  stable_seconds: number;
  min_samples: number;
  max_gap_seconds: number;
  sample_interval_seconds: number;
  exit_interval_seconds: number;
  max_hold_seconds: number;
  min_ticket_quote: string;
  max_ticket_quote: string;
  ticket_grid_steps: number;
  max_loss_quote: string;
  max_loss_bps: number;
  daily_loss_budget_quote: string;
  shock_units_token: string;
  remove_bps: number;
  fee_bps: number;
  entry_network_cost_quote: string;
  exit_network_cost_quote: string;
  nonrecoverable_account_cost_quote: string;
  refundable_rent_quote: string;
  paper_latency_ms: number;
  material_withdrawal_bps: number;
  supported_programs: string[];
  max_quote_age_seconds: number;
  fee_model: FeeModel;
  mev_slippage_haircut_bps: number;
  exit_retry_delay_seconds: number;
  synthetic_fixture_mode: boolean;
  block_all_on_exit_blocked: boolean;
  policy_precedence_scope: PolicyPrecedenceScope;
}

export interface PoolSnapshot {
  pool: string;
  mint: string;
  quote_mint: string;
  adapter: PoolAdapterType;
  slot: number;
  block_id: string;
  timestamp: number;
  quote_decimals: number;
  token_decimals: number;
  quote_reserve_raw: bigint;
  token_reserve_raw: bigint;
  raw_vault_quote: bigint;
  raw_vault_token: bigint;
  separate_fee_quote: bigint;
  fee_bps: number;
  snapshot_hash: string;
  has_transfer_hook: boolean;
  fee_schedule_known: boolean;
  mint_authority_active: boolean;
  freeze_authority_active: boolean;
}

export interface ReserveDelta {
  event_id: string;
  kind: 'SEED' | 'DEPOSIT' | 'SWAP_IN' | 'WITHDRAWAL' | 'SWAP_OUT' | 'PROTOCOL_FEE' | 'UNRELATED_TRANSFER';
  quote_delta_raw: bigint;
  token_delta_raw: bigint;
  fee_quote_raw: bigint;
  slot: number;
  timestamp: number;
  label: string;
}

export interface WaterfallRow {
  label: string;
  kind: ReserveDelta['kind'] | 'RECONCILED' | 'OBSERVED' | 'GAP';
  delta_quote: string;
  running_quote: string;
  event_id?: string;
}

export interface ReserveReconciliationResult {
  pool: string;
  status: 'OK' | 'INVENTORY_GAP' | 'UNSUPPORTED' | 'DECIMAL_MISMATCH';
  expected_quote_raw: string;
  observed_quote_raw: string;
  gap_quote_raw: string;
  expected_token_raw: string;
  observed_token_raw: string;
  gap_token_raw: string;
  pricing_quote_raw: string;
  raw_vault_quote: string;
  separate_fees_quote: string;
  waterfall: WaterfallRow[];
  material_withdrawal_detected: boolean;
  withdrawal_bps: number;
  accounting_confidence: AccountingConfidence;
  fee_model: FeeModel;
  entries_allowed: boolean;
  exits_allowed: boolean;
  reason: string;
  threshold: string;
}

export interface RouteLeg {
  market_address: string;
  vault_in: string;
  vault_out: string;
  input_asset: string;
  output_asset: string;
  pool_id: string;
}

export interface RouteQuote {
  route_id: string;
  provider: string;
  slot: number;
  timestamp: number;
  quote_age_seconds: number;
  input_token_raw: string;
  quoted_output_quote_raw: string;
  min_output_quote_raw: string;
  fee_included: boolean;
  legs: RouteLeg[];
  is_split: boolean;
  provider_responded: boolean;
}

export interface RouteAnalysisResult {
  status: 'BACKUP_AVAILABLE' | 'SINGLE_POOL' | 'NO_BACKUP' | 'UNKNOWN';
  unique_liquidity_sources: number;
  collapsed_duplicate_count: number;
  unique_routes: Array<{
    fingerprint: string;
    pool_ids: string[];
    providers: string[];
    quoted_output_raw: string;
    min_output_raw: string;
    quote_age_seconds: number;
    is_split: boolean;
    depends_on_destination: boolean;
    legs: RouteLeg[];
  }>;
  best_backup_net_proceeds_raw: string | null;
  backup_passed: boolean;
  reason: string;
  threshold: string;
  removed_pool: string;
}

export interface DepthObservation {
  observation_id: string;
  source_update_id: string;
  timestamp: number;
  slot: number;
  probe_size_quote_raw: string;
  depth_quote_raw: string;
  estimated_sell_proceeds_raw: string;
  quote_age_seconds: number;
  reconciled: boolean;
  sell_probe_ok: boolean;
  pool_linked: boolean;
  material_withdrawal: boolean;
  stale_source: boolean;
}

export interface DepthClockEvent {
  timestamp: number;
  source_update_id: string;
  probe_size_quote_raw: string;
  proceeds_raw: string;
  status: 'COUNTED' | 'DUPLICATE_IGNORED' | 'RESET' | 'GAP_RESET' | 'PASSED';
  streak_seconds: number;
  distinct_samples: number;
  remaining_seconds: number;
  reset_reason: string | null;
  previous_streak_seconds: number;
}

export interface DepthClockResult {
  passed: boolean;
  first_eligible_time: number | null;
  frozen_probe_size_raw: string;
  current_streak_seconds: number;
  distinct_samples: number;
  remaining_seconds: number;
  max_decline_quote_raw: string;
  recovery_seconds: number | null;
  recovery_status: 'NONE' | 'RECOVERED' | 'OPEN';
  reset_count: number;
  last_reset_reason: string | null;
  timeline: DepthClockEvent[];
  threshold: string;
}

export interface StressCaseResult {
  case_id: 'IMMEDIATE' | 'SHOCK_UNLOAD' | 'LP_REMOVAL' | 'BACKUP_EXIT';
  label: string;
  input_quote_raw: string;
  tokens_bought_raw: string;
  sell_proceeds_raw: string;
  mev_haircut_quote_raw: string;
  total_costs_quote_raw: string;
  net_proceeds_raw: string;
  loss_quote_raw: string;
  loss_bps: number;
  priceable: boolean;
  passed_loss_quote: boolean;
  passed_loss_bps: boolean;
  passed_daily_budget: boolean;
  passed: boolean;
  failed_inequality: string | null;
  post_buy_quote_raw: string;
  post_buy_token_raw: string;
}

export interface RoundtripEvaluation {
  size_quote_raw: string;
  tokens_bought_raw: string;
  token_min_raw: string;
  post_buy_quote_raw: string;
  post_buy_token_raw: string;
  cases: StressCaseResult[];
  all_passed: boolean;
  failed_inequality: string | null;
}

export interface RoundtripLabResult {
  status: 'ACCEPT' | 'SKIP';
  selected_size_quote_raw: string | null;
  token_min_raw: string | null;
  evaluations: RoundtripEvaluation[];
  failed_inequality: string | null;
  reason: string;
  threshold: string;
  refundable_rent_separate_raw: string;
  snapshot_hash: string;
}

export interface SignedDecisionIntent {
  decision_id: string;
  mint: string;
  pool: string;
  snapshot_hash: string;
  input_quote_raw: string;
  token_min_raw: string;
  expiry_time: number;
  policy_version: string;
  created_at: number;
  superseded?: boolean;
}

export interface PaperPositionView {
  position_id: string;
  decision_id: string;
  mint: string;
  pool: string;
  status: 'OPEN' | 'CLOSED' | 'EXIT_BLOCKED';
  qty_token_raw: string;
  cost_basis_quote_raw: string;
  entry_fees_quote_raw: string;
  exit_proceeds_quote_raw: string | null;
  exit_fees_quote_raw: string | null;
  realized_pnl_quote_raw: string | null;
  opened_at: number;
  closed_at: number | null;
  blocked_reason: string | null;
  policy_version: string;
  dataset: DatasetKind;
}

export interface AttributionSummary {
  first_possible_buy_at: number | null;
  first_eligible_ticket_at: number | null;
  first_simulated_entry_at: number | null;
  first_simulated_exit_at: number | null;
  wait_elapsed_seconds: number | null;
  comparison: {
    first_possible_buy: {
      elapsed_s: number | null;
      rejected: number;
      missed_fills: number;
      exit_failures: number;
      net_result_quote: string;
      unavailable: number;
    };
    first_eligible_ticket: {
      elapsed_s: number | null;
      rejected: number;
      missed_fills: number;
      exit_failures: number;
      net_result_quote: string;
      unavailable: number;
    };
  };
  gross_pnl_quote: string;
  net_pnl_quote: string;
  win_rate: { numerator: number; denominator: number; pct: number | null };
  avg_win_quote: string | null;
  avg_loss_quote: string | null;
  profit_factor: number | null;
  max_drawdown_quote: string;
  exit_failure_rate: { numerator: number; denominator: number; pct: number | null };
  missed_fills: { numerator: number; denominator: number; pct: number | null };
  rejected_opportunities: { numerator: number; denominator: number; pct: number | null };
  strategy_losses_quote: string;
  feed_infra_losses_quote: string;
  unavailable_outcomes: number;
}

export interface FixtureCheckResult {
  id: string;
  title: string;
  category: string;
  gate: FixtureGate;
  critical: boolean;
  passed: boolean;
  expected: string;
  actual: string;
  evidence: Record<string, unknown>;
}

export interface FixtureReport {
  report_id: string;
  run_at: string;
  total_tests: number;
  passed_tests: number;
  failed_tests: number;
  all_critical_passed: boolean;
  gate_summary: {
    phase_1_solana: { passed: number; total: number; ok: boolean };
    phase_2_replay: { passed: number; total: number; ok: boolean };
    phase_3_equities: { passed: number; total: number; ok: boolean };
  };
  results: FixtureCheckResult[];
  sample_accepted_ticket: Record<string, unknown>;
  sample_blocked_exit: Record<string, unknown>;
}
