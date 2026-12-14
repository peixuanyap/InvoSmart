// backend/src/jobs/index.js
// In-process timers. Enough for a single server; set DISABLE_JOBS=true to
// turn them off (tests, or when a second instance is running).

import { runConsolidationReminders } from './consolidationReminders.js';
import { runVerdictSync, runDocumentSync } from './lhdnStatusSync.js';
import { runComplianceAlerts } from './complianceAlerts.js';

const MINUTE = 60 * 1000;
export const VERDICT_SYNC_MINUTES = 2;
export const DOCUMENT_SYNC_MINUTES = 10;

const safely = (name, fn) => async () => {
  try {
    await fn();
  } catch (err) {
    console.warn(`Job ${name} failed: ${err.message}`);
  }
};

export const startBackgroundJobs = () => {
  if (process.env.DISABLE_JOBS === 'true') return;
  const reminders = safely('consolidationReminders', runConsolidationReminders);
  // Verdicts for documents LHDN is still validating: every 2 minutes, so a
  // late Valid/Invalid reaches the user quickly. Everything read through Get
  // Recent Documents (LHDN suggests at most 12 calls a minute): every 10
  // minutes, two calls per connected company (sent and received).
  const verdicts = safely('lhdnVerdictSync', runVerdictSync);
  const documents = safely('lhdnDocumentSync', runDocumentSync);
  // LHDN deadlines (72-hour issue limit, cancel window, certificate expiry): hourly.
  const compliance = safely('complianceAlerts', runComplianceAlerts);
  setTimeout(compliance, 3 * MINUTE);
  setInterval(compliance, 60 * MINUTE).unref();
  setTimeout(reminders, MINUTE);
  setTimeout(verdicts, MINUTE);
  setTimeout(documents, 2 * MINUTE);
  setInterval(reminders, 60 * MINUTE).unref();
  setInterval(verdicts, VERDICT_SYNC_MINUTES * MINUTE).unref();
  setInterval(documents, DOCUMENT_SYNC_MINUTES * MINUTE).unref();
};
