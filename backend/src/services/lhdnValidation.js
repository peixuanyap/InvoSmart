// backend/src/services/lhdnValidation.js
// ─────────────────────────────────────────────────────────────────────────────
// LHDN MyInvois pre-submission validation
//
// MyInvois validates asynchronously: Submit Documents returns 202 Accepted, and
// the real verdict arrives seconds later via polling. A rejected document still
// consumes a submission slot and shows up in the taxpayer's audit trail, so it
// is much better to catch format errors locally before they leave the building.
//
// This module encodes the field-level rules published in the MyInvois SDK
// (sdk.myinvois.hasil.gov.my). Everything here is a pure function of the invoice
// record — no network, no database — so it is cheap to run and easy to unit test.
//
// Two entry points:
//   validateInvoiceForSubmission(invoice) → { valid, errors[], warnings[] }
//   validateField(name, value)            → { valid, message } (single field)
//
// Errors block submission. Warnings do not — they flag things LHDN accepts today
// but that are likely to be rejected later, or that indicate probable data entry
// mistakes.
// ─────────────────────────────────────────────────────────────────────────────

// ── Helpers ───────────────────────────────────────────────────────

import { issuedAt } from "./malaysiaTime.js";

/** "15 Dec 2026, 8:05 PM" in Malaysian time. */
const malaysiaWallClock = (d) =>
  d.toLocaleString("en-GB", { timeZone: "Asia/Kuala_Lumpur", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true });
import { checkPostcode } from "./postcodes.js";

const isBlank = (v) => v === null || v === undefined || String(v).trim() === "";
const isNA = (v) =>
  String(v ?? "")
    .trim()
    .toUpperCase() === "NA";
const clean = (v) => String(v ?? "").trim();

// ── Reference data ───────────────────────────────────────────────────────────

/** Malaysian state codes (LHDN code list). 17 = "Not Applicable". */
export const STATE_CODES = new Set([
  "00",
  "01",
  "02",
  "03",
  "04",
  "05",
  "06",
  "07",
  "08",
  "09",
  "10",
  "11",
  "12",
  "13",
  "14",
  "15",
  "16",
  "17",
]);

/** Registration / identification schemes accepted by MyInvois. */
export const REGISTRATION_TYPES = new Set([
  "BRN",
  "NRIC",
  "PASSPORT",
  "ARMY",
  "NA",
]);

/** Document type codes. */
export const TYPE_CODES = new Set([
  "01",
  "02",
  "03",
  "04",
  "11",
  "12",
  "13",
  "14",
]);

/** Tax type codes. 'E' = exempt. */
export const TAX_TYPE_CODES = new Set([
  "01",
  "02",
  "03",
  "04",
  "05",
  "06",
  "E",
]);

/** Payment mode codes (LHDN code list). */
export const PAYMENT_MODES = new Set([
  "01",
  "02",
  "03",
  "04",
  "05",
  "06",
  "07",
  "08",
  "NA",
]);

/** The reserved TIN LHDN assigns to consolidated (general public) e-Invoices. */
export const GENERAL_PUBLIC_TIN = "EI00000000010";

/**
 * The four general TINs LHDN reserves for parties that have no TIN of their own.
 * Each denotes a DIFFERENT kind of party, and using the wrong one misstates the
 * nature of the transaction — LHDN calls out "EI00000000010 for foreign
 * customers" as a common compliance error.
 */
export const GENERAL_TINS = {
  /** Malaysian general public — B2C and consolidated e-Invoices. */
  GENERAL_PUBLIC: "EI00000000010",
  /** Foreign buyer or foreign shipping recipient — exports, cross-border sales. */
  FOREIGN_BUYER: "EI00000000020",
  /** Foreign supplier — imports and self-billed documents. */
  FOREIGN_SUPPLIER: "EI00000000030",
  /** Government bodies, statutory/local authorities and exempt institutions. */
  GOVERNMENT_EXEMPT: "EI00000000040",
};

/** TINs LHDN reserves for specific party categories. */
export const RESERVED_TINS = new Set(Object.values(GENERAL_TINS));

/**
 * Maps a client category to the general TIN it should carry when the party has
 * no TIN of its own.
 *
 * `asSupplier` matters: on a self-billed document the counterparty IS the
 * supplier, so a foreign party takes the FOREIGN_SUPPLIER code (…030) rather
 * than FOREIGN_BUYER (…020). Mixing these two is the single most common
 * general-TIN mistake.
 *
 * @param {string} category client category
 * @param {boolean} asSupplier true when the client sits on the supplier side
 * @returns {string|null} the general TIN, or null when a real TIN is required
 */
export const generalTinFor = (category, asSupplier = false) => {
  switch (clean(category).toLowerCase()) {
    case "general_public":
      return GENERAL_TINS.GENERAL_PUBLIC;
    case "foreign_company":
    case "foreign_individual":
      return asSupplier
        ? GENERAL_TINS.FOREIGN_SUPPLIER
        : GENERAL_TINS.FOREIGN_BUYER;
    case "government":
    case "exempted":
      return GENERAL_TINS.GOVERNMENT_EXEMPT;
    default:
      // 'company' and 'individual' must supply their own TIN.
      return null;
  }
};

// ── Field-level patterns ─────────────────────────────────────────────────────

/**
 * TIN: one or two leading letters then digits.
 *   C  = company            D = partnership       E = LLP
 *   F  = trust body         J = cooperative       IG/G = individual (resident)
 *   CS = individual (non-resident)                EI = LHDN-reserved
 * Total length is 11–14 characters in practice.
 */
const TIN_RE =
  /^(C|CS|D|E|F|FA|G|IG|J|LE|NR|PT|TA|TC|TN|TR|TP|TJ|LA|EI)\d{8,12}$/i;

/** BRN (SSM, post-2019): exactly 12 digits, e.g. 202001234567. */
const BRN_NEW_RE = /^\d{12}$/;

/** BRN (SSM, legacy): digits followed by a letter suffix, e.g. 1234567-A. */
const BRN_OLD_RE = /^\d{4,10}-?[A-Z]$/i;

/** Placeholder ID for an individual who provides only a TIN. */
export const NO_ID_NUMBER = "000000000000";

/**
 * The ID number as LHDN expects it. A MyKad is often written 040821-10-0604,
 * but LHDN's taxpayer search and the e-Invoice only match the 12 digits, so
 * dashes and spaces are taken out of NRIC and army numbers. Other schemes
 * are only trimmed (a legacy BRN keeps its dash, e.g. 1234567-A).
 */
export const normalizeIdNumber = (type, value) => {
  const v = String(value ?? "").trim();
  return ["NRIC", "ARMY"].includes(String(type ?? "").trim().toUpperCase())
    ? v.replace(/[\s-]/g, "")
    : v;
};

/** NRIC (MyKad): exactly 12 digits, YYMMDD-PB-###G. */
const NRIC_RE = /^\d{12}$/;

/** Passport: 1–2 letters then 6–8 digits (international formats vary). */
const PASSPORT_RE = /^[A-Z]{1,2}\d{6,8}$/i;

/** Army number: 6–12 digits. */
const ARMY_RE = /^\d{6,12}$/;

/**
 * SST registration: LHDN accepts several historical formats. The current one is
 * a 17-character string such as A01-2301-32000060, but older 15-digit numeric
 * forms are still in circulation. 'NA' is valid for non-registrants.
 */
const SST_RE = /^([A-Z]\d{2}-\d{4}-\d{8}|\d{15,17}|W\d{2}-\d{4}-\d{8})$/i;

/** Tourism tax registration: e.g. 123-4567-89012345. */
const TTX_RE = /^(\d{3}-\d{4}-\d{8}|\d{15,17})$/;

/**
 * Phone: digits only, optional leading +. LHDN rejects spaces, hyphens and
 * brackets outright (error codes CF401 / CF403 / CF410). Minimum 8 digits
 * (shortest valid Malaysian landline), maximum 20.
 */
const PHONE_RE = /^\+?\d{8,20}$/;

/** Email, deliberately pragmatic rather than RFC-5322 complete. */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,}$/;

/** MSIC: exactly 5 digits. */
const MSIC_RE = /^\d{5}$/;

/** ISO 4217 currency: 3 uppercase letters. */
const CURRENCY_RE = /^[A-Z]{3}$/;

/** ISO 3166-1 alpha-3 country: 3 uppercase letters. */
const COUNTRY_RE = /^[A-Z]{3}$/;

/** Postcode: exactly 5 digits (Malaysia). */
const POSTCODE_RE = /^\d{5}$/;

/** Classification code: exactly 3 digits (001–045). */
const CLASSIFICATION_RE = /^\d{3}$/;

// ── Helpers ──────────────────────────────────────────────────────────────────

/** Strips formatting humans add to phone numbers so we can validate the digits. */
export const normalisePhone = (v) => clean(v).replace(/[\s\-()./]/g, "");

const err = (field, message, path) => ({
  field,
  message,
  path,
  severity: "error",
});
const warn = (field, message, path) => ({
  field,
  message,
  path,
  severity: "warning",
});

// ── Single-field validators ──────────────────────────────────────────────────
// Each returns { valid, message }. Used by the API endpoint that powers
// inline validation in the Angular forms.

export const FIELD_VALIDATORS = {
  tin: (v) => {
    const s = clean(v).toUpperCase();
    if (isBlank(s)) return { valid: false, message: "TIN is required" };
    if (RESERVED_TINS.has(s)) return { valid: true, message: "" };
    if (!TIN_RE.test(s)) {
      return {
        valid: false,
        message:
          "TIN must start with a valid prefix (C, D, E, F, G, IG, J…) followed by 8–12 digits, e.g. C25845632020",
      };
    }
    // LHDN: non-individual TINs always end in 0.
    if (/^(C|D|E|F|J|LE|PT|TA|TC|TN|TR)/.test(s) && !s.endsWith("0")) {
      return {
        valid: false,
        message: "Non-individual TINs must end with 0",
      };
    }
    return { valid: true, message: "" };
  },

  brn: (v) => {
    const s = clean(v).toUpperCase();
    if (isBlank(s) || isNA(s)) return { valid: true, message: "" };
    if (BRN_NEW_RE.test(s) || BRN_OLD_RE.test(s))
      return { valid: true, message: "" };
    return {
      valid: false,
      message:
        "Business registration number must be 12 digits (e.g. 202001234567) or the legacy format (e.g. 1234567-A)",
    };
  },

  nric: (v) => {
    const s = clean(v).replace(/-/g, "");
    if (isBlank(s) || isNA(s)) return { valid: true, message: "" };
    if (!NRIC_RE.test(s)) {
      return {
        valid: false,
        message: "NRIC must be exactly 12 digits, e.g. 770625015324",
      };
    }
    // An individual who gives only a TIN is recorded with twelve zeros
    // (Specific Guideline Table 3.3 / 8.2).
    if (s === NO_ID_NUMBER) return { valid: true, message: "" };
    // Sanity-check the embedded birth date (YYMMDD).
    const mm = Number(s.slice(2, 4));
    const dd = Number(s.slice(4, 6));
    if (mm < 1 || mm > 12 || dd < 1 || dd > 31) {
      return {
        valid: false,
        message: "NRIC contains an invalid date of birth",
      };
    }
    return { valid: true, message: "" };
  },

  passport: (v) => {
    const s = clean(v).toUpperCase();
    if (isBlank(s) || isNA(s)) return { valid: true, message: "" };
    return PASSPORT_RE.test(s)
      ? { valid: true, message: "" }
      : {
          valid: false,
          message:
            "Passport number must be 1–2 letters followed by 6–8 digits, e.g. A12345678",
        };
  },

  army: (v) => {
    const s = clean(v);
    if (isBlank(s) || isNA(s)) return { valid: true, message: "" };
    return ARMY_RE.test(s)
      ? { valid: true, message: "" }
      : { valid: false, message: "Army number must be 6–12 digits" };
  },

  sst: (v) => {
    const s = clean(v).toUpperCase();
    if (isBlank(s) || isNA(s)) return { valid: true, message: "" };
    return SST_RE.test(s)
      ? { valid: true, message: "" }
      : {
          valid: false,
          message:
            'SST number must look like A01-2301-32000060, or be 15–17 digits. Use "NA" if not SST-registered',
        };
  },

  ttx: (v) => {
    const s = clean(v).toUpperCase();
    if (isBlank(s) || isNA(s)) return { valid: true, message: "" };
    return TTX_RE.test(s)
      ? { valid: true, message: "" }
      : {
          valid: false,
          message:
            'Tourism tax number must look like 123-4567-89012345. Use "NA" if not registered',
        };
  },

  phone: (v) => {
    const raw = clean(v);
    if (isBlank(raw) || isNA(raw)) return { valid: true, message: "" };
    if (/[A-Za-z]/.test(raw)) {
      return { valid: false, message: "Phone number must not contain letters" };
    }
    const s = normalisePhone(raw);
    if (!PHONE_RE.test(s)) {
      return {
        valid: false,
        message:
          "Phone number must be digits only, 8–20 characters, e.g. 0123456789 or +60123456789",
      };
    }
    return { valid: true, message: "" };
  },

  email: (v) => {
    const s = clean(v);
    if (isBlank(s) || isNA(s)) return { valid: true, message: "" };
    if (!EMAIL_RE.test(s)) {
      return {
        valid: false,
        message: "Enter a valid email address, e.g. name@company.com",
      };
    }
    if (s.length > 320) {
      return {
        valid: false,
        message: "Email address is too long (maximum 320 characters)",
      };
    }
    return { valid: true, message: "" };
  },

  msic: (v) => {
    const s = clean(v);
    if (isBlank(s)) return { valid: true, message: "" };
    return MSIC_RE.test(s)
      ? { valid: true, message: "" }
      : {
          valid: false,
          message: "MSIC code must be exactly 5 digits, e.g. 46510",
        };
  },

  // Follows the address's country: 5 digits for Malaysia, the local format
  // for the countries listed in postcodes.js, unchecked elsewhere.
  postcode: (v, country = "MYS") => {
    const s = clean(v);
    if (isBlank(s)) return { valid: true, message: "" };
    if ((clean(country).toUpperCase() || "MYS") === "MYS" && !POSTCODE_RE.test(s))
      return { valid: false, message: "Postcode must be exactly 5 digits, e.g. 50480" };
    return checkPostcode(s, country);
  },

  state: (v) => {
    const s = clean(v).padStart(2, "0");
    if (isBlank(v)) return { valid: true, message: "" };
    return STATE_CODES.has(s)
      ? { valid: true, message: "" }
      : {
          valid: false,
          message: "Select a valid Malaysian state code (00–17)",
        };
  },

  currency: (v) => {
    const s = clean(v).toUpperCase();
    if (isBlank(s))
      return { valid: false, message: "Currency code is required" };
    return CURRENCY_RE.test(s)
      ? { valid: true, message: "" }
      : {
          valid: false,
          message: "Currency must be a 3-letter ISO 4217 code, e.g. MYR",
        };
  },

  country: (v) => {
    const s = clean(v).toUpperCase();
    if (isBlank(s)) return { valid: true, message: "" };
    return COUNTRY_RE.test(s)
      ? { valid: true, message: "" }
      : {
          valid: false,
          message: "Country must be a 3-letter ISO 3166-1 code, e.g. MYS",
        };
  },

  classification: (v) => {
    const s = clean(v);
    if (isBlank(s)) return { valid: true, message: "" };
    return CLASSIFICATION_RE.test(s)
      ? { valid: true, message: "" }
      : {
          valid: false,
          message: "Classification code must be exactly 3 digits, e.g. 022",
        };
  },

  registrationType: (v) => {
    const s = clean(v).toUpperCase();
    if (isBlank(s)) return { valid: true, message: "" };
    return REGISTRATION_TYPES.has(s)
      ? { valid: true, message: "" }
      : {
          valid: false,
          message: "Registration type must be BRN, NRIC, PASSPORT, ARMY or NA",
        };
  },
};

/**
 * Validates a single named field. Powers the inline form validation endpoint.
 * @param {string} name key of FIELD_VALIDATORS
 * @param {*} value
 * @returns {{ valid: boolean, message: string }}
 */
export const validateField = (name, value) => {
  const fn = FIELD_VALIDATORS[name];
  if (!fn) return { valid: true, message: "" };
  return fn(value);
};

/**
 * Validates a registration number against its declared scheme, so a BRN isn't
 * checked with the NRIC rules and vice versa.
 */
export const validateRegistration = (type, value) => {
  switch (clean(type).toUpperCase()) {
    case "BRN":
      return FIELD_VALIDATORS.brn(value);
    case "NRIC":
      return FIELD_VALIDATORS.nric(value);
    case "PASSPORT":
      return FIELD_VALIDATORS.passport(value);
    case "ARMY":
      return FIELD_VALIDATORS.army(value);
    default:
      return { valid: true, message: "" };
  }
};

// ── Party-level validation ───────────────────────────────────────────────────

/**
 * Validates one party (supplier or buyer).
 * @param {object} p normalised party
 * @param {string} label human label used in messages ("Supplier" / "Buyer")
 * @param {string} prefix field-name prefix used by the frontend
 * @param {object} opts
 */
const validateParty = (
  p,
  label,
  prefix,
  {
    requireMsic = false,
    isGeneralPublic = false,
    category = "",
    asSupplier = false,
  } = {},
) => {
  const out = [];

  if (isBlank(p.name)) {
    out.push(err(`${prefix}_name`, `${label} name is required`, label));
  } else if (clean(p.name).length > 300) {
    out.push(
      err(`${prefix}_name`, `${label} name exceeds 300 characters`, label),
    );
  }

  // A consolidated invoice's buyer is the reserved General Public record, which
  // deliberately fails the normal identity rules — skip them entirely.
  if (isGeneralPublic) {
    if (clean(p.tin).toUpperCase() !== GENERAL_TINS.GENERAL_PUBLIC) {
      out.push(
        err(
          `${prefix}_tin`,
          `On a consolidated e-Invoice the ${label.toLowerCase()} must use the ` +
            `General Public TIN ${GENERAL_TINS.GENERAL_PUBLIC} — select a ` +
            `General Public client, or turn off Consolidated`,
          label,
        ),
      );
    }
    return out;
  }

  // Parties with no TIN of their own must carry the general TIN matching their
  // category. Each code denotes a DIFFERENT kind of party, so the wrong one
  // misstates the transaction even though it passes the format check.
  const expectedGeneral = generalTinFor(category, asSupplier);
  if (expectedGeneral) {
    const actual = clean(p.tin).toUpperCase();
    if (actual !== expectedGeneral) {
      const why = {
        [GENERAL_TINS.GENERAL_PUBLIC]: "general public / B2C buyer",
        [GENERAL_TINS.FOREIGN_BUYER]: "foreign buyer",
        [GENERAL_TINS.FOREIGN_SUPPLIER]:
          "foreign supplier (self-billed or import)",
        [GENERAL_TINS.GOVERNMENT_EXEMPT]: "government or exempt body",
      }[expectedGeneral];
      out.push(
        err(
          `${prefix}_tin`,
          `${label} is a ${why}, so the TIN must be ${expectedGeneral}` +
            (RESERVED_TINS.has(actual) && actual !== expectedGeneral
              ? ` — ${actual} denotes a different category`
              : ""),
          label,
        ),
      );
    }
    // A general TIN replaces the identity checks, but LHDN still expects the
    // real identifier (passport, BRN, NRIC) in the registration field.
    if (!isBlank(p.regType) && clean(p.regType).toUpperCase() !== "NA") {
      const reg = validateRegistration(p.regType, p.regNo);
      if (!reg.valid) {
        out.push(
          err(
            `${prefix}_reg_no`,
            `${label} ${clean(p.regType).toUpperCase()}: ${reg.message}`,
            label,
          ),
        );
      }
    }
  } else if (
    clean(category).toLowerCase() === "individual" &&
    clean(p.tin).toUpperCase() === GENERAL_TINS.GENERAL_PUBLIC
  ) {
    // A Malaysian individual who gives only a MyKad / MyTentera number takes
    // EI00000000010 with that number in the ID field (Specific Guideline
    // Table 3.3 for buyers, Table 8.2 for self-billed suppliers).
    const regType = clean(p.regType).toUpperCase();
    const regNo = clean(p.regNo).replace(/-/g, "");
    if (!["NRIC", "ARMY"].includes(regType) || isBlank(regNo) || regNo === NO_ID_NUMBER) {
      out.push(
        err(
          `${prefix}_reg_no`,
          `${label} has no TIN, so their MyKad or MyTentera number is required`,
          label,
        ),
      );
    } else {
      const reg = validateRegistration(regType, regNo);
      if (!reg.valid)
        out.push(err(`${prefix}_reg_no`, `${label} ${regType}: ${reg.message}`, label));
    }
  } else {
    // Categories that must supply a real TIN of their own.
    const actual = clean(p.tin).toUpperCase();
    if (RESERVED_TINS.has(actual)) {
      // A general TIN is a placeholder for parties that have none. A registered
      // Malaysian company or individual has one, so using a placeholder here
      // hides the counterparty from LHDN's matching.
      out.push(
        err(
          `${prefix}_tin`,
          `${label} is a registered ${clean(category) === "individual" ? "individual" : "company"}, ` +
            `so it must use its own TIN — ${actual} is a general placeholder for parties without one`,
          label,
        ),
      );
    } else {
      const tin = FIELD_VALIDATORS.tin(p.tin);
      if (!tin.valid)
        out.push(err(`${prefix}_tin`, `${label} TIN: ${tin.message}`, label));
    }

    const regType = clean(p.regType).toUpperCase();
    if (isBlank(regType)) {
      out.push(
        err(
          `${prefix}_reg_type`,
          `${label} registration type is required`,
          label,
        ),
      );
    } else if (!REGISTRATION_TYPES.has(regType)) {
      out.push(
        err(
          `${prefix}_reg_type`,
          `${label} registration type must be BRN, NRIC, PASSPORT, ARMY or NA`,
          label,
        ),
      );
    }

    if (regType && regType !== "NA") {
      if (isBlank(p.regNo)) {
        out.push(
          err(
            `${prefix}_reg_no`,
            `${label} ${regType} number is required when registration type is ${regType}`,
            label,
          ),
        );
      } else {
        const reg = validateRegistration(regType, p.regNo);
        if (!reg.valid)
          out.push(
            err(
              `${prefix}_reg_no`,
              `${label} ${regType}: ${reg.message}`,
              label,
            ),
          );
      }
    }
  }

  const sst = FIELD_VALIDATORS.sst(p.sst);
  if (!sst.valid)
    out.push(err(`${prefix}_sst`, `${label} SST: ${sst.message}`, label));

  const ttx = FIELD_VALIDATORS.ttx(p.ttx);
  if (!ttx.valid)
    out.push(
      err(`${prefix}_ttx`, `${label} tourism tax: ${ttx.message}`, label),
    );

  // Phone and email are both mandatory on every party (LHDN CF401/CF403/CF410).
  if (isBlank(p.phone)) {
    out.push(
      err(`${prefix}_phone`, `${label} contact number is required`, label),
    );
  } else {
    const ph = FIELD_VALIDATORS.phone(p.phone);
    if (!ph.valid)
      out.push(err(`${prefix}_phone`, `${label} phone: ${ph.message}`, label));
  }

  if (isBlank(p.email)) {
    out.push(
      err(`${prefix}_email`, `${label} email address is required`, label),
    );
  } else {
    const em = FIELD_VALIDATORS.email(p.email);
    if (!em.valid)
      out.push(err(`${prefix}_email`, `${label} email: ${em.message}`, label));
  }

  // Address
  if (isBlank(p.add1)) {
    out.push(
      err(`${prefix}_add1`, `${label} address line 1 is required`, label),
    );
  }
  if (isBlank(p.city)) {
    out.push(err(`${prefix}_city`, `${label} city is required`, label));
  }

  const country = clean(p.country).toUpperCase() || "MYS";
  const ct = FIELD_VALIDATORS.country(country);
  if (!ct.valid)
    out.push(
      err(`${prefix}_country`, `${label} country: ${ct.message}`, label),
    );

  // State and postcode are only meaningful for Malaysian addresses.
  if (country === "MYS") {
    if (isBlank(p.state)) {
      out.push(
        err(
          `${prefix}_state`,
          `${label} state is required for Malaysian addresses`,
          label,
        ),
      );
    } else {
      const st = FIELD_VALIDATORS.state(p.state);
      if (!st.valid)
        out.push(
          err(`${prefix}_state`, `${label} state: ${st.message}`, label),
        );
    }
  }
  // Every country's postcode is checked against that country's format.
  if (!isBlank(p.postcode)) {
    const pc = FIELD_VALIDATORS.postcode(p.postcode, country);
    if (!pc.valid)
      out.push(
        err(`${prefix}_postcode`, `${label} postcode: ${pc.message}`, label),
      );
  }

  if (requireMsic) {
    if (isBlank(p.msicCode)) {
      out.push(
        err(
          `${prefix}_msic_code`,
          `${label} MSIC code is required — set it in your company profile`,
          label,
        ),
      );
    } else {
      const ms = FIELD_VALIDATORS.msic(p.msicCode);
      if (!ms.valid)
        out.push(
          err(`${prefix}_msic_code`, `${label} MSIC: ${ms.message}`, label),
        );
    }
  }

  return out;
};

// ── Monetary consistency ─────────────────────────────────────────────────────

const money = (v) => Number(Number(v ?? 0).toFixed(2));

/** Compares two monetary values with a 1-cent tolerance for rounding drift. */
const nearlyEqual = (a, b, tol = 0.01) => Math.abs(money(a) - money(b)) <= tol;

// ── Main entry point ─────────────────────────────────────────────────────────

/**
 * Runs every pre-submission check against a full invoice record.
 *
 * @param {object} invoice record from loadInvoiceForUbl (comp_*, client_*, lines…)
 * @returns {{ valid: boolean, errors: object[], warnings: object[] }}
 */
export const validateInvoiceForSubmission = (invoice) => {
  const errors = [];
  const warnings = [];

  if (!invoice) {
    return {
      valid: false,
      errors: [err("invoice", "Invoice not found", "Document")],
      warnings: [],
    };
  }

  const typeCode = clean(invoice.type_code) || "01";
  const isSelfBilled = ["11", "12", "13", "14"].includes(typeCode);
  const isAdjustment = ["02", "03", "04", "12", "13", "14"].includes(typeCode);
  const isConsolidated = Boolean(invoice.is_consolidated);

  // ── Document header ────────────────────────────────────────────────────────
  if (isBlank(invoice.invoice_number)) {
    errors.push(
      err("invoice_number", "Invoice number is required", "Document"),
    );
  } else if (clean(invoice.invoice_number).length > 50) {
    errors.push(
      err("invoice_number", "Invoice number exceeds 50 characters", "Document"),
    );
  }

  if (!TYPE_CODES.has(typeCode)) {
    errors.push(
      err("type_code", `Unknown document type code "${typeCode}"`, "Document"),
    );
  }

  if (isBlank(invoice.issue_date)) {
    errors.push(err("issue_date", "Issue date is required", "Document"));
  } else {
    // LHDN rejects documents whose issue date is more than 72 hours in the past,
    // and never accepts future-dated documents.
    // The Malaysian issue date and time as one moment (the same one the UBL
    // builder sends), so the server's own timezone makes no difference.
    const issued = issuedAt(invoice.issue_date, invoice.issue_time) || new Date(NaN);

    if (Number.isNaN(issued.getTime())) {
      errors.push(
        err("issue_date", "Issue date is not a valid date", "Document"),
      );
    } else {
      const ageHours = (Date.now() - issued.getTime()) / 36e5;
      if (ageHours > 72) {
        errors.push(
          err(
            "issue_date",
            `Issue date is ${Math.floor(ageHours)} hours old — LHDN rejects documents older than 72 hours`,
            "Document",
          ),
        );
      }
      if (ageHours < -1) {
        errors.push(
          err(
            "issue_date",
            `Issue date cannot be in the future: it is set to ${malaysiaWallClock(issued)}, ` +
              "which is later than now. Save the document again to use the current date and time.",
            "Document",
          ),
        );
      }
    }
  }

  // ── Currency ───────────────────────────────────────────────────────────────
  const cur = clean(invoice.currency_code).toUpperCase() || "MYR";
  const curCheck = FIELD_VALIDATORS.currency(cur);
  if (!curCheck.valid)
    errors.push(err("currency_code", curCheck.message, "Document"));

  // Mandatory since 1 Sep 2025: a non-MYR document must carry an exchange rate.
  if (cur !== "MYR") {
    const rate = Number(invoice.currency_exchange_rate);
    if (!rate || rate <= 0) {
      errors.push(
        err(
          "currency_exchange_rate",
          `Currency exchange rate is required when the invoice currency is ${cur} (LHDN rejects the submission without it)`,
          "Document",
        ),
      );
    }
  }

  // ── Parties ────────────────────────────────────────────────────────────────
  const company = {
    name: invoice.comp_name,
    tin: invoice.comp_tin,
    regType: invoice.comp_reg_type,
    regNo: invoice.comp_reg_no,
    sst: invoice.comp_sst,
    ttx: invoice.comp_ttx,
    msicCode: invoice.comp_msic_code,
    phone: invoice.comp_phone,
    email: invoice.comp_email,
    add1: invoice.comp_add1,
    city: invoice.comp_city,
    state: invoice.comp_state,
    postcode: invoice.comp_postcode,
    country: invoice.comp_country,
  };
  const client = {
    name: invoice.client_name,
    tin: invoice.client_tin,
    regType: invoice.client_reg_type,
    regNo: invoice.client_reg_no,
    sst: invoice.client_sst,
    ttx: invoice.client_ttx,
    msicCode: invoice.client_msic_code,
    phone: invoice.client_phone,
    email: invoice.client_email,
    add1: invoice.client_add1,
    city: invoice.client_city,
    state: invoice.client_state,
    postcode: invoice.client_postcode,
    country: invoice.client_country,
  };

  // Mirror the builder: a foreign counterparty's general TIN follows the side
  // it sits on (…020 as buyer, …030 as supplier), whatever the record holds.
  if (
    ["foreign_company", "foreign_individual"].includes(invoice.client_category) &&
    (isBlank(client.tin) ||
      [GENERAL_TINS.FOREIGN_BUYER, GENERAL_TINS.FOREIGN_SUPPLIER].includes(
        clean(client.tin).toUpperCase(),
      ))
  ) {
    client.tin = isSelfBilled
      ? GENERAL_TINS.FOREIGN_SUPPLIER
      : GENERAL_TINS.FOREIGN_BUYER;
  }

  // On a self-billed document the buyer issues, so the roles swap: the supplier
  // side of the UBL document is the counterparty, and MSIC is required of it.
  const supplier = isSelfBilled ? client : company;
  const customer = isSelfBilled ? company : client;
  const supplierPrefix = isSelfBilled ? "client" : "comp";
  const customerPrefix = isSelfBilled ? "comp" : "client";

  // The client's category decides which general TIN (if any) it must carry, and
  // which side of the document it sits on. On a self-billed invoice the client
  // IS the supplier, so a foreign client takes the foreign-SUPPLIER code
  // (…030) rather than the foreign-BUYER one (…020).
  const clientCategory = invoice.client_category || "";

  // On a consolidated document the builder replaces the CLIENT party with the
  // reserved General Public record. Which side that lands on depends on the
  // document type: the buyer on a normal invoice, the SUPPLIER on a self-billed
  // one (where many individual suppliers are aggregated into a single monthly
  // document). The check has to follow the client, not a fixed side —
  // otherwise the validator approves the stored TIN while the builder emits
  // EI00000000010, and what LHDN receives is not what was validated.
  // A note against a consolidated document keeps the General Public party.
  const clientIsGeneralPublic =
    isConsolidated || clientCategory === "general_public";
  errors.push(
    ...validateParty(supplier, "Supplier", supplierPrefix, {
      requireMsic: true,
      isGeneralPublic: clientIsGeneralPublic && isSelfBilled,
      category: isSelfBilled ? clientCategory : "",
      asSupplier: true,
    }),
  );
  errors.push(
    ...validateParty(customer, "Buyer", customerPrefix, {
      isGeneralPublic: clientIsGeneralPublic && !isSelfBilled,
      category: isSelfBilled ? "" : clientCategory,
      asSupplier: false,
    }),
  );

  // LHDN's own answer on the client's TIN, asked when the client was saved
  // (clientController). LHDN rejects the whole document over a TIN it cannot
  // find for that ID number (ERR406), so a TIN it has already refused stops
  // the document here instead of at LHDN. Not yet checked (null) does not.
  const clientTin = clean(client.tin).toUpperCase();
  if (
    invoice.client_tin_validated === false &&
    !clientIsGeneralPublic &&
    clientTin &&
    !RESERVED_TINS.has(clientTin)
  ) {
    const side = isSelfBilled ? "Supplier" : "Buyer";
    errors.push(
      err(
        "client_tin",
        `${side} TIN ${clientTin} was refused by LHDN: ${invoice.client_tin_message || "not found, or it does not match the ID number"}. ` +
          "Use Search TIN on the MyInvois portal to find the right TIN and ID number, update the client, then check again.",
        side,
      ),
    );
  }

  // ── Consolidated documents ─────────────────────────────────────────────────
  if (isConsolidated) {
    if (
      isBlank(invoice.billing_period_start) ||
      isBlank(invoice.billing_period_end)
    ) {
      errors.push(
        err(
          "billing_period_start",
          "Consolidated e-Invoices must specify a billing period",
          "Document",
        ),
      );
    } else if (
      new Date(invoice.billing_period_end) <
      new Date(invoice.billing_period_start)
    ) {
      errors.push(
        err(
          "billing_period_end",
          "Billing period end date is before the start date",
          "Document",
        ),
      );
    }
    // SDK classification 004 = "Consolidated e-Invoice", required on every
    // line of a consolidated sale.
    if (!isSelfBilled) {
      (invoice.lines || []).forEach((line, i) => {
        if (clean(line.classification_code) !== "004") {
          errors.push(
            err(
              `lines[${i}].classification_code`,
              `Line ${line.line_number ?? i + 1}: a consolidated e-Invoice must use classification 004`,
              `Line ${line.line_number ?? i + 1}`,
            ),
          );
        }
      });
    }
    // §3.6.5: consolidated self-billed only in four listed cases.
    if (isSelfBilled && typeCode === "11" && isBlank(invoice.self_billed_reason)) {
      errors.push(
        err(
          "self_billed_reason",
          "A consolidated self-billed e-Invoice is only allowed for payments to individuals, interest to the public, insurance payouts or overseas branches — choose which",
          "Document",
        ),
      );
    }
    // State code 17 is reserved for consolidated / out-of-Malaysia documents.
  } else if (clean(invoice.client_state) === "17") {
    warnings.push(
      warn(
        "client_state",
        'State code 17 ("Not Applicable") is only valid on consolidated e-Invoices or transactions outside Malaysia',
        "Buyer",
      ),
    );
  }

  // ── Adjustment documents ───────────────────────────────────────────────────
  if (isAdjustment) {
    if (
      isBlank(invoice.original_invoice_uuid) &&
      isBlank(invoice.original_invoice_number)
    ) {
      errors.push(
        err(
          "original_invoice_uuid",
          "Credit, debit and refund notes must reference the original e-Invoice",
          "Document",
        ),
      );
    }
    if (isBlank(invoice.original_invoice_uuid)) {
      warnings.push(
        warn(
          "original_invoice_uuid",
          "The original invoice has no LHDN UUID — the reference validator may reject this document",
          "Document",
        ),
      );
    }
  }

  // ── Lines ──────────────────────────────────────────────────────────────────
  const lines = invoice.lines || [];
  if (!lines.length) {
    errors.push(
      err(
        "lines",
        "The invoice must have at least one line item",
        "Line items",
      ),
    );
  }

  let lineSum = 0;
  let lineTaxSum = 0;

  lines.forEach((line, i) => {
    const n = line.line_number ?? i + 1;
    const at = `Line ${n}`;

    if (isBlank(line.description)) {
      errors.push(
        err(`lines[${i}].description`, `${at}: description is required`, at),
      );
    } else if (clean(line.description).length > 300) {
      errors.push(
        err(
          `lines[${i}].description`,
          `${at}: description exceeds 300 characters`,
          at,
        ),
      );
    }

    const qty = Number(line.quantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      errors.push(
        err(
          `lines[${i}].quantity`,
          `${at}: quantity must be greater than zero`,
          at,
        ),
      );
    }

    const price = Number(line.unit_price);
    if (!Number.isFinite(price) || price < 0) {
      errors.push(
        err(
          `lines[${i}].unit_price`,
          `${at}: unit price must be zero or more`,
          at,
        ),
      );
    }

    const amount = Number(line.line_extension_amount);
    if (!Number.isFinite(amount)) {
      errors.push(
        err(
          `lines[${i}].line_extension_amount`,
          `${at}: line total is not a valid number`,
          at,
        ),
      );
    } else {
      // Cross-check the line total against quantity × price. InvoSmart keeps
      // the line amount before the line's own discount or charge (those are
      // sent beside it), but a total that already has them applied is also
      // accepted. Either way the line adds its net amount to the sum.
      const acNet = (line.allowance_charges || []).reduce(
        (s, ac) => s + (ac.charge_indicator ? 1 : -1) * Number(ac.amount || 0),
        0,
      );
      const gross = qty * price;
      const isGross = Number.isFinite(gross) && nearlyEqual(gross, amount, 0.05);
      const isNet = Number.isFinite(gross) && nearlyEqual(gross + acNet, amount, 0.05);
      lineSum += isGross && !isNet ? amount + acNet : amount;
      if (Number.isFinite(gross) && !isGross && !isNet) {
        warnings.push(
          warn(
            `lines[${i}].line_extension_amount`,
            `${at}: total ${money(amount)} does not match quantity × unit price ${money(gross)}`,
            at,
          ),
        );
      }
    }

    const cls = FIELD_VALIDATORS.classification(line.classification_code);
    if (!cls.valid) {
      errors.push(
        err(`lines[${i}].classification_code`, `${at}: ${cls.message}`, at),
      );
    } else if (isBlank(line.classification_code)) {
      errors.push(
        err(
          `lines[${i}].classification_code`,
          `${at}: classification code is required`,
          at,
        ),
      );
    }

    if (!isBlank(line.origin_country_code)) {
      const oc = FIELD_VALIDATORS.country(line.origin_country_code);
      if (!oc.valid)
        errors.push(
          err(`lines[${i}].origin_country_code`, `${at}: ${oc.message}`, at),
        );
    }

    // Tax
    const taxLines = line.tax_lines || [];
    if (!taxLines.length) {
      errors.push(
        err(
          `lines[${i}].tax_lines`,
          `${at}: at least one tax line is required (use tax type "E" for exempt)`,
          at,
        ),
      );
    }
    taxLines.forEach((tl, j) => {
      const code = clean(tl.tax_type_code).toUpperCase();
      if (!TAX_TYPE_CODES.has(code)) {
        errors.push(
          err(
            `lines[${i}].tax_lines[${j}].tax_type_code`,
            `${at}: unknown tax type "${tl.tax_type_code}"`,
            at,
          ),
        );
      }
      const ta = Number(tl.tax_amount);
      if (!Number.isFinite(ta) || ta < 0) {
        errors.push(
          err(
            `lines[${i}].tax_lines[${j}].tax_amount`,
            `${at}: tax amount must be zero or more`,
            at,
          ),
        );
      } else {
        lineTaxSum += ta;
      }
      // Exempt lines must state why.
      if (code === "E" && isBlank(tl.tax_exemption_reason)) {
        errors.push(
          err(
            `lines[${i}].tax_lines[${j}].tax_exemption_reason`,
            `${at}: an exemption reason is required when the tax type is "E" (exempt)`,
            at,
          ),
        );
      }
    });
  });

  // ── Document totals ────────────────────────────────────────────────────────
  const totalExcl = Number(invoice.total_excluding_tax);
  const totalTax = Number(invoice.total_tax_amount);
  const totalIncl = Number(invoice.total_including_tax);
  const payable = Number(invoice.total_payable_amount);

  // A zero-amount e-Invoice is allowed (free-of-charge goods, a fully
  // discounted order), but it is easy to create one by mistake.
  if (Number.isFinite(payable) && payable === 0 && (invoice.lines || []).length) {
    warnings.push(
      warn(
        "total_payable_amount",
        "This e-Invoice totals 0.00. Check this is intended, for example free-of-charge goods or a fully discounted order",
        "Totals",
      ),
    );
  }

  for (const [key, val, label] of [
    ["total_excluding_tax", totalExcl, "Total excluding tax"],
    ["total_tax_amount", totalTax, "Total tax"],
    ["total_including_tax", totalIncl, "Total including tax"],
    ["total_payable_amount", payable, "Total payable"],
  ]) {
    if (!Number.isFinite(val)) {
      errors.push(err(key, `${label} is not a valid number`, "Totals"));
    } else if (val < 0) {
      errors.push(err(key, `${label} cannot be negative`, "Totals"));
    } else if (String(val).includes("e") || String(val).includes("E")) {
      // LHDN removed support for scientific notation in amount fields.
      errors.push(
        err(
          key,
          `${label} must be a plain number, not scientific notation`,
          "Totals",
        ),
      );
    }
  }

  // Total excluding tax = the lines, less the invoice discount, plus the
  // invoice charge.
  const docDiscount = Number(invoice.allowance_total_amount) || 0;
  const docCharge = Number(invoice.charge_total_amount) || 0;
  const expectedExcl = lineSum - docDiscount + docCharge;
  if (
    lines.length &&
    Number.isFinite(totalExcl) &&
    !nearlyEqual(expectedExcl, totalExcl, 0.05)
  ) {
    const adj = [
      docDiscount ? `less the discount (${money(docDiscount)})` : "",
      docCharge ? `plus the charge (${money(docCharge)})` : "",
    ].filter(Boolean).join(" ");
    warnings.push(
      warn(
        "total_excluding_tax",
        `Total excluding tax (${money(totalExcl)}) does not match the line totals (${money(lineSum)})` +
          (adj ? ` ${adj}, which come to ${money(expectedExcl)}` : ""),
        "Totals",
      ),
    );
  }

  if (
    lines.length &&
    Number.isFinite(totalTax) &&
    !nearlyEqual(lineTaxSum, totalTax, 0.05)
  ) {
    warnings.push(
      warn(
        "total_tax_amount",
        `Total tax (${money(totalTax)}) does not match the sum of line taxes (${money(lineTaxSum)})`,
        "Totals",
      ),
    );
  }

  if (
    Number.isFinite(totalExcl) &&
    Number.isFinite(totalTax) &&
    Number.isFinite(totalIncl)
  ) {
    const expected = totalExcl + totalTax;
    if (!nearlyEqual(expected, totalIncl, 0.05)) {
      warnings.push(
        warn(
          "total_including_tax",
          `Total including tax (${money(totalIncl)}) should equal ${money(expected)} (excl. + tax)`,
          "Totals",
        ),
      );
    }
  }

  // ── Payment ────────────────────────────────────────────────────────────────
  const pay = invoice.payment;
  if (
    pay &&
    !isBlank(pay.payment_mode_code) &&
    !PAYMENT_MODES.has(clean(pay.payment_mode_code))
  ) {
    warnings.push(
      warn(
        "payment.payment_mode_code",
        `Unknown payment mode "${pay.payment_mode_code}"`,
        "Payment",
      ),
    );
  }

  // ── Size guard ─────────────────────────────────────────────────────────────
  // LHDN caps a single e-Invoice at 300 KB.
  try {
    const approxBytes = Buffer.byteLength(JSON.stringify(invoice), "utf8");
    if (approxBytes > 300 * 1024) {
      warnings.push(
        warn(
          "lines",
          "This invoice is close to or above the 300 KB per-document limit — consider splitting it",
          "Document",
        ),
      );
    }
  } catch {
    // Non-fatal; the size check is advisory only.
  }

  return { valid: errors.length === 0, errors, warnings };
};

export default validateInvoiceForSubmission;
