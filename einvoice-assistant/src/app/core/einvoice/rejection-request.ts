/**
 * A buyer's request to reject a validated e-Invoice. LHDN only lets a buyer
 * ask, and the supplier cancel, within 72 hours of validation. After that the
 * request lapses: the document stays valid, and any correction is made with a
 * credit or debit note. So "Rejection requested" is shown only while the
 * window is open; afterwards the document shows as validated, and its page
 * says what the buyer asked.
 */
export const REJECTION_WINDOW_HOURS = 72;

export interface RejectionSource {
  status: string;
  lhdn_rejection_requested_at?: string | null;
  validation_datetime?: string | null;
}

/** True while a buyer's rejection request still awaits the supplier (within 72 hours of validation). */
export const rejectionPending = (d: RejectionSource | null | undefined, now = Date.now()): boolean => {
  if (!d || d.status !== 'validated' || !d.lhdn_rejection_requested_at) return false;
  const validated = d.validation_datetime ? new Date(d.validation_datetime).getTime() : NaN;
  // Without a validation time, go by the request itself (it was made inside the window).
  const from = Number.isNaN(validated) ? new Date(d.lhdn_rejection_requested_at).getTime() : validated;
  return now - from < REJECTION_WINDOW_HOURS * 3600e3;
};

/** The status to show: "rejection_requested" only while the request can still be acted on. */
export const shownStatus = (d: RejectionSource | null | undefined): string =>
  !d ? '' : rejectionPending(d) ? 'rejection_requested' : d.status;
