import React from 'react';

const TONE_MAP: Record<string, string> = {
  // Stable / OK / Pass
  STABLE: 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]',
  OK: 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]',
  PASS: 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]',
  PASSED: 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]',
  ACCEPT: 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]',
  POOL_LINKED: 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]',
  ELIGIBLE: 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]',
  HEALTHY: 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]',
  NOMINAL: 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]',
  VALIDATED: 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]',
  TESTED: 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]',
  BACKUP_AVAILABLE: 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]',
  ACTIVE: 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]',
  RUNNING: 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]',
  CLOSED: 'text-[#334155] bg-[#F1F5F9] border-[#CBD5E1]',

  // Stressed / Provisional / Warning
  STRESSED: 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]',
  STRESSED_WITHDRAWAL: 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]',
  PROVISIONAL: 'text-[#92400E] bg-[#FEF3C7] border-[#FCD34D]',
  SINGLE_POOL: 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]',
  PAUSED: 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]',
  WAITING: 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]',
  FLAT: 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]',
  READ_ONLY_RPC: 'text-[#1D4ED8] bg-[#EFF6FF] border-[#BFDBFE]',
  DUPLICATE_IGNORED: 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]',
  CURVE_ACTIVE: 'text-[#1D4ED8] bg-[#EFF6FF] border-[#BFDBFE]',
  MIGRATION_SEEN: 'text-[#1D4ED8] bg-[#EFF6FF] border-[#BFDBFE]',
  DEGRADED: 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]',
  OPEN: 'text-[#1D4ED8] bg-[#EFF6FF] border-[#BFDBFE]',
  COUNTED: 'text-[#1D4ED8] bg-[#EFF6FF] border-[#BFDBFE]',
  DUPLICATE_SLOT: 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]',
  GAP_RESET: 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA]',
  DROP_RESET: 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA]',

  // Blocked / Failed / Invalidated
  BLOCKED: 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA]',
  EXIT_BLOCKED: 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA]',
  INVALIDATED: 'text-[#991B1B] bg-[#FEE2E2] border-[#FCA5A5] line-through',
  REJECTED: 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA]',
  SKIP: 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA]',
  NO_BACKUP: 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA]',
  INVENTORY_GAP: 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA]',
  DECIMAL_MISMATCH: 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA]',
  UNRESOLVED: 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA]',
  UNSUPPORTED: 'text-[#64748B] bg-[#F8FAFC] border-[#CBD5E1]',
  UNKNOWN: 'text-[#9A3412] bg-[#FFF7ED] border-[#FED7AA]',
  HALTED: 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA]',
  RESET: 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA]',
  SUSPENDED: 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA]',
  CONFIRMED_MIGRATION: 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]',
  ALREADY_MIGRATED_NOOP: 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]',
  UNRESOLVED_MIGRATION: 'text-[#9A3412] bg-[#FFF7ED] border-[#FED7AA]',
  NOT_A_MIGRATION: 'text-[#64748B] bg-[#F8FAFC] border-[#CBD5E1]',
  FIXTURE_TESTED: 'text-[#1D4ED8] bg-[#EFF6FF] border-[#BFDBFE]',
  FILLED: 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]',
  PARTIAL: 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]',
  UNFILLED: 'text-[#64748B] bg-[#F8FAFC] border-[#CBD5E1]',
  BLOCKED_SESSION: 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]',
  BLOCKED_HALT: 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA]',
  BLOCKED_SEQUENCE: 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA]',
  BLOCKED_INVALID_BOOK: 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA]',
  REGULAR_OPEN: 'text-[#15803D] bg-[#F0FDF4] border-[#BBF7D0]',
  PRE_MARKET: 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]',
  AFTER_HOURS: 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]',
  MARKET_CLOSED: 'text-[#64748B] bg-[#F8FAFC] border-[#CBD5E1]',
  PARTIAL_GAP_EXIT: 'text-[#B45309] bg-[#FFFBEB] border-[#FDE68A]',
  EXIT_BLOCKED_GAP: 'text-[#B91C1C] bg-[#FEF2F2] border-[#FECACA]',
};

export function StatusLabel({ state }: { state: string }) {
  const cls = TONE_MAP[state] ?? 'text-[#334155] bg-[#F1F5F9] border-[#E2E8F0]';
  return (
    <span className={`inline-block px-2 py-0.5 text-[11px] font-mono font-medium border rounded whitespace-nowrap shrink-0 ${cls}`}>
      {state.replace(/_/g, ' ')}
    </span>
  );
}
