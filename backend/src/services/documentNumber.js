// ─────────────────────────────────────────────────────────────────────────────
// Document numbers: INV-2026-0001, INV-202612-0001, INV-0001, 20261222-0001.
// The running number restarts each period (year, month or day) and continues
// from the highest number this company has used in it.
// ─────────────────────────────────────────────────────────────────────────────
import { malaysiaDay } from "./malaysiaTime.js";

export const NUMBER_FORMATS = ["PREFIX-YYYY-NNNN", "PREFIX-YYYYMM-NNNN", "PREFIX-NNNN", "YYYYMMDD-NNNN"];
export const DEFAULT_FORMAT = "PREFIX-YYYY-NNNN";

/** A prefix as it may appear in a number: letters and digits, at most 10. */
export const cleanPrefix = (p) => String(p ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 10);

const parts = (now) => {
  const day = malaysiaDay(now);                       // the Malaysian date, not the server's
  return { yyyy: day.slice(0, 4), yyyymm: day.slice(0, 4) + day.slice(5, 7), yyyymmdd: day.replace(/-/g, "") };
};

/** The start of every number in this period, e.g. "INV-2026-" (LIKE pattern = this + "%"). */
export const periodStem = (format, prefix, now = new Date()) => {
  const { yyyy, yyyymm, yyyymmdd } = parts(now);
  switch (format) {
    case "PREFIX-YYYYMM-NNNN": return `${prefix}-${yyyymm}-`;
    case "PREFIX-NNNN":        return `${prefix}-`;
    case "YYYYMMDD-NNNN":      return `${yyyymmdd}-`;
    default:                   return `${prefix}-${yyyy}-`;
  }
};

/** The number after the highest one used in this period. */
export const nextNumber = (format, prefix, usedNumbers = [], now = new Date()) => {
  const stem = periodStem(format, prefix, now);
  let max = 0;
  for (const n of usedNumbers) {
    if (!String(n).startsWith(stem)) continue;
    const rest = String(n).slice(stem.length);
    if (/^\d+$/.test(rest)) max = Math.max(max, parseInt(rest, 10));
  }
  return { invoiceNumber: stem + String(max + 1).padStart(4, "0"), nextSeq: max + 1 };
};
