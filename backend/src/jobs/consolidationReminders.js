// backend/src/jobs/consolidationReminders.js
// ─────────────────────────────────────────────────────────────────────────────
// Reminds approvers to close last month's consolidated e-Invoice. LHDN wants
// it within 7 calendar days after the month end (Specific Guideline §3.6.2),
// so reminders go out from the 1st, again on the 5th and the 7th, and daily
// once it is overdue. At most one reminder per batch per day.
// ─────────────────────────────────────────────────────────────────────────────

import pool from '../config/db.js';
import { notify, NOTIFY, usersWithPermission } from '../services/notificationService.js';
import { klToday, deadlineFor, monthBounds } from '../services/consolidationService.js';
import { BATCH_TYPES } from '../config/consolidationRules.js';

const REMIND_DAYS = new Set([1, 5, 7]);

/** Which reminder (if any) is due today for a batch of `periodMonth`. */
export const reminderFor = (periodMonth, today) => {
  const { end } = monthBounds(periodMonth);
  if (today <= end) return null; // the month is still running
  const deadline = deadlineFor(periodMonth);
  if (today > deadline) return { kind: 'overdue', deadline };
  const day = Number(today.slice(8, 10));
  if (!REMIND_DAYS.has(day)) return null;
  return { kind: day === 7 ? 'last_day' : 'due', deadline };
};

const alreadyRemindedToday = async (companyId, link) => {
  const { rows } = await pool.query(
    `SELECT 1 FROM notifications
      WHERE company_id = $1 AND type = $2 AND link = $3
        AND created_at >= date_trunc('day', NOW() AT TIME ZONE 'Asia/Kuala_Lumpur') AT TIME ZONE 'Asia/Kuala_Lumpur'
      LIMIT 1`,
    [companyId, NOTIFY.CONSOLIDATION_DUE, link],
  );
  return rows.length > 0;
};

export const runConsolidationReminders = async (now = new Date()) => {
  const today = klToday(now);
  const { rows } = await pool.query(
    `SELECT id, company_id, to_char(period_month, 'YYYY-MM-DD') AS period_month, type, branch
       FROM consolidation_batch
      WHERE status IN ('open', 'rejected')
        AND period_month < date_trunc('month', $1::date)
        AND deadline >= $1::date - INTERVAL '31 days'`,
    [today],
  );
  let sent = 0;
  for (const b of rows) {
    const r = reminderFor(b.period_month, today);
    if (!r) continue;
    const link = `/consolidated/${b.id}`;
    if (await alreadyRemindedToday(b.company_id, link)) continue;
    const label = `${BATCH_TYPES[b.type]?.label || 'Consolidated'} ${b.period_month.slice(0, 7)}${b.branch ? ` (${b.branch})` : ''}`;
    const title =
      r.kind === 'overdue'
        ? `Overdue: consolidated e-Invoice for ${label}`
        : r.kind === 'last_day'
          ? `Last day: submit the consolidated e-Invoice for ${label}`
          : `Ready to submit: consolidated e-Invoice for ${label}`;
    await notify({
      companyId: b.company_id,
      userIds: await usersWithPermission(b.company_id, 'can_approve_invoices'),
      type: NOTIFY.CONSOLIDATION_DUE,
      title,
      body: `LHDN expects it by ${r.deadline} (7 days after the month end).`,
      link,
    });
    sent++;
  }
  return sent;
};
