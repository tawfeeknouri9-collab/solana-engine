import React, { useState } from 'react';
import type { EngineStatusResponse } from './types';
import { StatusLabel } from './StatusLabel';

export function AdaptersConfigView({ status }: { status: EngineStatusResponse }) {
  const [network, setNetwork] = useState<'mainnet-beta' | 'devnet'>('mainnet-beta');
  const [input, setInput] = useState('');
  const [quoteAsset, setQuoteAsset] = useState('So11111111111111111111111111111111111111112');
  const [paperBalance, setPaperBalance] = useState('500');
  const [maxTicket, setMaxTicket] = useState('100');
  const [dataSource, setDataSource] = useState('public-readonly-rpc');
  const [loading, setLoading] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [result, setResult] = useState<Record<string, unknown> | null>(null);

  const handleInspect = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setResult(null);
    try {
      const res = await fetch('/api/solana/inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ network, input, quoteAsset }),
      });
      const json = (await res.json()) as Record<string, unknown>;
      setResult(json);
    } catch (err) {
      setResult({ ok: false, error: err instanceof Error ? err.message : 'Request failed' });
    } finally {
      setLoading(false);
    }
  };

  const handleDiscover = async (prefer: 'signature' | 'mint') => {
    setDiscovering(true);
    setResult(null);
    try {
      const res = await fetch('/api/solana/discover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ network }),
      });
      const json = (await res.json()) as Record<string, unknown>;
      setResult(json);
      if (json.ok) {
        const picked = prefer === 'signature' ? json.signature : json.base_mint;
        if (typeof picked === 'string' && picked.length > 0) setInput(picked);
        if (typeof json.quote_mint === 'string' && json.quote_mint.length > 0) setQuoteAsset(json.quote_mint);
      }
    } catch (err) {
      setResult({ ok: false, error: err instanceof Error ? err.message : 'Discovery failed' });
    } finally {
      setDiscovering(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Read-only intake form requesting the 6 required config parameters */}
      <section className="bg-white border border-[#E2E8F0] rounded p-5 space-y-4">
        <div>
          <h2 className="text-sm font-semibold text-[#0F172A]">Read-Only Solana Target Lookup</h2>
          <p className="text-xs text-[#64748B] mt-0.5">
            Provide a mint address or public migration signature. Never enter seed phrases or private keys; no signing or swap submission exists in this application.
          </p>
        </div>

        <form onSubmit={handleInspect} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-[#334155]">Network</span>
            <select
              value={network}
              onChange={(e) => setNetwork(e.target.value as 'mainnet-beta' | 'devnet')}
              className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs"
            >
              <option value="mainnet-beta">mainnet-beta</option>
              <option value="devnet">devnet</option>
            </select>
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-[#334155]">Mint or Migration Signature</span>
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Base58 mint or tx signature"
              className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-[#334155]">Quote Asset Mint</span>
            <input
              type="text"
              value={quoteAsset}
              onChange={(e) => setQuoteAsset(e.target.value)}
              className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-[#334155]">Paper Balance (quote)</span>
            <input
              type="text"
              value={paperBalance}
              onChange={(e) => setPaperBalance(e.target.value)}
              className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs tabular-nums"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-[#334155]">Max Ticket (quote)</span>
            <input
              type="text"
              value={maxTicket}
              onChange={(e) => setMaxTicket(e.target.value)}
              className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs tabular-nums"
            />
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-medium text-[#334155]">Data Source</span>
            <select
              value={dataSource}
              onChange={(e) => setDataSource(e.target.value)}
              className="w-full px-3 py-2 border border-[#CBD5E1] rounded bg-white text-[#0F172A] font-mono text-xs"
            >
              <option value="public-readonly-rpc">public-readonly-rpc</option>
              <option value="fixture-replay">fixture-replay (isolated)</option>
            </select>
          </label>
          <div className="md:col-span-2 lg:col-span-3 flex flex-wrap items-center gap-3">
            <button
              type="submit"
              disabled={loading || discovering || !input.trim()}
              className="px-4 py-2 text-xs font-medium bg-[#0F172A] text-white rounded hover:bg-[#1E293B] disabled:opacity-50 whitespace-nowrap"
            >
              {loading ? 'Querying Read-Only RPC…' : 'Resolve Target (Read-Only)'}
            </button>
            <button
              type="button"
              disabled={loading || discovering}
              onClick={() => handleDiscover('signature')}
              className="px-3.5 py-2 text-xs font-medium border border-[#CBD5E1] bg-white text-[#0F172A] rounded hover:bg-[#F8FAFC] disabled:opacity-50 whitespace-nowrap"
            >
              {discovering ? 'Fetching Live Target…' : 'Fetch Live CPMM Signature'}
            </button>
            <button
              type="button"
              disabled={loading || discovering}
              onClick={() => handleDiscover('mint')}
              className="px-3.5 py-2 text-xs font-medium border border-[#CBD5E1] bg-white text-[#0F172A] rounded hover:bg-[#F8FAFC] disabled:opacity-50 whitespace-nowrap"
            >
              Fetch Live CPMM Mint
            </button>
            <span className="text-[11px] text-[#64748B]">Fixture results remain strictly separated from live RPC lookups.</span>
          </div>
        </form>

        {result && (
          <pre className="text-xs font-mono bg-[#0F172A] text-[#E2E8F0] p-4 rounded overflow-x-auto">
            {JSON.stringify(result, null, 2)}
          </pre>
        )}
      </section>

      {/* Multi-Market Adapter Registry */}
      <section className="bg-white border border-[#E2E8F0] rounded overflow-hidden">
        <div className="px-5 py-3.5 border-b border-[#E2E8F0]">
          <h3 className="text-sm font-semibold text-[#0F172A]">Multi-Market Adapter Registry (Tested vs. Unsupported)</h3>
          <p className="text-xs text-[#64748B]">Core 6 agents remain venue-agnostic. Unsupported layouts and equity exchanges stay explicitly marked UNSUPPORTED until their tests pass.</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569]">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium">Adapter</th>
                <th className="text-left px-4 py-2.5 font-medium">Domain</th>
                <th className="text-left px-4 py-2.5 font-medium">Status</th>
                <th className="text-left px-4 py-2.5 font-medium">Notes</th>
                <th className="text-left px-4 py-2.5 font-medium">Outstanding Tests</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {status.adapters.map((a) => (
                <tr key={a.id} className="hover:bg-[#F8FAFC]">
                  <td className="px-4 py-2.5">
                    <div className="font-medium text-[#0F172A]">{a.venue}</div>
                    <div className="font-mono text-[11px] text-[#64748B]">{a.module_path}</div>
                  </td>
                  <td className="px-4 py-2.5 font-mono text-[#475569]">{a.domain}</td>
                  <td className="px-4 py-2.5"><StatusLabel state={a.status} /></td>
                  <td className="px-4 py-2.5 text-[#334155]">{a.notes}</td>
                  <td className="px-4 py-2.5 text-[#475569]">{a.tests_required.join(' · ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Architecture Tree */}
      <section className="bg-white border border-[#E2E8F0] rounded p-5 space-y-2">
        <h3 className="text-sm font-semibold text-[#0F172A]">Multi-Market Architecture Layout</h3>
        <pre className="text-xs font-mono bg-[#F8FAFC] border border-[#E2E8F0] text-[#0F172A] p-4 rounded overflow-x-auto leading-relaxed">
          {status.project_tree}
        </pre>
      </section>
    </div>
  );
}
