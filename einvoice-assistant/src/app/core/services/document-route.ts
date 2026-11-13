// frontend/src/app/core/services/document-route.ts
// ─────────────────────────────────────────────────────────────────────────────
// One place that knows how a document type maps to a route.
//
// Adjustment notes do not live under /invoices — each type has its own path
// (/credit-notes, /debit-notes, /refunds). That mapping was previously repeated
// in four components with three different implementations, and two of them were
// wrong: the global search navigated to /adjustments/:id, which is not a route
// at all, and the self-billed adjustment codes (12/13/14) fell through to
// /refunds regardless of what they actually were.
//
// Everything that needs to link to a document should import from here.
// ─────────────────────────────────────────────────────────────────────────────

/** Document type codes that are adjustment notes rather than invoices. */
export const ADJUSTMENT_TYPE_CODES = ['02', '03', '04', '12', '13', '14'];

/** True when this type code is a credit, debit or refund note. */
export const isAdjustmentType = (typeCode: string | null | undefined): boolean =>
  ADJUSTMENT_TYPE_CODES.includes(String(typeCode ?? ''));

/**
 * Route base for a document type code.
 *
 * Self-billed adjustments (12/13/14) share the route of their standard
 * equivalent, because they are the same kind of document — only the issuing
 * party differs.
 *
 *   01, 11          → /invoices
 *   02 (CN), 12     → /credit-notes
 *   03 (DN), 13     → /debit-notes
 *   04 (RN), 14     → /refunds
 */
export const routeBaseForTypeCode = (typeCode: string | null | undefined): string => {
  switch (String(typeCode ?? '')) {
    case '02':
    case '12':
      return '/credit-notes';
    case '03':
    case '13':
      return '/debit-notes';
    case '04':
    case '14':
      return '/refunds';
    default:
      // 01 standard invoice, 11 self-billed invoice, and anything unknown.
      return '/invoices';
  }
};

/** The docType strings the document-list component is parameterised by. */
export type DocType = 'invoice' | 'credit_note' | 'debit_note' | 'refund';

/** Route base for a list's docType. */
export const routeBaseForDocType = (docType: DocType | string): string => {
  switch (docType) {
    case 'credit_note': return '/credit-notes';
    case 'debit_note': return '/debit-notes';
    case 'refund': return '/refunds';
    default: return '/invoices';
  }
};

/**
 * Full router path for a document.
 * @param typeCode LHDN document type code
 * @param id document id
 * @param suffix optional trailing segment, e.g. 'edit'
 */
export const documentRoute = (
  typeCode: string | null | undefined,
  id: number,
  suffix?: string,
): (string | number)[] => {
  const base = routeBaseForTypeCode(typeCode);
  return suffix ? [base, id, suffix] : [base, id];
};

/** Human label for a document type code. */
export const typeLabel = (code: string | null | undefined): string =>
  ({
    '01': 'Invoice',
    '02': 'Credit Note',
    '03': 'Debit Note',
    '04': 'Refund Note',
    '11': 'Self-Billed Invoice',
    '12': 'Self-Billed Credit Note',
    '13': 'Self-Billed Debit Note',
    '14': 'Self-Billed Refund Note',
  } as Record<string, string>)[String(code ?? '')] ?? 'Document';

// ── Shared workflow rules ────────────────────────────────────────────────────
// These mirror the server-side guards in invoiceModel.updateInvoiceService.
// Keeping them here means the list and the detail page can never disagree about
// whether a button should be shown.

/** Statuses that can still be edited — anything not yet lodged with LHDN. */
export const EDITABLE_STATUSES = ['draft', 'rejected', 'pending', 'approved'];

/** Statuses where editing invalidates an existing approval. */
export const APPROVAL_VOIDING_STATUSES = ['pending', 'approved'];

export const isEditableStatus = (status: string | null | undefined): boolean =>
  EDITABLE_STATUSES.includes(String(status ?? ''));

export const editVoidsApproval = (status: string | null | undefined): boolean =>
  APPROVAL_VOIDING_STATUSES.includes(String(status ?? ''));

/** Approved documents that have not yet been sent to LHDN. */
export const canSubmitToLhdn = (status: string | null | undefined): boolean =>
  String(status ?? '') === 'approved';
/**
 * A list filter for one document kind plus its self-billed twin
 * ("01" → "01,11"), so self-billed documents appear with their kind.
 */
export const withSelfBilled = (typeCode: string): string => {
  const twin: Record<string, string> = { '01': '11', '02': '12', '03': '13', '04': '14' };
  return twin[typeCode] ? `${typeCode},${twin[typeCode]}` : typeCode;
};
