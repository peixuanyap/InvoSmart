import { Component, OnInit, signal, computed, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormsModule, FormBuilder, FormArray, Validators, FormGroup } from '@angular/forms';
import { positiveNumber } from '../../core/validators/lhdn.validators';
import { Router, RouterModule, ActivatedRoute } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { LhdnLookupService } from '../../core/services/lhdn-lookup.service';
import { InvoiceService, ReceiptExtraction, ReceiptQuality, ReceiptReviewField } from '../../core/services/invoice.service';
import { AiService, AiCorrections } from '../../core/services/ai.service';
import {
  Scenario, NoTinMode, ExtractedParties, typeCodeFor, scenarioFor, counterpartyOptions,
  matchCounterparty, supplierDraftFromReceipt, buyerDraftFromReceipt, applyNoTin, isMyKad, SUPPLIER_FIELD_KEYS,
} from '../../core/einvoice/scenario';
import SELF_BILLED_REASONS from '../../core/lhdn/self-billed-reasons.json';

// ── Types ──────────────────────────────────────────────────────────
interface Client {
  id: number; name: string; tin: string; registration_type: string;
  registration_no: string; sst: string; phone: string; email: string;
  add_line1: string; add_line2: string; add_line3: string;
  city: string; state: string; postcode: string; country: string;
  category?: string;
}

/** Fields of the company profile that every e-Invoice needs for our side. */
const PROFILE_FIELDS: [string, string][] = [
  ['tin', 'TIN'], ['registration_no', 'registration number'], ['msic_code', 'MSIC code'],
  ['business_description', 'business activity'], ['phone', 'phone'],
  ['add_line1', 'address'], ['city', 'city'], ['state', 'state'], ['postcode', 'postcode'],
];

/** A header field read from a receipt (label, value, confidence, alternatives, source). */
type ExtractedField = ReceiptReviewField;

const PAYMENT_TERMS = [
  { value: 'net', label: 'Net X days' },
  { value: 'eom', label: 'End of month' },
  { value: 'cod', label: 'Cash on delivery' },
  { value: 'prepaid', label: 'Prepaid' },
  { value: 'custom', label: 'Custom' },
];

@Component({
  selector: 'app-new-invoice',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, FormsModule, RouterModule],
  templateUrl: './invoice-create.component.html',
  styleUrls: ['./invoice-create.component.css'],
})
export class InvoiceCreateComponent implements OnInit {
  private fb = inject(FormBuilder);
  private http = inject(HttpClient);
  private router = inject(Router);
  readonly lhdn = inject(LhdnLookupService); 

  private readonly api = 'http://localhost:5001/api';
  private route      = inject(ActivatedRoute);
  private invoiceSvc = inject(InvoiceService);
  private ai         = inject(AiService);

  // ── Edit mode ────────────────────────────────────────────────────
  editMode       = signal(false);
  editId         = signal<number | null>(null);
  loadingInvoice = signal(false);
  rejectionReason = signal<string | null>(null);
 
  get taxTypes() { return this.lhdn.taxTypes; } 
  get classifCodes() { return this.lhdn.classificationCodes;} 
  get paymentModes() { return this.lhdn.paymentModes; } 
  get uomCodes() { return this.lhdn.uomCodes; }
  get currencyCodes() { return this.lhdn.currencyCodes; }

  readonly paymentTerms = PAYMENT_TERMS;
  readonly selfBilledReasons = SELF_BILLED_REASONS;

  // ── Global page step ────────────────────────────────────────────
  // 'scenario' asks what the user is doing, which fixes the document type
  // and which side of the invoice the company profile sits on.
  pageStep = signal<'scenario' | 'choose' | 'upload' | 'review' | 'form'>('scenario');
  scenario = signal<Scenario>('selling');
  uploadMethod = signal<'camera' | 'file' | 'manual'>('file');
 
  // ── Upload step ─────────────────────────────────────────────────
  uploadedFile = signal<File | null>(null);
  uploadedPreview = signal<string>('');
  extracting = signal(false);
  extractedFields = signal<ExtractedField[]>([]);
  extraction = signal<ReceiptExtraction | null>(null);
  extractError = signal('');
  /** Photo quality, checked in milliseconds while the full read runs. */
  quality = signal<ReceiptQuality | null>(null);
  /** Set when the ai-service's quality gate turned the photo away unread. */
  rejected = signal<ReceiptExtraction | null>(null);

  // ── Review step: what the AI saw ────────────────────────────────
  previewMode   = signal<'original' | 'annotated' | 'compare'>('original');
  annotatedUrl  = signal('');
  compareUrl    = signal('');
  overlayLoading = signal(false);
  overlayError  = signal('');

  // ── Form step: classification suggestions per item row ──────────
  suggesting  = signal<number | null>(null);
  suggestions = signal<Record<number, string>>({});
 
  // ── Form step nav ───────────────────────────────────────────────
  activeSection = signal<string>('billing');
 
  // ── Lookup data ─────────────────────────────────────────────────
  clients = signal<Client[]>([]);
  /** Our company, from the profile: the supplier when selling, the buyer when buying. */
  company = signal<any>(null);
  saving = signal(false);
  error = signal('');
  invoiceSettings = signal<any>(null);
 
  // ── Main invoice form ───────────────────────────────────────────
  form = this.fb.group({
    // 1. Billing & shipping
    clientId:        ['', Validators.required],
    // client fields — auto-filled, read-only
    clientTin:       [''], clientIdType: [''], clientIdNo: [''],
    clientSst:       [''], clientPhone:  [''], clientEmail: [''],
    clientAddress:   [''],
    // shipping
    showShipping:    [false],
    recipientName:   [''], recipientTin: [''], recipientBrn: [''],
    shipmentId:      [''], freightCharge: [''],
    shippingAddLine1: [''], shippingAddLine2: [''], shippingAddLine3: [''],
    shippingCity:    [''], shippingState:   [''],
    shippingPostcode: [''], shippingCountry: ['MYS'],
    // payment info
    showPaymentInfo: [false],
    paymentMode:     ['03'], payeeAccountNo: [''],
    paymentTermType: ['net'], paymentDays: [30],
    prepaymentRefId: [''], prepaidAmount: [''], prepaidDate: [''],
 
    // 2. General info
    // Document type comes from the scenario step: '01' when selling, '11'
    // (self-billed, parties invert) when buying. Consolidated documents are
    // built on the Consolidated page, never from this form.
    typeCode:         ['01', Validators.required],
    // Why the seller cannot issue the e-Invoice; required for type 11.
    selfBilledReason: [''],
    invoiceNumber:    ['', Validators.required],
    referenceNo:      [''],
    invoiceDate:      [new Date().toISOString().slice(0,10), Validators.required],
    currency:         ['MYR'],
    exchangeRate:     [1],
    description:      [''],
    // Billing period (optional — for recurring/subscription invoices)
    showBillingPeriod: [false],
    billingStart:     [''],
    billingEnd:       [''],
    billingFrequency: [''],
 
    // 3. Items
    taxOption:       ['exclusive'],
    items:           this.fb.array([]),
    showChargeDiscount: [false],
    chargeAmount:    [''], chargeReason: [''],
    discountAmount:  [''], discountReason: [''],
    roundingEnabled: [false],
 
    // 4. Payment terms
    terms: this.fb.array([]),
 
    // 5. Additional info
    additionalInfo:  [''],
    customFormNo:    [''],
    customK2FormNo:  [''],
    incoterms:       [''],
 
    // 6. Attachments (file names only — actual upload handled separately)
    attachments: this.fb.array([]),
  });

  private _formValues = signal<any>(null);

  private syncFormValues() {
    this._formValues.set(this.form.getRawValue());
  }

  private subscribeFormSync() {
    this.form.valueChanges.subscribe(() => this.syncFormValues());
    this.syncFormValues();
  }
 
  // ── Computed totals ─────────────────────────────────────────────
  subtotal = computed(() => {
    const v = this._formValues();
    if (!v?.items) return 0;
    return (v.items as any[]).reduce((sum: number, item: any) => {
      const qty = +item.quantity || 0;
      const up = +item.unitPrice || 0;
      const disc = +item.discount || 0;
      return sum + (qty * up) - disc;
    }, 0);
  });
 
  totalTax = computed(() => {
    const v = this._formValues();
    if (!v?.items) return 0;
    return (v.items as any[]).reduce((t: number, it: any) => {
      const qty    = +it.quantity   || 0;
      const up     = +it.unitPrice  || 0;
      const disc   = +it.discount   || 0;
      const taxPct = +it.taxPercent || 0;
      const base   = (qty * up) - disc;
      return t + (base * taxPct / 100);
    }, 0);
  });
 
  chargeTotal   = computed(() => +(this._formValues()?.chargeAmount  || 0));
  discountGiven = computed(() => +(this._formValues()?.discountAmount || 0));

  taxExclusiveAmount = computed(() => this.subtotal() - this.discountGiven() + this.chargeTotal());
  taxInclusiveAmount = computed(() => this.taxExclusiveAmount() + this.totalTax());

  rounding = computed(() => {
    if (!this._formValues()?.roundingEnabled) return 0;
    const total = this.taxInclusiveAmount();
    const rounded = Math.round(total / 0.05) * 0.05;
    return Math.round((rounded - total) * 100) / 100;
  });
 
  grandTotal = computed(() => this.taxInclusiveAmount() + this.rounding());
 
  // ── FormArray accessors ─────────────────────────────────────────
  get items(): FormArray { return this.form.get('items') as FormArray; }
  get terms(): FormArray { return this.form.get('terms') as FormArray; }
  get attachments(): FormArray { return this.form.get('attachments') as FormArray; }
 
  ngOnInit() {
    this.subscribeFormSync();
    this.loadClients();
    this.loadCompany();
    this.form.get('typeCode')?.valueChanges.subscribe((t) => this.applyTypeCode(t || '01'));
    const id = this.route.snapshot.paramMap.get('id');
    const preset = this.route.snapshot.queryParamMap.get('scenario');
    if (!id && (preset === 'selling' || preset === 'buying')) this.chooseScenario(preset);
    if (id) {
      this.editMode.set(true);
      this.editId.set(+id);
      this.loadingInvoice.set(true);
      this.pageStep.set('form');
      this.invoiceSvc.getInvoiceById(+id).subscribe({
        next: (inv) => {
          this.loadingInvoice.set(false);
          while (this.items.length) this.items.removeAt(0);
          this.form.patchValue({
            clientId:     String(inv.client_id),
            clientTin:    inv.client_tin      || '',
            clientIdType: inv.client_reg_type || '',
            clientIdNo:   inv.client_reg_no   || '',
            clientSst:    inv.client_sst      || '',
            clientPhone:  inv.client_phone    || '',
            clientEmail:  inv.client_email    || '',
            clientAddress: [
              inv.client_add1, inv.client_add2, inv.client_add3,
              inv.client_city,
              this.lhdn.getState(inv.client_state || ''),
              inv.client_postcode,
              this.lhdn.getCountry(inv.client_country || ''),
            ].filter(Boolean).join(', '),
            typeCode:      inv.type_code || '01',
            selfBilledReason: (inv as any).self_billed_reason || '',
            invoiceNumber: inv.invoice_number,
            invoiceDate:   inv.issue_date?.slice(0, 10) || '',
            referenceNo:   inv.reference_no  || '',
            currency:      inv.currency_code,
            exchangeRate:  Number(inv.currency_exchange_rate),
            description:   inv.description   || '',
            taxOption:     inv.tax_option,
            incoterms:     inv.incoterms      || '',
            billingStart:  inv.billing_period_start?.slice(0, 10) || '',
            billingEnd:    inv.billing_period_end?.slice(0, 10)   || '',
            billingFrequency: (inv as any).billing_frequency || '',
            showBillingPeriod: !!(inv.billing_period_start || inv.billing_period_end),
          });
          if (inv.rejection_reason) this.rejectionReason.set(inv.rejection_reason);
          for (const line of inv.lines) {
            const taxLine  = line.tax_lines?.[0];
            const discount = line.allowance_charges?.find((ac: any) => !ac.charge_indicator);
            this.addItem();
            this.items.at(this.items.length - 1).patchValue({
              itemName:    line.description,
              classifCode: line.classification_code || '',
              uom:         line.unit_code,
              quantity:    line.quantity,
              unitPrice:   line.unit_price,
              discount:    discount?.amount || 0,
              taxType:     taxLine?.tax_type_code || '01',
              taxPercent:  taxLine?.tax_percent   || 0,
            });
          }
          const docDiscount = inv.doc_allowance_charges?.find((ac: any) => !ac.charge_indicator);
          const docCharge   = inv.doc_allowance_charges?.find((ac: any) =>  ac.charge_indicator);
          if (docDiscount) this.form.patchValue({ discountAmount: docDiscount.amount });
          if (docCharge)   this.form.patchValue({ chargeAmount:   docCharge.amount });
          if (inv.shipping) {
            this.form.patchValue({
              showShipping:     true,
              recipientName:    inv.shipping.recipient_name  || '',
              recipientTin:     inv.shipping.recipient_tin   || '',
              recipientBrn:     inv.shipping.recipient_brn   || '',
              shipmentId:       inv.shipping.shipment_id     || '',
              freightCharge:    inv.shipping.freight_charge_amount || 0,
              shippingAddLine1: inv.shipping.add_line1       || '',
              shippingAddLine2: inv.shipping.add_line2       || '',
              shippingAddLine3: inv.shipping.add_line3       || '',
              shippingCity:     inv.shipping.city            || '',
              shippingState:    inv.shipping.state           || '',
              shippingPostcode: inv.shipping.postcode        || '',
              shippingCountry:  inv.shipping.country_code    || 'MYS',
            });
          }
          if (inv.payment)  this.form.patchValue({ showPaymentInfo: true });
        },
        error: () => { this.loadingInvoice.set(false); this.error.set('Failed to load invoice.'); },
      });
    } else {
      this.addItem();
      this.generateInvoiceNumber(true);
    }
  }
 
  // ── Scenario ("What are you doing?") ─────────────────────────────
  /**
   * selling → 01; buying from someone who cannot issue an e-Invoice → 11;
   * daily retail sales are not invoiced one by one, they go to the monthly
   * consolidated batch.
   */
  chooseScenario(s: Scenario | 'retail') {
    if (s === 'retail') { this.router.navigate(['/consolidated']); return; }
    this.scenario.set(s);
    this.form.patchValue({ typeCode: typeCodeFor(s) });
    this.pageStep.set('choose');
  }

  /** Keeps the scenario, the party list and the reason rule in step with the type. */
  private applyTypeCode(typeCode: string) {
    const s = scenarioFor(typeCode);
    this.scenario.set(s);
    const reason = this.form.get('selfBilledReason');
    reason?.setValidators(s === 'buying' ? Validators.required : null);
    reason?.updateValueAndValidity({ emitEvent: false });
    // General Public cannot be a self-billed supplier.
    const cid = Number(this.form.get('clientId')?.value);
    if (s === 'buying' && cid && !this.clientOptions().some(c => c.id === cid)) {
      this.form.patchValue({ clientId: '' });
      this.clearClientFields();
    }
  }

  // ── Company profile ──────────────────────────────────────────────
  loadCompany() {
    this.http.get<any>(`${this.api}/company`).subscribe({
      next: (res) => this.company.set(res.data ?? null),
      error: () => {},
    });
  }

  /** Profile fields still empty; LHDN rejects a document without them. */
  companyMissing = computed(() => {
    const c = this.company();
    if (!c) return [];
    return PROFILE_FIELDS.filter(([k]) => !String(c[k] ?? '').trim()).map(([, label]) => label);
  });

  // ── Clients ──────────────────────────────────────────────────────
  loadClients(selectId?: number) {
    this.http.get<any>(`${this.api}/clients`).subscribe({
      next: (res) => {
        this.clients.set(res.data?.clients ?? []);
        if (selectId) this.selectClient(selectId);
      },
      error: () => {}
    });
  }

  /** Clients allowed on the counterparty side for the current scenario. */
  clientOptions = computed(() => counterpartyOptions(this.clients(), this.scenario()));

  private selectClient(id: number) {
    this.form.patchValue({ clientId: String(id) });
    this.onClientChange({ target: { value: String(id) } } as unknown as Event);
  }
 
  onClientChange(event: Event) {
    const value = (event.target as HTMLSelectElement).value;

    if (value === '__add__') {
      this.form.patchValue({ clientId: '' });
      this.goAddClient();
      return;
    }

    const id = Number(value);
    if (!id) { 
      this.clearClientFields(); return; 
    }
    const client = this.clients().find(c => c.id === id);
    if (!client) return;
    const addr = [client.add_line1, client.add_line2, client.add_line3,
                  client.city, this.lhdn.getState(client.state || ''), client.postcode, this.lhdn.getCountry(client.country || ''),
                ].filter(Boolean).join(', ');
    this.form.patchValue({
      clientTin: client.tin || '', clientIdType: client.registration_type || '',
      clientIdNo: client.registration_no || '', clientSst: client.sst || '',
      clientPhone: client.phone || '', clientEmail: client.email || '',
      clientAddress: addr,
    });
  }
 
  clearClientFields() {
    this.form.patchValue({
      clientTin:'', clientIdType:'', clientIdNo:'', clientSst:'',
      clientPhone:'', clientEmail:'', clientAddress:'',
    });
  }
 
  /** Adds the customer (or, when buying, the seller) here without leaving the invoice. */
  goAddClient() {
    this.unmatchedName.set('');
    this.openNewParty();
  }

  // ── New counterparty (customer, or seller when self-billed) ──────
  /** "customer" when selling, "seller" when buying. */
  partyWord = computed(() => (this.isSelfBilled() ? 'seller' : 'customer'));
  /** The receipt's counterparty name that matched no saved client. */
  unmatchedName = signal('');
  newPartyOpen = signal(false);
  savingParty = signal(false);
  partyError = signal('');

  partyForm = this.fb.group({
    noTin:            ['none' as NoTinMode],
    myKad:            [''],
    category:         ['company'],
    name:             ['', Validators.required],
    tin:              [''],
    registrationType: ['BRN'],
    registrationNo:   [''],
    sst:              ['NA'],
    phone:            ['', Validators.required],
    email:            [''],
    addLine1:         ['', Validators.required],
    city:             ['', Validators.required],
    state:            ['', Validators.required],
    postcode:         ['', Validators.required],
    country:          ['MYS'],
  });

  /** Opens the inline form, prefilled from the receipt when there is one. */
  openNewParty() {
    const p = this.receiptParties();
    const d = this.isSelfBilled() ? supplierDraftFromReceipt(p) : buyerDraftFromReceipt(p);
    this.partyForm.reset({
      noTin: 'none', myKad: '', category: d.category, name: d.name, tin: d.tin,
      registrationType: d.registrationType, registrationNo: d.registrationNo, sst: d.sst,
      phone: d.phone, email: d.email, addLine1: '', city: '', state: '', postcode: '', country: 'MYS',
    });
    this.partyError.set('');
    this.newPartyOpen.set(true);
  }

  /** Foreign parties get the "not applicable" state and must pick their country. */
  onNoTinChange() {
    const mode = this.partyForm.value.noTin as NoTinMode;
    if (mode === 'foreign') {
      this.partyForm.patchValue({ state: '17', country: this.partyForm.value.country === 'MYS' ? '' : this.partyForm.value.country });
    } else if (this.partyForm.value.state === '17') {
      this.partyForm.patchValue({ state: '', country: 'MYS' });
    }
  }

  saveNewParty() {
    this.partyForm.markAllAsTouched();
    const v = this.partyForm.getRawValue();
    const mode = (v.noTin || 'none') as NoTinMode;
    if (this.partyForm.invalid) { this.partyError.set('Fill in the name, phone and address.'); return; }
    const who = this.partyWord();
    if (mode === 'none' && !String(v.tin || '').trim()) {
      this.partyError.set(`Enter the ${who}'s TIN, or choose a "no TIN" option.`); return;
    }
    if (mode === 'malaysian_individual' && !isMyKad(v.myKad || '')) {
      this.partyError.set(`Enter the ${who}'s 12-digit MyKad number.`); return;
    }
    if (mode === 'foreign' && (!v.country || v.country === 'MYS')) {
      this.partyError.set(`Choose the ${who}'s country.`); return;
    }
    const draft = applyNoTin({
      category: v.category as any, name: v.name || '', tin: String(v.tin || '').trim().toUpperCase(),
      registrationType: v.registrationType as any, registrationNo: String(v.registrationNo || '').trim(),
      sst: v.sst || 'NA', phone: v.phone || '', email: v.email || '',
    }, mode, v.myKad || '', this.isSelfBilled() ? 'seller' : 'buyer');
    if (!draft.registrationNo) { this.partyError.set(`Enter the ${who}'s registration or ID number.`); return; }

    this.savingParty.set(true);
    this.partyError.set('');
    this.http.post<any>(`${this.api}/clients`, {
      ...draft,
      addLine1: v.addLine1, city: v.city, state: v.state, postcode: v.postcode,
      country: mode === 'foreign' ? v.country : 'MYS',
      notes: this.isSelfBilled() ? 'Added as a self-billed supplier' : 'Added as a customer from an invoice',
    }).subscribe({
      next: (res) => {
        this.savingParty.set(false);
        this.newPartyOpen.set(false);
        this.unmatchedName.set('');
        // Reload the list and link the new client to this invoice.
        this.loadClients(res.data?.id);
      },
      error: (e: any) => {
        this.savingParty.set(false);
        this.partyError.set(e.error?.message || `Could not save the ${this.partyWord()}.`);
      },
    });
  }
 
  // ── Exchange rate (Bank Negara, via the backend) ─────────────────
  rateLoading = signal(false);
  /** Where the current rate came from, or why it could not be fetched. */
  rateNote = signal('');
  rateError = signal(false);

  /**
   * Fills the exchange rate with Bank Negara's latest RM rate for the chosen
   * currency. Called when the user picks a currency (not when an existing
   * invoice loads, so a saved rate is never overwritten). The user can still
   * type a different rate.
   */
  refreshRate() {
    const code = String(this.form.get('currency')?.value || 'MYR').toUpperCase();
    this.rateError.set(false);
    if (code === 'MYR') {
      this.form.patchValue({ exchangeRate: 1 });
      this.rateNote.set('');
      return;
    }
    this.rateLoading.set(true);
    this.http.get<any>(`${this.api}/exchange-rates/${code}`).subscribe({
      next: (res) => {
        const r = res.data;
        this.rateLoading.set(false);
        if (this.form.get('currency')?.value !== code) return; // changed meanwhile
        this.form.patchValue({ exchangeRate: r.rate });
        this.rateNote.set(`1 ${code} = RM ${r.rate} · ${r.source}${r.date ? ', ' + r.date : ''}`);
      },
      error: (e: any) => {
        this.rateLoading.set(false);
        if (this.form.get('currency')?.value !== code) return;
        // Never leave the previous currency's rate in place.
        this.form.patchValue({ exchangeRate: null });
        this.rateError.set(true);
        this.rateNote.set(e.error?.message || 'Could not fetch the rate. Enter it manually.');
      },
    });
  }

  numberLoading = signal(false);
  numberConflict = signal(false); // true when 409, prompt user to refresh

  // ── Invoice number ───────────────────────────────────────────────
  generateInvoiceNumber(applySettings = false) {
    this.numberLoading.set(true);
    this.numberConflict.set(false);
    this.invoiceSvc.getNextInvoiceNumber().subscribe({
      next: (res) => {
        this.form.patchValue({ invoiceNumber: res.invoiceNumber });

        // Apply company defaults
        if (applySettings && res.settings) {
          const s = res.settings;
          this.form.patchValue({
            currency:        s.defaultCurrency    || 'MYR',
            paymentMode:     s.defaultPaymentMode || '03',
            paymentDays:     s.defaultPaymentTerms || 30,
          });
          if ((s.defaultCurrency || 'MYR') !== 'MYR') this.refreshRate();
          // Apply default tax type and rate to the first item
          if (this.items.length > 0) {
            this.items.at(0).patchValue({
              taxType:    s.defaultTaxType || '01',
              taxPercent: s.defaultTaxRate ?? 6,
            });
          }
          this.invoiceSettings.set(s);
        }
        this.numberLoading.set(false);
      },
      error: () => {
        // Fallback if endpoint fails — keep existing value or use local format
        this.numberLoading.set(false);
      },
    });
  }
 
  // ── Document scenario ─────────────────────────────────────────

  /**
   * Self-billed means WE are the buyer and the counterparty is the supplier —
   * the parties invert in the UBL document. It is required when the supplier
   * cannot issue a Malaysian e-invoice themselves: foreign suppliers, agents
   * and dealers, profit distributions, e-commerce payouts, interest payments,
   * and individuals not conducting a business.
   *
   * It is NOT decided by who the client is. Selling to a foreign customer is a
   * normal invoice; buying from a foreign supplier is self-billed.
   */
  isSelfBilled = computed(() => this.scenario() === 'buying');

  /** The counterparty is our supplier on a self-billed document, else our customer. */
  partyLabel = computed(() => (this.isSelfBilled() ? 'Supplier' : 'Customer'));

  // ── Items ────────────────────────────────────────────────────────
  addItem() {
    this.items.push(this.fb.group({
      itemName: ['', Validators.required],
      classifCode: ['006'],
      // positiveNumber also rejects scientific notation, which LHDN no longer
      // accepts in amount fields.
      unitPrice: [0, [Validators.required, positiveNumber(true)]],
      uom: ['Unit'],
      quantity: [1, [Validators.required, positiveNumber()]],
      discount: [0],
      taxType: ['01'],
      taxPercent: [6],
      amount: [{ value: 0, disabled: true }],
      lineTotal: [{ value: 0, disabled: true }],
      // Index of the receipt line this row was read from (null if typed in),
      // so the corrections sent on save compare the right pair.
      aiIndex: [null as number | null],
    }));
    this.subscribeItemCalc(this.items.length - 1);
    this.syncFormValues();
  }
 
  private subscribeItemCalc(idx: number) {
    const item = this.items.at(idx) as FormGroup;
    const recalc = () => {
      const qty = +item.get('quantity')?.value  || 0;
      const up = +item.get('unitPrice')?.value  || 0;
      const disc = +item.get('discount')?.value   || 0;
      const taxPct= +item.get('taxPercent')?.value || 0;
      const amount = qty * up;
      const lineBase= amount - disc;
      const tax = lineBase * taxPct / 100;
      const lineTot = this.form.get('taxOption')?.value === 'inclusive'
        ? lineBase : lineBase + tax;
      item.get('amount')?.setValue(amount.toFixed(2), { emitEvent: false });
      item.get('lineTotal')?.setValue(lineTot.toFixed(2), { emitEvent: false });
    };
    ['quantity','unitPrice','discount','taxPercent'].forEach(f =>
      item.get(f)?.valueChanges.subscribe(recalc)
    );
    this.form.get('taxOption')?.valueChanges.subscribe(recalc);
  }
 
  removeItem(i: number) { 
    if (this.items.length > 1) {
      this.items.removeAt(i); 
      this.suggestions.set({});
      this.syncFormValues();
    }
  }

  /** Asks the ai-service for an LHDN classification code for this row's description. */
  suggestCode(i: number) {
    const item = this.items.at(i);
    const description = (item.get('itemName')?.value || '').trim();
    if (!description) {
      this.suggestions.update(s => ({ ...s, [i]: 'Enter an item name first.' }));
      return;
    }
    const ext = this.extraction();
    const supplier = this.extractedFields().find(f => f.key === 'supplier_name')?.value || null;
    this.suggesting.set(i);
    this.ai.classify(description, supplier, ext?.context).subscribe({
      next: (res) => {
        this.suggesting.set(null);
        if (res.code) item.patchValue({ classifCode: res.code });
        const why = res.reason ? ` (${res.reason})` : '';
        this.suggestions.update(s => ({ ...s, [i]: `Suggested ${res.code}, ${Math.round(res.confidence)}% confident${why}` }));
      },
      error: (e: any) => {
        this.suggesting.set(null);
        this.suggestions.update(s => ({ ...s, [i]: e.error?.message || 'Could not get a suggestion.' }));
      },
    });
  }
 
  lineTotal(i: number): number {
    const item = this.items.at(i);
    return +(item.get('lineTotal')?.value || 0);
  }
 
  // ── Payment terms ─────────────────────────────────────────────────
  addTerm() {
    const due = new Date();
    due.setDate(due.getDate() + 30);
    this.terms.push(this.fb.group({
      termType: ['net'],
      days: [30],
      dueOn: [due.toISOString().slice(0,10)],
      amount: [''],
      description: [''],
    }));
  }
  removeTerm(i: number) { this.terms.removeAt(i); }
 
  // ── Attachments ───────────────────────────────────────────────────
  onAttachment(event: Event) {
    const files = (event.target as HTMLInputElement).files;
    if (!files) return;
    Array.from(files).forEach(file => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const dataUrl = e.target?.result as string;
        // dataUrl = "data:image/png;base64,AAAA..." — strip the prefix
        const base64 = dataUrl.split(',')[1];
        this.attachments.push(this.fb.group({
          name:     [file.name],
          size:     [file.size],
          mimeType: [file.type],
          data:     [base64],
        }));
      };
      reader.readAsDataURL(file);
    });
  }
  removeAttachment(i: number) { this.attachments.removeAt(i); }
  formatBytes(b: number): string {
    if (b < 1024) return `${b} B`;
    if (b < 1048576) return `${(b/1024).toFixed(1)} KB`;
    return `${(b/1048576).toFixed(1)} MB`;
  }
 
  // ── Upload / extract flow ─────────────────────────────────────────
  chooseMethod(method: 'camera' | 'file' | 'manual') {
    this.uploadMethod.set(method);
    if (method === 'manual') { this.pageStep.set('form'); return; }
    this.pageStep.set('upload');
  }
 
  onFileSelected(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    // Reset so choosing the same file again (e.g. after an error) still fires.
    input.value = '';
    if (file) this.acceptFile(file);
  }
 
  onDrop(event: DragEvent) {
    event.preventDefault();
    const file = event.dataTransfer?.files[0];
    if (file) this.acceptFile(file);
  }

  private acceptFile(file: File) {
    this.uploadedFile.set(file);
    this.uploadedPreview.set('');
    this.resetAiViews();
    this.quality.set(null);
    // Quick photo check first, so a blurred photo is flagged while the full
    // read (which can take a while) is still running.
    if (file.type.startsWith('image/')) {
      this.ai.quality(file).subscribe({ next: (q) => this.quality.set(q), error: () => {} });
    }
    // A PDF can't be shown in an <img>; the template shows its name instead.
    if (file.type.startsWith('image/')) {
      const reader = new FileReader();
      reader.onload = (e) => this.uploadedPreview.set(e.target?.result as string);
      reader.readAsDataURL(file);
    }
    this.runExtraction(file);
  }
 
  onDragOver(event: DragEvent) { event.preventDefault(); }
 
  /** Reads the receipt via backend → ai-service and moves to the review step. */
  runExtraction(file: File, force = false) {
    this.extracting.set(true);
    this.extractError.set('');
    this.rejected.set(null);
    this.invoiceSvc.extractReceipt(file, force).subscribe({
      next: (res) => {
        if (!res.accepted) {
          // The photo was turned away unread; offer a retake or reading it anyway.
          this.extracting.set(false);
          this.rejected.set(res);
          if (res.quality) this.quality.set(res.quality);
          return;
        }
        if (res.quality) this.quality.set(res.quality);
        this.extraction.set(res);
        this.extractedFields.set(res.review);
        this.extracting.set(false);
        this.pageStep.set('review');
      },
      error: (e: any) => {
        this.extracting.set(false);
        this.extractError.set(e.error?.message || 'Could not read this document. Try another file or enter details manually.');
      },
    });
  }
 
  updateExtracted(idx: number, value: string) {
    if (value === '__custom__') value = '';
    const fields = [...this.extractedFields()];
    fields[idx] = { ...fields[idx], value };
    this.extractedFields.set(fields);
  }

  /** Reads a photo the quality check rejected, at the user's request. */
  readAnyway() {
    const file = this.uploadedFile();
    if (file) this.runExtraction(file, true);
  }

  // ── What the AI saw (review step) ─────────────────────────────────
  /** Overlays only work on images; a PDF has no photo to draw on. */
  canShowOverlay = computed(() => !!this.uploadedFile()?.type.startsWith('image/'));

  showPreview(mode: 'original' | 'annotated' | 'compare') {
    this.previewMode.set(mode);
    this.overlayError.set('');
    const file = this.uploadedFile();
    if (mode === 'original' || !file) return;
    const have = mode === 'annotated' ? this.annotatedUrl() : this.compareUrl();
    if (have) return;
    // Fetched on demand: the annotated view re-reads the whole page.
    this.overlayLoading.set(true);
    const req$ = mode === 'annotated' ? this.ai.annotate(file) : this.ai.compare(file);
    req$.subscribe({
      next: (blob) => {
        const url = URL.createObjectURL(blob);
        (mode === 'annotated' ? this.annotatedUrl : this.compareUrl).set(url);
        this.overlayLoading.set(false);
      },
      error: async (e: any) => {
        this.overlayLoading.set(false);
        // Error bodies arrive as a Blob because the request asked for one.
        let msg = '';
        try { msg = JSON.parse(await (e.error as Blob).text()).message; } catch { /* not JSON */ }
        this.overlayError.set(msg || 'Could not draw this view.');
      },
    });
  }

  private resetAiViews() {
    for (const url of [this.annotatedUrl(), this.compareUrl()]) if (url) URL.revokeObjectURL(url);
    this.annotatedUrl.set('');
    this.compareUrl.set('');
    this.previewMode.set('original');
    this.overlayError.set('');
    this.rejected.set(null);
  }

  readinessClass(score: number): string {
    if (score >= 85) return 'conf-high';
    if (score >= 60) return 'conf-mid';
    return 'conf-low';
  }

  qualityClass(label: string): string {
    if (label === 'good') return 'conf-high';
    if (label === 'fair') return 'conf-mid';
    return 'conf-low';
  }

  /** Item lines the ai-service was unsure about, for the review step. */
  reviewItems = computed(() => this.extraction()?.draft.items ?? []);
  needsReviewCount = computed(() => this.extraction()?.needsReview.length ?? 0);
 
  /**
   * Copies the reviewed extraction into the invoice form. Everything stays
   * editable there; nothing is saved until the user saves the invoice.
   */
  applyExtracted() {
    const ext = this.extraction();
    const fields = this.extractedFields();
    const get = (key: string) => fields.find(f => f.key === key)?.value || '';
    if (!ext) { this.pageStep.set('form'); return; }
    const d = ext.draft;

    const supplier = get('supplier_name');
    const issueDate = get('issue_date');
    this.form.patchValue({
      // The receipt's number is the supplier's reference; our own invoice
      // number stays on the company sequence.
      referenceNo:  get('invoice_number') || this.form.get('referenceNo')?.value,
      invoiceDate:  /^\d{4}-\d{2}-\d{2}$/.test(issueDate) ? issueDate : this.form.get('invoiceDate')?.value,
      currency:     get('currency') || d.currency || this.form.get('currency')?.value,
      description:  this.form.get('description')?.value || (supplier ? `Receipt from ${supplier}` : ''),
      taxOption:    d.taxOption,
      showChargeDiscount: !!(d.discountAmount || d.chargeAmount),
      discountAmount: d.discountAmount ? String(d.discountAmount) : '',
      chargeAmount:   d.chargeAmount   ? String(d.chargeAmount)   : '',
      roundingEnabled: d.roundingEnabled,
      ...(d.paymentMode ? { paymentMode: d.paymentMode } : {}),
    });
    if (this.form.get('currency')?.value !== 'MYR') this.refreshRate();

    if (d.items.length) {
      while (this.items.length) this.items.removeAt(0);
      for (const [idx, it] of d.items.entries()) {
        this.addItem();
        this.items.at(this.items.length - 1).patchValue({
          itemName:    it.itemName,
          classifCode: it.classifCode || '006',
          uom:         it.uom,
          quantity:    it.quantity,
          unitPrice:   it.unitPrice,
          discount:    it.discount,
          taxType:     it.taxType,
          taxPercent:  it.taxPercent,
          aiIndex:     idx,
        });
      }
    }

    // Pre-select the counterparty if it is already a saved client: the
    // receipt's buyer when selling, its seller when buying. When nobody
    // matches, open the new-client form prefilled so the user can save the
    // profile and have it linked to this invoice.
    const parties = this.receiptParties();
    const match = matchCounterparty(this.clients(), this.scenario(), parties);
    const counterpartyName = String((this.isSelfBilled() ? parties?.supplierName : parties?.buyerName) ?? '').trim();
    if (match) {
      this.newPartyOpen.set(false);
      this.unmatchedName.set('');
      this.selectClient(match.id);
    } else if (counterpartyName) {
      this.unmatchedName.set(counterpartyName);
      this.openNewParty();
    }

    this.syncFormValues();
    this.pageStep.set('form');
  }

  /** The parties on the receipt, with the user's corrections from the review step. */
  receiptParties(): ExtractedParties | null {
    const ext = this.extraction();
    if (!ext) return null;
    const fields = this.extractedFields();
    const get = (key: string, fallback: string | null) => {
      const f = fields.find(x => x.key === key);
      return f ? (f.value || null) : fallback;
    };
    const p = ext.parties;
    return {
      supplierName:  get('supplier_name', p?.supplierName ?? null),
      supplierTin:   get('tin', p?.supplierTin ?? null),
      supplierRegNo: get('registration_no', p?.supplierRegNo ?? null),
      supplierSst:   get('sst', p?.supplierSst ?? null),
      supplierPhone: get('supplier_phone', p?.supplierPhone ?? null),
      buyerName:     get('buyer_name', p?.buyerName ?? null),
    };
  }

  /** When selling, the seller printed on the receipt is us: the profile wins. */
  isIgnoredReviewField(key: string): boolean {
    return !this.isSelfBilled() && SUPPLIER_FIELD_KEYS.has(key);
  }
 
  changeFile() {
    this.pageStep.set('upload');
    this.uploadedFile.set(null);
    this.uploadedPreview.set('');
    this.extraction.set(null);
    this.extractError.set('');
    this.quality.set(null);
    this.resetAiViews();
  }
 
  confidenceClass(c: number): string {
    if (c >= 90) return 'conf-high';
    if (c >= 75) return 'conf-mid';
    return 'conf-low';
  }
  confidenceLabel(c: number): string { return c > 0 ? `${c}% confident` : 'Not found'; }
  classificationConfidenceTitle(c: number): string { return `Classification ${c}% confident`; }
 
  // ── Nav helpers ───────────────────────────────────────────────────
  scrollTo(section: string) {
    this.activeSection.set(section);
    document.getElementById(`sec-${section}`)?.scrollIntoView({ behavior:'smooth', block:'start' });
  }
 
  // ── Submit ────────────────────────────────────────────────────────
  saveAsDraft() {
    const inv = this.form.get('invoiceNumber');
    const cid = this.form.get('clientId');
    // Draft only requires invoice number and a client to associate it with
    if (!inv?.value || !cid?.value) {
      this.error.set('Please enter an invoice number and select a client before saving as draft.');
      return;
    }
    this.error.set('');
    this.postInvoice(true);
  }

  submit() {
    this.form.markAllAsTouched();
    if (this.form.invalid) {
      if (this.form.get('selfBilledReason')?.invalid) this.error.set('Choose why the seller cannot issue the e-Invoice.');
      this.scrollTo('billing'); return;
    }
    this.postInvoice(false);
  }

  private postInvoice(saveAsDraft: boolean) {
    this.saving.set(true);
    this.error.set('');
    const f = this.form.getRawValue();

    const payload: any = {
      clientId:            Number(f.clientId!),
      invoiceNumber:       f.invoiceNumber,
      issueDate:           f.invoiceDate,
      referenceNo:         f.referenceNo     || undefined,
      // Per-invoice, not a company-wide switch: a business issues individual
      // e-invoices to customers who ask AND one consolidated document for
      // everyone who didn't, in the same month.
      typeCode:            f.typeCode || '01',
      selfBilledReason:    f.typeCode === '11' ? (f.selfBilledReason || undefined) : undefined,
      currency:            f.currency,
      // Empty for a foreign currency: saved as 0 so the draft keeps, and the
      // pre-submission check asks for a rate before anything reaches LHDN.
      exchangeRate:        Number(f.exchangeRate) || (f.currency === 'MYR' ? 1 : 0),
      description:         f.description     || undefined,
      taxOption:           f.taxOption,
      totalExcludingTax:   this.taxExclusiveAmount(),
      totalTaxAmount:      this.totalTax(),
      totalIncludingTax:   this.taxInclusiveAmount(),
      allowanceTotalAmount: this.discountGiven(),
      chargeTotalAmount:    this.chargeTotal(),
      roundingAmount:       this.rounding(),
      totalPayableAmount:   this.grandTotal(),
      chargeAmount:    f.chargeAmount   || 0,
      chargeReason:    f.chargeReason   || undefined,
      discountAmount:  f.discountAmount || 0,
      discountReason:  f.discountReason || undefined,
      customFormNo:    f.customFormNo   || undefined,
      customK2FormNo:  f.customK2FormNo || undefined,
      incoterms:            f.incoterms       || undefined,
      billingPeriodStart:   f.billingStart    || undefined,
      billingPeriodEnd:     f.billingEnd      || undefined,
      billingFrequency:     f.billingFrequency || undefined,
      saveAsDraft,
      items: (f.items as any[]).map((it: any) => ({
        itemName:    it.itemName,    classifCode: it.classifCode,
        unitPrice:   it.unitPrice,   uom:         it.uom,
        quantity:    it.quantity,    discount:    it.discount || 0,
        taxType:     it.taxType,     taxPercent:  it.taxPercent,
      })),
    };
    if (f.showShipping) {
      payload.shipping = {
        recipientName:  f.recipientName    || undefined,
        recipientTin:   f.recipientTin     || undefined,
        recipientBrn:   f.recipientBrn     || undefined,
        shipmentId:     f.shipmentId       || undefined,
        freightCharge:  f.freightCharge    || 0,
        addLine1:       f.shippingAddLine1 || undefined,
        addLine2:       f.shippingAddLine2 || undefined,
        addLine3:       f.shippingAddLine3 || undefined,
        city:           f.shippingCity     || undefined,
        state:          f.shippingState    || undefined,
        postcode:       f.shippingPostcode || undefined,
        countryCode:    f.shippingCountry  || 'MYS',
      };
    }
    if (f.showPaymentInfo) {
      payload.payment = {
        paymentModeCode: f.paymentMode,
        payeeAccountNo:  f.payeeAccountNo  || undefined,
        paymentTermType: f.paymentTermType,
        paymentDays:     f.paymentDays,
        prepaymentRefId: f.prepaymentRefId || undefined,
        prepaidAmount:   f.prepaidAmount   || 0,
        prepaidDate:     f.prepaidDate     || undefined,
      };
    }

    // Payment terms array
    if ((f.terms as any[]).length > 0) {
      payload.terms = (f.terms as any[]).map((t: any) => ({
        termType:    t.termType,
        days:        Number(t.days   || 0),
        dueOn:       t.dueOn        || undefined,
        amount:      Number(t.amount || 0),
        description: t.description  || undefined,
      }));
    }

    // Additional info / remarks
    if (f.additionalInfo) payload.additionalInfo = f.additionalInfo;

    // Attachments (base64)
    if ((f.attachments as any[]).length > 0) {
      payload.attachments = (f.attachments as any[]).map((a: any) => ({
        name:     a.name,
        size:     a.size,
        mimeType: a.mimeType,
        data:     a.data,
      }));
    }

    const request$ = this.editMode()
      ? this.invoiceSvc.updateInvoice(this.editId()!, payload)
      : this.invoiceSvc.createInvoice(payload);

    request$.subscribe({
      next: (saved: any) => {
        this.saving.set(false);
        this.sendCorrections(saved);
        this.router.navigate(['/invoices']);
      },
      error: (e: any) => {
        this.saving.set(false);
        const msg = e.error?.message || e.message || `Failed to ${this.editMode() ? 'update' : 'create'} invoice.`;
        console.error('Invoice save error:', e.status, e.error);
        if (e.status === 409) {
          this.numberConflict.set(true);
          this.error.set('Invoice number already exists. Please refresh and try again.');
          return;
        } else {
          this.error.set(`${e.status ? `[${e.status}] ` : ''}${msg}`);
        }
      },
    });
  }
 
  /**
   * Tells the ai-service what the user kept and what they changed on an
   * invoice built from a receipt, so it remembers supplier details and item
   * codes next time. Best effort: a failure here never blocks the save.
   */
  private sendCorrections(saved: any) {
    const ext = this.extraction();
    if (!ext || this.editMode()) return;
    const f = this.form.getRawValue();
    const reviewed = Object.fromEntries(this.extractedFields().map(r => [r.key, r.value]));
    // Fields the form owns after Continue: what was saved wins over the review step.
    const finalValue: Record<string, string> = {
      ...reviewed,
      invoice_number: f.referenceNo || '',
      issue_date:     f.invoiceDate || '',
      currency:       f.currency || '',
    };
    const fields: AiCorrections['fields'] = {};
    for (const r of ext.review) {
      fields[r.key] = { extracted: r.extracted, corrected: finalValue[r.key] || null };
    }
    const items: AiCorrections['items'] = [];
    for (const row of f.items as any[]) {
      const src = row.aiIndex == null ? undefined : ext.draft.items[row.aiIndex];
      if (!src) continue;
      items.push({
        description:           src.extractedDescription,
        corrected_description: row.itemName !== src.extractedDescription ? row.itemName : null,
        extracted_code:        src.extractedCode,
        corrected_code:        row.classifCode || null,
      });
    }
    const id = saved?.id ?? saved?.data?.id ?? saved?.invoice?.id;
    this.ai.sendCorrections({
      document_id:   id ? `inv_${id}` : undefined,
      supplier_name: reviewed['supplier_name'] || null,
      fields,
      items,
    }).subscribe({ error: (e) => console.warn('AI corrections not recorded:', e?.error?.message || e?.message) });
  }

  cancel() { this.router.navigate(['/invoices']); }

  backFromChoose() { this.pageStep.set('scenario'); }
 
  f(n: string) { return this.form.get(n); }
  fv(n: string) { return this.form.get(n)?.value; }
}