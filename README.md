# Solana Intelligence Engine V2 (Multi-Market Ready)

Local, read-only market intelligence and isolated paper-trading workbench focused on one question: when a token leaves its bonding curve and enters a new pool, can you actually sell what you just bought at your exact size?

## Commands

```bash
# Start full-stack server + dashboard on http://localhost:3000
npm run dev

# Run deterministic unit & fixture test suite
npm run test:fixtures

# Type-check and production build
npm run lint
npm run build
```

## API Endpoints

- `GET /status` and `GET /api/status` — live engine snapshot, paper account, agent states, reconciliation, and fixture health
- `GET /api/events` — filterable ordered event timeline (`event_type`, `mint`, `pool`)
- `GET /api/decisions` — agent decisions, rejections, thresholds, and correction IDs
- `GET /api/policies` / `POST /api/policies` — immutable versioned policy registry validated against JSON Schema v2.0.0
- `POST /api/fixtures/run` — executes all 13 deterministic checks including SQLite WAL rollback & `EXIT_BLOCKED` recovery
- `POST /api/control` — `PAUSE`, `FLAT`, `HALT`, `RESUME` (enforces reconciliation gate on resume)
- `POST /api/replay/retract` — triggers 5-step block retraction rollback preserving superseded decisions
- `POST /api/solana/inspect` — read-only Solana RPC lookup (no signing, keys, or submission)
- `GET /api/export` — downloads audit JSON including rejected launches and unresolved exits

## Security Boundaries

- Read-only blockchain lookups only. Never enter seed phrases or private keys.
- No transaction signing, transfers, or real swap submission exists in this application.
- Simulated paper positions are strictly isolated from observed chain state inside SQLite WAL (`migrations/001_initial.sql`).

## Tested vs. Unsupported Adapters

- `solana/constant-product-v1`: **TESTED** (all 13 deterministic checks passing)
- `solana/migration-rpc-readonly`: **READ_ONLY_RPC** (live RPC lookup requires reachable Solana endpoint and user target mint/signature)
- `solana/clmm-tick-array`: **UNSUPPORTED** (requires tick-array traversal tests)
- `equities/nyse`, `equities/nasdaq`, `equities/asx`: **UNSUPPORTED** (core identity/sequence/orderbook primitives tested; live exchange feeds require licensed vendor adapters)
