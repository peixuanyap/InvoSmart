// backend/src/services/malaysiaTime.js
// ─────────────────────────────────────────────────────────────────────────────
// One meaning for an invoice's issue date and time, whatever timezone the
// server or database runs in.
//
//   issue_date  the day the user chose, in Malaysia
//   issue_time  the Malaysian wall-clock time it was issued (written as
//               (NOW() AT TIME ZONE 'Asia/Kuala_Lumpur')::time)
//
// LHDN wants IssueDate and IssueTime in UTC (e-Invoice Guideline: "The date
// and time ... in UTC") and accepts a document only within 72 hours of it.
// So the Malaysian date + time are turned into one instant, and that instant
// is written out in UTC.
// ─────────────────────────────────────────────────────────────────────────────

export const MALAYSIA_TZ = "Asia/Kuala_Lumpur";
const OFFSET_MS = 8 * 3600_000; // Malaysia has no daylight saving

/** 'YYYY-MM-DD' of a DATE value (Date or string) as the Malaysian day. */
export const malaysiaDay = (v) => {
  if (!v) return null;
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null;
    return new Date(v.getTime() + OFFSET_MS).toISOString().slice(0, 10);
  }
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const d = new Date(s);
  return Number.isNaN(d.getTime()) ? s.slice(0, 10) : malaysiaDay(d);
};

/** The moment an invoice was issued: its Malaysian date and time as one Date. */
export const issuedAt = (issueDate, issueTime) => {
  const day = malaysiaDay(issueDate);
  if (!day) return null;
  const m = String(issueTime || "00:00:00").match(/(\d{2}):(\d{2})(?::(\d{2}))?/);
  const time = m ? `${m[1]}:${m[2]}:${m[3] || "00"}` : "00:00:00";
  const d = new Date(`${day}T${time}+08:00`);
  return Number.isNaN(d.getTime()) ? null : d;
};

/** IssueDate / IssueTime for LHDN: the issue moment in UTC. */
export const lhdnIssueDateTime = (issueDate, issueTime) => {
  const d = issuedAt(issueDate, issueTime);
  if (!d) return { date: undefined, time: "00:00:00Z" };
  const iso = d.toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 19) + "Z" };
};

/** Malaysian wall-clock time now, 'HH:MM:SS'. */
export const malaysiaTimeNow = (now = new Date()) =>
  new Date(now.getTime() + OFFSET_MS).toISOString().slice(11, 19);
