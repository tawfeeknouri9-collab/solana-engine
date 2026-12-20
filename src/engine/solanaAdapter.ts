/**
 * Read-only Solana RPC Adapter (no signer, no seed phrases, no transaction submission).
 * Resolves a public migration signature or mint account via standard JSON-RPC.
 */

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
      [RAYDIUM_CPMM_PROGRAM, { limit: 10, commitment: 'confirmed' }]
    );
    const okSig = sigs.find((s) => !s.err);
    if (!okSig) {
      throw new Error('No confirmed non-error CPMM transactions returned.');
    }
    const tx = await rpcCall<{
      slot?: number;
      blockTime?: number | null;
      version?: number | string;
      meta?: {
        fee?: number;
        postTokenBalances?: Array<{ mint?: string; owner?: string; uiTokenAmount?: { decimals?: number; amount?: string } }>;
      };
    } | null>(endpoint, 'getTransaction', [
      okSig.signature,
      { encoding: 'jsonParsed', maxSupportedTransactionVersion: 1, commitment: 'confirmed' },
    ]);

    const balances = tx?.meta?.postTokenBalances ?? [];
    // Find vault authority owning both quote and base token balances in this CPMM tx
    const byOwner = new Map<string, typeof balances>();
    for (const b of balances) {
      if (!b.owner || !b.mint) continue;
      const list = byOwner.get(b.owner) ?? [];
      list.push(b);
      byOwner.set(b.owner, list);
    }
    let vaultOwner: string | null = null;
    let pair = balances;
    for (const [owner, list] of byOwner.entries()) {
      const uniqueMints = new Set(list.map((x) => x.mint));
      if (uniqueMints.size >= 2) {
        vaultOwner = owner;
        pair = list;
        break;
      }
    }

    const quoteBal = pair.find((b) => b.mint === WSOL_MINT) ?? pair[1] ?? null;
    const baseBal = pair.find((b) => b.mint && b.mint !== quoteBal?.mint) ?? pair[0] ?? null;

    return {
      ok: true,
      network,
      program: RAYDIUM_CPMM_PROGRAM,
      endpoint_used: endpoint,
      signature: okSig.signature,
      slot: tx?.slot ?? okSig.slot,
      block_time: tx?.blockTime ?? okSig.blockTime ?? null,
      tx_version: tx?.version ?? 'legacy',
      base_mint: baseBal?.mint ?? null,
      quote_mint: quoteBal?.mint ?? null,
      base_decimals: baseBal?.uiTokenAmount?.decimals ?? null,
      quote_decimals: quoteBal?.uiTokenAmount?.decimals ?? null,
      fee_lamports: tx?.meta?.fee ?? null,
      vault_owner: vaultOwner,
      base_reserve_raw: baseBal?.uiTokenAmount?.amount ?? null,
      quote_reserve_raw: quoteBal?.uiTokenAmount?.amount ?? null,
      note: 'OBSERVED live Raydium CPMM transaction (read-only). This is a live pool interaction, not yet a verified bonding-curve migration replay.',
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
      base_reserve_raw: null,
      quote_reserve_raw: null,
      note: 'Read-only RPC discovery failed; fixture mode remains active and isolated.',
      error: err instanceof Error ? err.message : 'Discovery failed',
    };
  }
}
