// core/einvoice/scenario.ts
// ─────────────────────────────────────────────────────────────────────────────
// What the user is doing decides which party is which on the e-Invoice.
//
//   selling → document type 01. Supplier = our company (from the profile),
//             buyer = the customer.
//   buying  → document type 11 (self-billed). Supplier = the real seller, who
//             cannot issue an e-Invoice; buyer = our company, which submits.
//
// Pure functions only, so the mapping from a receipt read by the ai-service is
// unit-tested (scenario.spec.ts).
// ─────────────────────────────────────────────────────────────────────────────

export type Scenario = 'selling' | 'buying';

/** Reserved general TINs (LHDN Specific Guideline v4.9, Appendix 1). */
export const GENERAL_TIN = {
  GENERAL_PUBLIC: 'EI00000000010',
  FOREIGN_BUYER: 'EI00000000020',
  FOREIGN_SUPPLIER: 'EI00000000030',
} as const;

export const typeCodeFor = (s: Scenario): '01' | '11' => (s === 'buying' ? '11' : '01');
export const scenarioFor = (typeCode: string | null | undefined): Scenario =>
  ['11', '12', '13', '14'].includes(String(typeCode ?? '')) ? 'buying' : 'selling';

/** The parties block of an extract-receipt draft (backend aiService.toInvoiceDraft). */
export interface ExtractedParties {
  supplierName: string | null;
  supplierTin: string | null;
  supplierRegNo: string | null;
  supplierSst: string | null;
  supplierPhone: string | null;
  buyerName: string | null;
  /** Read off the document too (newer ai-service); absent when not printed. */
  buyerPhone?: string | null;
  /** The customer's numbers, from its "Bill to" block (B2B invoices print them). */
  buyerTin?: string | null;
  buyerRegNo?: string | null;
  buyerSst?: string | null;
}

export interface CounterpartyClient {
  id: number;
  name: string;
  tin?: string | null;
  category?: string | null;
  registration_no?: string | null;
}

const norm = (s: string | null | undefined) => String(s ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
const normId = (s: string | null | undefined) => String(s ?? '').replace(/[\s-]/g, '').toUpperCase();

/** Legal-form words that receipts write in many ways ("Sdn. Bhd.", "SDN BHD", "(M)"). */
const LEGAL_WORDS = new Set(['sdn', 'bhd', 'berhad', 'plt', 'm', 'enterprise', 'ent', 'llp', 'ltd', 'limited', 'inc', 'co', 'pte']);

/** A company name reduced to the words that identify it. */
export const companyKey = (s: string | null | undefined): string =>
  norm(s)
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .split(' ')
    .filter((w) => w && !LEGAL_WORDS.has(w))
    .join(' ');

/**
 * Finds a saved client by name: exact name first, then the same name without
 * punctuation or legal suffixes, then the one client whose name contains the
 * receipt's name (or the other way round). Two or more contains-matches are
 * ambiguous, so none is picked.
 */
export const matchByName = <T extends CounterpartyClient>(pool: T[], name: string | null | undefined): T | undefined => {
  const n = norm(name);
  if (!n) return undefined;
  const exact = pool.find((c) => norm(c.name) === n);
  if (exact) return exact;
  const key = companyKey(name);
  if (!key) return undefined;
  const byKey = pool.filter((c) => companyKey(c.name) === key);
  if (byKey.length === 1) return byKey[0];
  if (key.length < 4) return undefined;
  const near = pool.filter((c) => {
    const k = companyKey(c.name);
    return k.length >= 4 && (k.includes(key) || key.includes(k));
  });
  return near.length === 1 ? near[0] : undefined;
};

/**
 * Clients that may sit on the counterparty side. "General Public" is a
 * placeholder for consolidated e-Invoices only, so it is never offered as a
 * self-billed supplier (Specific Guideline Table 3.4 applies only to the
 * consolidated case).
 */
export const counterpartyOptions = <T extends CounterpartyClient>(clients: T[], s: Scenario): T[] =>
  s === 'buying' ? clients.filter((c) => c.category !== 'general_public') : clients;

/**
 * Picks the saved client a receipt refers to.
 *   selling — the receipt's BUYER is our customer; its supplier is us, so the
 *             supplier's details are never used to pick the customer.
 *   buying  — the receipt's SUPPLIER is the seller.
 * Either way: by TIN, then by registration number, then by name.
 */
export const matchCounterparty = <T extends CounterpartyClient>(
  clients: T[],
  s: Scenario,
  p: ExtractedParties | null | undefined,
): T | undefined => {
  if (!p) return undefined;
  const pool = counterpartyOptions(clients, s);
  const selling = s === 'selling';
  const tin = normId(selling ? p.buyerTin : p.supplierTin);
  if (tin && !tin.startsWith('EI0000')) {
    const byTin = pool.find((c) => normId(c.tin) === tin);
    if (byTin) return byTin;
  }
  const reg = normId(selling ? p.buyerRegNo : p.supplierRegNo);
  if (reg) {
    const byReg = pool.find((c) => normId(c.registration_no) === reg);
    if (byReg) return byReg;
  }
  return matchByName(pool, selling ? p.buyerName : p.supplierName);
};

/** How a counterparty without a Malaysian TIN is identified. */
export type NoTinMode = 'none' | 'foreign' | 'malaysian_individual';

export interface PartyDraft {
  category: 'company' | 'individual' | 'foreign_company' | 'foreign_individual';
  name: string;
  tin: string;
  registrationType: 'BRN' | 'NRIC' | 'PASSPORT' | 'ARMY' | 'NA';
  registrationNo: string;
  sst: string;
  phone: string;
  email: string;
}

/** A new-supplier form prefilled from what the ai-service read off the receipt. */
/** A party draft from the numbers printed for it: a company, or a person (IG TIN / MyKad). */
const partyDraft = (name: string | null | undefined, rawTin: string | null | undefined, rawReg: string | null | undefined,
                    sst: string | null | undefined, phone: string | null | undefined): PartyDraft => {
  const tin = normId(rawTin);
  const reg = normId(rawReg);
  // A 12-digit number that is not a 2001+ BRN is most likely a MyKad.
  const looksLikeMyKad = /^\d{12}$/.test(reg) && !/^(19|20)\d{2}0[1-6]/.test(reg);
  // A company or other non-individual TIN (C…, D…, E…) settles it: a company.
  const individual = tin.startsWith('IG') || (looksLikeMyKad && !/^[A-Z]/.test(tin));
  return {
    category: individual ? 'individual' : 'company',
    name: String(name ?? '').trim(),
    tin: tin.startsWith('EI0000') ? '' : tin,
    registrationType: individual ? 'NRIC' : 'BRN',
    registrationNo: reg,
    sst: String(sst ?? '').trim() || 'NA',
    phone: String(phone ?? '').trim(),
    email: '',
  };
};

export const supplierDraftFromReceipt = (p: ExtractedParties | null | undefined): PartyDraft =>
  partyDraft(p?.supplierName, p?.supplierTin, p?.supplierRegNo, p?.supplierSst, p?.supplierPhone);

/** A new-customer form prefilled with what the receipt prints for the buyer (its "Bill to" block). */
export const buyerDraftFromReceipt = (p: ExtractedParties | null | undefined): PartyDraft =>
  partyDraft(p?.buyerName, p?.buyerTin, p?.buyerRegNo, p?.buyerSst, p?.buyerPhone);

/**
 * Applies the "has no TIN" choice (Specific Guideline Table 8.2 / 8.3):
 *   foreign              → EI00000000030 for a seller, EI00000000020 for a
 *                          buyer; registration as given, else NA
 *   malaysian_individual → EI00000000010 with the MyKad as an NRIC
 */
export const applyNoTin = (d: PartyDraft, mode: NoTinMode, myKad = '', side: 'seller' | 'buyer' = 'seller'): PartyDraft => {
  if (mode === 'foreign') {
    return {
      ...d,
      category: d.category === 'individual' || d.category === 'foreign_individual' ? 'foreign_individual' : 'foreign_company',
      tin: side === 'buyer' ? GENERAL_TIN.FOREIGN_BUYER : GENERAL_TIN.FOREIGN_SUPPLIER,
      registrationType: d.registrationNo ? (d.category.endsWith('individual') ? 'PASSPORT' : 'BRN') : 'NA',
      registrationNo: d.registrationNo || 'NA',
    };
  }
  if (mode === 'malaysian_individual') {
    return {
      ...d,
      category: 'individual',
      tin: GENERAL_TIN.GENERAL_PUBLIC,
      registrationType: 'NRIC',
      registrationNo: normId(myKad),
    };
  }
  return d;
};

/** A MyKad number: 12 digits whose first six are a plausible YYMMDD. */
export const isMyKad = (v: string): boolean => {
  const s = normId(v);
  if (!/^\d{12}$/.test(s) || s === '000000000000') return false;
  const mm = Number(s.slice(2, 4));
  const dd = Number(s.slice(4, 6));
  return mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31;
};

/** Review-step fields that describe the seller. */
export const SUPPLIER_FIELD_KEYS = new Set(['supplier_name', 'tin', 'registration_no', 'sst', 'supplier_phone',
  'supplier_address']);

/** LHDN's general TINs: they need no check against an ID number. */
const GENERAL_TINS = new Set(['EI00000000010', 'EI00000000020', 'EI00000000030', 'EI00000000040']);

/**
 * A client LHDN has confirmed (its TIN with its ID number), or one with a
 * general TIN. Only these are offered on a new document, so every buyer or
 * seller on it is one LHDN will accept.
 */
export const tinConfirmed = (c: { tin?: string | null; tin_validated?: boolean | null }): boolean =>
  GENERAL_TINS.has(String(c.tin || '').trim().toUpperCase()) || c.tin_validated === true;
