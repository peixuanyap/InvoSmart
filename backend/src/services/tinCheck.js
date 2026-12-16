// backend/src/services/tinCheck.js
// ─────────────────────────────────────────────────────────────────────────────
// Asks LHDN whether a TIN exists and matches its ID number, before a client or
// the company profile is saved (UAT issue 1). A TIN in the right format but
// unknown to LHDN would otherwise be saved and only fail at submission.
//
// Only a clear "not found" from LHDN stops the save. With no MyInvois
// connection, a slow answer or an LHDN outage the record is saved as before:
// the user cannot fix those, and the check runs again on the next save.
// ─────────────────────────────────────────────────────────────────────────────

import { validateTaxpayer } from "./lhdnService.js";
import { RESERVED_TINS, normalizeIdNumber } from "./lhdnValidation.js";

/** What LHDN is asked about: null when there is nothing to ask. */
export const tinQuestion = ({ tin, registrationType, registrationNo }) => {
  const value = String(tin || "").trim().toUpperCase();
  if (!value || RESERVED_TINS.has(value) || !registrationNo) return null;
  return {
    tin: value,
    idType: String(registrationType || "BRN").toUpperCase(),
    idValue: normalizeIdNumber(registrationType || "BRN", registrationNo),
  };
};

/**
 * LHDN's answer, or null when it cannot be had in time (not connected, error,
 * slower than `ms`). `validate` is replaceable for tests.
 */
export const askLhdnNow = async (identity, { ms = 8000, validate = validateTaxpayer } = {}) => {
  const q = tinQuestion(identity);
  if (!q) return null;
  let timer;
  try {
    return await Promise.race([
      validate(q.tin, q.idType, q.idValue),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), ms); }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};

/** The message shown when LHDN does not know the TIN with that ID number. */
export const tinRefusal = (identity) => {
  const q = tinQuestion(identity);
  return `LHDN cannot find TIN ${q.tin} with ${q.idType} ${q.idValue}. Check both against the ` +
    "registration documents, or look the TIN up with LHDN's Search TIN, then save again.";
};
