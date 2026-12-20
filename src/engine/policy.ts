import type { CommitmentLevel, PolicyConfig } from './types';

export interface PolicyValidationResult {
  valid: boolean;
  errors: string[];
  policy?: PolicyConfig;
}

const REQUIRED_KEYS: Array<keyof PolicyConfig> = [
  'policy_version',
  'schema_version',
  'token_mint',
  'activation_time',
  'network',
  'adapter',
  'min_commitment',
  'require_backup',
  'stable_seconds',
  'min_samples',
  'max_gap_seconds',
  'sample_interval_seconds',
  'exit_interval_seconds',
  'max_hold_seconds',
  'min_ticket_quote',
  'max_ticket_quote',
  'ticket_grid_steps',
  'max_loss_quote',
  'max_loss_bps',
  'daily_loss_budget_quote',
  'shock_units_token',
  'remove_bps',
  'fee_bps',
  'entry_network_cost_quote',
  'exit_network_cost_quote',
  'nonrecoverable_account_cost_quote',
  'refundable_rent_quote',
  'paper_latency_ms',
  'material_withdrawal_bps',
  'supported_programs',
  'max_quote_age_seconds',
  'fee_model',
  'mev_slippage_haircut_bps',
  'exit_retry_delay_seconds',
  'synthetic_fixture_mode',
  'block_all_on_exit_blocked',
  'policy_precedence_scope',
];

const UINT_STR_RE = /^[0-9]+$/;

export const DEFAULT_POLICY: PolicyConfig = {
  policy_version: 'v3.1.0-fixture',
  schema_version: '2.0.0',
  token_mint: null,
  activation_time: '2026-12-20T00:00:00Z',
  network: 'fixture',
  adapter: 'CONSTANT_PRODUCT_V1',
  min_commitment: 'confirmed',
  require_backup: false,
  stable_seconds: 10,
  min_samples: 3,
  max_gap_seconds: 6,
  sample_interval_seconds: 5,
  exit_interval_seconds: 3,
  max_hold_seconds: 120,
  min_ticket_quote: '25',
  max_ticket_quote: '100',
  ticket_grid_steps: 4,
  max_loss_quote: '25',
  max_loss_bps: 2500,
  daily_loss_budget_quote: '100',
  shock_units_token: '2000',
  remove_bps: 1500,
  fee_bps: 0,
  entry_network_cost_quote: '0',
  exit_network_cost_quote: '0',
  nonrecoverable_account_cost_quote: '0',
  refundable_rent_quote: '2',
  paper_latency_ms: 0,
  material_withdrawal_bps: 500,
  supported_programs: [
    'LaunchCurveV111111111111111111111111111111',
    'CPMMv1111111111111111111111111111111111111',
  ],
  max_quote_age_seconds: 6,
  fee_model: 'RETAINED_IN_INPUT',
  mev_slippage_haircut_bps: 0,
  exit_retry_delay_seconds: 2,
  synthetic_fixture_mode: true,
  block_all_on_exit_blocked: false,
  policy_precedence_scope: 'global',
};

export function commitmentRank(level: CommitmentLevel): number {
  if (level === 'finalized') return 3;
  if (level === 'confirmed') return 2;
  return 1;
}

export function meetsCommitment(actual: CommitmentLevel, required: CommitmentLevel): boolean {
  return commitmentRank(actual) >= commitmentRank(required);
}

/**
 * Validates policy JSON strictly against schema v2.0.0 plus cross-field invariants.
 */
export function validatePolicy(input: unknown): PolicyValidationResult {
  const errors: string[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { valid: false, errors: ['Policy must be a JSON object'] };
  }

  const obj = input as Record<string, unknown>;
  const allowed = new Set<string>(REQUIRED_KEYS);

  for (const key of REQUIRED_KEYS) {
    if (!(key in obj)) {
      errors.push(`Missing required field: ${key}`);
    }
  }
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      errors.push(`Unexpected property not in schema: ${key}`);
    }
  }

  if (typeof obj.policy_version !== 'string' || obj.policy_version.trim().length === 0) {
    errors.push('policy_version must be a non-empty string');
  }
  if (obj.schema_version !== '2.0.0') {
    errors.push('schema_version must equal "2.0.0"');
  }
  if (obj.token_mint !== null && (typeof obj.token_mint !== 'string' || obj.token_mint.trim().length === 0)) {
    errors.push('token_mint must be null or a non-empty string');
  }
  if (typeof obj.activation_time !== 'string' || Number.isNaN(Date.parse(obj.activation_time))) {
    errors.push('activation_time must be a valid ISO-8601 timestamp');
  }
  if (!['mainnet-beta', 'devnet', 'fixture'].includes(String(obj.network))) {
    errors.push('network must be one of: mainnet-beta, devnet, fixture');
  }
  if (!['CONSTANT_PRODUCT_V1', 'CLMM_UNSUPPORTED', 'UNKNOWN_ADAPTER'].includes(String(obj.adapter))) {
    errors.push('adapter must be a recognized adapter identifier');
  } else if (obj.adapter !== 'CONSTANT_PRODUCT_V1') {
    errors.push(`adapter ${String(obj.adapter)} is UNSUPPORTED for live paper mode; only CONSTANT_PRODUCT_V1 is enabled`);
  }
  if (!['processed', 'confirmed', 'finalized'].includes(String(obj.min_commitment))) {
    errors.push('min_commitment must be processed, confirmed, or finalized');
  }
  if (typeof obj.require_backup !== 'boolean') {
    errors.push('require_backup must be a boolean');
  }

  const intRanges: Array<[string, number, number]> = [
    ['stable_seconds', 1, 86400],
    ['min_samples', 2, 1000],
    ['max_gap_seconds', 1, 3600],
    ['sample_interval_seconds', 1, 3600],
    ['exit_interval_seconds', 1, 3600],
    ['max_hold_seconds', 1, 604800],
    ['ticket_grid_steps', 1, 20],
    ['max_loss_bps', 0, 10000],
    ['remove_bps', 0, 9999],
    ['fee_bps', 0, 9999],
    ['paper_latency_ms', 0, 60000],
    ['material_withdrawal_bps', 1, 10000],
    ['max_quote_age_seconds', 1, 3600],
  ];
  for (const [key, min, max] of intRanges) {
    const v = obj[key];
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
      errors.push(`${key} must be an integer between ${min} and ${max}`);
    }
  }

  const uintFields = [
    'min_ticket_quote',
    'max_ticket_quote',
    'max_loss_quote',
    'daily_loss_budget_quote',
    'shock_units_token',
    'entry_network_cost_quote',
    'exit_network_cost_quote',
    'nonrecoverable_account_cost_quote',
    'refundable_rent_quote',
  ];
  for (const key of uintFields) {
    const v = obj[key];
    if (typeof v !== 'string' || !UINT_STR_RE.test(v)) {
      errors.push(`${key} must be a non-negative integer string`);
    }
  }

  if (
    typeof obj.min_ticket_quote === 'string' &&
    UINT_STR_RE.test(obj.min_ticket_quote) &&
    typeof obj.max_ticket_quote === 'string' &&
    UINT_STR_RE.test(obj.max_ticket_quote)
  ) {
    if (BigInt(obj.min_ticket_quote) > BigInt(obj.max_ticket_quote)) {
      errors.push('min_ticket_quote cannot exceed max_ticket_quote');
    }
    if (BigInt(obj.min_ticket_quote) === 0n) {
      errors.push('min_ticket_quote must be greater than 0');
    }
  }

  if (
    typeof obj.sample_interval_seconds === 'number' &&
    typeof obj.max_gap_seconds === 'number' &&
    obj.sample_interval_seconds > obj.max_gap_seconds
  ) {
    errors.push('sample_interval_seconds cannot exceed max_gap_seconds (clock would reset on every tick)');
  }

  // V3.1 RPC jitter rule: enforce max_gap_seconds >= ceil(1.5 * sample_interval_seconds) in live/non-fixture modes
  if (obj.synthetic_fixture_mode === true && obj.network !== 'fixture') {
    errors.push('synthetic_fixture_mode cannot be enabled on live networks (mainnet-beta / devnet)');
  }
  if (
    obj.synthetic_fixture_mode !== true &&
    typeof obj.sample_interval_seconds === 'number' &&
    typeof obj.max_gap_seconds === 'number'
  ) {
    const minRecommendedGap = Math.ceil(obj.sample_interval_seconds * 1.5);
    if (obj.max_gap_seconds < minRecommendedGap) {
      errors.push(`max_gap_seconds (${obj.max_gap_seconds}) must be >= ceil(1.5 * sample_interval_seconds) = ${minRecommendedGap} when synthetic_fixture_mode=false`);
    }
  }

  if (!['RETAINED_IN_INPUT', 'EXTERNAL_VAULT', 'SPLIT_LP_PROTOCOL'].includes(String(obj.fee_model))) {
    errors.push('fee_model must be RETAINED_IN_INPUT, EXTERNAL_VAULT, or SPLIT_LP_PROTOCOL');
  }
  if (typeof obj.mev_slippage_haircut_bps !== 'number' || !Number.isInteger(obj.mev_slippage_haircut_bps) || obj.mev_slippage_haircut_bps < 0 || obj.mev_slippage_haircut_bps > 5000) {
    errors.push('mev_slippage_haircut_bps must be an integer between 0 and 5000');
  }
  if (typeof obj.exit_retry_delay_seconds !== 'number' || !Number.isInteger(obj.exit_retry_delay_seconds) || obj.exit_retry_delay_seconds < 0 || obj.exit_retry_delay_seconds > 300) {
    errors.push('exit_retry_delay_seconds must be an integer between 0 and 300');
  }
  if (typeof obj.synthetic_fixture_mode !== 'boolean') {
    errors.push('synthetic_fixture_mode must be a boolean');
  }
  if (typeof obj.block_all_on_exit_blocked !== 'boolean') {
    errors.push('block_all_on_exit_blocked must be a boolean');
  }
  if (!['global', 'market', 'instrument', 'emergency'].includes(String(obj.policy_precedence_scope))) {
    errors.push('policy_precedence_scope must be global, market, instrument, or emergency');
  }

  if (!Array.isArray(obj.supported_programs) || obj.supported_programs.length === 0 || obj.supported_programs.some((p) => typeof p !== 'string' || p.trim().length === 0)) {
    errors.push('supported_programs must be a non-empty array of program ID strings');
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }
  return { valid: true, errors: [], policy: obj as unknown as PolicyConfig };
}

const PRECEDENCE_RANK: Record<PolicyConfig['policy_precedence_scope'], number> = {
  global: 1,
  market: 2,
  instrument: 3,
  emergency: 4,
};

/**
 * Resolves the effective policy by explicit precedence: emergency > instrument > market > global.
 */
export function resolvePolicyForMint(
  policies: PolicyConfig[],
  mint: string,
  fallback: PolicyConfig
): PolicyConfig {
  const candidates = policies.filter((p) => p.token_mint === mint || p.token_mint === null);
  if (candidates.length === 0) return fallback;
  candidates.sort((a, b) => PRECEDENCE_RANK[b.policy_precedence_scope] - PRECEDENCE_RANK[a.policy_precedence_scope]);
  return candidates[0];
}
