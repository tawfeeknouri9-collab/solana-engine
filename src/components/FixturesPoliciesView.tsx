import React, { useState } from 'react';
import { Play } from 'lucide-react';
import type { EvidenceItem, FixtureReport, PolicyConfig } from './types';
import { StatusLabel } from './StatusLabel';

interface FixturesViewProps {
  report: FixtureReport | null;
  running: boolean;
  onRunFixtures: () => void;
  onOpenEvidence: (item: EvidenceItem) => void;
}

export function FixturesView({ report, running, onRunFixtures, onOpenEvidence }: FixturesViewProps) {
  return (
    <div className="space-y-6">
      <section className="bg-white border border-[#E2E8F0] rounded p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-sm font-semibold text-[#0F172A]">Deterministic Fixture Suite (V3.1 — 18 Checks)</h2>
          <p className="text-xs text-[#64748B] mt-0.5">
            Split into independent Phase 1 (Solana), Phase 2 (Replay), and Phase 3 (Equities) gates so Phase 3 never blocks Solana testing.
          </p>
        </div>
        <button
          type="button"
          onClick={onRunFixtures}
          disabled={running}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-[#0F172A] text-white rounded hover:bg-[#1E293B] disabled:opacity-60 whitespace-nowrap"
        >
          <Play className="w-3.5 h-3.5" />
          {running ? 'Running Suite…' : 'Run Fixture Suite'}
        </button>
      </section>

      {report && (
        <>
          {report.gate_summary && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              {[
                { label: 'Phase 1 · Solana MVP Gate', data: report.gate_summary.phase_1_solana },
                { label: 'Phase 2 · Replay & Rollback Gate', data: report.gate_summary.phase_2_replay },
                { label: 'Phase 3 · Equities Orderbook (Isolated)', data: report.gate_summary.phase_3_equities },
              ].map((g) => (
                <div key={g.label} className="bg-white border border-[#E2E8F0] rounded px-4 py-3 flex items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-medium text-[#334155]">{g.label}</div>
                    <div className="text-sm font-mono tabular-nums font-semibold text-[#0F172A]">
                      {g.data.passed}/{g.data.total} passed
                    </div>
                  </div>
                  <StatusLabel state={g.data.ok ? 'PASS' : 'BLOCKED'} />
                </div>
              ))}
            </div>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-white border border-[#E2E8F0] rounded p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#0F172A]">Sample Accepted Ticket Proof</span>
                <StatusLabel state="ACCEPT" />
              </div>
              <pre className="text-[11px] font-mono bg-[#F8FAFC] border border-[#E2E8F0] p-3 rounded whitespace-pre-wrap break-words">
                {JSON.stringify(report.sample_accepted_ticket, null, 2)}
              </pre>
            </div>
            <div className="bg-white border border-[#E2E8F0] rounded p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#0F172A]">Sample Blocked Exit Proof</span>
                <StatusLabel state="EXIT_BLOCKED" />
              </div>
              <pre className="text-[11px] font-mono bg-[#FEF2F2]/50 border border-[#FECACA] p-3 rounded whitespace-pre-wrap break-words">
                {JSON.stringify(report.sample_blocked_exit, null, 2)}
              </pre>
            </div>
          </div>

          <section className="bg-white border border-[#E2E8F0] rounded overflow-hidden">
            <div className="px-5 py-3 border-b border-[#E2E8F0] flex items-center justify-between text-xs">
              <span className="font-semibold text-[#0F172A]">
                Expected vs. Actual Report ({report.passed_tests}/{report.total_tests} passed)
              </span>
              <span className="font-mono text-[#64748B]">{report.run_at}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569]">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">ID</th>
                    <th className="text-left px-3 py-2 font-medium">Test</th>
                    <th className="text-left px-3 py-2 font-medium">Status</th>
                    <th className="text-left px-3 py-2 font-medium">Expected</th>
                    <th className="text-left px-3 py-2 font-medium">Actual</th>
                    <th className="text-left px-3 py-2 font-medium whitespace-nowrap">Evidence</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {report.results.map((r) => (
                    <tr key={r.id} className="hover:bg-[#F8FAFC]">
                      <td className="px-3 py-2.5 font-mono text-[#0F172A] whitespace-nowrap">{r.id}</td>
                      <td className="px-3 py-2.5 font-medium text-[#0F172A] min-w-[150px]">{r.title}</td>
                      <td className="px-3 py-2.5 whitespace-nowrap"><StatusLabel state={r.passed ? 'PASS' : 'BLOCKED'} /></td>
                      <td className="px-3 py-2.5 font-mono text-[#475569] [overflow-wrap:anywhere]">{r.expected}</td>
                      <td className="px-3 py-2.5 font-mono text-[#0F172A] [overflow-wrap:anywhere]">{r.actual}</td>
                      <td className="px-3 py-2.5 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() =>
                            onOpenEvidence({
                              title: `${r.id}: ${r.title}`,
                              agent: r.category,
                              outcome: r.passed ? 'PASS' : 'BLOCKED',
                              reason: r.actual,
                              threshold: r.expected,
                              raw_evidence: r.evidence,
                            })
                          }
                          className="text-[#1D4ED8] hover:underline whitespace-nowrap"
                        >
                          Inspect
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}

interface PoliciesViewProps {
  activePolicy: PolicyConfig;
  policies: Array<{ policy: PolicyConfig; is_active: boolean; created_at: string }>;
  onSavePolicy: (policyJson: string, activate: boolean) => Promise<{ ok: boolean; errors?: string[] }>;
}

export function PoliciesView({ activePolicy, policies, onSavePolicy }: PoliciesViewProps) {
  const [draft, setDraft] = useState(() => JSON.stringify(activePolicy, null, 2));
  const [validationMsg, setValidationMsg] = useState<{ ok: boolean; lines: string[] } | null>(null);

  const handleSubmit = async (activate: boolean) => {
    const res = await onSavePolicy(draft, activate);
    if (res.ok) {
      setValidationMsg({ ok: true, lines: [activate ? 'Policy validated and activated. Historical decisions remain pinned to their original version.' : 'Policy validated and stored.'] });
    } else {
      setValidationMsg({ ok: false, lines: res.errors ?? ['Policy validation failed.'] });
    }
  };

  const loadInvalidSample = () => {
    setDraft(
      JSON.stringify(
        {
          policy_version: '',
          schema_version: '1.0.0',
          adapter: 'CLMM_UNSUPPORTED',
          stable_seconds: 0,
        },
        null,
        2
      )
    );
    setValidationMsg(null);
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
      <section className="lg:col-span-7 bg-white border border-[#E2E8F0] rounded p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-semibold text-[#0F172A]">Policy Engine Editor (JSON Schema v2.0.0)</h2>
            <p className="text-xs text-[#64748B]">Rejects invalid, incomplete, or unsupported policies before saving.</p>
          </div>
          <button
            type="button"
            onClick={loadInvalidSample}
            className="text-xs text-[#B91C1C] hover:underline whitespace-nowrap"
          >
            Load Invalid Sample
          </button>
        </div>

        <textarea
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          rows={18}
          aria-label="Policy JSON document"
          className="w-full font-mono text-xs bg-[#0F172A] text-[#E2E8F0] p-4 rounded border border-[#CBD5E1] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]"
        />

        {validationMsg && (
          <div
            className={`text-xs rounded border p-3 ${
              validationMsg.ok
                ? 'bg-[#F0FDF4] border-[#BBF7D0] text-[#15803D]'
                : 'bg-[#FEF2F2] border-[#FECACA] text-[#B91C1C]'
            }`}
          >
            <ul className="space-y-1 font-mono">
              {validationMsg.lines.map((line, idx) => (
                <li key={idx}>{line}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleSubmit(false)}
            className="px-3.5 py-2 text-xs font-medium bg-white text-[#0F172A] border border-[#CBD5E1] rounded hover:bg-[#F8FAFC]"
          >
            Validate & Store
          </button>
          <button
            type="button"
            onClick={() => handleSubmit(true)}
            className="px-3.5 py-2 text-xs font-medium bg-[#0F172A] text-white rounded hover:bg-[#1E293B]"
          >
            Validate & Activate Version
          </button>
        </div>
      </section>

      <section className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded p-5 space-y-3">
        <h3 className="text-sm font-semibold text-[#0F172A]">Immutable Policy History</h3>
        <div className="space-y-2.5">
          {policies.map((entry) => (
            <div key={entry.policy.policy_version} className="p-3 border border-[#E2E8F0] rounded bg-[#F8FAFC] space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-[#0F172A]">{entry.policy.policy_version}</span>
                {entry.is_active && <StatusLabel state="ACTIVE" />}
              </div>
              <div className="text-[11px] font-mono text-[#475569]">
                network={entry.policy.network} · adapter={entry.policy.adapter} · backup={String(entry.policy.require_backup)}
              </div>
              <div className="text-[11px] text-[#64748B]">
                stable≥{entry.policy.stable_seconds}s · samples≥{entry.policy.min_samples} · max_ticket={entry.policy.max_ticket_quote}
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
