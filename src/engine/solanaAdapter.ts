/**
 * Read-only Solana RPC Adapter (no signer, no seed phrases, no transaction submission).
 * Resolves a public migration signature or mint account via standard JSON-RPC.
 */

import {
  decodeMigrationTransaction,
  PUMP_MIGRATION_AUTH,
  type DecodedMigrationResult,
  type ParsedSolanaTx,
} from './migrationDecoder';

export interface SolanaInspectRequest {
  network: 'mainnet-beta' | 'devnet';
  input: string; // Mint address OR migration transaction signature
  quoteAsset: string;
  rpcUrl?: string;
}

export interface SolanaInspectResult {
  ok: boolean;
  network: string;
  endpoint_used: string;
  latest_slot: number | null;
  kind: 'MINT' | 'MIGRATION_SIGNATURE' | 'UNKNOWN';
  inferred_mint: string | null;
  inferred_program: string | null;
  decimals: number | null;
  mint_authority_active: boolean | null;
  freeze_authority_active: boolean | null;
  warnings: string[];
  error?: string;
}

const DEFAULT_ENDPOINTS: Record<'mainnet-beta' | 'devnet', string> = {
  'mainnet-beta': 'https://api.mainnet-beta.solana.com',
  devnet: 'https://api.devnet.solana.com',
};

const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,90}$/;

function isSafeRpcUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || (parsed.protocol === 'http:' && (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1'));
  } catch {
    return false;
  }
}

async function rpcCall<T>(endpoint: string, method: string, params: unknown[]): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 6000);
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`RPC HTTP ${res.status}`);
    const data = (await res.json()) as { result?: T; error?: { message?: string } };
    if (data.error) throw new Error(data.error.message || 'RPC error');
    return data.result as T;
  } finally {
    clearTimeout(timeout);
  }
}

export async function inspectSolanaReadOnly(req: SolanaInspectRequest): Promise<SolanaInspectResult> {
  const clean = req.input.trim();
  if (!BASE58_RE.test(clean)) {
    return {
      ok: false,
      network: req.network,
      endpoint_used: 'none',
      latest_slot: null,
      kind: 'UNKNOWN',
      inferred_mint: null,
      inferred_program: null,
      decimals: null,
      mint_authority_active: null,
      freeze_authority_active: null,
      warnings: [],
      error: 'Input must be a valid base58 Solana mint address (32–44 chars) or transaction signature (80–90 chars).',
    };
  }

  const endpoint = req.rpcUrl && req.rpcUrl.trim().length > 0 ? req.rpcUrl.trim() : DEFAULT_ENDPOINTS[req.network];
  if (!isSafeRpcUrl(endpoint)) {
    return {
      ok: false,
      network: req.network,
      endpoint_used: 'rejected',
      latest_slot: null,
      kind: 'UNKNOWN',
      inferred_mint: null,
      inferred_program: null,
      decimals: null,
      mint_authority_active: null,
      freeze_authority_active: null,
      warnings: [],
      error: 'RPC URL must use https:// (or http://localhost).',
    };
  }

  const isSignature = clean.length >= 64;
  try {
    const slot = await rpcCall<number>(endpoint, 'getSlot', [{ commitment: 'confirmed' }]);

    if (isSignature) {
      const tx = await rpcCall<{
        slot?: number;
        version?: number | string;
        transaction?: { message?: { accountKeys?: Array<{ pubkey?: string } | string>; instructions?: Array<{ programId?: string }> } };
        meta?: { fee?: number; postTokenBalances?: Array<{ mint?: string; owner?: string; uiTokenAmount?: { decimals?: number; amount?: string } }> };
      } | null>(endpoint, 'getTransaction', [
        clean,
        { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' },
      ]);
      if (!tx) {
        return {
          ok: false,
          network: req.network,
          endpoint_used: endpoint,
          latest_slot: slot,
          kind: 'MIGRATION_SIGNATURE',
          inferred_mint: null,
          inferred_program: null,
          decimals: null,
          mint_authority_active: null,
          freeze_authority_active: null,
          warnings: ['Transaction not found at confirmed commitment.'],
          error: 'Signature not found on selected network.',
        };
      }
      const postBalances = tx.meta?.postTokenBalances ?? [];
      const nonQuote = postBalances.find((b) => b.mint && b.mint !== req.quoteAsset && b.mint !== 'So11111111111111111111111111111111111111112');
      const inferredMint = nonQuote?.mint ?? postBalances[0]?.mint ?? null;
      const inferredProgram = tx.transaction?.message?.instructions?.[0]?.programId ?? null;
      return {
        ok: true,
        network: req.network,
        endpoint_used: endpoint,
        latest_slot: tx.slot ?? slot,
        kind: 'MIGRATION_SIGNATURE',
        inferred_mint: inferredMint,
        inferred_program: inferredProgram,
        decimals: null,
        mint_authority_active: null,
        freeze_authority_active: null,
        warnings: [
          `Read-only resolution only (tx version: ${tx.version ?? 'legacy'}). Decode pool vaults using a verified adapter before paper entry.`,
        ],
      };
    }

    const acct = await rpcCall<{
      value?: {
        owner?: string;
        data?: { parsed?: { info?: { decimals?: number; mintAuthority?: string | null; freezeAuthority?: string | null; extensions?: Array<{ extension?: string }> } } };
      } | null;
    }>(endpoint, 'getAccountInfo', [clean, { encoding: 'jsonParsed', commitment: 'confirmed' }]);

    if (!acct?.value) {
      return {
        ok: false,
        network: req.network,
        endpoint_used: endpoint,
        latest_slot: slot,
        kind: 'MINT',
        inferred_mint: clean,
        inferred_program: null,
        decimals: null,
        mint_authority_active: null,
        freeze_authority_active: null,
        warnings: [],
        error: 'Mint account not found on selected network.',
      };
    }

    const info = acct.value.data?.parsed?.info;
    const warnings: string[] = [];
    if (info?.mintAuthority) warnings.push('ACTIVE_MINT_AUTHORITY');
    if (info?.freezeAuthority) warnings.push('ACTIVE_FREEZE_AUTHORITY');
    const hasHook = (info?.extensions ?? []).some((e) => e.extension === 'transferHook');
    if (hasHook) warnings.push('UNSUPPORTED_TRANSFER_HOOK');

    return {
      ok: true,
      network: req.network,
      endpoint_used: endpoint,
      latest_slot: slot,
      kind: 'MINT',
      inferred_mint: clean,
      inferred_program: acct.value.owner ?? null,
      decimals: typeof info?.decimals === 'number' ? info.decimals : null,
      mint_authority_active: info ? info.mintAuthority !== null : null,
      freeze_authority_active: info ? info.freezeAuthority !== null : null,
      warnings,
    };
  } catch (err) {
    return {
      ok: false,
      network: req.network,
      endpoint_used: endpoint,
      latest_slot: null,
      kind: isSignature ? 'MIGRATION_SIGNATURE' : 'MINT',
      inferred_mint: isSignature ? null : clean,
      inferred_program: null,
      decimals: null,
      mint_authority_active: null,
      freeze_authority_active: null,
      warnings: ['Read-only RPC unreachable from this sandbox; fixture mode remains active and isolated.'],
      error: err instanceof Error ? err.message : 'RPC lookup failed',
    };
  }
}

export interface DiscoveredLiveTarget {
  ok: boolean;
  network: 'mainnet-beta' | 'devnet';
  program: string;
  endpoint_used: string;
  signature: string | null;
  slot: number | null;
  block_time: number | null;
  tx_version: number | string | null;
  base_mint: string | null;
  quote_mint: string | null;
  base_decimals: number | null;
  quote_decimals: number | null;
  fee_lamports: number | null;
  vault_owner: string | null;
  base_vault: string | null;
  quote_vault: string | null;
  base_reserve_raw: string | null;
  quote_reserve_raw: string | null;
  note: string;
  error?: string;
}

const RAYDIUM_CPMM_PROGRAM = 'CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C';
const WSOL_MINT = 'So11111111111111111111111111111111111111112';

export async function discoverRecentCpmmTarget(
  network: 'mainnet-beta' | 'devnet' = 'mainnet-beta',
  rpcUrl?: string
): Promise<DiscoveredLiveTarget> {
  const endpoint = rpcUrl && rpcUrl.trim().length > 0 ? rpcUrl.trim() : DEFAULT_ENDPOINTS[network];
  if (!isSafeRpcUrl(endpoint)) {
    return {
      ok: false,
      network,
      program: RAYDIUM_CPMM_PROGRAM,
      endpoint_used: 'rejected',
      signature: null,
      slot: null,
      block_time: null,
      tx_version: null,
      base_mint: null,
      quote_mint: null,
      base_decimals: null,
      quote_decimals: null,
      fee_lamports: null,
      vault_owner: null,
      base_vault: null,
      quote_vault: null,
      base_reserve_raw: null,
      quote_reserve_raw: null,
      note: 'Rejected unsafe RPC URL.',
      error: 'RPC URL must use https:// (or http://localhost).',
    };
  }

  try {
    const sigs = await rpcCall<Array<{ signature: string; slot: number; blockTime?: number | null; err: unknown }>>(
      endpoint,
      'getSignaturesForAddress',
      [RAYDIUM_CPMM_PROGRAM, { limit: 15, commitment: 'confirmed' }]
    );
    const candidates = sigs.filter((s) => !s.err).slice(0, 6);
    if (candidates.length === 0) {
      throw new Error('No confirmed non-error CPMM transactions returned.');
    }

    type TxBalance = {
      accountIndex?: number;
      mint?: string;
      owner?: string;
      uiTokenAmount?: { decimals?: number; amount?: string };
    };
    type TxResp = {
      slot?: number;
      blockTime?: number | null;
      version?: number | string;
      transaction?: { message?: { accountKeys?: Array<{ pubkey?: string } | string> } };
      meta?: {
        fee?: number;
        postTokenBalances?: TxBalance[];
        loadedAddresses?: { writable?: string[]; readonly?: string[] };
      };
    } | null;

    let best: {
      sig: { signature: string; slot: number; blockTime?: number | null };
      tx: NonNullable<TxResp>;
      vaultOwner: string;
      baseBal: TxBalance;
      quoteBal: TxBalance;
      keys: string[];
    } | null = null;

    for (const okSig of candidates) {
      const tx = await rpcCall<TxResp>(endpoint, 'getTransaction', [
        okSig.signature,
        { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' },
      ]);
      if (!tx) continue;
      const staticKeys = (tx.transaction?.message?.accountKeys ?? []).map((k) => (typeof k === 'string' ? k : k.pubkey ?? ''));
      const keys = [
        ...staticKeys,
        ...(tx.meta?.loadedAddresses?.writable ?? []),
        ...(tx.meta?.loadedAddresses?.readonly ?? []),
      ];
      const balances = tx.meta?.postTokenBalances ?? [];
      const byOwner = new Map<string, TxBalance[]>();
      for (const b of balances) {
        if (!b.owner || !b.mint) continue;
        const list = byOwner.get(b.owner) ?? [];
        list.push(b);
        byOwner.set(b.owner, list);
      }
      for (const [owner, list] of byOwner.entries()) {
        const uniqueMints = new Set(list.map((x) => x.mint));
        if (uniqueMints.size < 2) continue;
        const quoteBal = list.find((b) => b.mint === WSOL_MINT) ?? list[1];
        const baseBal = list.find((b) => b.mint && b.mint !== quoteBal?.mint) ?? list[0];
        if (!quoteBal || !baseBal) continue;
        const qAmt = BigInt(quoteBal.uiTokenAmount?.amount ?? '0');
        const bAmt = BigInt(baseBal.uiTokenAmount?.amount ?? '0');
        const qAddr = typeof quoteBal.accountIndex === 'number' ? keys[quoteBal.accountIndex] ?? null : null;
        const bAddr = typeof baseBal.accountIndex === 'number' ? keys[baseBal.accountIndex] ?? null : null;
        if (qAmt > 0n && bAmt > 0n && qAddr && bAddr) {
          best = { sig: okSig, tx, vaultOwner: owner, baseBal, quoteBal, keys };
          break;
        }
      }
      if (best) break;
    }

    if (!best) {
      throw new Error('Could not find a recent CPMM transaction with two funded vault accounts.');
    }

    const baseVault = typeof best.baseBal.accountIndex === 'number' ? best.keys[best.baseBal.accountIndex] ?? null : null;
    const quoteVault = typeof best.quoteBal.accountIndex === 'number' ? best.keys[best.quoteBal.accountIndex] ?? null : null;

    return {
      ok: true,
      network,
      program: RAYDIUM_CPMM_PROGRAM,
      endpoint_used: endpoint,
      signature: best.sig.signature,
      slot: best.tx.slot ?? best.sig.slot,
      block_time: best.tx.blockTime ?? best.sig.blockTime ?? null,
      tx_version: best.tx.version ?? 'legacy',
      base_mint: best.baseBal.mint ?? null,
      quote_mint: best.quoteBal.mint ?? null,
      base_decimals: best.baseBal.uiTokenAmount?.decimals ?? null,
      quote_decimals: best.quoteBal.uiTokenAmount?.decimals ?? null,
      fee_lamports: best.tx.meta?.fee ?? null,
      vault_owner: best.vaultOwner,
      base_vault: baseVault,
      quote_vault: quoteVault,
      base_reserve_raw: best.baseBal.uiTokenAmount?.amount ?? null,
      quote_reserve_raw: best.quoteBal.uiTokenAmount?.amount ?? null,
      note: 'OBSERVED live Raydium CPMM pool & vault pair (read-only). Not yet a bonding-curve migration replay.',
    };
  } catch (err) {
    return {
      ok: false,
      network,
      program: RAYDIUM_CPMM_PROGRAM,
      endpoint_used: endpoint,
      signature: null,
      slot: null,
      block_time: null,
      tx_version: null,
      base_mint: null,
      quote_mint: null,
      base_decimals: null,
      quote_decimals: null,
      fee_lamports: null,
      vault_owner: null,
      base_vault: null,
      quote_vault: null,
      base_reserve_raw: null,
      quote_reserve_raw: null,
      note: 'Read-only RPC discovery failed; fixture mode remains active and isolated.',
      error: err instanceof Error ? err.message : 'Discovery failed',
    };
  }
}

export interface LiveVaultPollResult {
  ok: boolean;
  network: 'mainnet-beta' | 'devnet';
  endpoint_used: string;
  slot: number | null;
  observed_at: number;
  quote_vault: string;
  base_vault: string;
  quote_mint: string | null;
  base_mint: string | null;
  quote_decimals: number | null;
  base_decimals: number | null;
  quote_reserve_raw: string | null;
  token_reserve_raw: string | null;
  error?: string;
}

/**
 * Fetches both pool vault SPL token accounts in a single batched getMultipleAccounts call
 * so reserves share one consistent RPC context slot.
 */
export async function pollLiveVaults(req: {
  network?: 'mainnet-beta' | 'devnet';
  quoteVault: string;
  baseVault: string;
  rpcUrl?: string;
}): Promise<LiveVaultPollResult> {
  const network = req.network === 'devnet' ? 'devnet' : 'mainnet-beta';
  const endpoint = req.rpcUrl && req.rpcUrl.trim().length > 0 ? req.rpcUrl.trim() : DEFAULT_ENDPOINTS[network];
  const nowSec = Math.floor(Date.now() / 1000);
  const qv = req.quoteVault.trim();
  const bv = req.baseVault.trim();

  if (!BASE58_RE.test(qv) || !BASE58_RE.test(bv)) {
    return {
      ok: false,
      network,
      endpoint_used: 'none',
      slot: null,
      observed_at: nowSec,
      quote_vault: qv,
      base_vault: bv,
      quote_mint: null,
      base_mint: null,
      quote_decimals: null,
      base_decimals: null,
      quote_reserve_raw: null,
      token_reserve_raw: null,
      error: 'Both quote_vault and base_vault must be valid base58 Solana addresses.',
    };
  }
  if (!isSafeRpcUrl(endpoint)) {
    return {
      ok: false,
      network,
      endpoint_used: 'rejected',
      slot: null,
      observed_at: nowSec,
      quote_vault: qv,
      base_vault: bv,
      quote_mint: null,
      base_mint: null,
      quote_decimals: null,
      base_decimals: null,
      quote_reserve_raw: null,
      token_reserve_raw: null,
      error: 'RPC URL must use https:// (or http://localhost).',
    };
  }

  try {
    type TokenAcctValue = {
      data?: {
        parsed?: {
          info?: {
            mint?: string;
            tokenAmount?: { amount?: string; decimals?: number };
          };
        };
      };
    } | null;

    const resp = await rpcCall<{ context?: { slot?: number }; value?: TokenAcctValue[] }>(
      endpoint,
      'getMultipleAccounts',
      [[qv, bv], { encoding: 'jsonParsed', commitment: 'confirmed' }]
    );

    const slot = resp?.context?.slot ?? null;
    const qInfo = resp?.value?.[0]?.data?.parsed?.info;
    const bInfo = resp?.value?.[1]?.data?.parsed?.info;

    if (!qInfo?.tokenAmount?.amount || !bInfo?.tokenAmount?.amount) {
      throw new Error('One or both vault addresses are not initialized SPL token accounts on this network.');
    }

    return {
      ok: true,
      network,
      endpoint_used: endpoint,
      slot,
      observed_at: nowSec,
      quote_vault: qv,
      base_vault: bv,
      quote_mint: qInfo.mint ?? null,
      base_mint: bInfo.mint ?? null,
      quote_decimals: typeof qInfo.tokenAmount.decimals === 'number' ? qInfo.tokenAmount.decimals : null,
      base_decimals: typeof bInfo.tokenAmount.decimals === 'number' ? bInfo.tokenAmount.decimals : null,
      quote_reserve_raw: qInfo.tokenAmount.amount,
      token_reserve_raw: bInfo.tokenAmount.amount,
    };
  } catch (err) {
    return {
      ok: false,
      network,
      endpoint_used: endpoint,
      slot: null,
      observed_at: nowSec,
      quote_vault: qv,
      base_vault: bv,
      quote_mint: null,
      base_mint: null,
      quote_decimals: null,
      base_decimals: null,
      quote_reserve_raw: null,
      token_reserve_raw: null,
      error: err instanceof Error ? err.message : 'Vault poll failed',
    };
  }
}

export async function fetchAndDecodeMigration(req: {
  network?: 'mainnet-beta' | 'devnet';
  signature: string;
  rpcUrl?: string;
}): Promise<{ ok: boolean; migration?: DecodedMigrationResult; error?: string }> {
  const network = req.network === 'devnet' ? 'devnet' : 'mainnet-beta';
  const clean = req.signature.trim();
  if (!BASE58_RE.test(clean) || clean.length < 64) {
    return { ok: false, error: 'Provide a valid base58 Solana transaction signature (64–90 chars).' };
  }
  const endpoint = req.rpcUrl && req.rpcUrl.trim().length > 0 ? req.rpcUrl.trim() : DEFAULT_ENDPOINTS[network];
  if (!isSafeRpcUrl(endpoint)) {
    return { ok: false, error: 'RPC URL must use https:// (or http://localhost).' };
  }
  try {
    const tx = await rpcCall<ParsedSolanaTx | null>(endpoint, 'getTransaction', [
      clean,
      { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' },
    ]);
    return { ok: true, migration: decodeMigrationTransaction(tx, clean, network) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Migration RPC fetch failed' };
  }
}

export async function discoverRecentMigration(req?: {
  network?: 'mainnet-beta' | 'devnet';
  rpcUrl?: string;
}): Promise<{ ok: boolean; migration?: DecodedMigrationResult; skipped_noops: number; error?: string }> {
  const network = req?.network === 'devnet' ? 'devnet' : 'mainnet-beta';
  const endpoint = req?.rpcUrl && req.rpcUrl.trim().length > 0 ? req.rpcUrl.trim() : DEFAULT_ENDPOINTS[network];
  if (!isSafeRpcUrl(endpoint)) {
    return { ok: false, skipped_noops: 0, error: 'RPC URL must use https:// (or http://localhost).' };
  }
  try {
    const sigs = await rpcCall<Array<{ signature: string; err: unknown }>>(
      endpoint,
      'getSignaturesForAddress',
      [PUMP_MIGRATION_AUTH, { limit: 25, commitment: 'confirmed' }]
    );
    let skippedNoops = 0;
    let firstFallback: DecodedMigrationResult | null = null;
    for (const s of sigs.filter((x) => !x.err).slice(0, 12)) {
      const tx = await rpcCall<ParsedSolanaTx | null>(endpoint, 'getTransaction', [
        s.signature,
        { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' },
      ]);
      const decoded = decodeMigrationTransaction(tx, s.signature, network);
      if (decoded.verdict === 'ALREADY_MIGRATED_NOOP') {
        skippedNoops++;
        if (!firstFallback) firstFallback = decoded;
        continue;
      }
      if (decoded.verdict === 'CONFIRMED_MIGRATION') {
        return { ok: true, migration: decoded, skipped_noops: skippedNoops };
      }
      if (!firstFallback) firstFallback = decoded;
    }
    if (firstFallback) {
      return { ok: true, migration: firstFallback, skipped_noops: skippedNoops };
    }
    return { ok: false, skipped_noops: skippedNoops, error: 'No recent Pump.fun migration transactions found.' };
  } catch (err) {
    return { ok: false, skipped_noops: 0, error: err instanceof Error ? err.message : 'Migration discovery failed' };
  }
}
