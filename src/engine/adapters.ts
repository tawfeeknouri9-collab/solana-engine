/**
 * Multi-Market Adapter Registry.
 * Core 6 specialist agents remain completely venue-agnostic.
 * Unsupported Solana pool types and Equities/Exchange adapters are explicitly
 * labeled UNSUPPORTED until their decoders and acceptance tests pass.
 */

export interface AdapterDescriptor {
  id: string;
  domain: 'solana' | 'equities';
  venue: string;
  module_path: string;
  status: 'TESTED' | 'FIXTURE_TESTED' | 'UNSUPPORTED' | 'READ_ONLY_RPC';
  supported_layouts: string[];
  notes: string;
  tests_required: string[];
}

export const ADAPTER_REGISTRY: AdapterDescriptor[] = [
  {
    id: 'solana/constant-product-v1',
    domain: 'solana',
    venue: 'Solana Constant Product AMM (Fixture + CPMM Layout)',
    module_path: 'src/adapters/solana/amm.py · src/engine/agents.ts',
    status: 'TESTED',
    supported_layouts: [
      'CPMM-v1: (quote_vault, token_vault, fee_bps, mint, quote_mint)',
      'Exact BigInt floor swap formula with retained fees',
    ],
    notes: 'All 24 deterministic V3.1 fixture checks pass across 3 gates.',
    tests_required: ['Verified via runFixtureSuite()'],
  },
  {
    id: 'solana/migration-rpc-readonly',
    domain: 'solana',
    venue: 'Solana Public Read-Only RPC (mainnet-beta / devnet)',
    module_path: 'src/adapters/solana/migration.py · src/engine/solanaAdapter.ts',
    status: 'READ_ONLY_RPC',
    supported_layouts: [
      'getSlot (confirmed/finalized)',
      'getTransaction (jsonParsed, maxSupportedTransactionVersion: 1, ALT loadedAddresses)',
      'getMultipleAccounts (batched live quote + base vault reserve polling)',
      'Pump.fun → PumpSwap / Raydium CPMM migration decoder (catches MigrateV2 no-op trap)',
    ],
    notes: 'Strictly read-only. Never requests seeds, signs transactions, or submits swaps.',
    tests_required: ['Live RPC smoke test verified on mainnet-beta (persistent OBSERVED ledger)'],
  },
  {
    id: 'solana/clmm-tick-array',
    domain: 'solana',
    venue: 'Solana Concentrated Liquidity (CLMM / DLMM)',
    module_path: 'src/engine/clmmAdapter.ts',
    status: 'FIXTURE_TESTED',
    supported_layouts: ['Exact integer sqrtPrice tick-range crossing', 'Out-of-range zero fee growth', 'Zero-liquidity gap exit protection'],
    notes: 'Deterministic CLMM fixture tests pass (FX-22/23/24). Live on-chain CLMM tick-array decoding remains pending.',
    tests_required: ['FX-22/23/24 verified (live Whirlpool/DLMM account decoder pending)'],
  },
  {
    id: 'equities/nyse',
    domain: 'equities',
    venue: 'NYSE (Order Book & Execution Adapter)',
    module_path: 'src/engine/equitiesAdapter.ts · NYSE',
    status: 'FIXTURE_TESTED',
    supported_layouts: ['L2 visible-depth replay', 'LULD halt & auction block', '2:1 split adjustment'],
    notes: 'Deterministic Phase 3 fixture checks pass. No live exchange feed or brokerage execution connected.',
    tests_required: ['FX-19 verified (live market feed & broker execution pending)'],
  },
  {
    id: 'equities/nasdaq',
    domain: 'equities',
    venue: 'NASDAQ (Order Book & Execution Adapter)',
    module_path: 'src/engine/equitiesAdapter.ts · NASDAQ',
    status: 'FIXTURE_TESTED',
    supported_layouts: ['America/New_York session gate', 'SequenceGap snapshot resync', 'Partial fill & spread bps'],
    notes: 'Deterministic Phase 3 fixture checks pass. No live exchange feed or brokerage execution connected.',
    tests_required: ['FX-20 verified (live market feed & broker execution pending)'],
  },
  {
    id: 'equities/asx',
    domain: 'equities',
    venue: 'ASX (Australian Securities Exchange Adapter)',
    module_path: 'src/engine/equitiesAdapter.ts · ASX',
    status: 'FIXTURE_TESTED',
    supported_layouts: ['Australia/Sydney DST calendar', 'AUD→USD FX snapshot timestamp', 'T+2 weekend-skipping settlement'],
    notes: 'Deterministic Phase 3 fixture checks pass. No live exchange feed or brokerage execution connected.',
    tests_required: ['FX-21 verified (live market feed & broker execution pending)'],
  },
];

export const MULTI_MARKET_TREE = `multi-market-intelligence/
├── src/
│   ├── agents/
│   │   ├── handoff_tracer.ts        (mapped from handoff_tracer.py)
│   │   ├── reserve_keeper.ts        (mapped from reserve_keeper.py)
│   │   ├── route_cartographer.ts    (mapped from route_cartographer.py)
│   │   ├── depth_clock.ts           (mapped from depth_clock.py)
│   │   ├── roundtrip_lab.ts         (mapped from roundtrip_lab.py)
│   │   └── position_dispatcher.ts   (mapped from position_dispatcher.py)
│   ├── adapters/
│   │   ├── solana/                  (CONSTANT_PRODUCT_V1 TESTED · RPC READ-ONLY)
│   │   ├── equities/                (equitiesAdapter.ts — FIXTURE_TESTED, isolated)
│   │   └── exchanges/               (nyse · nasdaq · asx — FIXTURE_TESTED, no live feed)
│   ├── policies/
│   │   ├── policy_schema.json
│   │   └── default_v2.json
│   ├── services/
│   │   ├── data_quality.ts
│   │   ├── event_engine.ts
│   │   ├── performance.ts
│   │   └── portfolio_manager.ts
│   ├── api/                         (server.ts — GET /status, /api/*)
│   └── database/                    (sqlite.ts — WAL mode + observed_ledger)
├── migrations/
│   ├── 001_initial.sql
│   ├── 002_v3_1_upgrades.sql
│   └── 003_observed_ledger.sql
├── reports/
└── dashboard/                       (React + Vite workbench on localhost:3000)`;
