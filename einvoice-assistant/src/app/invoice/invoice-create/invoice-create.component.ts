import { LhdnHelpComponent } from '../../core/precheck/lhdn-help.component';
import { canViewInBrowser, showFile, uniqueFileName } from '../../core/services/attachment-view';
import { Component, OnDestroy, OnInit, signal, computed, inject, ElementRef, DestroyRef, afterNextRender, effect } from '@angular/core';
import { CommonModule, Location } from '@angular/common';
import { ReactiveFormsModule, FormsModule, FormBuilder, FormArray, Validators, FormGroup } from '@angular/forms';
import { positiveNumber } from '../../core/validators/lhdn.validators';
import { Router, RouterModule, ActivatedRoute } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { LhdnLookupService } from '../../core/services/lhdn-lookup.service';
import { InvoiceService, ReceiptAddress, ReceiptExtraction, ReceiptQuality, ReceiptReviewField } from '../../core/services/invoice.service';
import { AiService, AiCorrections, ClassificationBatch, ClassificationSuggestion, LlmChoice, LlmOption } from '../../core/services/ai.service';

/** The browser remembers the last LLM picked on the upload page. */
const LLM_CHOICE_KEY = 'invosmart.llmChoice';
const LLM_LABELS: Record<LlmChoice, string> = { off: 'Off', ollama: 'Ollama', gemini: 'Gemini' };
import { CaptureService, isPhoneLike } from '../../core/services/capture.service';
import {
  Scenario, ExtractedParties, typeCodeFor, scenarioFor, counterpartyOptions, tinConfirmed,
  matchCounterparty, supplierDraftFromReceipt, buyerDraftFromReceipt, SUPPLIER_FIELD_KEYS,
} from '../../core/einvoice/scenario';
import { parseAddress } from '../../core/einvoice/address';
import { wordsSpelling } from '../../core/einvoice/page-words';
import { calcInvoice, calcLine, rateForType } from '../../core/einvoice/invoice-calc';
import { postcodeForCountry } from '../../core/validators/postcodes';
import { PrecheckPanelComponent } from '../../core/precheck/precheck-panel.component';
import { ClientMatch, ItemSuggestion, LastClientDetails, SuggestionsService, termsFromNote } from '../../core/services/suggestions.service';
import { PrecheckFinding, PrecheckResult, PrecheckService } from '../../core/precheck/precheck.service';
import { TourService } from '../../core/tour/tour.service';
import { AddClientComponent, ClientPrefill } from '../../clients/add-client.component';
import SELF_BILLED_REASONS from '../../core/lhdn/self-billed-reasons.json';
import { toDataURL as qrDataUrl } from 'qrcode';

// ── Types ──────────────────────────────────────────────────────────
interface Client {
  id: number; name: string; tin: string; registration_type: string;
  registration_no: string; sst: string; phone: string; email: string;
  add_line1: string; add_line2: string; add_line3: string;
  city: string; state: string; postcode: string; country: string;
  category?: string;
  tin_validated?: boolean | null;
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

/** Which review fields go in which group of the review list. */
const REVIEW_GROUP_KEYS = {
  document: ['invoice_number', 'issue_date', 'currency', 'payment_mode', 'subtotal',
             'discount_amount', 'charge_amount', 'rounding_amount', 'tax_rate', 'total_tax_amount', 'total_payable'],
  buyer: ['buyer_name', 'buyer_tin', 'buyer_registration_no', 'buyer_sst', 'buyer_phone', 'buyer_address'],
  shipping: ['shipping_name', 'shipping_address'],
  seller: ['supplier_name', 'tin', 'registration_no', 'sst', 'supplier_phone', 'supplier_address'],
};

/**
 * Values most receipts simply do not print (a shop receipt has no customer
 * numbers): left empty, they are not counted as "to check". The payment
 * method then stays the company's default.
 */
const OFTEN_NOT_PRINTED = new Set(['buyer_tin', 'buyer_registration_no', 'buyer_sst', 'payment_mode',
                                   'discount_amount', 'charge_amount', 'rounding_amount']);

/** Inside a group the label needs no prefix ("Name" under Seller). */
const SHORT_LABEL: Record<string, string> = {
  supplier_name: 'Name', tin: 'TIN', registration_no: 'Registration no.', sst: 'SST no.', supplier_phone: 'Phone',
  supplier_address: 'Address', buyer_name: 'Name', buyer_phone: 'Phone', buyer_address: 'Address',
  buyer_tin: 'TIN', buyer_registration_no: 'Registration no.', buyer_sst: 'SST no.', payment_mode: 'Payment method',
  discount_amount: 'Discount', charge_amount: 'Service charge', rounding_amount: 'Rounding',
  shipping_name: 'Name', shipping_address: 'Address',
};

/** Review fields that hold a number: pointed words are joined and stripped to the number. */
const NUMERIC_REVIEW_KEYS = new Set(['subtotal', 'tax_rate', 'total_tax_amount', 'total_payable']);

/**
 * The number in what was pointed at: "RM 1,234.50" → "1234.50"; nothing
 * numeric → "". A rate takes the number marked with % ("Service Tax 6%" → "6");
 * an amount takes the last number, the one printed at the right of its line.
 */
const numericText = (s: string, key = ''): string => {
  const t = s.replace(/,/g, ' ').replace(/(\d) (\d{3})(?!\d)/g, '$1$2');
  if (key === 'tax_rate') {
    const pct = t.match(/(\d+(?:\.\d+)?)\s*%/);
    if (pct) return pct[1];
  }
  const all = t.match(/-?\d+(?:\.\d+)?/g);
  return all ? all[all.length - 1] : '';
};

/** Malaysian SST: sales tax is charged at 5 % or 10 %, service tax at 6 % or 8 %. */
const sstTypeForRate = (rate: number): string => ([6, 8].includes(rate) ? '02' : '01');

/** The parts of an item line that can be corrected on the review step. */
type ItemPart = 'description' | 'quantity' | 'unit_price' | 'discount_amount';
type ItemField = 'itemName' | 'quantity' | 'unitPrice' | 'discount';
const ITEM_PARTS: { part: ItemPart; field: ItemField; label: string; numeric: boolean }[] = [
  { part: 'description',     field: 'itemName',  label: 'Description', numeric: false },
  { part: 'quantity',        field: 'quantity',  label: 'Qty',         numeric: true },
  { part: 'unit_price',      field: 'unitPrice', label: 'Unit price',  numeric: true },
  { part: 'discount_amount', field: 'discount',  label: 'Discount',    numeric: true },
];
const partOf = (part: ItemPart) => ITEM_PARTS.find((p) => p.part === part)!;

/** "item:2:quantity" → { idx: 2, part: 'quantity' } */
const parseItemKey = (key: string): { idx: number; part: ItemPart } | null => {
  const m = /^item:(\d+):(\w+)$/.exec(key);
  return m && ITEM_PARTS.some((p) => p.part === m[2]) ? { idx: Number(m[1]), part: m[2] as ItemPart } : null;
};

/** "RM 1,234.50" / "20.50%" → 1234.5 / 20.5; nothing numeric → 0. */
const toNumber = (v: string | number): number => {
  if (typeof v === 'number') return v;
  const n = parseFloat(String(v).replace(/[^\d.-]/g, ''));
  return Number.isFinite(n) ? n : 0;
};

interface ReviewRow {
  idx: number;              // index into the extraction's items; added lines come after them
  itemName: string;
  quantity: number;
  unitPrice: number;
  discount: number;
  removed: boolean;
  /** A line the ai-service missed, added by the user on the review step. */
  added?: boolean;
}

@Component({
  selector: 'app-new-invoice',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, FormsModule, RouterModule, AddClientComponent, PrecheckPanelComponent, LhdnHelpComponent],
  templateUrl: './invoice-create.component.html',
  styleUrls: ['./invoice-create.component.css'],
})
export class InvoiceCreateComponent implements OnInit, OnDestroy {
  private fb = inject(FormBuilder);
  private http = inject(HttpClient);
  private router = inject(Router);
  readonly lhdn = inject(LhdnLookupService); 

  private readonly api = '/api';
  private route      = inject(ActivatedRoute);
  private invoiceSvc = inject(InvoiceService);
  private ai         = inject(AiService);
  private captureSvc = inject(CaptureService);

  // ── Camera capture ────────────────────────────────────────────────
  // On a phone the camera opens straight away. On a computer a QR code links
  // the phone, which sends one photo back here.
  readonly onPhone = isPhoneLike();
  qrOpen = signal(false);
  qrState = signal<'creating' | 'waiting' | 'receiving' | 'expired' | 'error'>('creating');
  qrImage = signal('');
  /** True when the code could not be drawn; the phone link is shown instead. */
  qrDrawFailed = signal(false);
  qrLink = signal('');
  qrError = signal('');
  /** A phone cannot open "localhost", so the code only works through a tunnel or a real address. */
  qrLocalOnly = signal(false);
  private qrToken = '';
  private qrTimer: ReturnType<typeof setInterval> | null = null;

  // ── Edit mode ────────────────────────────────────────────────────
  editMode       = signal(false);
  editId         = signal<number | null>(null);
  /** What must be fixed before the invoice can go for approval, from the server's check. */
  saveIssues     = signal<string[]>([]);
  private readonly location = inject(Location);
  private readonly precheckSvc = inject(PrecheckService);
  /** The pre-submission check's last result for this document. */
  precheck       = signal<PrecheckResult | null>(null);
  checking       = signal(false);
  /** Checked with only warnings or suggestions left: waiting for "Create anyway". */
  awaitingConfirm = signal(false);
  /** This invoice was first saved (as a draft) on this page, so it is still being created. */
  createdHere    = signal(false);
  precheckError  = signal('');
  loadingInvoice = signal(false);
  rejectionReason = signal<string | null>(null);
  /** Rejected by LHDN (explained by the help panel), not by an approver. */
  rejectedByLhdn = signal(false);
 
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

  // ── LLM switch on the upload page: Off / Ollama / Gemini ─────────
  /** What this server can use now (from /api/ai/llm-options). */
  llmOptions = signal<LlmOption[]>([
    { id: 'off', available: true, reason: null },
    { id: 'ollama', available: false, reason: 'Checking…' },
    { id: 'gemini', available: false, reason: 'Checking…' },
  ]);
  llmChoice = signal<LlmChoice>('off');
  readonly llmLabels = LLM_LABELS;
  extractedFields = signal<ExtractedField[]>([]);
  extraction = signal<ReceiptExtraction | null>(null);
  extractError = signal('');
  /** Photo quality, checked in milliseconds while the full read runs. */
  quality = signal<ReceiptQuality | null>(null);
  /** Set when the ai-service's quality gate turned the photo away unread. */
  rejected = signal<ReceiptExtraction | null>(null);

  // ── Review step: the receipt, every value boxed where it was read ──
  /** The field whose box is highlighted (hovered on the receipt or in the list). */
  activeField   = signal<string | null>(null);
  /** The field being corrected by clicking its words on the receipt, if any. */
  pointingField = signal<string | null>(null);
  /** Words the user pointed at, per field; sent with the corrections so the layout is learned. */
  pointedWords  = signal<Record<string, number[]>>({});
  /** The picture's real size, once loaded (the boxes are drawn in page units). */
  private pageImageSize = signal<{ w: number; h: number } | null>(null);
  /** The value before pointing started, put back on Cancel. */
  private pointingBefore: { key: string; value: string; words: number[] | undefined } | null = null;
  /** The item line highlighted on the receipt and in the list. */
  activeItem = signal<number | null>(null);
  /**
   * The item lines as the user leaves them on the review step: edited, pointed
   * at, or removed (a total or a note read as an item). Continue carries these
   * into the form.
   */
  reviewRows = signal<ReviewRow[]>([]);
  /** The extraction whose corrections were already sent (once per receipt). */
  private learnedFrom: ReceiptExtraction | null = null;
  readonly itemParts = ITEM_PARTS;

  // ── Form step: classification suggestions per item row ──────────
  suggesting  = signal<number | null>(null);
  suggestions = signal<Record<number, string>>({});
  /** The LLM check of the item codes that runs after Continue. */
  codeCheck = signal<{ state: 'idle' | 'checking' | 'done' | 'error'; asked?: number; changed?: number; message?: string }>({ state: 'idle' });
  private codeCheckRun = 0;
  /** The lines last checked (receipt + descriptions): Back and Continue again does not ask twice. */
  private codeCheckedFor: { ext: ReceiptExtraction; key: string } | null = null;
 
  // ── Form step nav ───────────────────────────────────────────────
  activeSection = signal<string>('billing');

  // ── Section menu follows the scroll ───────────────────────────────
  // The page scrolls inside the app shell's <main class="page-content">. While
  // a menu click is scrolling smoothly to its section, the scroll position is
  // not used to change the highlight (it would flicker through the sections
  // in between).
  private host = inject(ElementRef);
  private destroyRef = inject(DestroyRef);
  private scroller: HTMLElement | null = null;
  private navScrolling = false;
  private navTimer: ReturnType<typeof setTimeout> | undefined;
  private static readonly SECTIONS = ['billing', 'general', 'items', 'payment', 'additional', 'attachments'];

  private readonly tour = inject(TourService);

  constructor() {
    // First visit to each step of the flow: a few tips on what is on screen.
    // Pressing Point for the first time gets its own short guide.
    effect(() => this.tour.offer(this.pointingField() ? 'invoice-pointing' : 'invoice-' + this.pageStep()));

    afterNextRender(() => {
      this.scroller = (this.host.nativeElement as HTMLElement).closest('.page-content') as HTMLElement | null;
      const target: HTMLElement | Window = this.scroller ?? window;
      const onScroll = () => {
        if (this.navScrolling) { this.releaseNavSoon(150); return; }
        this.spy();
      };
      target.addEventListener('scroll', onScroll, { passive: true });
      // Any scroll (the page, or the items table sideways) or resize moves the
      // item suggestions with their line.
      document.addEventListener('scroll', this.followItemSug, { passive: true, capture: true });
      window.addEventListener('resize', this.followItemSug, { passive: true });
      this.destroyRef.onDestroy(() => {
        document.removeEventListener('scroll', this.followItemSug, { capture: true });
        window.removeEventListener('resize', this.followItemSug);
        target.removeEventListener('scroll', onScroll);
        clearTimeout(this.navTimer);
      });
    });
  }

  private releaseNavSoon(ms: number) {
    clearTimeout(this.navTimer);
    this.navTimer = setTimeout(() => { this.navScrolling = false; }, ms);
  }

  /** The section being read: the last one whose top has passed a line near the
   *  top of the scrolling area; at the very bottom, the last section. */
  private spy() {
    const present = InvoiceCreateComponent.SECTIONS
      .map((id) => ({ id, el: document.getElementById(`sec-${id}`) }))
      .filter((s): s is { id: string; el: HTMLElement } => !!s.el);
    if (!present.length) return;
    const sc = this.scroller;
    const top = sc ? sc.getBoundingClientRect().top : 0;
    const height = sc ? sc.clientHeight : window.innerHeight;
    const line = top + Math.min(160, height * 0.3);
    let current = present[0].id;
    for (const s of present) if (s.el.getBoundingClientRect().top <= line) current = s.id;
    const atBottom = sc ? sc.scrollTop + sc.clientHeight >= sc.scrollHeight - 4
                        : window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 4;
    if (atBottom && (sc ? sc.scrollTop : window.scrollY) > 0) current = present[present.length - 1].id;
    if (current !== this.activeSection()) this.activeSection.set(current);
  }
 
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
    shippingPostcode: ['', postcodeForCountry('shippingCountry', { optional: true, activeWhen: 'showShipping' })],
    shippingCountry: ['MYS'],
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
  // Worked out by invoice-calc.ts, which follows the same steps as the
  // server; the server saves its own figures, so these always match.
  calc = computed(() => {
    const v = this._formValues();
    return calcInvoice(v?.items ?? [], {
      taxOption: v?.taxOption,
      discount: this.docAmount('discountAmount'),
      charge: this.docAmount('chargeAmount'),
      rounding: !!v?.roundingEnabled,
    });
  });

  /**
   * The invoice-level charge or discount, while "Add service charge or
   * discount" is ticked. Unticked, both count as 0 in the totals and are not
   * sent; what was typed is kept, so ticking it again brings them back.
   */
  private docAmount(key: 'discountAmount' | 'chargeAmount'): number {
    const v = this._formValues();
    return v?.showChargeDiscount ? +(v?.[key] || 0) : 0;
  }

  subtotal           = computed(() => this.calc().subtotal);
  totalTax           = computed(() => this.calc().tax);
  chargeTotal        = computed(() => this.docAmount('chargeAmount'));
  discountGiven      = computed(() => this.docAmount('discountAmount'));
  taxExclusiveAmount = computed(() => this.calc().excludingTax);
  taxInclusiveAmount = computed(() => this.calc().includingTax);
  rounding           = computed(() => this.calc().rounding);
  grandTotal         = computed(() => this.calc().payable);
  /** Amounts that cannot be right; the invoice can only be saved as a draft. */
  amountProblems     = computed(() => this.calc().problems);
  /** A zero total is allowed (free goods, fully discounted), but worth a second look. */
  zeroTotal          = computed(() => this.items.length > 0 && this.grandTotal() === 0 && this.amountProblems().length === 0);
 
  // ── FormArray accessors ─────────────────────────────────────────
  get items(): FormArray { return this.form.get('items') as FormArray; }
  get terms(): FormArray { return this.form.get('terms') as FormArray; }
  get attachments(): FormArray { return this.form.get('attachments') as FormArray; }
 
  ngOnInit() {
    // The shipping postcode's format depends on the shipping country, and it
    // is only checked while the shipping section is shown.
    ['shippingCountry', 'showShipping'].forEach((n) =>
      this.form.get(n)?.valueChanges.subscribe(() =>
        this.form.get('shippingPostcode')?.updateValueAndValidity({ emitEvent: false })),
    );
    this.loadLlmOptions();
    this.subscribeFormSync();
    // A "no client yet" message goes away once a client is chosen or added.
    this.form.get('clientId')!.valueChanges.subscribe((v) => {
      if (v && this.error().includes('Billing & Shipping')) this.error.set('');
    });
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
          this.keepClientId.set(inv.client_id);   // listed even if LHDN has not confirmed it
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
          this.rejectedByLhdn.set(inv.lhdn_status === 'Invalid');
          for (const line of inv.lines) {
            const taxLine  = line.tax_lines?.[0];
            const discount = line.allowance_charges?.find((ac: any) => !ac.charge_indicator);
            this.addItem();
            this.items.at(this.items.length - 1).patchValue({
              itemName:    line.description,
              classifCode: line.classification_code || '',
              uom:         line.unit_code,
              quantity:    line.quantity,
              unitPrice:   this.formUnitPrice(inv.tax_option, line, taxLine),
              discount:    discount?.amount || 0,
              taxType:     taxLine?.tax_type_code || '01',
              taxPercent:  taxLine?.tax_percent   || 0,
              taxExemptionReason: taxLine?.tax_exemption_reason || '',
            });
          }
          const docDiscount = inv.doc_allowance_charges?.find((ac: any) => !ac.charge_indicator);
          const docCharge   = inv.doc_allowance_charges?.find((ac: any) =>  ac.charge_indicator);
          if (docDiscount) this.form.patchValue({ discountAmount: docDiscount.amount, discountReason: docDiscount.reason || '' });
          if (docCharge)   this.form.patchValue({ chargeAmount:   docCharge.amount, chargeReason: docCharge.reason || '' });
          // Show the discount and charge section when the invoice has either.
          if (docDiscount || docCharge) this.form.patchValue({ showChargeDiscount: true });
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
          // Files already attached, listed so they are kept (and can be
          // removed) when the edit is saved. Their data stays on the server.
          while (this.attachments.length) this.attachments.removeAt(0);
          for (const a of inv.attachments ?? []) {
            this.attachments.push(this.fb.group({
              id: [a.id], name: [a.file_name], size: [a.file_size], mimeType: [a.mime_type], data: [null],
            }));
          }
          if (inv.payment) {
            // Load what was saved, so saving an edit keeps it (the form's
            // defaults used to replace the invoice's payment details).
            const p: any = inv.payment;
            this.form.patchValue({
              showPaymentInfo: true,
              paymentMode:     p.payment_mode_code || '03',
              payeeAccountNo:  p.payee_account_no  || '',
              ...(termsFromNote(p.payment_terms_note) ?? {}),
              prepaymentRefId: p.prepayment_ref_id || '',
              prepaidAmount:   Number(p.prepayment_amount) ? String(p.prepayment_amount) : '',
              prepaidDate:     p.prepayment_date?.slice?.(0, 10) || '',
            });
          }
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
  /** The client already on a document being edited stays listed even if not confirmed. */
  private keepClientId = signal<number | null>(null);
  /** Clients LHDN has confirmed (or with a general TIN), for the current scenario. */
  clientOptions = computed(() => counterpartyOptions(
    this.clients().filter((c) => tinConfirmed(c) || c.id === this.keepClientId()), this.scenario()));
  /** Saved clients left out because LHDN has not confirmed their TIN. */
  unconfirmedClients = computed(() => counterpartyOptions(this.clients(), this.scenario())
    .filter((c) => !tinConfirmed(c) && c.id !== this.keepClientId()).length);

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
    this.loadLastDetails(id);
  }

  // ── Suggestions from past invoices ───────────────────────────────
  private readonly suggest = inject(SuggestionsService);

  /** The last invoice to the chosen client, offered as a starting point. */
  lastDetails = signal<LastClientDetails | null>(null);

  private loadLastDetails(clientId: number) {
    this.lastDetails.set(null);
    if (this.editMode()) return;                 // an existing invoice keeps its own details
    this.suggest.lastForClient(clientId, this.form.get('typeCode')?.value || '01').subscribe({
      next: (d) => {
        if (Number(this.form.get('clientId')?.value) !== clientId || !d) return;
        if (this.lastDetailsLines(d).length) this.lastDetails.set(d);
      },
      error: () => {},
    });
  }

  /** What the banner lists: only details that differ from the form now. */
  lastDetailsLines(d: LastClientDetails | null = this.lastDetails()): string[] {
    if (!d) return [];
    const f = this.form.getRawValue();
    const out: string[] = [];
    if (d.payment?.mode && (d.payment.mode !== f.paymentMode || !f.showPaymentInfo)) {
      out.push(`Payment by ${this.lhdn.paymentModes.find((m) => m.Code === d.payment!.mode)?.Description || d.payment.mode}`);
    }
    if (d.payment?.termsNote && (!f.showPaymentInfo || termsFromNote(d.payment.termsNote)?.paymentDays !== Number(f.paymentDays))) {
      out.push(d.payment.termsNote.startsWith('[') ? 'Several payment terms' : d.payment.termsNote);
    }
    if (d.payment?.payeeAccountNo && d.payment.payeeAccountNo !== f.payeeAccountNo) out.push(`Account ${d.payment.payeeAccountNo}`);
    if (d.currency && d.currency !== f.currency) out.push(`Currency ${d.currency}`);
    if (d.shipping?.addLine1 && d.shipping.addLine1 !== f.shippingAddLine1) {
      out.push(`Delivered to ${[d.shipping.recipientName, d.shipping.addLine1, d.shipping.city].filter(Boolean).join(', ')}`);
    }
    return out;
  }

  /** Fills in the last invoice's details, leaving anything the user changed. */
  useLastDetails() {
    const d = this.lastDetails();
    if (!d) return;
    const untouched = (name: string) => !this.form.get(name)?.dirty;
    const set: Record<string, any> = {};
    const put = (name: string, value: any) => { if (value !== null && value !== undefined && untouched(name)) set[name] = value; };
    if (d.payment) {
      set['showPaymentInfo'] = true;
      put('paymentMode', d.payment.mode);
      put('payeeAccountNo', d.payment.payeeAccountNo);
      const terms = termsFromNote(d.payment.termsNote);
      if (terms) { put('paymentTermType', terms.paymentTermType); put('paymentDays', terms.paymentDays); }
    }
    if (d.shipping) {
      set['showShipping'] = true;
      put('recipientName', d.shipping.recipientName); put('recipientTin', d.shipping.recipientTin);
      put('recipientBrn', d.shipping.recipientBrn);
      put('shippingAddLine1', d.shipping.addLine1); put('shippingAddLine2', d.shipping.addLine2);
      put('shippingAddLine3', d.shipping.addLine3); put('shippingCity', d.shipping.city);
      put('shippingState', d.shipping.state); put('shippingPostcode', d.shipping.postcode);
      put('shippingCountry', d.shipping.countryCode || 'MYS');
    }
    const currencyChanges = d.currency && untouched('currency') && d.currency !== this.form.get('currency')?.value;
    if (currencyChanges) set['currency'] = d.currency;
    this.form.patchValue(set);
    if (currencyChanges && d.currency !== 'MYR') this.refreshRate();
    this.suggest.feedback('client_details', String(this.form.get('clientId')?.value), 'picked');
    this.lastDetails.set(null);
  }

  dismissLastDetails() {
    this.suggest.feedback('client_details', String(this.form.get('clientId')?.value), 'dismissed');
    this.lastDetails.set(null);
  }

  /** A saved client the receipt's name probably means, when no exact match was found. */
  clientGuess = signal<ClientMatch | null>(null);

  private guessClient(name: string, tin?: string | null, regNo?: string | null) {
    this.clientGuess.set(null);
    if (!name && !tin && !regNo) return;
    this.suggest.matchClient({ name, tin: tin || undefined, regNo: regNo || undefined }).subscribe({
      next: (m) => {
        if (this.form.get('clientId')?.value) return;
        const best = m.find((x) => this.clientOptions().some((c) => c.id === x.id));
        this.clientGuess.set(best ?? null);
      },
      error: () => {},
    });
  }

  useClientGuess() {
    const g = this.clientGuess();
    if (!g) return;
    this.suggest.feedback('client_match', this.unmatchedName() || g.name, 'picked', g.reason);
    this.clientGuess.set(null);
    this.unmatchedName.set('');
    this.selectClient(g.id);
  }

  dismissClientGuess() {
    const g = this.clientGuess();
    if (g) this.suggest.feedback('client_match', this.unmatchedName() || g.name, 'dismissed', g.reason);
    this.clientGuess.set(null);
  }

  // Item names: past items like what is being typed.
  itemSug = signal<{ row: number; items: ItemSuggestion[]; top: number; left: number; width: number } | null>(null);
  itemSugActive = signal(0);
  private itemSugTimer: ReturnType<typeof setTimeout> | null = null;
  private itemSugRun = 0;

  onItemNameInput(i: number, ev: Event) {
    const input = ev.target as HTMLInputElement;
    const q = input.value.trim();
    if (this.itemSugTimer) clearTimeout(this.itemSugTimer);
    if (q.length < 2) { this.itemSug.set(null); return; }
    this.itemSugTimer = setTimeout(() => {
      const run = ++this.itemSugRun;
      this.suggest.items(q, this.form.get('currency')?.value || 'MYR').subscribe({
        next: (r) => {
          if (run !== this.itemSugRun || document.activeElement !== input) return;
          const items = r.items.filter((s) => s.description.trim().toLowerCase() !== q.toLowerCase() || s.uses > 0);
          if (!items.length) { this.itemSug.set(null); return; }
          this.itemSugInput = input;
          const box = input.getBoundingClientRect();
          this.itemSug.set({ row: i, items, top: box.bottom + 4, left: box.left, width: Math.max(box.width, 380) });
          this.itemSugActive.set(0);
        },
        error: () => this.itemSug.set(null),
      });
    }, 300);
  }

  /** The item name box the suggestions belong to, so they can follow it. */
  private itemSugInput: HTMLInputElement | null = null;

  /** Keeps the suggestions under their item name while the page or table scrolls; closes them once it is out of sight. */
  private followItemSug = () => {
    const s = this.itemSug();
    const input = this.itemSugInput;
    if (!s || !input) return;
    const box = input.getBoundingClientRect();
    if (box.bottom < 0 || box.top > window.innerHeight || !input.isConnected) { this.itemSug.set(null); return; }
    this.itemSug.set({ ...s, top: box.bottom + 4, left: box.left });
  };

  /** "Others · Piece · Sales Tax 6%" */
  itemSugMeta(it: ItemSuggestion): string {
    const parts: string[] = [];
    if (it.classifCode) parts.push(this.lhdn.getClassification(it.classifCode));
    if (it.uom) {
      const u = this.lhdn.getUom(it.uom);
      parts.push(u === 'one' ? 'unit' : u);   // C62 is "one" in LHDN's list
    }
    if (it.taxType) {
      const t = this.lhdn.getTaxType(it.taxType);
      parts.push(it.taxPercent ? `${t} ${it.taxPercent}%` : t);
    }
    return parts.join(' · ');
  }

  /** "RM 3.00", or "USD 3.00" on an invoice in another currency. */
  money(n: number): string {
    const cur = this.form.get('currency')?.value || 'MYR';
    const v = Number(n || 0).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return cur === 'MYR' ? `RM ${v}` : `${cur} ${v}`;
  }

  onItemNameKeydown(ev: KeyboardEvent) {
    const s = this.itemSug();
    if (!s) return;
    if (ev.key === 'ArrowDown') { ev.preventDefault(); this.itemSugActive.set((this.itemSugActive() + 1) % s.items.length); }
    else if (ev.key === 'ArrowUp') { ev.preventDefault(); this.itemSugActive.set((this.itemSugActive() - 1 + s.items.length) % s.items.length); }
    else if (ev.key === 'Enter') { ev.preventDefault(); this.pickItem(s.items[this.itemSugActive()]); }
    else if (ev.key === 'Escape') { this.itemSug.set(null); }
  }

  closeItemSug() {
    setTimeout(() => this.itemSug.set(null), 150);   // after a click on a suggestion lands
  }

  /** Fills the line from a past item, with the price users of this company prefer for it (or the one clicked). */
  pickItem(s: ItemSuggestion, price: 'last' | 'usual' = s.preferredPrice) {
    const open = this.itemSug();
    if (!open) return;
    const row = this.items.at(open.row);
    if (!row) return;
    row.patchValue({
      itemName: s.description,
      ...(s.uom ? { uom: s.uom } : {}),
      ...(s.classifCode ? { classifCode: s.classifCode } : {}),
      ...(s.taxType ? { taxType: s.taxType } : {}),
      ...(s.taxPercent !== null ? { taxPercent: s.taxPercent } : {}),
      unitPrice: price === 'usual' ? s.usualPrice : s.lastPrice,
    });
    this.suggest.feedback('item', s.key, 'picked', price);
    this.itemSug.set(null);
  }
 
  clearClientFields() {
    this.form.patchValue({
      clientTin:'', clientIdType:'', clientIdNo:'', clientSst:'',
      clientPhone:'', clientEmail:'', clientAddress:'',
    });
  }
 
  /** The saved client chosen on this invoice, for the summary card. */
  selectedClient(): Client | undefined {
    const id = Number(this.form.get('clientId')?.value);
    return id ? this.clients().find((c) => c.id === id) : undefined;
  }

  // ── New counterparty (customer, or seller when self-billed) ──────
  // The full Add Client form opens in a side panel over the invoice,
  // prefilled from the receipt. Saving adds the client and selects it here;
  // the invoice being written is untouched.
  /** "customer" when selling, "seller" when buying. */
  partyWord = computed(() => (this.isSelfBilled() ? 'seller' : 'customer'));
  /** The receipt's counterparty name that matched no saved client. */
  unmatchedName = signal('');
  clientPanelOpen = signal(false);
  clientPrefill = signal<ClientPrefill | null>(null);

  goAddClient() { this.openClientPanel(); }

  /** Opens the Add Client panel, prefilled from the receipt when there is one. */
  openClientPanel() {
    this.clientPanelEditId.set(null);
    this.clientPrefill.set(this.extraction() ? this.prefillFromReceipt() : null);
    this.clientPanelOpen.set(true);
  }

  /** The client being edited in the panel (none = a new one). */
  clientPanelEditId = signal<number | null>(null);

  /** "Edit client": the same panel, on this invoice, so nothing typed here is lost. */
  openClientEdit(clientId?: number) {
    const id = Number(clientId || this.form.get('clientId')?.value);
    if (!id) return;
    this.clientPrefill.set(null);
    this.clientPanelEditId.set(id);
    this.clientPanelOpen.set(true);
  }

  closeClientPanel() { this.clientPanelOpen.set(false); }

  /** The Add Client panel found the client already exists; use that one. */
  onUseExistingClient(c: { id: number; name: string }) {
    this.closeClientPanel();
    this.unmatchedName.set('');
    this.clientGuess.set(null);
    this.selectClient(c.id);
  }

  onClientSaved(c: { id: number; name: string }) {
    this.clientPanelOpen.set(false);
    this.unmatchedName.set('');
    // Reload the list and link the new client to this invoice.
    this.loadClients(c.id);
    // Fixed from the pre-submission check: check again with the new details.
    if (this.precheck()) setTimeout(() => this.checkInvoice(), 300);
  }

  /** What the receipt says about the counterparty, in the Add Client form's terms. */
  private prefillFromReceipt(): ClientPrefill {
    const p = this.receiptParties();
    const d = this.isSelfBilled() ? supplierDraftFromReceipt(p) : buyerDraftFromReceipt(p);
    const a = this.receiptAddress();
    return {
      category: d.category,
      name: d.name,
      tin: d.tin,
      registrationType: d.registrationType,
      registrationNo: d.registrationNo,
      sst: d.sst === 'NA' ? '' : d.sst,
      // LHDN rejects spaces and hyphens in phone numbers.
      phone: d.phone.replace(/[\s-]/g, ''),
      email: d.email,
      addLine1: a?.line1 ?? '', addLine2: a?.line2 ?? '', addLine3: a?.line3 ?? '',
      city: a?.city ?? '', state: a?.stateCode ?? '', postcode: a?.postcode ?? '',
      country: a?.countryCode || 'MYS',
      notes: this.isSelfBilled() ? 'Added as a self-billed supplier from a receipt' : 'Added as a customer from a receipt',
    };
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
              taxPercent: s.defaultTaxRate ?? 10,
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
      uom: ['C62'],   // C62 = one (unit); the list holds LHDN codes
      quantity: [1, [Validators.required, positiveNumber()]],
      discount: [0],
      // A new line starts with the company's default tax (Invoice Defaults).
      taxType: [this.invoiceSettings()?.defaultTaxType || '01'],
      taxPercent: [this.invoiceSettings()?.defaultTaxRate ?? 10],
      // Required only for an exempt (E) line; see the taxType subscription.
      taxExemptionReason: [''],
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
      const r = calcLine(item.getRawValue(), this.form.get('taxOption')?.value === 'inclusive' ? 'inclusive' : 'exclusive');
      // The line total includes tax in both modes: it is what the buyer pays.
      item.get('amount')?.setValue(r.amount.toFixed(2), { emitEvent: false });
      item.get('lineTotal')?.setValue(r.total.toFixed(2), { emitEvent: false });
    };
    ['quantity','unitPrice','discount','taxType','taxPercent'].forEach(f =>
      item.get(f)?.valueChanges.subscribe(recalc)
    );
    // Exempt and not-applicable lines carry no tax, so their rate is 0. A
    // sales or service tax line whose rate does not belong to that tax moves
    // to its usual rate (sales tax 10%, service tax 8%); a rate that fits stays.
    item.get('taxType')?.valueChanges.subscribe((t) => {
      const rate = +item.get('taxPercent')?.value;
      const next = rateForType(String(t), rate);
      if (next !== rate) item.get('taxPercent')?.setValue(next);
      // An exempt line must say why; other lines carry no reason.
      const reason = item.get('taxExemptionReason');
      if (String(t) === 'E') reason?.setValidators([Validators.required, Validators.maxLength(300)]);
      else { reason?.clearValidators(); reason?.setValue('', { emitEvent: false }); }
      reason?.updateValueAndValidity({ emitEvent: false });
    });
    this.form.get('taxOption')?.valueChanges.subscribe(recalc);
    recalc();
  }
 
  /**
   * The unit price to show when an invoice is opened for editing. LHDN keeps
   * prices before tax, so for a tax-inclusive invoice the tax is put back in
   * (line amount + tax, per unit), which is the price the user typed.
   */
  private formUnitPrice(taxOption: string, line: any, taxLine: any): number {
    const qty = Number(line.quantity) || 0;
    if (taxOption !== 'inclusive' || !qty) return Number(line.unit_price);
    const gross = Number(line.line_extension_amount ?? Number(line.unit_price) * qty) + Number(taxLine?.tax_amount || 0);
    return Math.round((gross / qty) * 10000) / 10000;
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
    // The batch route, so an unsure line is settled by the LLM here too.
    this.ai.classifyBatch([{ description }], supplier, ext?.context).subscribe({
      next: (out) => {
        this.suggesting.set(null);
        const res = out.items[0];
        if (!res) return;
        if (res.code) item.patchValue({ classifCode: res.code });
        this.suggestions.update(s => ({ ...s, [i]: this.codeHint(res) }));
      },
      error: (e: any) => {
        this.suggesting.set(null);
        this.suggestions.update(s => ({ ...s, [i]: e.error?.message || 'Could not get a suggestion.' }));
      },
    });
  }
 
  /** How a suggested code came about, in a few words. */
  private codeHint(res: ClassificationSuggestion): string {
    // Just the code and how sure it is; the matching rule or model detail is not for the user.
    const pct = Math.round(Number(res.confidence) || 0);
    return pct > 0 ? `Suggested ${res.code}, ${pct}% confident` : `Suggested ${res.code} by AI`;
  }

  /**
   * After Continue: one call checks every line's code; lines the classifier was
   * unsure about are settled by the LLM. A code the user already changed in
   * the meantime is left alone.
   */
  private checkCodes() {
    const ext = this.extraction();
    if (!ext || this.editMode()) return;
    const rows = this.items.controls
      .map((c, i) => ({
        i,
        description: String(c.get('itemName')?.value || '').trim(),
        code: c.get('classifCode')?.value,
        // A line added on the review step has no code from the AI yet (only the form's default).
        noAiCode: c.get('aiIndex')?.value == null,
      }))
      .filter((r) => r.description);
    if (!rows.length) return;
    const key = rows.map((r) => r.description).join('\n');
    if (this.codeCheckedFor?.ext === ext && this.codeCheckedFor.key === key) return;
    this.codeCheckedFor = { ext, key };
    const run = ++this.codeCheckRun;
    const supplier = this.extractedFields().find(f => f.key === 'supplier_name')?.value || null;
    this.codeCheck.set({ state: 'checking' });
    this.ai.classifyBatch(rows.map((r) => ({ description: r.description })), supplier, ext.context).subscribe({
      next: (out) => {
        if (run !== this.codeCheckRun || this.extraction() !== ext) return;   // a newer receipt or check
        let changed = 0;
        out.items.forEach((res, k) => {
          const r = rows[k];
          const ctrl = this.items.at(r.i);
          if (!res || !ctrl) return;
          // The LLM's answer, or any answer for a line that had no AI code.
          if (res.source !== 'llm' && !r.noAiCode) return;
          if (ctrl.get('itemName')?.value?.trim() !== r.description) return;   // line edited meanwhile
          if (ctrl.get('classifCode')?.value === r.code && res.code && res.code !== r.code) {
            ctrl.patchValue({ classifCode: res.code });
            if (res.source === 'llm') changed++;
          }
          this.suggestions.update((s) => ({ ...s, [r.i]: this.codeHint(res) }));
        });
        const llm = out.llm || ({} as ClassificationBatch['llm']);
        if (run === this.codeCheckRun && llm.error) this.codeCheckedFor = null;   // allow a retry
        if (llm.error) this.codeCheck.set({ state: 'error', message: llm.error });
        else if (!llm.used) this.codeCheck.set({ state: 'idle' });           // nothing unsure, or the LLM is off
        else this.codeCheck.set({ state: 'done', asked: llm.asked, changed });
      },
      error: (e: any) => {
        if (run !== this.codeCheckRun) return;
        this.codeCheckedFor = null;                                         // allow a retry
        this.codeCheck.set({ state: 'error', message: e?.error?.message || 'The AI could not check the codes.' });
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
  /** Each file up to 10 MB, 20 MB altogether: the server takes no more. */
  static readonly MAX_FILE = 10 * 1024 * 1024;
  static readonly MAX_TOTAL = 20 * 1024 * 1024;
  readonly attachError = signal('');
  readonly dragging = signal(false);

  onAttachment(event: Event) {
    const input = event.target as HTMLInputElement;
    this.addFiles(input.files);
    input.value = '';   // the same file can be chosen again after removing it
  }

  onDropFiles(ev: DragEvent) {
    ev.preventDefault();
    this.dragging.set(false);
    this.addFiles(ev.dataTransfer?.files ?? null);
  }

  private addFiles(files: FileList | null) {
    if (!files?.length) return;
    const allowed = /\.(pdf|jpe?g|png|xlsx)$/i;
    let total = (this.attachments.value as any[]).reduce((s, a) => s + (a.size || 0), 0);
    const refused: string[] = [];
    const ok: File[] = [];
    for (const file of Array.from(files)) {
      if (!allowed.test(file.name)) { refused.push(`${file.name} is not a PDF, JPG, PNG or XLSX file`); continue; }
      if (file.size > InvoiceCreateComponent.MAX_FILE) { refused.push(`${file.name} is over 10 MB`); continue; }
      if (total + file.size > InvoiceCreateComponent.MAX_TOTAL) { refused.push(`${file.name} would take the attachments over 20 MB altogether`); continue; }
      total += file.size;
      ok.push(file);
    }
    this.attachError.set(refused.length ? `Not attached: ${refused.join('; ')}.` : '');
    ok.forEach(file => {
      const reader = new FileReader();
      reader.onload = (e) => {
        const dataUrl = e.target?.result as string;
        // dataUrl = "data:image/png;base64,AAAA..." — strip the prefix
        const base64 = dataUrl.split(',')[1];
        const existing = this.attachments.value as { name: string; size: number; data: string | null }[];
        // The same file again (whatever its name): not attached twice. A file
        // saved earlier has no data here, so it is matched by name and size.
        const same = existing.find((a) => a.data ? a.data === base64 : a.name === file.name && a.size === file.size);
        if (same) {
          this.addAttachNote(`${file.name} is already attached${same.name !== file.name ? ` as ${same.name}` : ''}.`);
          return;
        }
        this.attachments.push(this.fb.group({
          // A different file with a name already used: "receipt (1).pdf".
          name:     [uniqueFileName(file.name, existing.map((a) => a.name))],
          size:     [file.size],
          mimeType: [file.type],
          data:     [base64],
        }));
      };
      reader.readAsDataURL(file);
    });
  }

  /** Adds a sentence to the message under the attachment box. */
  private addAttachNote(text: string) {
    const cur = this.attachError();
    this.attachError.set(cur ? `${cur} ${text}` : text);
  }
  removeAttachment(i: number) { this.attachments.removeAt(i); }

  /** A file saved with the invoice earlier: opened from the server (PDF, image) or downloaded. */
  openSavedAttachment(a: { id: number; name: string; mimeType: string | null }) {
    const id = this.editId();
    if (!id) return;
    const tab = canViewInBrowser(a.mimeType) ? window.open('', '_blank') : null;
    this.invoiceSvc.attachment(id, a.id).subscribe({
      next: (blob) => showFile(blob, a.name, tab),
      error: () => { tab?.close(); this.attachError.set(`Could not open ${a.name}. Try again.`); },
    });
  }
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

  /** Camera Capture: the phone's camera opens directly; a computer shows a QR code for the phone. */
  chooseCamera(cameraInput: HTMLInputElement) {
    this.uploadMethod.set('camera');
    if (this.onPhone) cameraInput.click();
    else this.openQr();
  }

  onCameraPhoto(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.pageStep.set('upload');
    this.acceptFile(file);
  }

  openQr() {
    this.stopQr(true);
    this.qrOpen.set(true);
    this.qrState.set('creating');
    this.qrImage.set('');
    this.qrDrawFailed.set(false);
    this.qrError.set('');
    this.qrLocalOnly.set(['localhost', '127.0.0.1', '::1', '[::1]'].includes(window.location.hostname));
    this.captureSvc.createSession().subscribe({
      next: async (s) => {
        this.qrToken = s.token;
        const link = this.captureSvc.phoneUrl(s.token);
        this.qrLink.set(link);
        await this.drawQr();
        this.qrState.set('waiting');
        this.qrTimer = setInterval(() => this.pollQr(), 2000);
      },
      error: (e) => {
        this.qrState.set('error');
        this.qrError.set(e?.error?.message || 'Could not create a phone link. Is the backend running?');
      },
    });
  }

  /** Draws the QR code for the phone link; on failure the dialog shows the link itself. */
  async drawQr() {
    this.qrDrawFailed.set(false);
    try {
      this.qrImage.set(await qrDataUrl(this.qrLink(), { margin: 1, width: 240, errorCorrectionLevel: 'M' }));
    } catch (e) {
      console.error('QR code could not be drawn', e);
      this.qrImage.set('');
      this.qrDrawFailed.set(true);
    }
  }

  private pollQr() {
    const token = this.qrToken;
    if (!token || this.qrState() !== 'waiting') return;
    this.captureSvc.status(token).subscribe({
      next: (st) => {
        if (token !== this.qrToken) return;
        if (st.state === 'expired') { this.clearQrTimer(); this.qrState.set('expired'); return; }
        if (st.state !== 'uploaded') return;
        this.clearQrTimer();
        this.qrState.set('receiving');
        this.captureSvc.takePhoto(token).subscribe({
          next: (file) => {
            this.qrToken = '';
            this.closeQr();
            this.pageStep.set('upload');
            this.acceptFile(file);
          },
          error: () => { this.qrState.set('error'); this.qrError.set('The photo arrived but could not be loaded. Please try again.'); },
        });
      },
      error: () => { /* a dropped request is retried on the next tick */ },
    });
  }

  /** Closes the QR dialog and the phone link (the link is cancelled unless its photo was collected). */
  closeQr() {
    this.stopQr(true);
    this.qrOpen.set(false);
  }

  /** From the QR dialog: upload a file from this computer instead. */
  qrUseFile() {
    this.closeQr();
    this.uploadMethod.set('file');
    this.pageStep.set('upload');
  }

  private clearQrTimer() {
    if (this.qrTimer) clearInterval(this.qrTimer);
    this.qrTimer = null;
  }

  private stopQr(cancel: boolean) {
    this.clearQrTimer();
    if (cancel && this.qrToken) this.captureSvc.cancel(this.qrToken).subscribe({ error: () => {} });
    this.qrToken = '';
  }

  ngOnDestroy() { this.stopQr(true); }
 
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
    this.invoiceSvc.extractReceipt(file, force, this.llmChoice()).subscribe({
      next: (res) => {
        if (!res.accepted) {
          // The photo was turned away unread; offer a retake or reading it anyway.
          this.extracting.set(false);
          this.rejected.set(res);
          if (res.quality) this.quality.set(res.quality);
          return;
        }
        if (res.quality) this.quality.set(res.quality);
        this.resetAiViews();
        this.extraction.set(res);
        this.extractedFields.set(res.review);
        this.reviewRows.set(res.draft.items.map((it, idx) => ({
          idx, itemName: it.itemName, quantity: it.quantity, unitPrice: it.unitPrice,
          discount: it.discount, removed: false,
        })));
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
    // Typed or picked: the words pointed at earlier no longer spell the value.
    const key = fields[idx].key;
    if (this.pointedWords()[key] && this.pointingField() !== key) {
      const pw = { ...this.pointedWords() };
      delete pw[key];
      this.pointedWords.set(pw);
    }
  }

  /** Reads a photo the quality check rejected, at the user's request. */
  readAnyway() {
    const file = this.uploadedFile();
    if (file) this.runExtraction(file, true);
  }

  // ── LLM switch ───────────────────────────────────────────────────
  /** Which LLMs can be picked, and the remembered (or server's default) choice. */
  loadLlmOptions() {
    this.ai.llmOptions().subscribe({
      next: (o) => {
        this.llmOptions.set(o.options);
        let saved: string | null = null;
        try { saved = localStorage.getItem(LLM_CHOICE_KEY); } catch { /* private window */ }
        const want = (saved || o.default) as LlmChoice;
        this.llmChoice.set(this.llmAvailable(want) ? want : 'off');
      },
      error: () => this.llmOptions.set([
        { id: 'off', available: true, reason: null },
        { id: 'ollama', available: false, reason: 'The AI service is not reachable' },
        { id: 'gemini', available: false, reason: 'The AI service is not reachable' },
      ]),
    });
  }

  llmAvailable(id: LlmChoice): boolean {
    return id === 'off' || !!this.llmOptions().find((o) => o.id === id)?.available;
  }

  llmReason(id: LlmChoice): string {
    return this.llmOptions().find((o) => o.id === id)?.reason || '';
  }

  /** One line under the switch: the reason when one AI option is down,
   *  or just which ones when both are ("Ollama and Gemini are not available."). */
  llmDownNote(): string {
    const down = this.llmOptions().filter((o) => o.id !== 'off' && !this.llmAvailable(o.id));
    if (!down.length) return '';
    if (down.length === 1) return this.llmReason(down[0].id) || this.llmLabels[down[0].id] + ' is not available.';
    return down.map((o) => this.llmLabels[o.id]).join(' and ') + ' are not available.';
  }

  setLlmChoice(id: LlmChoice) {
    if (!this.llmAvailable(id)) return;
    this.llmChoice.set(id);
    try { localStorage.setItem(LLM_CHOICE_KEY, id); } catch { /* not remembered: fine */ }
  }

  /** Review step: read the same file again with another LLM (the edits made so far are replaced). */
  readAgainWith(id: LlmChoice) {
    const file = this.uploadedFile();
    if (!file || !this.llmAvailable(id)) return;
    this.setLlmChoice(id);
    this.pageStep.set('upload');
    this.runExtraction(file);
  }

  /** "buyer_name" → the label the review step shows for it. */
  llmFieldNames(keys: string[]): string {
    const labels = keys.map((k) => this.extractedFields().find((f) => f.key === k)?.label || k.replace(/_/g, ' '));
    return labels.join(', ');
  }

  // ── Review step: the receipt with every value boxed ──────────────
  // The page comes with the extraction (one request): its picture, every OCR
  // word's box, and the words each value was read from. Boxes show where each
  // value came from; to correct one, the user clicks "Point" on the field and
  // then the words on the receipt. Those words are sent with the corrections,
  // so the ai-service learns where this layout prints that value.

  reviewPage = computed(() => this.extraction()?.page ?? null);

  /** The SVG drawing area in page units, matching the picture exactly. */
  viewBox = computed(() => {
    const p = this.reviewPage();
    if (!p) return '0 0 1 1';
    const size = this.pageImageSize();
    const w = size ? size.w / (p.imageScale || 1) : p.width;
    const h = size ? size.h / (p.imageScale || 1) : p.height;
    return `0 0 ${w} ${h}`;
  });

  onPageImageLoad(ev: Event) {
    const img = ev.target as HTMLImageElement;
    if (img.naturalWidth) this.pageImageSize.set({ w: img.naturalWidth, h: img.naturalHeight });
  }

  /** [x, y, w, h] around these words, or null when none is on the page. */
  private boxOf(ids: number[] | null | undefined): { x: number; y: number; w: number; h: number } | null {
    const words = this.reviewPage()?.words ?? [];
    const ws = (ids ?? []).map((i) => words[i]).filter(Boolean);
    if (!ws.length) return null;
    const x0 = Math.min(...ws.map((w) => w[1])), y0 = Math.min(...ws.map((w) => w[2]));
    const x1 = Math.max(...ws.map((w) => w[3])), y1 = Math.max(...ws.map((w) => w[4]));
    const pad = 3;
    return { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
  }

  /** Page words spelling `value` (see wordsSpelling in core/einvoice/page-words). */
  private wordsSpelling(value: string | null | undefined): number[] {
    return wordsSpelling(this.reviewPage()?.words ?? [], value);
  }

  /** One box per field: where it was read, or where the user pointed. */
  fieldBoxes = computed(() => {
    if (!this.reviewPage()) return [];
    const pointed = this.pointedWords();
    const out: { key: string; label: string; value: string; conf: number; pointed: boolean;
                 ignored: boolean; box: { x: number; y: number; w: number; h: number } }[] = [];
    for (const f of this.extractedFields()) {
      // A value picked from "Also read" or typed is boxed where IT is printed,
      // not where the first reading was; printed nowhere, it gets no box.
      const asRead = String(f.value ?? '').trim() === String(f.extracted ?? '').trim();
      const box = this.boxOf(pointed[f.key] ?? (asRead ? f.words : this.wordsSpelling(f.value)));
      if (box) out.push({ key: f.key, label: f.label, value: f.value, conf: f.confidence, pointed: !!pointed[f.key],
                          ignored: this.isIgnoredReviewField(f.key), box });
    }
    return out;
  });

  /**
   * Item lines on the receipt, one box per column (description, qty, price,
   * amount) rather than one frame per line: the row being looked at is shown,
   * and the cell being edited stands out on its own. Pointed words replace
   * the ones read.
   */
  itemBoxes = computed(() => {
    if (!this.reviewPage()) return [];
    const items = this.extraction()?.draft.items ?? [];
    const pointed = this.pointedWords();
    const parts = [...ITEM_PARTS.map((p) => p.part as string), 'total_excluding_tax'];
    const cells: { idx: number; part: string; name: string; pointed: boolean; box: { x: number; y: number; w: number; h: number } }[] = [];
    for (const r of this.reviewRows()) {
      if (r.removed) continue;
      for (const part of parts) {
        const mine = pointed[`item:${r.idx}:${part}`];
        const ids = mine ?? (items[r.idx]?.words?.[part] as number[] | undefined) ?? [];
        const box = this.boxOf(ids);
        if (box) cells.push({ idx: r.idx, part, name: r.itemName, pointed: !!mine, box });
      }
    }
    return cells;
  });

  itemCellClass(c: { idx: number; part: string; pointed: boolean }): string {
    const ap = this.activeItemPart();
    const row = this.activeItem() === c.idx;
    const cell = !!ap && ap.idx === c.idx && ap.part === c.part;
    return 'rx-cell' + (c.pointed ? ' rx-cell-pointed' : '') + (row ? ' rx-cell-row' : '') + (cell ? ' rx-cell-on' : '');
  }

  /** Every OCR word, clickable while pointing. */
  pageWords = computed(() => (this.reviewPage()?.words ?? []).map((w, i) => ({
    i, text: w[0], x: w[1], y: w[2], w: Math.max(1, w[3] - w[1]), h: Math.max(1, w[4] - w[2]),
  })));

  /** Words chosen so far for the field being pointed at. */
  pointingIds = computed(() => new Set(this.pointedWords()[this.pointingField() ?? ''] ?? []));

  boxClass(b: { conf: number; pointed: boolean; ignored: boolean; key: string }): string {
    const tone = b.pointed ? 'rx-pointed' : b.ignored ? 'rx-ignored'
      : b.conf >= 90 ? 'rx-high' : b.conf >= 75 ? 'rx-mid' : 'rx-low';
    return `rx-field ${tone}${this.activeField() === b.key ? ' rx-active' : ''}`;
  }

  fieldLabel(key: string | null): string {
    const item = key ? parseItemKey(key) : null;
    if (item) return `item ${item.idx + 1} — ${partOf(item.part).label.toLowerCase()}`;
    return this.extractedFields().find((f) => f.key === key)?.label ?? '';
  }

  /** A box on the receipt was clicked: bring its field into view (opening the seller group if folded). */
  onBoxClick(key: string) {
    this.activeField.set(key);
    if (REVIEW_GROUP_KEYS.seller.includes(key) && !this.sellerOpen()) this.sellerOpen.set(true);
    if (REVIEW_GROUP_KEYS.shipping.includes(key) && !this.shipOpen()) this.shipOpen.set(true);
    setTimeout(() => document.getElementById(`rf-${key}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }

  startPointing(key: string) {
    if (!this.reviewPage()) return;
    const item = parseItemKey(key);
    let value: string;
    if (item) {
      const row = this.reviewRows().find((r) => r.idx === item.idx);
      if (!row || row.removed) return;
      value = String(row[partOf(item.part).field] ?? '');
      this.activeItem.set(item.idx);
    } else {
      const f = this.extractedFields().find((x) => x.key === key);
      if (!f) return;
      value = f.value;
      this.activeField.set(key);
    }
    this.pointingBefore = { key, value, words: this.pointedWords()[key] };
    this.pointingField.set(key);
  }

  /** Point button: starts pointing, or finishes when already pointing at this value. */
  togglePointing(key: string) {
    if (this.pointingField() === key) this.finishPointing();
    else { if (this.pointingField()) this.finishPointing(); this.startPointing(key); }
  }

  itemKey(idx: number, part: ItemPart): string { return `item:${idx}:${part}`; }

  /** An item value typed in the review list (the words pointed at for it no longer apply). */
  updateReviewItem(idx: number, part: ItemPart, value: string) {
    this.setItemValue(idx, part, value);
    const key = this.itemKey(idx, part);
    if (this.pointedWords()[key] && this.pointingField() !== key) {
      const pw = { ...this.pointedWords() };
      delete pw[key];
      this.pointedWords.set(pw);
    }
  }

  /** Not an item (a total, a note…): left out of the invoice, or put back. A line the user added is simply deleted. */
  toggleRemoveItem(idx: number) {
    if (this.pointingField()?.startsWith(`item:${idx}:`)) this.cancelPointing();
    const row = this.reviewRows().find((r) => r.idx === idx);
    if (row?.added) {
      this.reviewRows.set(this.reviewRows().filter((r) => r.idx !== idx));
      const pw = { ...this.pointedWords() };
      for (const k of Object.keys(pw)) if (k.startsWith(`item:${idx}:`)) delete pw[k];
      this.pointedWords.set(pw);
      return;
    }
    this.reviewRows.set(this.reviewRows().map((r) => (r.idx === idx ? { ...r, removed: !r.removed } : r)));
  }

  /** A line the ai-service missed: added empty, and pointing at its description starts straight away. */
  addReviewItem() {
    const rows = this.reviewRows();
    const n = this.extraction()?.draft.items.length ?? 0;
    const idx = Math.max(n - 1, ...rows.map((r) => r.idx)) + 1;
    this.reviewRows.set([...rows, { idx, itemName: '', quantity: 1, unitPrice: 0, discount: 0, removed: false, added: true }]);
    if (this.reviewPage()) {
      if (this.pointingField()) this.finishPointing();
      this.startPointing(this.itemKey(idx, 'description'));
    }
    setTimeout(() => document.getElementById(`ri-${idx}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }

  keptItemCount = computed(() => this.reviewRows().filter((r) => !r.removed).length);

  // ── Review list layout: fields in groups ─────────────────────────
  /** The seller's values are folded away when selling (your company profile is the supplier). */
  sellerOpen = signal(false);
  /** Ship to is folded while the receipt has no ship-to block. */
  shipOpen = signal(false);
  /** Item columns shown on the review step (discount and code are set in the form). */
  readonly reviewItemParts = ITEM_PARTS.filter((p) => p.part !== 'discount_amount');

  /** Is this group folded right now? */
  groupFolded(g: { id: string; foldable: boolean }): boolean {
    if (!g.foldable) return false;
    return g.id === 'seller' ? !this.sellerOpen() : !this.shipOpen();
  }

  toggleGroup(id: string) {
    if (id === 'seller') this.sellerOpen.set(!this.sellerOpen());
    else this.shipOpen.set(!this.shipOpen());
  }

  /**
   * The review fields in groups, in the order they matter for this scenario:
   * selling — the document, the customer, shipping, then the (unused) seller;
   * buying  — the seller first, since it becomes the supplier on the invoice.
   */
  reviewGroups = computed(() => {
    const fields = this.extractedFields();
    const pick = (keys: string[]) => keys.map((k) => fields.find((f) => f.key === k)).filter((f): f is ReceiptReviewField => !!f);
    const known = new Set([...REVIEW_GROUP_KEYS.document, ...REVIEW_GROUP_KEYS.buyer, ...REVIEW_GROUP_KEYS.shipping, ...REVIEW_GROUP_KEYS.seller]);
    const other = fields.filter((f) => !known.has(f.key));
    const selling = !this.isSelfBilled();
    const doc = { id: 'document', title: 'Document', note: '', fields: [...pick(REVIEW_GROUP_KEYS.document), ...other], foldable: false };
    const buyer = { id: 'buyer', title: selling ? 'Customer (Bill to)' : 'Buyer on the receipt', note: '', fields: pick(REVIEW_GROUP_KEYS.buyer), foldable: false };
    const shipFields = pick(REVIEW_GROUP_KEYS.shipping);
    const noShip = shipFields.every((f) => !String(f.value ?? '').trim());
    const ship = { id: 'shipping', title: 'Ship to', note: noShip ? 'Not on this receipt — open to add one.' : '', fields: shipFields, foldable: noShip };
    const seller = {
      id: 'seller',
      title: selling ? 'Seller on the receipt' : 'Seller — the supplier on this invoice',
      note: selling ? 'Not used: when selling, the supplier is your company profile.' : '',
      fields: pick(REVIEW_GROUP_KEYS.seller),
      foldable: selling,
    };
    return (selling ? [doc, buyer, ship, seller] : [seller, doc, buyer, ship]).filter((g) => g.fields.length);
  });

  /** How many values in a group still need a look (below 75%, not pointed at). */
  toCheck(fields: ReceiptReviewField[]): number {
    const pw = this.pointedWords();
    return fields.filter((f) => !pw[f.key] && f.confidence < 75 && !this.isIgnoredReviewField(f.key)
      && !(OFTEN_NOT_PRINTED.has(f.key) && !String(f.value ?? '').trim())).length;
  }

  /** Payment method: an LHDN code chosen from a list, not words pointed at on the page. */
  isCodeField(key: string): boolean { return key === 'payment_mode'; }

  /** Other values the AI read for a field, offered as one-click chips. */
  otherReadings(f: ReceiptReviewField): string[] {
    return (f.options || []).filter((o) => o && o !== f.value).slice(0, 3);
  }

  shortLabel(f: ReceiptReviewField): string { return SHORT_LABEL[f.key] ?? f.label; }

  /** A field typed into, or a chip picked (by key, as the list is grouped). */
  setReviewValue(key: string, value: string) {
    const i = this.extractedFields().findIndex((f) => f.key === key);
    if (i >= 0) this.updateExtracted(i, value);
  }

  /** The item cell being edited in the list: only that cell is highlighted on the receipt. */
  activeItemPart = signal<{ idx: number; part: string } | null>(null);

  /** An item box on the receipt was clicked: bring its row into view. */
  onItemBoxClick(idx: number) {
    this.activeItem.set(idx);
    document.getElementById(`ri-${idx}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  private setItemValue(idx: number, part: ItemPart, value: string) {
    const { field, numeric } = partOf(part);
    const v = numeric ? toNumber(value) : value;
    this.reviewRows.set(this.reviewRows().map((r) => (r.idx === idx ? { ...r, [field]: v } : r)));
  }

  finishPointing() {
    this.pointingField.set(null);
    this.pointingBefore = null;
  }

  cancelPointing() {
    const b = this.pointingBefore;
    if (b) {
      this.setFieldValue(b.key, b.value);
      const pw = { ...this.pointedWords() };
      if (b.words) pw[b.key] = b.words; else delete pw[b.key];
      this.pointedWords.set(pw);
    }
    this.finishPointing();
  }

  /** While pointing: a click adds the word to the value, a second click removes it. */
  onWordClick(i: number) {
    const key = this.pointingField();
    if (!key) return;
    const pw = { ...this.pointedWords() };
    const ids = new Set(pw[key] ?? []);
    if (ids.has(i)) ids.delete(i); else ids.add(i);
    const sorted = [...ids].sort((a, b) => a - b);
    if (sorted.length) pw[key] = sorted; else delete pw[key];
    this.pointedWords.set(pw);
    this.setFieldValue(key, this.wordsText(sorted, key));
  }

  /** The value the chosen words spell: joined with spaces; an address line by line with ", ". */
  private wordsText(ids: number[], key: string): string {
    const words = this.reviewPage()?.words ?? [];
    const ws = ids.map((i) => words[i]).filter(Boolean);
    // A number split by the OCR ("20,230" "450.00") is one number.
    const item = parseItemKey(key);
    if (item && partOf(item.part).numeric) return ws.map((w) => w[0]).join('');
    if (NUMERIC_REVIEW_KEYS.has(key)) return numericText(ws.map((w) => w[0]).join(' '), key);
    if (!key.endsWith('_address')) return ws.map((w) => w[0]).join(' ');
    const lines: { y: number; t: string[] }[] = [];
    for (const w of ws) {
      const last = lines[lines.length - 1];
      if (last && Math.abs(w[2] - last.y) < 0.6 * (w[4] - w[2])) last.t.push(w[0]);
      else lines.push({ y: w[2], t: [w[0]] });
    }
    return lines.map((l) => l.t.join(' ').replace(/,\s*$/, '')).join(', ');
  }

  private setFieldValue(key: string, value: string) {
    const item = parseItemKey(key);
    if (item) { this.setItemValue(item.idx, item.part, value); return; }
    this.extractedFields.set(this.extractedFields().map((f) => (f.key === key ? { ...f, value } : f)));
  }

  private resetAiViews() {
    this.activeField.set(null);
    this.activeItem.set(null);
    this.reviewRows.set([]);
    this.pointingField.set(null);
    this.pointedWords.set({});
    this.pageImageSize.set(null);
    this.pointingBefore = null;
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
    // Discount, charge and rounding as reviewed (an older backend sends no
    // such fields: then as read). Printed as "-5.00" or "5.00", kept positive.
    const reviewedAmount = (key: string, read: number): number => {
      const f = fields.find((x) => x.key === key);
      if (!f) return read;
      const n = Math.abs(parseFloat(String(f.value ?? '').replace(/[^0-9.\-]/g, '')));
      return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
    };
    const discount = reviewedAmount('discount_amount', +d.discountAmount || 0);
    const charge   = reviewedAmount('charge_amount', +d.chargeAmount || 0);
    const rounding = fields.some((x) => x.key === 'rounding_amount')
      ? reviewedAmount('rounding_amount', 0) !== 0 : d.roundingEnabled;
    this.form.patchValue({
      // The receipt's number is the supplier's reference; our own invoice
      // number stays on the company sequence.
      referenceNo:  get('invoice_number') || this.form.get('referenceNo')?.value,
      invoiceDate:  /^\d{4}-\d{2}-\d{2}$/.test(issueDate) ? issueDate : this.form.get('invoiceDate')?.value,
      currency:     get('currency') || d.currency || this.form.get('currency')?.value,
      description:  this.form.get('description')?.value || (supplier ? `Receipt from ${supplier}` : ''),
      taxOption:    d.taxOption,
      showChargeDiscount: !!(discount || charge),
      discountAmount: discount ? String(discount) : '',
      chargeAmount:   charge   ? String(charge)   : '',
      chargeReason:   charge   ? (d.chargeReason || 'Service charge') : '',
      roundingEnabled: rounding,
      // The payment method as reviewed (a code from the list), else as read.
      // Turning the payment section on is what sends it to LHDN; with nothing
      // printed it stays as it was (off, or the company's default).
      ...((get('payment_mode') || d.paymentMode)
        ? { paymentMode: get('payment_mode') || d.paymentMode, showPaymentInfo: true } : {}),
    });
    if (this.form.get('currency')?.value !== 'MYR') this.refreshRate();

    // A "Ship to" block on the document fills the shipping section, with the
    // values as the user left them on the review step.
    const shipName = this.reviewedValue('shipping_name', d.shipping?.name ?? '');
    const shipAddr = this.reviewedAddress('shipping_address', d.shipping?.address ?? null);
    if (shipName || shipAddr) {
      const a = shipAddr;
      this.form.patchValue({
        showShipping: true,
        recipientName: shipName,
        ...(a ? {
          shippingAddLine1: a.line1, shippingAddLine2: a.line2, shippingAddLine3: a.line3,
          shippingCity: a.city, shippingState: a.stateCode, shippingPostcode: a.postcode,
          shippingCountry: a.countryCode || 'MYS',
        } : {}),
      });
    }

    // Item lines as left on the review step; removed ones are not items.
    const rows = this.reviewRows().filter((r) => !r.removed);
    if (rows.length) {
      while (this.items.length) this.items.removeAt(0);
      for (const r of rows) {
        const it = d.items[r.idx] as (typeof d.items)[number] | undefined;   // undefined: a line the user added
        this.addItem();
        this.items.at(this.items.length - 1).patchValue({
          itemName:    r.itemName,
          quantity:    r.quantity,
          unitPrice:   r.unitPrice,
          discount:    r.discount,
          ...(it ? {
            classifCode: it.classifCode || '006',
            uom:         it.uom,
            taxType:     it.taxType,
            taxPercent:  it.taxPercent,
            aiIndex:     r.idx,
          } : {}),
        });
      }
    }

    this.applyReviewedTax();

    // The review step is where the read is checked, so that is what teaches
    // the ai-service — once per receipt (going Back and on again does not
    // send it twice).
    this.learnFromReview();

    // Then the item codes the classifier was unsure about are checked by the
    // LLM in the background; the form is usable meanwhile.
    this.checkCodes();

    // Pre-select the counterparty if it is already a saved client: the
    // receipt's buyer when selling, its seller when buying. When nobody
    // matches, a banner offers to add it (Add Client panel, prefilled).
    const parties = this.receiptParties();
    const match = matchCounterparty(this.clients().filter(tinConfirmed), this.scenario(), parties);
    const counterpartyName = String((this.isSelfBilled() ? parties?.supplierName : parties?.buyerName) ?? '').trim();
    if (match) {
      this.unmatchedName.set('');
      this.selectClient(match.id);
    } else {
      this.unmatchedName.set(counterpartyName);
      // Not an exact match; the ai-service may still recognise the name
      // written differently, or the TIN / registration number.
      const buying = this.isSelfBilled();
      this.guessClient(counterpartyName, buying ? parties?.supplierTin : parties?.buyerTin,
                       buying ? parties?.supplierRegNo : parties?.buyerRegNo);
    }

    this.syncFormValues();
    this.pageStep.set('form');
  }

  /**
   * A tax rate or tax amount the user corrected on the review step reaches the
   * item lines. Only a correction does: the ai-service may have read a
   * different rate per line (a mix of taxed and exempt items), and an
   * unchanged value must not flatten that.
   *   - corrected rate  → every line gets it;
   *   - corrected amount, no rate → the rate it implies on the lines' net
   *     amount (tax-exclusive prices only).
   * A line marked "not applicable" (06) or exempt gets the SST type that
   * matches the rate.
   */
  private applyReviewedTax() {
    const ext = this.extraction();
    if (!ext || !this.items.length) return;
    const changed = (key: string) => {
      const f = this.extractedFields().find((x) => x.key === key);
      const was = ext.review.find((r) => r.key === key)?.extracted ?? '';
      return f && (String(f.value ?? '').trim() !== String(was ?? '').trim() || !!this.pointedWords()[key]) ? f.value : null;
    };
    let rate: number | null = null;
    const rateTyped = changed('tax_rate');
    if (rateTyped !== null && numericText(String(rateTyped), 'tax_rate') !== '') {
      rate = Number(numericText(String(rateTyped), 'tax_rate'));
    } else {
      const amountTyped = changed('total_tax_amount');
      if (amountTyped !== null && numericText(String(amountTyped), 'total_tax_amount') !== '' && this.form.get('taxOption')?.value !== 'inclusive') {
        const tax = Number(numericText(String(amountTyped), 'total_tax_amount'));
        const base = this.items.controls.reduce((s, c) => {
          const v = c.value as any;
          return s + (+v.quantity || 0) * (+v.unitPrice || 0) - (+v.discount || 0);
        }, 0);
        if (base > 0) rate = Math.round((tax / base) * 10000) / 100;
      }
    }
    if (rate === null || !Number.isFinite(rate) || rate < 0 || rate > 100) return;
    for (const c of this.items.controls) {
      const t = String((c.value as any).taxType || '');
      c.patchValue({
        taxPercent: rate,
        ...(rate > 0 && ['', '06', 'E'].includes(t) ? { taxType: sstTypeForRate(rate) } : {}),
        ...(rate === 0 && !['06', 'E'].includes(t) ? { taxType: '06' } : {}),
      });
    }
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
      buyerPhone:    get('buyer_phone', p?.buyerPhone ?? null),
      buyerTin:      get('buyer_tin', p?.buyerTin ?? null),
      buyerRegNo:    get('buyer_registration_no', p?.buyerRegNo ?? null),
      buyerSst:      get('buyer_sst', p?.buyerSst ?? null),
    };
  }

  /**
   * The counterparty's address — the buyer's when selling, the seller's when
   * buying — as the user left it on the review step (read, pointed at or typed).
   */
  private receiptAddress(): ReceiptAddress | null {
    const p = this.extraction()?.parties;
    return this.isSelfBilled()
      ? this.reviewedAddress('supplier_address', p?.supplierAddress ?? null)
      : this.reviewedAddress('buyer_address', p?.buyerAddress ?? null);
  }

  /** A review field's value as the user left it; `fallback` when the field is not on the review step. */
  private reviewedValue(key: string, fallback: string): string {
    const f = this.extractedFields().find((x) => x.key === key);
    return String(f ? f.value ?? '' : fallback).trim();
  }

  /**
   * A reviewed address split into its parts. The ai-service's own split is
   * kept while the value is the one it read; a value the user pointed at or
   * typed is split here with the same rules.
   */
  private reviewedAddress(key: string, readByAi: ReceiptAddress | null): ReceiptAddress | null {
    const f = this.extractedFields().find((x) => x.key === key);
    if (!f) return readByAi;
    const value = String(f.value ?? '').trim();
    if (!value) return null;
    const original = String(this.extraction()?.review.find((r) => r.key === key)?.value ?? '').trim();
    if (readByAi && value === original) return readByAi;
    return parseAddress(value);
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
  // ── Pre-submission check ─────────────────────────────────────────
  /**
   * Saves the form as a draft (staying on the page) and runs the check on it.
   * Like a draft, it needs a client and an invoice number first.
   */
  checkInvoice(andSend = false) {
    const cid = this.form.get('clientId');
    const inv = this.form.get('invoiceNumber');
    if (!cid?.value) { cid?.markAsTouched(); this.error.set(this.noClientMessage('check the invoice')); this.scrollTo('billing'); return; }
    if (!inv?.value) { inv?.markAsTouched(); this.error.set('Enter an invoice number in General Info, then check again.'); this.scrollTo('general'); return; }
    this.error.set('');
    this.saveIssues.set([]);
    this.checking.set(true);
    this.awaitingConfirm.set(false);
    this.precheckError.set('');
    const payload = this.buildPayload(true);
    const request$ = this.editMode()
      ? this.invoiceSvc.updateInvoice(this.editId()!, payload)
      : this.invoiceSvc.createInvoice(payload);
    request$.subscribe({
      next: (saved: any) => {
        const id = saved?.id ?? this.editId();
        if (id && !this.editMode()) {
          this.editMode.set(true);
          this.editId.set(id);
          this.createdHere.set(true);
          this.location.replaceState(`/invoices/${id}/edit`);   // saved as a draft; keep editing it
        }
        this.form.markAsPristine();
        this.runPrecheck(id, andSend);
      },
      error: (e: any) => {
        this.checking.set(false);
        if (e.status === 409) {
          this.numberConflict.set(true);
          this.error.set('Invoice number already exists. Please refresh and try again.');
          return;
        }
        this.precheckError.set(e.error?.message || 'The invoice could not be saved for checking.');
      },
    });
  }

  /**
   * Runs the check on the saved draft. With `andSend` (Create Invoice):
   *   nothing found              → sent for approval straight away;
   *   problems that must be fixed → the panel, and it stays a draft;
   *   only warnings / suggestions → the panel, with "Create anyway".
   * If the check itself cannot run, the invoice is still sent: the server
   * checks LHDN's rules again before accepting it.
   */
  private runPrecheck(id: number | null | undefined, andSend = false) {
    if (!id) { this.checking.set(false); return; }
    this.checking.set(true);
    this.precheckError.set('');
    this.precheckSvc.check(id).subscribe({
      next: (r) => {
        this.precheck.set(r);
        this.checking.set(false);
        const { errors, warnings, tips } = r.summary;
        if (andSend && !errors && !warnings && !tips) { this.precheck.set(null); this.postInvoice(false); return; }
        if (andSend && errors) {
          this.error.set(`Saved as a draft. ${errors === 1 ? 'One problem needs' : `${errors} problems need`} fixing before it can be sent for approval; see the pre-submission check below.`);
        }
        this.awaitingConfirm.set(andSend && !errors);
        setTimeout(() => document.getElementById('sec-precheck')?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
      },
      error: (e) => {
        this.checking.set(false);
        if (andSend) { this.postInvoice(false); return; }
        this.precheckError.set(e?.error?.message || 'The check could not run. Try again.');
      },
    });
  }

  /** Puts a finding's suggested values into the form. */
  applyFinding(f: PrecheckFinding) {
    if (f.fix?.type !== 'form') return;
    for (const c of f.fix.changes) {
      const ctl = this.form.get(c.control);
      if (!ctl) continue;
      ctl.setValue(c.value);
      ctl.markAsDirty();
    }
  }

  /** Scrolls to where a finding is, and briefly marks the line. */
  showFinding(f: PrecheckFinding) {
    if (f.section === 'company') return;
    this.scrollTo(f.section);
    if (f.line === undefined) return;
    setTimeout(() => {
      const row = document.querySelectorAll('#sec-items tbody tr')[f.line!] as HTMLElement | undefined;
      if (!row) return;
      row.scrollIntoView({ behavior: 'smooth', block: 'center' });
      row.classList.add('row-flash');
      setTimeout(() => row.classList.remove('row-flash'), 2200);
    }, 450);
  }

  scrollTo(section: string) {
    this.activeSection.set(section);
    this.navScrolling = true;
    this.releaseNavSoon(900);                 // released early by the scroll events of the glide
    document.getElementById(`sec-${section}`)?.scrollIntoView({ behavior:'smooth', block:'start' });
  }

  /**
   * Why there is no client yet, in words the user can act on: a customer read
   * from the receipt still has to be ADDED as a client before anything is saved.
   */
  private noClientMessage(action: string): string {
    const name = this.unmatchedName();
    return name
      ? `“${name}” from the receipt isn't saved as a ${this.partyWord()} yet. In Billing & Shipping, click “Add as new ${this.partyWord()}” (or choose an existing one), then ${action} again.`
      : `Choose a ${this.partyWord()} in Billing & Shipping, then ${action} again.`;
  }
 
  // ── Submit ────────────────────────────────────────────────────────
  saveAsDraft() {
    const inv = this.form.get('invoiceNumber');
    const cid = this.form.get('clientId');
    // Draft only requires invoice number and a client to associate it with
    if (!cid?.value) {
      cid?.markAsTouched();
      this.error.set(this.noClientMessage('save the draft'));
      this.scrollTo('billing');
      return;
    }
    if (!inv?.value) {
      inv?.markAsTouched();
      this.error.set('Enter an invoice number in General Info, then save the draft again.');
      this.scrollTo('general');
      return;
    }
    
    const invalidQtyIndex = this.items.controls.findIndex((item) => {
      const qty = Number(item.get('quantity')?.value);
      return !Number.isFinite(qty) || qty <= 0;
    });

    if (invalidQtyIndex !== -1) {
      this.items.at(invalidQtyIndex).get('quantity')?.markAsTouched();

      this.error.set(
        `Line ${invalidQtyIndex + 1}: Quantity must be greater than zero.`
      );

      this.scrollTo('items');
      return;
    }

    this.error.set('');
    this.postInvoice(true);
  }

  submit() {
    this.form.markAllAsTouched();
    if (this.form.invalid) {
      if (this.form.get('clientId')?.invalid) this.error.set(this.noClientMessage('create the invoice'));
      else if (this.form.get('selfBilledReason')?.invalid) this.error.set('Choose why the seller cannot issue the e-Invoice.');
      else if (this.form.get('shippingPostcode')?.invalid) this.error.set(`Shipping address: ${this.form.get('shippingPostcode')?.errors?.['lhdn']}.`);
      else if (this.items.controls.some((c) => c.get('taxExemptionReason')?.invalid)) {
        this.error.set('Give the reason for each tax-exempt line.');
        this.scrollTo('items'); return;
      }
      else if (this.items.invalid) {
        this.error.set('Fill in every item line: an item name and a quantity above zero. The missing ones are marked in red.');
        this.scrollTo('items'); return;
      }
      else this.error.set('Some required fields are missing. They are marked in red.');
      this.scrollTo('billing'); return;
    }
    const problems = this.amountProblems();
    if (problems.length) {
      this.error.set('Some amounts cannot be right. Fix them, or save a draft for now.');
      this.saveIssues.set(problems);
      this.scrollTo('items'); return;
    }
    // Checked already, only warnings or suggestions were left, and nothing
    // changed since: pressing the button again means "send it as it is".
    if (this.awaitingConfirm() && this.form.pristine) { this.proceedAnyway(); return; }
    this.checkInvoice(true);
  }

  /** Sends the invoice for approval despite the check's warnings or suggestions. */
  proceedAnyway() {
    this.awaitingConfirm.set(false);
    this.postInvoice(false);
  }

  private postInvoice(saveAsDraft: boolean) {
    this.saving.set(true);
    this.error.set('');
    this.saveIssues.set([]);
    const payload = this.buildPayload(saveAsDraft);
    const request$ = this.editMode()
      ? this.invoiceSvc.updateInvoice(this.editId()!, payload)
      : this.invoiceSvc.createInvoice(payload);
    this.handleSave(request$);
  }

  /** The request body for create and update, from the form. */
  private buildPayload(saveAsDraft: boolean): any {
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
      chargeAmount:    this.chargeTotal(),
      chargeReason:    f.showChargeDiscount ? (f.chargeReason   || undefined) : undefined,
      discountAmount:  this.discountGiven(),
      discountReason:  f.showChargeDiscount ? (f.discountReason || undefined) : undefined,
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
        taxExemptionReason: it.taxType === 'E' ? (it.taxExemptionReason || '').trim() || undefined : undefined,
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

    // Attachments: files already saved go by their id (their data stays on
    // the server); new ones carry their base64 data. Always sent, so a file
    // removed here is removed from the invoice too.
    payload.attachments = (f.attachments as any[]).map((a: any) => (a.id
      ? { id: a.id }
      : { name: a.name, size: a.size, mimeType: a.mimeType, data: a.data }));

    return payload;
  }

  private handleSave(request$: import('rxjs').Observable<any>) {
    request$.subscribe({
      next: (saved: any) => {
        this.saving.set(false);
        this.sendCodeCorrections(saved);
        this.router.navigate(['/invoices']);
      },
      error: (e: any) => {
        this.saving.set(false);
        const msg = e.error?.message || e.message || `Failed to ${this.editMode() ? 'update' : 'create'} invoice.`;
        console.error('Invoice save error:', e.status, e.error);
        // The server saved it, but as a draft: it has problems to fix before
        // it can go for approval. Stay on the form, now editing that draft,
        // so fixing and pressing the button again does not create a copy.
        if (e.status === 422 && e.error?.data?.savedAsDraft) {
          const draft = e.error.data.invoice;
          if (draft?.id && !this.editMode()) {
            this.editMode.set(true);
            this.editId.set(draft.id);
            this.location.replaceState(`/invoices/${draft.id}/edit`);   // the URL only; the form stays as it is
          }
          const errors = (e.error.data.errors ?? []) as { message: string }[];
          this.error.set(`Saved as a draft. ${errors.length === 1 ? 'One problem needs' : `${errors.length} problems need`} fixing before it can be sent for approval; see the pre-submission check below.`);
          this.runPrecheck(draft?.id ?? this.editId());
          return;
        }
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
  /**
   * Sends what the user checked on the review step to the ai-service, which
   * learns this layout from it: each field as confirmed or corrected (with the
   * words pointed at), and each kept item line with the words of its parts.
   * Classification codes are chosen on the form, so they are sent on save
   * (sendCodeCorrections).
   */
  private learnFromReview() {
    const ext = this.extraction();
    if (!ext || this.editMode() || this.learnedFrom === ext) return;
    this.learnedFrom = ext;
    const reviewed = Object.fromEntries(this.extractedFields().map((r) => [r.key, r.value]));
    const pointed = this.pointedWords();

    const fields: AiCorrections['fields'] = {};
    for (const r of ext.review) {
      const corrected = String(reviewed[r.key] ?? '').trim() || null;
      const changed = corrected !== null && corrected !== r.extracted;
      // A value marked "not used" (the seller when selling) was never checked:
      // confirming it would teach the layout something nobody looked at.
      if (this.isIgnoredReviewField(r.key) && !changed && !pointed[r.key]) continue;
      fields[r.key] = {
        extracted: r.extracted,
        corrected: changed ? corrected : null,
        ...(pointed[r.key] ? { words: pointed[r.key] } : {}),
      };
    }

    const items: AiCorrections['items'] = [];
    for (const row of this.reviewRows()) {
      if (row.removed) continue;                       // not an item: nothing to learn from it
      const src = ext.draft.items[row.idx] as (typeof ext.draft.items)[number] | undefined;
      if (!src) {
        // A line the ai-service missed: its pointed words still teach where
        // this layout prints each column.
        const words: Record<string, number[]> = {};
        for (const p of ITEM_PARTS) {
          const mine = pointed[this.itemKey(row.idx, p.part)];
          if (mine?.length) words[p.part] = mine;
        }
        if (Object.keys(words).length) {
          items.push({ description: row.itemName, corrected_description: null, extracted_code: null, corrected_code: null, words });
        }
        continue;
      }
      // Per part: the words pointed at, else the words it was read from while
      // the value is unchanged.
      const words: Record<string, number[]> = {};
      for (const p of ITEM_PARTS) {
        const mine = pointed[this.itemKey(row.idx, p.part)];
        const asRead = String(row[p.field]) === String((src as any)[p.field]);
        if (mine?.length) words[p.part] = mine;
        else if (asRead && src.words?.[p.part]?.length) words[p.part] = src.words[p.part];
      }
      items.push({
        description:           src.extractedDescription,
        corrected_description: row.itemName !== src.extractedDescription ? row.itemName : null,
        extracted_code:        src.extractedCode,
        corrected_code:        null,                   // codes are learned on save
        ...(Object.keys(words).length ? { words } : {}),
      });
    }

    this.ai.sendCorrections({
      extraction_id: ext.extractionId ?? null,
      supplier_name: reviewed['supplier_name'] || null,
      fields,
      items,
    }).subscribe({ error: (e) => console.warn('AI corrections not recorded:', e?.error?.message || e?.message) });
  }

  /**
   * On save: the classification code each item ended up with, so the code is
   * remembered for that description (and supplier). Fields and layout were
   * already sent at Continue, so this carries items only.
   */
  private sendCodeCorrections(saved: any) {
    const ext = this.extraction();
    if (!ext || this.editMode()) return;
    const f = this.form.getRawValue();
    const items: AiCorrections['items'] = [];
    for (const row of f.items as any[]) {
      const src = row.aiIndex == null ? undefined : ext.draft.items[row.aiIndex];
      if (!src || !row.classifCode) continue;
      items.push({
        description:           src.extractedDescription,
        corrected_description: row.itemName !== src.extractedDescription ? row.itemName : null,
        extracted_code:        src.extractedCode,
        corrected_code:        row.classifCode,
      });
    }
    if (!items.length) return;
    const id = saved?.id ?? saved?.data?.id ?? saved?.invoice?.id;
    const supplier = this.extractedFields().find((r) => r.key === 'supplier_name')?.value || null;
    this.ai.sendCorrections({
      document_id:   id ? `inv_${id}` : undefined,
      supplier_name: supplier,
      fields:        {},
      items,
    }).subscribe({ error: (e) => console.warn('AI code corrections not recorded:', e?.error?.message || e?.message) });
  }

  cancel() { this.router.navigate(['/invoices']); }

  backFromChoose() { this.pageStep.set('scenario'); }
 
  f(n: string) { return this.form.get(n); }
  fv(n: string) { return this.form.get(n)?.value; }
}

// Kept here too for the spec that imports it from this file.
export { uniqueFileName };
