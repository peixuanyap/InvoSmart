// frontend/src/app/core/einvoice/document-timeline.ts
// The Activity list on a document's details page.
//
// Every action is stored as an event (backend services/documentEvents.js):
// who did it, when, and why (a rejection reason) or what changed (an edit).
// Documents created before that history existed only have the latest value
// of each step on the document itself (created_at, pending_since,
// approved_at, validation_datetime, lhdn_cancelled_at); for those, the list is
// built from these and from whatever events were recorded since.

export interface TimelineEvent {
  kind: string;               // the event type, e.g. 'approved'
  title: string;
  at: string | null;          // ISO time; null when the database has no time for it
  note?: string | null;
  tone: 'done' | 'ok' | 'warn' | 'bad' | 'plain';
}

export interface DocumentEvent {
  id: number;
  event: string;
  actor_id: number | null;
  actor_name: string | null;
  at: string;
  note: string | null;
  changes: {
    fields?: Record<string, { from: string | null; to: string | null }>;
    lines?: { from: number; to: number; changed: number };
  } | null;
}

interface TimelineSource {
  status: string;
  created_at?: string | null;
  created_by_name?: string | null;
  pending_since?: string | null;
  approved_at?: string | null;
  approved_by_name?: string | null;
  validation_datetime?: string | null;
  lhdn_cancelled_at?: string | null;
  lhdn_status?: string | null;
  rejection_reason?: string | null;
  updated_at?: string | null;
  events?: DocumentEvent[] | null;
}

const time = (s: string | null | undefined) => (s ? new Date(s).getTime() : NaN);
const by = (name: string | null) => (name ? ` by ${name}` : '');
const money = (v: string | null) =>
  v === null ? '—' : `RM ${Number(v).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** "Client: Maju Jaya → Ah Seng · Total: RM 3,440.00 → RM 3,240.00 · 3 lines (was 2)" */
export const describeEdit = (c: DocumentEvent['changes']): string | null => {
  if (!c) return null;
  const parts = Object.entries(c.fields || {}).map(([label, { from, to }]) =>
    label === 'Total' ? `${label}: ${money(from)} → ${money(to)}` : `${label}: ${from ?? '—'} → ${to ?? '—'}`);
  if (c.lines) {
    parts.push(c.lines.from === c.lines.to
      ? `${c.lines.changed} line${c.lines.changed === 1 ? '' : 's'} changed`
      : `${c.lines.to} line${c.lines.to === 1 ? '' : 's'} (was ${c.lines.from})`);
  }
  return parts.length ? parts.join(' · ') : null;
};

/**
 * LHDN's rejection message, short enough for the Activity list: without the
 * repeated "Rejected by LHDN:", the validator step names, the step headlines,
 * the SDK links and the field paths. The full message stays in the rejection
 * box at the top of the page.
 *   "Rejected by LHDN: Step05-Taxpayer Profile Validator: Step05-Invalid Taxpayer
 *    Profile Validator [Error05]; Step05-…: Buyer TIN is invalid. … Please refer
 *    to https://… (document.Invoice.…)"  →  "Buyer TIN is invalid. …"
 */
export const shortLhdnReason = (note?: string | null): string | null => {
  if (!note) return null;
  const parts = note
    .replace(/^\s*Rejected by LHDN:\s*/i, '')
    .split(/;\s+(?=Step\d+-)/)
    .map((p) => p
      .replace(/^Step\d+-[^:]*:\s*/i, '')                     // "Step05-Taxpayer Profile Validator: "
      .replace(/\(document\.[^)]*\)/g, '')                     // field path
      .replace(/\s*Please refer to\s+https?:\/\/\S+/gi, '')     // SDK link and its lead-in
      .replace(/https?:\/\/\S+/g, '')
      .replace(/\s+/g, ' ')
      .trim())
    .filter((p) => p && !/^Step\d+-Invalid .*\[Error\d+\]$/i.test(p));
  const out = [...new Set(parts)].join(' ');
  return out || note;
};

/** One stored event as a line of the Activity list. */
export const fromEvent = (e: DocumentEvent): TimelineEvent => {
  const who = by(e.actor_name);
  const base = { kind: e.event, at: e.at, note: e.note };
  switch (e.event) {
    case 'created':           return { ...base, title: `Created${who}`, tone: 'done' };
    case 'edited':            return { ...base, title: `Edited${who}`, note: describeEdit(e.changes) ?? e.note, tone: 'done' };
    case 'sent_for_approval': return { ...base, title: `Sent for approval${who}`, tone: 'done' };
    case 'approved':          return { ...base, title: `Approved${who}`, tone: 'ok' };
    case 'rejected':          return { ...base, title: `Rejected${who}`, tone: 'bad' };
    case 'reopened':          return { ...base, title: `Reopened for editing${who}`, tone: 'done' };
    case 'cancelled':         return { ...base, title: `Cancelled${who}`, tone: 'bad' };
    case 'submitted_to_lhdn': return { ...base, title: `Submitted to LHDN${who}`, tone: 'done' };
    case 'lhdn_validated':    return { ...base, title: 'Validated by LHDN', tone: 'ok' };
    case 'lhdn_invalid':      return { ...base, title: 'Rejected by LHDN', note: shortLhdnReason(e.note), tone: 'bad' };
    case 'lhdn_cancelled':    return { ...base, title: `Cancelled in MyInvois${who}`, tone: 'bad' };
    case 'buyer_rejection_requested': return { ...base, title: 'Buyer asked to reject it', tone: 'warn' };
    default:                  return { ...base, title: e.event.replace(/_/g, ' '), tone: 'plain' };
  }
};

/** What the document row itself says (documents from before the history was kept). */
const fromColumns = (d: TimelineSource): TimelineEvent[] => {
  const out: TimelineEvent[] = [];
  out.push({ kind: 'created', title: `Created by ${d.created_by_name || 'someone'}`, at: d.created_at ?? null, tone: 'done' });
  if (d.pending_since) out.push({ kind: 'sent_for_approval', title: 'Sent for approval', at: d.pending_since, tone: 'done' });
  if (d.approved_at || d.approved_by_name) {
    out.push({ kind: 'approved', title: `Approved by ${d.approved_by_name || 'a manager'}`, at: d.approved_at ?? null, tone: 'ok' });
  }
  if (d.validation_datetime) out.push({ kind: 'lhdn_validated', title: 'Validated by LHDN', at: d.validation_datetime, tone: 'ok' });
  if (d.lhdn_cancelled_at) out.push({ kind: 'lhdn_cancelled', title: 'Cancelled in MyInvois', at: d.lhdn_cancelled_at, tone: 'bad' });
  // A rejection keeps its reason but not its time on the row.
  if (d.status === 'rejected') {
    out.push({
      kind: d.lhdn_status === 'Invalid' ? 'lhdn_invalid' : 'rejected',
      title: d.lhdn_status === 'Invalid' ? 'Rejected by LHDN' : 'Rejected',
      at: null,
      note: d.lhdn_status === 'Invalid' ? shortLhdnReason(d.rejection_reason) : d.rejection_reason || null,
      tone: 'bad',
    });
  }
  return out;
};

const ordered = (list: TimelineEvent[]) => {
  const dated = list.filter((e) => !Number.isNaN(time(e.at))).sort((a, b) => time(a.at) - time(b.at));
  return [...dated, ...list.filter((e) => Number.isNaN(time(e.at)))];
};

export const documentTimeline = (d: TimelineSource | null | undefined): TimelineEvent[] => {
  if (!d) return [];
  const events = (d.events || []).map(fromEvent);

  // Full history: the events say everything, already in the order they
  // happened (LHDN's validation time can read earlier than our own clock).
  if (events.some((e) => e.kind === 'created')) return events;

  // Older document: what the row says, except the steps the events now record more precisely.
  const recorded = new Set(events.map((e) => e.kind));
  const out = ordered([...fromColumns(d).filter((c) => !recorded.has(c.kind)), ...events]);
  // "Last updated" only when it says something the list does not already.
  const last = time(d.updated_at);
  const latest = Math.max(...out.map((e) => time(e.at)).filter((t) => !Number.isNaN(t)), -Infinity);
  if (!Number.isNaN(last) && last - latest > 60_000) {
    out.push({ kind: 'updated', title: 'Last updated', at: d.updated_at!, tone: 'plain' });
  }
  return out;
};
