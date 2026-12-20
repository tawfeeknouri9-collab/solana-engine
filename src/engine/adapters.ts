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
  status: 'TESTED' | 'UNSUPPORTED' | 'READ_ONLY_RPC';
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
    notes: 'All 18 deterministic V3.1 fixture checks pass across 3 gates.',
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
    module_path: 'src/adapters/solana/transactions.py',
    status: 'UNSUPPORTED',
    supported_layouts: [],
    notes: 'Explicitly rejected until tick traversal and active range decoding have passing fixture tests.',
    tests_required: ['Tick-array crossing math test', 'Out-of-range fee growth reconciliation', 'Zero-liquidity gap exit test'],
  },
  {
    id: 'equities/nyse',
    domain: 'equities',
    venue: 'NYSE (Order Book & Execution Adapter)',
    module_path: 'src/adapters/exchanges/nyse.py',
    status: 'UNSUPPORTED',
    supported_layouts: [],
    notes: 'Architecture placeholder aligned with multi-market-intelligence layout. Not wired to core agents.',
    tests_required: ['L2 orderbook snapshot replay', 'LULD halt & auction handling', 'Corporate action split adjustment'],
  },
  {
    id: 'equities/nasdaq',
    domain: 'equities',
    venue: 'NASDAQ (Order Book & Execution Adapter)',
    module_path: 'src/adapters/exchanges/nasdaq.py',
    status: 'UNSUPPORTED',
    supported_layouts: [],
    notes: 'Architecture placeholder aligned with multi-market-intelligence layout. Not wired to core agents.',
    tests_required: ['Market hours & extended session gate', 'Reg NMS spread/slippage model', 'Partial fill ledger test'],
  },
  {
    id: 'equities/asx',
    domain: 'equities',
    venue: 'ASX (Australian Securities Exchange Adapter)',
    module_path: 'src/adapters/exchanges/asx.py',
    status: 'UNSUPPORTED',
    supported_layouts: [],
    notes: 'Architecture placeholder aligned with multi-market-intelligence layout. Not wired to core agents.',
    tests_required: ['AEST/AEDT trading calendar check', 'AUD quote FX conversion timestamping', 'T+2 settlement isolation'],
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
│   │   ├── equities/                (orderbook · execution · market_hours · corp_actions — UNSUPPORTED)
│   │   └── exchanges/               (nyse · nasdaq · asx — UNSUPPORTED)
│   ├── policies/
│   │   ├── policy_schema.json
│   │   └── default_v2.json
│   ├── services/
│   │   ├── data_quality.ts
│   │   ├── event_engine.ts
│   │   ├── performance.ts
│   │   └── portfolio_manager.ts
│   ├── api/                         (server.ts — GET /status, /api/*)
│   └── database/                    (sqlite.ts — WAL mode + atomic transactions)
├── migrations/
│   └── 001_initial.sql
├── reports/
└── dashboard/                       (React + Vite workbench on localhost:3000)`;
