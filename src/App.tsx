import React, { useCallback, useEffect, useState } from 'react';
import { Activity, FileCode2, FlaskConical, GitCompare, Layers, ShieldCheck, Menu, X } from 'lucide-react';
import type {
  ActiveTab,
  DecisionRecord,
  EngineStatusResponse,
  EventEnvelope,
  EvidenceItem,
  FixtureReport,
  PolicyConfig,
} from './components/types';
import { OverviewView } from './components/OverviewView';
import { InvestigationView } from './components/InvestigationView';
import { ReplayAttributionView } from './components/ReplayAttributionView';
import { FixturesView, PoliciesView } from './components/FixturesPoliciesView';
import { AdaptersConfigView } from './components/AdaptersConfigView';
import { EvidenceDrawer } from './components/EvidenceDrawer';

const NAV_ITEMS: Array<{ id: ActiveTab; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'overview', label: 'Overview', icon: Activity },
  { id: 'investigation', label: 'Investigation', icon: GitCompare },
  { id: 'replay', label: 'Replay & Attribution', icon: Layers },
  { id: 'fixtures', label: 'Fixtures & Tests', icon: FlaskConical },
  { id: 'policies', label: 'Policies', icon: ShieldCheck },
  { id: 'adapters', label: 'Live & Adapters', icon: FileCode2 },
];

export default function App() {
  const [tab, setTab] = useState<ActiveTab>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [status, setStatus] = useState<EngineStatusResponse | null>(null);
  const [events, setEvents] = useState<EventEnvelope[]>([]);
  const [decisions, setDecisions] = useState<DecisionRecord[]>([]);
  const [fixtureReport, setFixtureReport] = useState<FixtureReport | null>(null);
  const [policies, setPolicies] = useState<Array<{ policy: PolicyConfig; is_active: boolean; created_at: string }>>([]);
  const [evidence, setEvidence] = useState<EvidenceItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [controlMessage, setControlMessage] = useState<string | null>(null);
  const [replayNotice, setReplayNotice] = useState<string | null>(null);
  const [runningFixtures, setRunningFixtures] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [sRes, eRes, dRes, fRes, pRes] = await Promise.all([
        fetch('/api/status'),
        fetch('/api/events'),
        fetch('/api/decisions'),
        fetch('/api/fixtures/latest'),
        fetch('/api/policies'),
      ]);
      if (!sRes.ok) throw new Error(`Status endpoint returned ${sRes.status}`);
      const sData = (await sRes.json()) as EngineStatusResponse;
      const eData = (await eRes.json()) as { events: EventEnvelope[] };
      const dData = (await dRes.json()) as { decisions: DecisionRecord[] };
      const fData = (await fRes.json()) as FixtureReport | null;
      const pData = (await pRes.json()) as { policies: Array<{ policy: PolicyConfig; is_active: boolean; created_at: string }> };

      setStatus(sData);
      setEvents(eData.events ?? []);
      setDecisions(dData.decisions ?? []);
      setFixtureReport(fData);
      setPolicies(pData.policies ?? []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load engine state');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleControl = async (action: 'PAUSE' | 'FLAT' | 'HALT' | 'RESUME') => {
    const res = await fetch('/api/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action }),
    });
    const json = (await res.json()) as { message?: string; stuck_exits?: unknown[] };
    const stuckNote = action === 'FLAT' && json.stuck_exits?.length ? ` (${json.stuck_exits.length} unresolved exit stuck)` : '';
    setControlMessage(`${json.message ?? action}${stuckNote}`);
    await loadAll();
  };

  const handleRunFixtures = async () => {
    setRunningFixtures(true);
    try {
      const res = await fetch('/api/fixtures/run', { method: 'POST' });
      const data = (await res.json()) as FixtureReport;
      setFixtureReport(data);
      await loadAll();
    } finally {
      setRunningFixtures(false);
    }
  };

  const handleSavePolicy = async (policyJson: string, activate: boolean) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(policyJson);
    } catch {
      return { ok: false, errors: ['Invalid JSON syntax.'] };
    }
    const res = await fetch('/api/policies', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ policy: parsed, activate }),
    });
    const data = (await res.json()) as { valid?: boolean; errors?: string[] };
    if (!res.ok || !data.valid) {
      return { ok: false, errors: data.errors ?? ['Policy validation failed'] };
    }
    await loadAll();
    return { ok: true };
  };

  const handleSimulateRetraction = async () => {
    const res = await fetch('/api/replay/retract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ block_id: 'blk_310000104' }),
    });
    const out = (await res.json()) as { correctionId: string; invalidatedCount: number; supersededCount: number };
    setReplayNotice(`Retracted blk_310000104 (${out.invalidatedCount} event(s) invalidated, ${out.supersededCount} decision(s) superseded under ${out.correctionId}). Entries paused.`);
    await loadAll();
  };

  const handleResetReplay = async () => {
    await fetch('/api/replay/reset', { method: 'POST' });
    setReplayNotice('Fixture database reset to clean initial baseline.');
    await loadAll();
  };

  const activeNav = NAV_ITEMS.find((n) => n.id === tab);

  return (
    <div className="min-h-screen flex bg-[#F6F7F9] text-[#0F172A]">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex w-60 shrink-0 flex-col bg-white border-r border-[#E2E8F0]">
        <div className="h-14 px-5 flex items-center border-b border-[#E2E8F0]">
          <span className="font-semibold tracking-tight text-sm text-[#0F172A] whitespace-nowrap">
            Solana Intelligence V2
          </span>
        </div>
        <nav className="flex-1 p-3 space-y-1" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#0F172A] text-white'
                    : 'text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {item.label}
              </button>
            );
          })}
        </nav>
        <div className="p-4 border-t border-[#E2E8F0] text-[11px] text-[#64748B] space-y-1">
          <div className="font-medium text-[#334155]">Read-Only Paper Mode</div>
          <div>Zero signing or wallet keys</div>
        </div>
      </aside>

      {/* Mobile Drawer Navigation */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex bg-[#0F172A]/25">
          <aside className="w-64 bg-white border-r border-[#E2E8F0] flex flex-col">
            <div className="h-14 px-4 flex items-center justify-between border-b border-[#E2E8F0]">
              <span className="font-semibold text-sm text-[#0F172A]">Solana Intelligence V2</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="p-2 text-[#475569]"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <nav className="p-3 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center gap-2.5 px-3 py-2.5 text-sm font-medium rounded ${
                      tab === item.id ? 'bg-[#0F172A] text-white' : 'text-[#475569]'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    {item.label}
                  </button>
                );
              })}
            </nav>
          </aside>
          <div className="flex-1" onClick={() => setMobileMenuOpen(false)} />
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 bg-white border-b border-[#E2E8F0] px-4 lg:px-6 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 text-[#475569] hover:text-[#0F172A] rounded"
            >
              <Menu className="w-5 h-5" />
            </button>
            <h1 className="text-sm font-semibold text-[#0F172A] truncate">
              {activeNav?.label ?? 'Overview'}
            </h1>
          </div>
          <div className="flex items-center gap-4 shrink-0">
            <span className="hidden sm:inline text-xs font-mono text-[#64748B] whitespace-nowrap">
              GET /status · SQLite WAL
            </span>
            <button
              type="button"
              onClick={handleRunFixtures}
              disabled={runningFixtures}
              className="px-3.5 py-1.5 text-xs font-medium bg-[#0F172A] text-white rounded hover:bg-[#1E293B] disabled:opacity-60 whitespace-nowrap shrink-0"
            >
              {runningFixtures ? 'Running…' : 'Run Fixtures'}
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 lg:p-6 max-w-[1440px] w-full mx-auto">
          {loading && (
            <div className="bg-white border border-[#E2E8F0] rounded p-8 text-center text-sm text-[#64748B]">
              Loading engine state from SQLite WAL database…
            </div>
          )}
          {error && (
            <div className="bg-[#FEF2F2] border border-[#FECACA] rounded p-4 text-sm text-[#B91C1C]">
              Failed to load engine state: {error}
            </div>
          )}
          {!loading && !error && status && (
            <>
              {tab === 'overview' && (
                <OverviewView
                  status={status}
                  onControl={handleControl}
                  controlMessage={controlMessage}
                  onOpenEvidence={setEvidence}
                  onNavigateInvestigation={() => setTab('investigation')}
                />
              )}
              {tab === 'investigation' && (
                <InvestigationView
                  status={status}
                  events={events}
                  decisions={decisions}
                  onOpenEvidence={setEvidence}
                />
              )}
              {tab === 'replay' && (
                <ReplayAttributionView
                  status={status}
                  onSimulateRetraction={handleSimulateRetraction}
                  onResetReplay={handleResetReplay}
                  replayNotice={replayNotice}
                />
              )}
              {tab === 'fixtures' && (
                <FixturesView
                  report={fixtureReport}
                  running={runningFixtures}
                  onRunFixtures={handleRunFixtures}
                  onOpenEvidence={setEvidence}
                />
              )}
              {tab === 'policies' && (
                <PoliciesView
                  activePolicy={status.active_policy}
                  policies={policies}
                  onSavePolicy={handleSavePolicy}
                />
              )}
              {tab === 'adapters' && <AdaptersConfigView status={status} />}
            </>
          )}
        </main>
      </div>

      <EvidenceDrawer item={evidence} onClose={() => setEvidence(null)} />
    </div>
  );
}
