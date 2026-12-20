/**
 * Pure, decoupled Bonding-Curve Migration Decoder (Pump.fun -> PumpSwap / Raydium CPMM).
 * Decodes confirmed Solana jsonParsed transactions (v0/v1 with Address Lookup Tables).
 * Explicitly catches "Bonding curve already migrated" no-op txs and unresolved pools.
 * Strictly read-only and OBSERVED-only; never modifies FIXTURE data.
 */

export const PUMP_FUN_PROGRAM = '6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P';
export const PUMP_MIGRATION_AUTH = '39azUYFWPz3VHgKCf3VChUwbpURdCHRxjWVowf5jUJjg';
export const PUMPSWAP_AMM_PROGRAM = 'pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA';
export const RAYDIUM_CPMM_PROGRAM = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C';
export const TOKEN_PROGRAM_ID = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
export const TOKEN_2022_PROGRAM_ID = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb';
export const WSOL_MINT = 'So11111111111111111111111111111111111111112';

export type MigrationVerdict =
  | 'CONFIRMED_MIGRATION'
  | 'ALREADY_MIGRATED_NOOP'
  | 'UNRESOLVED_MIGRATION'
  | 'NOT_A_MIGRATION';

export type DestinationAmmKind = 'PUMPSWAP' | 'RAYDIUM_CPMM' | 'UNKNOWN';

export interface ParsedSolanaTx {
  slot?: number;
  blockTime?: number | null;
  version?: number | string;
  transaction?: {
    message?: {
      accountKeys?: Array<{ pubkey?: string } | string>;
      instructions?: Array<{ programId?: string }>;
    };
  };
  meta?: {
    err?: unknown;
    fee?: number;
    logMessages?: string[];
    innerInstructions?: Array<{
      index?: number;
      instructions?: Array<{ programId?: string }>;
    }>;
    postTokenBalances?: Array<{
      accountIndex?: number;
      mint?: string;
      owner?: string;
      uiTokenAmount?: { decimals?: number; amount?: string };
    }>;
    loadedAddresses?: {
      writable?: string[];
      readonly?: string[];
    };
  };
}

export interface DecodedMigrationResult {
  dataset: 'OBSERVED';
  signature: string;
  network: 'mainnet-beta' | 'devnet';
  verdict: MigrationVerdict;
  slot: number | null;
  block_time: number | null;
  tx_version: string | number | null;
  fee_lamports: number | null;
  curve_program: string | null;
  destination_amm: DestinationAmmKind;
  destination_program: string | null;
  destination_pool_authority: string | null;
  base_mint: string | null;
  quote_mint: string | null;
  base_vault: string | null;
  quote_vault: string | null;
  base_decimals: number | null;
  quote_decimals: number | null;
  base_reserve_raw: string | null;
  quote_reserve_raw: string | null;
  curve_post_base_raw: string | null;
  token_program: 'SPL_TOKEN' | 'TOKEN_2022' | 'MIXED' | 'UNKNOWN';
  matched_logs: string[];
  warnings: string[];
  reason: string;
}

const LOW_WSOL_THRESHOLD_RAW = 10_000_000_000n; // 10 WSOL (9 decimals)

export function decodeMigrationTransaction(
  tx: ParsedSolanaTx | null,
  signature: string,
  network: 'mainnet-beta' | 'devnet' = 'mainnet-beta'
): DecodedMigrationResult {
  const baseEmpty: DecodedMigrationResult = {
    dataset: 'OBSERVED',
    signature,
    network,
    verdict: 'NOT_A_MIGRATION',
    slot: tx?.slot ?? null,
    block_time: tx?.blockTime ?? null,
    tx_version: tx?.version ?? 'legacy',
    fee_lamports: tx?.meta?.fee ?? null,
    curve_program: null,
    destination_amm: 'UNKNOWN',
    destination_program: null,
    destination_pool_authority: null,
    base_mint: null,
    quote_mint: null,
    base_vault: null,
    quote_vault: null,
    base_decimals: null,
    quote_decimals: null,
    base_reserve_raw: null,
    quote_reserve_raw: null,
    curve_post_base_raw: null,
    token_program: 'UNKNOWN',
    matched_logs: [],
    warnings: [],
    reason: '',
  };

  if (!tx) {
    return { ...baseEmpty, reason: 'Transaction not found at confirmed commitment.' };
  }

  if (tx.meta?.err !== null && tx.meta?.err !== undefined) {
    return {
      ...baseEmpty,
      reason: `Transaction failed on-chain (meta.err present); cannot link migration.`,
      warnings: ['TX_FAILED_ON_CHAIN'],
    };
  }

  const logs = tx.meta?.logMessages ?? [];
  const matchedLogs = logs.filter((l) =>
    /Instruction:\s*(Migrate|MigrateV2|CreatePool)|already migrated|InitializeMint2|TransferChecked/i.test(l)
  );

  const topPrograms = (tx.transaction?.message?.instructions ?? []).map((i) => i.programId ?? '').filter(Boolean);
  const innerPrograms = (tx.meta?.innerInstructions ?? [])
    .flatMap((g) => g.instructions ?? [])
    .map((i) => i.programId ?? '')
    .filter(Boolean);
  const allPrograms = new Set([...topPrograms, ...innerPrograms]);

  const hasPumpCurve = allPrograms.has(PUMP_FUN_PROGRAM);
  const hasPumpSwap = allPrograms.has(PUMPSWAP_AMM_PROGRAM);
  const hasRaydiumCpmm = allPrograms.has(RAYDIUM_CPMM_PROGRAM);

  const hasSpl = allPrograms.has(TOKEN_PROGRAM_ID);
  const hasToken2022 = allPrograms.has(TOKEN_2022_PROGRAM_ID);
  const tokenProgram: DecodedMigrationResult['token_program'] =
    hasSpl && hasToken2022 ? 'MIXED' : hasToken2022 ? 'TOKEN_2022' : hasSpl ? 'SPL_TOKEN' : 'UNKNOWN';

  const hasMigrateLog = logs.some((l) => /Instruction:\s*(Migrate|MigrateV2)/i.test(l));
  const hasAlreadyMigratedLog = logs.some((l) => /already migrated/i.test(l));
  const hasCreatePoolLog = logs.some((l) => /Instruction:\s*CreatePool/i.test(l));

  // Real mainnet-beta trap: MigrateV2 succeeds with err=null while logging "Bonding curve already migrated"
  if (hasAlreadyMigratedLog) {
    return {
      ...baseEmpty,
      verdict: 'ALREADY_MIGRATED_NOOP',
      curve_program: hasPumpCurve ? PUMP_FUN_PROGRAM : null,
      token_program: tokenProgram,
      matched_logs: matchedLogs.slice(0, 12),
      warnings: ['DUPLICATE_MIGRATION_NOOP'],
      reason: 'Transaction succeeded on-chain (err=null) but logged "Bonding curve already migrated" — rejected as a duplicate no-op.',
    };
  }

  if (!hasMigrateLog && !hasCreatePoolLog) {
    return {
      ...baseEmpty,
      curve_program: hasPumpCurve ? PUMP_FUN_PROGRAM : null,
      token_program: tokenProgram,
      matched_logs: matchedLogs.slice(0, 12),
      reason: 'No Migrate, MigrateV2, or CreatePool instruction found in transaction logs.',
    };
  }

  const destinationAmm: DestinationAmmKind = hasPumpSwap
    ? 'PUMPSWAP'
    : hasRaydiumCpmm
      ? 'RAYDIUM_CPMM'
      : 'UNKNOWN';
  const destinationProgram = hasPumpSwap
    ? PUMPSWAP_AMM_PROGRAM
    : hasRaydiumCpmm
      ? RAYDIUM_CPMM_PROGRAM
      : null;

  const staticKeys = (tx.transaction?.message?.accountKeys ?? []).map((k) =>
    typeof k === 'string' ? k : k.pubkey ?? ''
  );
  const allKeys = [
    ...staticKeys,
    ...(tx.meta?.loadedAddresses?.writable ?? []),
    ...(tx.meta?.loadedAddresses?.readonly ?? []),
  ];

  const balances = tx.meta?.postTokenBalances ?? [];
  const byOwner = new Map<string, typeof balances>();
  for (const b of balances) {
    if (!b.owner || !b.mint) continue;
    const list = byOwner.get(b.owner) ?? [];
    list.push(b);
    byOwner.set(b.owner, list);
  }

  // Locate destination pool authority holding BOTH the quote and base token vaults after migration
  let poolOwner: string | null = null;
  let quoteBal: (typeof balances)[number] | null = null;
  let baseBal: (typeof balances)[number] | null = null;

  for (const [owner, list] of byOwner.entries()) {
    const distinctMints = new Set(list.map((b) => b.mint));
    if (distinctMints.size < 2) continue;
    const qCand = list.find((b) => b.mint === WSOL_MINT) ?? list[1];
    const bCand = list.find((b) => b.mint && b.mint !== qCand?.mint) ?? list[0];
    if (qCand && bCand) {
      poolOwner = owner;
      quoteBal = qCand;
      baseBal = bCand;
      break;
    }
  }

  if (!poolOwner || !quoteBal || !baseBal || destinationAmm === 'UNKNOWN') {
    return {
      ...baseEmpty,
      verdict: 'UNRESOLVED_MIGRATION',
      curve_program: hasPumpCurve ? PUMP_FUN_PROGRAM : null,
      destination_amm: destinationAmm,
      destination_program: destinationProgram,
      token_program: tokenProgram,
      matched_logs: matchedLogs.slice(0, 12),
      warnings: ['MISSING_DESTINATION_POOL_OR_VAULT_PAIR'],
      reason: 'Migration instruction detected, but destination AMM program and funded quote/base vault pair could not be verified.',
    };
  }

  const baseVault = typeof baseBal.accountIndex === 'number' ? allKeys[baseBal.accountIndex] ?? null : null;
  const quoteVault = typeof quoteBal.accountIndex === 'number' ? allKeys[quoteBal.accountIndex] ?? null : null;
  const baseMint = baseBal.mint ?? null;
  const quoteMint = quoteBal.mint ?? null;
  const baseReserveRaw = baseBal.uiTokenAmount?.amount ?? null;
  const quoteReserveRaw = quoteBal.uiTokenAmount?.amount ?? null;

  // Check if the source bonding curve account drained base tokens cleanly to 0
  const curveDrain = balances.find((b) => b.mint === baseMint && b.owner !== poolOwner);
  const curvePostBaseRaw = curveDrain?.uiTokenAmount?.amount ?? null;

  const warnings: string[] = [];
  if (tokenProgram === 'TOKEN_2022' || tokenProgram === 'MIXED') {
    warnings.push('TOKEN_2022_PROGRAM_VERIFY_EXTENSIONS');
  }
  if (quoteMint === WSOL_MINT && quoteReserveRaw && BigInt(quoteReserveRaw) < LOW_WSOL_THRESHOLD_RAW) {
    warnings.push('LOW_INITIAL_QUOTE_LIQUIDITY');
  }
  if (!baseVault || !quoteVault) {
    warnings.push('VAULT_ADDRESS_INDEX_MISSING');
  }

  return {
    dataset: 'OBSERVED',
    signature,
    network,
    verdict: 'CONFIRMED_MIGRATION',
    slot: tx.slot ?? null,
    block_time: tx.blockTime ?? null,
    tx_version: tx.version ?? 'legacy',
    fee_lamports: tx.meta?.fee ?? null,
    curve_program: hasPumpCurve ? PUMP_FUN_PROGRAM : null,
    destination_amm: destinationAmm,
    destination_program: destinationProgram,
    destination_pool_authority: poolOwner,
    base_mint: baseMint,
    quote_mint: quoteMint,
    base_vault: baseVault,
    quote_vault: quoteVault,
    base_decimals: baseBal.uiTokenAmount?.decimals ?? null,
    quote_decimals: quoteBal.uiTokenAmount?.decimals ?? null,
    base_reserve_raw: baseReserveRaw,
    quote_reserve_raw: quoteReserveRaw,
    curve_post_base_raw: curvePostBaseRaw,
    token_program: tokenProgram,
    matched_logs: matchedLogs.slice(0, 12),
    warnings,
    reason: `Verified ${hasPumpCurve ? 'Pump.fun' : 'curve'} migration to ${destinationAmm} with linked destination vaults.`,
  };
}
