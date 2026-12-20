import type {
  AttributionSummary,
  ControlMode,
  DecisionRecord,
  DepthClockResult,
  EventEnvelope,
  FixtureReport,
  PaperPositionView,
  PolicyConfig,
  ReserveReconciliationResult,
  RoundtripLabResult,
  RouteAnalysisResult,
} from '../engine/types';
import type { AdapterDescriptor } from '../engine/adapters';
import type { HandoffEvaluationResult } from '../engine/agents';
import type { RiskCheckOutput } from '../engine/riskGovernor';
import type { DataQualityCheckResult } from '../engine/services';

export interface EngineStatusResponse {
  network: string;
  dataset_mode: string;
  provider_health: string;
  latest_slot: number;
  data_freshness_seconds: number;
  active_policy_version: string;
  active_policy: PolicyConfig;
  control_mode: ControlMode;
  migration_state: string;
  paper_account: {
    starting_balance: string;
    free_cash: string;
    reserved_cash: string;
    daily_loss_used: string;
    locked_budget_quote: string;
    open_positions_count: number;
    blocked_exits_count: number;
    last_reconciled_at: number;
    last_reconciled_ok: boolean;
  };
  agent_states: Record<string, string>;
  reconciliation_state: string;
  fixture_health: {
    passed: number;
    total: number;
    all_critical_passed: boolean;
    gate_summary?: {
      phase_1_solana: { passed: number; total: number; ok: boolean };
      phase_2_replay: { passed: number; total: number; ok: boolean };
      phase_3_equities: { passed: number; total: number; ok: boolean };
    };
    run_at: string;
  };
  latest_events: EventEnvelope[];
  handoff: HandoffEvaluationResult;
  reserve: ReserveReconciliationResult;
  routes: RouteAnalysisResult;
  depth_clock: DepthClockResult;
  depth_clock_duplicate: DepthClockResult;
  roundtrip: RoundtripLabResult;
  risk: RiskCheckOutput;
  data_quality: DataQualityCheckResult;
  attribution: AttributionSummary;
  positions: PaperPositionView[];
  corrections: Array<Record<string, unknown>>;
  adapters: AdapterDescriptor[];
  project_tree: string;
}

export interface EvidenceItem {
  title: string;
  agent: string;
  outcome: string;
  reason: string;
  threshold: string;
  event_id?: string;
  timestamp?: number;
  policy_version?: string;
  decoder_version?: string;
  correction_id?: string | null;
  raw_evidence: Record<string, unknown>;
}

export type ActiveTab = 'overview' | 'investigation' | 'replay' | 'fixtures' | 'policies' | 'adapters';

export type { DecisionRecord, EventEnvelope, FixtureReport, PolicyConfig };
