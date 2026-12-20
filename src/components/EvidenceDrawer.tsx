import React from 'react';
import { X } from 'lucide-react';
import type { EvidenceItem } from './types';
import { StatusLabel } from './StatusLabel';

interface EvidenceDrawerProps {
  item: EvidenceItem | null;
  onClose: () => void;
}

export function EvidenceDrawer({ item, onClose }: EvidenceDrawerProps) {
  if (!item) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-[#0F172A]/25"
      role="dialog"
      aria-modal="true"
      aria-label="Evidence inspector"
    >
      <div className="flex-1" onClick={onClose} />
      <aside className="w-full max-w-lg bg-white border-l border-[#E2E8F0] h-full flex flex-col overflow-hidden">
        <div className="flex items-start justify-between gap-4 px-6 py-4 border-b border-[#E2E8F0]">
          <div className="min-w-0">
            <div className="flex items-center gap-2 mb-1">
              <span className="text-xs font-mono text-[#64748B]">{item.agent}</span>
              <StatusLabel state={item.outcome} />
            </div>
            <h2 className="text-base font-semibold text-[#0F172A] truncate">{item.title}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close evidence drawer"
            className="p-2 text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9] rounded border border-transparent hover:border-[#E2E8F0] transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 py-5 space-y-5 text-sm">
          <div>
            <div className="text-xs font-medium text-[#64748B] mb-1">Exact Reason</div>
            <p className="text-[#0F172A] leading-relaxed bg-[#F8FAFC] border border-[#E2E8F0] rounded p-3">
              {item.reason}
            </p>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 border-y border-[#E2E8F0] py-4">
            <div>
              <div className="text-xs text-[#64748B] mb-0.5">Policy Threshold</div>
              <div className="font-mono text-xs text-[#0F172A] break-all">{item.threshold}</div>
            </div>
            <div>
              <div className="text-xs text-[#64748B] mb-0.5">Source Event ID</div>
              <div className="font-mono text-xs text-[#0F172A] break-all">{item.event_id ?? 'N/A'}</div>
            </div>
            <div>
              <div className="text-xs text-[#64748B] mb-0.5">Policy Version</div>
              <div className="font-mono text-xs text-[#0F172A]">{item.policy_version ?? 'v2.0.0-fixture'}</div>
            </div>
            <div>
              <div className="text-xs text-[#64748B] mb-0.5">Decoder Version</div>
              <div className="font-mono text-xs text-[#0F172A]">{item.decoder_version ?? 'solana-cpmm-decoder/2.0.0'}</div>
            </div>
            <div>
              <div className="text-xs text-[#64748B] mb-0.5">Timestamp (Unix)</div>
              <div className="font-mono text-xs text-[#0F172A] tabular-nums">{item.timestamp ?? '—'}</div>
            </div>
            <div>
              <div className="text-xs text-[#64748B] mb-0.5">Correction ID</div>
              <div className="font-mono text-xs text-[#0F172A]">{item.correction_id ?? 'None (Active)'}</div>
            </div>
          </div>

          <div>
            <div className="text-xs font-medium text-[#64748B] mb-1.5">Raw Evidence Payload</div>
            <pre className="bg-[#0F172A] text-[#E2E8F0] text-xs font-mono p-4 rounded overflow-x-auto leading-relaxed">
              {JSON.stringify(item.raw_evidence, null, 2)}
            </pre>
          </div>
        </div>
      </aside>
    </div>
  );
}
