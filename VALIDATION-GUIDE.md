# InvoSmart — Validation Explained, Field Reference & Client TIN Rules

Three parts:

1. **How validation works** — frontend HTML → TS → backend, end to end
2. **Field reference** — every rule with pass/fail examples you can test
3. **Client TIN correctness** — what was wrong, what it is now, and how each
   scenario differs

---

# Part 1 — How validation works

## 1.1 The three layers

Validation runs in three places, each with a different job. They are not
redundant: each catches something the others cannot.

| Layer | Where | When | Catches |
|---|---|---|---|
| **Inline (form)** | `lhdn.validators.ts` in the browser | As you leave a field | Format mistakes, instantly |
| **Pre-submission** | `lhdnValidation.js` on the server | "Check for LHDN" button, and again on submit | Format **plus** cross-field rules needing the whole document |
| **LHDN** | MyInvois | After submission, asynchronously | Everything, authoritatively |

The inline layer is a **convenience**, never the security boundary. A user can
disable JavaScript or call the API directly, so the backend re-runs every rule
regardless of what the browser said.

## 1.2 Frontend flow: HTML → TS → screen

### Step 1 — The form control declares its rules (TS)

```ts
// add-client.component.ts
this.form = this.fb.group({
  tin:   ['', [Validators.required, tinValidator]],
  phone: ['', [Validators.required, phoneValidator]],
  email: ['', [Validators.required, emailValidator]],
  sst:   ['', sstValidator],          // optional, but must be well-formed if present
});
```

`Validators.required` and the format validator are **separate**. That split
matters: it lets a field be optional without losing its format check. `sst`
above may be left blank, but if you type something it must look like an SST
number.

### Step 2 — The validator runs (TS)

Every validator has the same shape: take the control, return `null` if fine, or
an error object if not.

```ts
export const phoneValidator: ValidatorFn = (control) => {
  const raw = control.value;
  if (isBlank(raw) || isNA(raw)) return null;      // blank is required's job

  if (/[A-Za-z]/.test(clean(raw))) {
    return { lhdn: 'Phone number must not contain letters' };
  }
  if (!PHONE_RE.test(normalisePhone(raw))) {
    return { lhdn: 'Digits only, 8–20 characters, e.g. 0123456789 or +60123456789' };
  }
  return null;
};
```

The error key is always `lhdn`, and its value is the **message the user sees**.
That is why messages are specific: they come from the rule that actually broke,
not from a generic label in the template.

Angular re-runs this on every keystroke and updates `control.valid`,
`control.touched` and `control.errors`.

### Step 3 — Two helpers decide what to show (TS)

```ts
/** Message for a field, shown only once the user has left it. */
err(n: string) { return errorMessageOf(this.f(n)); }

/** True when a field is filled in correctly — drives the green tick. */
ok(n: string) {
  const c = this.f(n);
  return !!c && c.valid && c.touched && !!String(c.value ?? '').trim();
}
```

And inside `errorMessageOf`:

```ts
export const errorMessageOf = (control: AbstractControl | null): string => {
  if (!control || control.valid || !(control.touched || control.dirty)) return '';
  const e = control.errors ?? {};
  if (e['lhdn'])     return e['lhdn'] as string;
  if (e['required']) return 'This field is required';
  // …
};
```

**This line is what makes errors appear on blur, not while typing:**

```ts
if (!control.valid || !(control.touched || control.dirty)) return '';
```

Angular sets `touched` when the field loses focus. Until then `errorMessageOf`
returns an empty string, so someone typing `C258…` is not told their TIN is
malformed before they have finished entering it.

### Step 4 — The template renders it (HTML)

```html
<input formControlName="tin" type="text"
       placeholder="e.g. C25845632020"
       class="field-input"
       [class.field-input-err]="inv('tin')"
       [class.field-input-ok]="ok('tin')">

@if (inv('tin')) {
  <span class="field-hint-err">{{ err('tin') }}</span>
}
```

Three bindings, three states:

| Binding | Fires when | Appearance |
|---|---|---|
| `[class.field-input-err]` | invalid **and** touched | Red border, red tint |
| `[class.field-input-ok]` | valid, touched, non-empty | Green border, tick |
| `@if (inv(...))` | invalid **and** touched | Message below the field |

Untouched fields get neither class, so a blank form looks neutral.

The tick is a background SVG in CSS rather than an extra element:

```css
.field-input-ok {
  border-color: #16A34A !important;
  background-image: url("data:image/svg+xml,…checkmark…") !important;
  background-position: right 10px center !important;
  padding-right: 32px !important;
}
```

### Step 5 — Scheme-aware identity validation

The registration number means different things depending on the ID type, so its
validator reads the sibling control instead of hardcoding one format:

```ts
registrationNo: ['', [
  Validators.required,
  registrationValidator(() => this.form?.get('registrationType')?.value),
]],
```

```ts
export const registrationValidator =
  (getType: () => string): ValidatorFn =>
  (control) => {
    switch (clean(getType()).toUpperCase()) {
      case 'BRN':      return brnValidator(control);
      case 'NRIC':     return nricValidator(control);
      case 'PASSPORT': return passportValidator(control);
      case 'ARMY':     return armyValidator(control);
      default:         return null;
    }
  };
```

Angular does not know the validator depends on another control, so changing the
dropdown must trigger a re-check explicitly:

```ts
this.form.get('registrationType')?.valueChanges.subscribe(() => {
  this.form.get('registrationNo')?.updateValueAndValidity();
});
```

Without that line, switching BRN → NRIC would leave a stale verdict on screen.

## 1.3 Backend flow

### Step 1 — Load the invoice with everything attached

```js
const loadInvoiceForUbl = async (invoiceId, companyId) => {
  const invoice = await getInvoiceByIdService(invoiceId, companyId);
  if (!invoice) return null;
  // company columns the invoice join doesn't carry
  invoice.comp_msic_code   = co.msic_code || '00000';
  invoice.comp_ttx         = co.tourism_tax_registration_no || 'NA';
  invoice.comp_certex      = co.certex_no || null;
  return invoice;
};
```

### Step 2 — Validate

`validateInvoiceForSubmission(invoice)` returns:

```js
{
  valid: boolean,
  errors:   [{ field, message, path, severity: 'error' }],
  warnings: [{ field, message, path, severity: 'warning' }],
}
```

**Errors block submission. Warnings do not.** A warning flags something LHDN
accepts today but that usually indicates a data-entry mistake — for example
totals that do not quite reconcile with the line items.

`path` is the human grouping ("Supplier", "Line 3", "Totals") that the UI uses
to organise the results panel.

### Step 3 — Gate the submission

```js
const check = validateInvoiceForSubmission(invoice);
if (!check.valid) {
  return handleResponse(res, 422,
    `Invoice failed validation — fix ${check.errors.length} issue(s) before submitting`,
    { errors: check.errors, warnings: check.warnings });
}
// only now do we spend an LHDN submission slot
```

This matters because MyInvois validates **asynchronously**: `Submit Documents`
returns `202 Accepted` immediately and the real verdict arrives seconds later.
A rejected document still consumes a submission slot and appears in the
taxpayer's audit trail — so catching format errors locally is much cheaper than
round-tripping them.

### Step 4 — Normalise on the way out

Validation alone is not enough. The builder also **fixes** what it can:

```js
const toPhone = (v) => {
  const s = String(v ?? '').trim();
  if (!s || s.toUpperCase() === 'NA') return 'NA';
  return s.replace(/[^\d+]/g, '').replace(/(?!^)\+/g, '') || 'NA';
};
```

`012-345 6789` → `0123456789`. The form stays human-friendly; what reaches
MyInvois is always digits-only, which is what LHDN requires.

## 1.4 The complete path

```
User types in field
   ↓
Leaves field  → touched = true
   ↓
Angular runs the validator → control.errors
   ↓
err()/ok() read touched + errors  → red border or green tick
   ↓
User clicks "Check for LHDN"
   ↓
GET /api/invoices/:id/validate   → full document check, grouped results
   ↓
User clicks Submit
   ↓
validateInvoiceForSubmission()   → blocks on error (422)
   ↓
buildUblJson() + toPhone()       → normalised document
   ↓
SHA-256 hex + base64 → POST /documentsubmissions  → 202 Accepted
   ↓
pollSubmission() with backoff    → Valid / Invalid
```

---

# Part 2 — Field reference

Every row below was **generated by running the actual validator**, so this table
cannot drift from the code. Use it as your test script.

| Field | Test value | Result | Message |
|---|---|---|---|
| tin | `C25845632020` | ✅ pass | — |
| tin | `IG5698099070` | ✅ pass | — |
| tin | `EI00000000010` | ✅ pass | — |
| tin | `C25845632021` | ❌ fail | Non-individual TINs must end with 0 |
| tin | `C2584563` | ❌ fail | TIN must start with a valid prefix (C, D, E, F, G, IG, J…) followed by 8–12 digits, e.g. C25845632020 |
| tin | `ABC123` | ❌ fail | TIN must start with a valid prefix (C, D, E, F, G, IG, J…) followed by 8–12 digits, e.g. C25845632020 |
| brn | `202001234567` | ✅ pass | — |
| brn | `1234567-A` | ✅ pass | — |
| brn | `NA` | ✅ pass | — |
| brn | `20200123456` | ❌ fail | Business registration number must be 12 digits (e.g. 202001234567) or the legacy format (e.g. 1234567-A) |
| brn | `ABCD` | ❌ fail | Business registration number must be 12 digits (e.g. 202001234567) or the legacy format (e.g. 1234567-A) |
| nric | `770625015324` | ✅ pass | — |
| nric | `NA` | ✅ pass | — |
| nric | `771325015324` | ❌ fail | NRIC contains an invalid date of birth |
| nric | `7706250153` | ❌ fail | NRIC must be exactly 12 digits, e.g. 770625015324 |
| passport | `A12345678` | ✅ pass | — |
| passport | `AB1234567` | ✅ pass | — |
| passport | `NA` | ✅ pass | — |
| passport | `12345678` | ❌ fail | Passport number must be 1–2 letters followed by 6–8 digits, e.g. A12345678 |
| army | `551587706543` | ✅ pass | — |
| army | `NA` | ✅ pass | — |
| army | `12345` | ❌ fail | Army number must be 6–12 digits |
| sst | `W10-1812-32000001` | ✅ pass | — |
| sst | `A01-2301-32000060` | ✅ pass | — |
| sst | `NA` | ✅ pass | — |
| sst | `W10-1812` | ❌ fail | SST number must look like A01-2301-32000060, or be 15–17 digits. Use "NA" if not SST-registered |
| ttx | `123-4567-89012345` | ✅ pass | — |
| ttx | `NA` | ✅ pass | — |
| ttx | `123-4567` | ❌ fail | Tourism tax number must look like 123-4567-89012345. Use "NA" if not registered |
| phone | `+60123456789` | ✅ pass | — |
| phone | `0123456789` | ✅ pass | — |
| phone | `012-345 6789` | ✅ pass | — |
| phone | `60312345678` | ✅ pass | — |
| phone | `012ABC789` | ❌ fail | Phone number must not contain letters |
| phone | `1234567` | ❌ fail | Phone number must be digits only, 8–20 characters, e.g. 0123456789 or +60123456789 |
| email | `name@company.com` | ✅ pass | — |
| email | `a.b@sub.domain.co` | ✅ pass | — |
| email | `name@company` | ❌ fail | Enter a valid email address, e.g. name@company.com |
| email | `plain-text` | ❌ fail | Enter a valid email address, e.g. name@company.com |
| msic | `46510` | ✅ pass | — |
| msic | `01111` | ✅ pass | — |
| msic | `4651` | ❌ fail | MSIC code must be exactly 5 digits, e.g. 46510 |
| msic | `ABCDE` | ❌ fail | MSIC code must be exactly 5 digits, e.g. 46510 |
| postcode | `50480` | ✅ pass | — |
| postcode | `93350` | ✅ pass | — |
| postcode | `5048` | ❌ fail | Postcode must be exactly 5 digits, e.g. 50480 |
| postcode | `504801` | ❌ fail | Postcode must be exactly 5 digits, e.g. 50480 |
| state | `14` | ✅ pass | — |
| state | `01` | ✅ pass | — |
| state | `17` | ✅ pass | — |
| state | `99` | ❌ fail | Select a valid Malaysian state code (00–17) |
| state | `2` | ✅ pass | — |
| currency | `MYR` | ✅ pass | — |
| currency | `USD` | ✅ pass | — |
| currency | `SGD` | ✅ pass | — |
| currency | `myr` | ✅ pass | — |
| currency | `MY` | ❌ fail | Currency must be a 3-letter ISO 4217 code, e.g. MYR |
| country | `MYS` | ✅ pass | — |
| country | `SGP` | ✅ pass | — |
| country | `USA` | ✅ pass | — |
| country | `MY` | ❌ fail | Country must be a 3-letter ISO 3166-1 code, e.g. MYS |
| country | `Malaysia` | ❌ fail | Country must be a 3-letter ISO 3166-1 code, e.g. MYS |
| classification | `022` | ✅ pass | — |
| classification | `003` | ✅ pass | — |
| classification | `045` | ✅ pass | — |
| classification | `22` | ❌ fail | Classification code must be exactly 3 digits, e.g. 022 |
| classification | `0022` | ❌ fail | Classification code must be exactly 3 digits, e.g. 022 |

## 2.1 Cross-field rules

These need the whole document, so they exist only on the backend.

| Rule | Trigger | Severity |
|---|---|---|
| Issue date within 72 hours | LHDN rejects older documents | Error |
| Issue date not in the future | | Error |
| `CurrencyExchangeRate` present | when currency ≠ MYR (mandatory since 1 Sep 2025) | Error |
| Exemption reason present | when tax type is `E` | Error |
| At least one line item | | Error |
| Quantity > 0 | per line | Error |
| Unit price ≥ 0 | per line | Error |
| No scientific notation | in any amount field | Error |
| Billing period present | consolidated invoices | Error |
| Original document referenced | credit / debit / refund notes | Error |
| Buyer TIN matches category | see Part 3 | Error |
| Line total = qty × price ± adjustments | 5 sen tolerance | Warning |
| Doc totals = sum of lines | 5 sen tolerance | Warning |
| Tax-inclusive = exclusive + tax | 5 sen tolerance | Warning |
| State code 17 outside consolidated | | Warning |
| Document under 300 KB | | Warning |

## 2.2 How to test it yourself

**Inline (browser):** open **Clients → Add Client**, type a bad value, then
click elsewhere. Nothing should appear while typing; the red border and message
appear on blur. Fix it and the border turns green with a tick.

Worth trying specifically:

- TIN `C25845632021` → *"Non-individual TINs must end with 0"*
- Phone `012-ABC-789` → *"Phone number must not contain letters"*
- Phone `012-345 6789` → **accepted** (normalised to `0123456789` on submit)
- Set ID type to NRIC, enter `202001234567` → rejected (month 20 is not a valid
  birth month); switch to BRN and the same value is accepted

**Document-level:** open any invoice → **Check for LHDN**. Issues are grouped by
section with errors in red and warnings in amber.

**API directly:**

```bash
curl -X POST http://localhost:5001/api/invoices/validate-field \
  -H 'Content-Type: application/json' \
  -d '{"field":"tin","value":"C25845632021"}'

curl http://localhost:5001/api/invoices/42/validate
```

---

# Part 3 — Client TIN: what was wrong

**Short answer to your question: no, it was not correct. I found three bugs.**

## 3.1 The four general TINs are not interchangeable

LHDN reserves four placeholder TINs for parties that have none of their own.
Each denotes a **different kind of party**:

| Code | Party | Used for |
|---|---|---|
| `EI00000000010` | General public | B2C, consolidated e-Invoices, Malaysian individuals with no TIN |
| `EI00000000020` | Foreign **buyer** | Exports, cross-border sales, foreign shipping recipients |
| `EI00000000030` | Foreign **supplier** | Imports, self-billed documents |
| `EI00000000040` | Government / exempt | Departments, statutory and local authorities, exempt institutions |

LHDN names the misuse explicitly: using `EI00000000010` for foreign customers
misstates the nature of the transaction, and mixing `…020` with `…030` is
called out as a common error.

## 3.2 The three bugs

### Bug 1 — Exempted bodies got the wrong code

```ts
// BEFORE
if (cat === 'general_public' || cat === 'exempted') {
    this.form.get('tin')?.setValue('EI00000000010');   // ← wrong for exempted
}
```

A government hospital would have been submitted as "general public". Exempt and
government bodies take `EI00000000040`.

### Bug 2 — Foreign clients got no TIN at all

`foreign_company` and `foreign_individual` were configured `tinRequired: false`
with no auto-set. The TIN field was simply left blank, so the document would
either fail at LHDN for a missing buyer TIN or inherit whatever was there
before.

### Bug 3 — The format validator was silently discarded

```ts
// BEFORE
if (catDef?.tinRequired) {
    tinCtrl?.setValidators(Validators.required);   // ← replaces the array
} else {
    tinCtrl?.clearValidators();                    // ← removes everything
}
```

`setValidators` **replaces** the validator array rather than adding to it. So
the moment a user changed the client category, `tinValidator` was dropped — and
stayed dropped for the rest of the session. From that point any malformed TIN
would pass the form.

This is the subtle one, and the reason it matters: the validation looked like it
was working, because it worked until the user touched the category selector.

## 3.3 The fix

**Frontend** — each category now declares its own code, and the validator list
is rebuilt rather than replaced:

```ts
{ value: 'foreign_company',
  generalTin:  'EI00000000020',   // as buyer
  supplierTin: 'EI00000000030' }, // as supplier on a self-billed document

// setValidators REPLACES the array, so the format validator must be
// re-attached every time — dropping it would let a malformed TIN through
// for the rest of the session.
tinCtrl?.setValidators(
  catDef?.tinRequired ? [Validators.required, tinValidator] : [tinValidator],
);
```

**Backend** — `generalTinFor(category, asSupplier)` is the single source of
truth, and `client_category` is now exposed by the invoice query so the
validator can see it:

```js
export const generalTinFor = (category, asSupplier = false) => {
  switch (clean(category).toLowerCase()) {
    case 'general_public':
      return GENERAL_TINS.GENERAL_PUBLIC;               // …010
    case 'foreign_company':
    case 'foreign_individual':
      return asSupplier ? GENERAL_TINS.FOREIGN_SUPPLIER  // …030
                        : GENERAL_TINS.FOREIGN_BUYER;    // …020
    case 'government':
    case 'exempted':
      return GENERAL_TINS.GOVERNMENT_EXEMPT;            // …040
    default:
      return null;   // 'company' and 'individual' must supply a real TIN
  }
};
```

It also now works in the **other direction**: a registered Malaysian company
using a placeholder TIN is rejected, because a company that has a TIN must use
it — otherwise the counterparty is hidden from LHDN's matching.

## 3.4 Why `asSupplier` matters — the self-billed flip

This is the part that is easy to get wrong.

On a **normal invoice**, you are the supplier and the client is the buyer. On a
**self-billed invoice** (types 11–14), the buyer issues the document — so your
client sits on the **supplier** side.

That flips which code a foreign client takes:

```
Normal invoice (01) to a Singapore customer
  Supplier = your company  (real TIN)
  Buyer    = the client    → EI00000000020   foreign buyer

Self-billed invoice (11) from a Singapore vendor
  Supplier = the client    → EI00000000030   foreign supplier
  Buyer    = your company  (real TIN)
```

Same client record, different code, decided by document type. The validator
handles this by passing `asSupplier: true` when the document is self-billed:

```js
const clientCategory = invoice.client_category || '';

errors.push(...validateParty(supplier, 'Supplier', supplierPrefix, {
  requireMsic: true,
  category: isSelfBilled ? clientCategory : '',
  asSupplier: true,
}));
errors.push(...validateParty(customer, 'Buyer', customerPrefix, {
  isGeneralPublic: isConsolidated && !isSelfBilled,
  category: isSelfBilled ? '' : clientCategory,
  asSupplier: false,
}));
```

## 3.5 Flow differences by scenario

| Scenario | Type | Supplier | Buyer | Notable rules |
|---|---|---|---|---|
| **Standard invoice** | 01 | Your company (real TIN, MSIC required) | Client's real TIN, or general TIN by category | Standard |
| **Consolidated** | 01 | Your company | Forced `EI00000000010`, name "General Public", contact `NA` | Billing period required; identity checks skipped; state 17 allowed |
| **Self-billed** | 11 | **Client** (roles inverted) | Your company | Foreign client → `…030` not `…020`; MSIC required of the *client* |
| **Credit note** | 02 | Your company | Client | Must reference the original e-Invoice |
| **Debit note** | 03 | Your company | Client | Same as credit note |
| **Refund note** | 04 | Your company | Client | Same as credit note |
| **Self-billed CN/DN/RN** | 12/13/14 | **Client** | Your company | Inverted parties **and** original reference |
| **Foreign currency** | any | — | — | `CurrencyExchangeRate` mandatory |

## 3.6 Verification

```
generalTinFor() mapping                              9 pass, 0 fail
✓ company              asSupplier=false -> own TIN required
✓ individual           asSupplier=false -> own TIN required
✓ general_public       asSupplier=false -> EI00000000010
✓ foreign_company      asSupplier=false -> EI00000000020
✓ foreign_company      asSupplier=true  -> EI00000000030
✓ foreign_individual   asSupplier=false -> EI00000000020
✓ foreign_individual   asSupplier=true  -> EI00000000030
✓ exempted             asSupplier=false -> EI00000000040
✓ government           asSupplier=false -> EI00000000040

Through the invoice validator                       10 pass, 0 fail
✓ Malaysian company, real TIN                        accepted
✓ Malaysian company using 010                        blocked
✓ Foreign buyer with 020                             accepted
✓ Foreign buyer with 010  (LHDN's named mistake)     blocked
✓ Foreign buyer with 030  (supplier code on buyer)   blocked
✓ Self-billed, foreign supplier with 030             accepted
✓ Self-billed, foreign supplier with 020             blocked
✓ Government body with 040                           accepted
✓ Government body with 010                           blocked
✓ General public with 010                            accepted
```

Full suite after the change:

| Suite | Result |
|---|---|
| Backend field validators | 32 pass, 0 fail |
| Frontend/backend parity | 65 agree, 0 unexplained |
| Scheme switching | 9 pass, 0 fail |
| Scenario coverage | 12 pass, 0 fail |
| Negative / failure paths | 15 pass, 0 fail |
| Client TIN by category | 10 pass, 0 fail |

## 3.7 One thing to check on your side

I mapped the existing `exempted` category to `EI00000000040` and relabelled it
**"Government / Exempt Body"**, because that is what LHDN's `…040` code covers.

If you have existing client records saved as `exempted` that are really
*individuals* exempt from e-Invoicing rather than government bodies, they should
be `EI00000000010` instead. Worth a quick look at your data before the VIVA:

```sql
SELECT id, name, category, tin FROM clients WHERE category = 'exempted';
```

There is no automatic migration for this because the right answer depends on
what each record actually represents.
