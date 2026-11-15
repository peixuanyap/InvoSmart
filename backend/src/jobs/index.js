// backend/src/jobs/index.js
// In-process timers. Enough for a single server; set DISABLE_JOBS=true to
// turn them off (tests, or when a second instance is running).

import { runConsolidationReminders } from './consolidationReminders.js';
import { runLhdnStatusSync } from './lhdnStatusSync.js';

const MINUTE = 60 * 1000;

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
  const sync = safely('lhdnStatusSync', runLhdnStatusSync);
  setTimeout(reminders, MINUTE);
  setTimeout(sync, 2 * MINUTE);
  setInterval(reminders, 60 * MINUTE).unref();
  setInterval(sync, 30 * MINUTE).unref();
};
