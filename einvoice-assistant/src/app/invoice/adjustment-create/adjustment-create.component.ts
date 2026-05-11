// src/app/invoices/adjustment-create/adjustment-create.component.ts
import { Component, OnInit, signal, computed, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  ReactiveFormsModule, FormsModule, FormBuilder,
  FormArray, Validators, FormGroup,
} from '@angular/forms';
import { Router, RouterModule, ActivatedRoute } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { LhdnLookupService } from '../../core/services/lhdn-lookup.service';

// ── Types ──────────────────────────────────────────────────────────────────────

export type AdjType = 'credit_note' | 'debit_note' | 'refund';

interface AdjConfig {
  title:       string;
  subtitle:    string;
  typeCode:    string;
  prefix:      string;
  itemsLabel:  string;
  amountLabel: string;
  grandLabel:  string;
  diffSign:    '+' | '-';
  reasonPresets: string[];
  showRefundPayment: boolean;
  submitLabel: string;
  backRoute:   string;
}

const ADJ_CONFIGS: Record<AdjType, AdjConfig> = {
  credit_note: {
    title:       'New Credit Note',
    subtitle:    'Reduces the value of a previously validated invoice',
    typeCode:    '02',
    prefix:      'CN',
    
    itemsLabel:  'Items being credited',
    amountLabel: 'Credited amount (RM)',
    grandLabel:  'Total credit',
    diffSign:    '-',
    reasonPresets: ['Return of goods','Pricing error','Discount applied','Overbilled','Wrong quantity','Other'],
    showRefundPayment: false,
    submitLabel: 'Issue credit note',
    backRoute:   '/credit-notes',
  },
  debit_note: {
    title:       'New Debit Note',
    subtitle:    'Adds charges to a previously validated invoice',
    typeCode:    '03',
    prefix:      'DN',
    itemsLabel:  'Additional charges',
    amountLabel: 'Charge amount (RM)',
    grandLabel:  'Total additional charge',
    diffSign:    '+',
    reasonPresets: ['Additional services','Expedited shipping','Undercharged','Price adjustment','Extra materials','Other'],
    showRefundPayment: false,
    submitLabel: 'Issue debit note',
    backRoute:   '/debit-notes',
  },
  refund: {
    title:       'New Refund Note',
    subtitle:    'Confirms money returned to the buyer',
    typeCode:    '04',
    prefix:      'RN',
    itemsLabel:  'Items being refunded',
    amountLabel: 'Refunded amount (RM)',
    grandLabel:  'Total refund',
    diffSign:    '-',
    reasonPresets: ['Faulty goods returned','Service not delivered','Overpayment','Order cancelled','Duplicate payment','Other'],
    showRefundPayment: true,
    submitLabel: 'Issue refund note',
    backRoute:   '/refunds',
  },
};

interface OriginalInvoice {
  id:             number;
  invoice_number: string;
  lhdn_uuid:      string;
  issue_date:     string;
  currency_code:  string;
  total_payable_amount: number;
  client_name:    string;
  client_tin:     string;
  client_reg_type: string;
  client_reg_no:  string;
  client_sst:     string;
  client_phone:   string;
  client_email:   string;
  client_add1:    string;
  client_add2:    string;
  client_add3:    string;
  client_city:    string;
  client_state:   string;
  client_postcode: string;
  client_country: string;
}

interface InvoiceSearchResult {
  id:             number;
  invoice_number: string;
  client_name:    string;
  issue_date:     string;
  total_payable_amount: number;
  lhdn_status:    string;
}

// ── Component ─────────────────────────────────────────────────────────────────

@Component({
  selector:    'app-adjustment-create',
  standalone:  true,
  imports:     [CommonModule, ReactiveFormsModule, FormsModule, RouterModule],
  templateUrl: './adjustment-create.component.html',
  styleUrls:   ['./adjustment-create.component.css'],
})
export class AdjustmentCreateComponent implements OnInit {
  private fb     = inject(FormBuilder);
  private http   = inject(HttpClient);
  private router = inject(Router);
  private route  = inject(ActivatedRoute);
  readonly lhdn  = inject(LhdnLookupService);

  private readonly api = 'http://localhost:5001/api';

  // ── Doc type — resolved from route data ──────────────────────────
  adjType = signal<AdjType>('credit_note');
  cfg     = computed(() => ADJ_CONFIGS[this.adjType()]);

  get taxTypes()     { return this.lhdn.taxTypes; }
  get classifCodes() { return this.lhdn.classificationCodes; }
  get paymentModes() { return this.lhdn.paymentModes; }
  get uomCodes()     { return this.lhdn.uomCodes; }

  // ── Original invoice search ───────────────────────────────────────
  invSearchQuery    = signal('');
  invSearchResults  = signal<InvoiceSearchResult[]>([]);
  invSearchLoading  = signal(false);
  showSearchDropdown = signal(false);
  originalInvoice   = signal<OriginalInvoice | null>(null);

  // ── Reason presets ────────────────────────────────────────────────
  selectedReason = signal('');

  // ── Nav / UI ─────────────────────────────────────────────────────
  activeSection = signal('reference');
  saving        = signal(false);
  error         = signal('');

  // ── Main form ─────────────────────────────────────────────────────
  form = this.fb.group({
    // Sec 1 — original invoice ref (read-only display fields)
    origInvoiceId:     ['', Validators.required],
    origInvoiceNumber: [''],
    origLhdnUuid:      ['', Validators.required],  // LHDN-mandatory
    origIssueDate:     [''],
    origTotal:         [''],
    origCurrency:      ['MYR'],

    // Client (read-only, auto-filled from original)
    clientName:    [''], clientTin:   [''], clientIdType: [''],
    clientIdNo:    [''], clientSst:   [''], clientPhone:  [''],
    clientEmail:   [''], clientAddress: [''],

    // Sec 2 — document info
    docNumber:    ['', Validators.required],
    issueDate:    [new Date().toISOString().slice(0, 10), Validators.required],
    reason:       ['', Validators.required],  // maps to line description / note

    // Sec 3 — items
    taxOption: ['exclusive'],
    items:     this.fb.array([]),

    // Sec 4 — refund payment (refund note only)
    showRefundPayment: [false],
    refundPaymentMode: ['03'],
    refundAccountRef:  [''],
    refundDate:        [''],
    refundAmount:      [null as number | null],

    // Sec 5 — additional
    additionalInfo:  [''],
    customFormNo:    [''],
    customK2FormNo:  [''],
  });

  // ── Computed totals ───────────────────────────────────────────────
  subtotal = computed(() => {
    let s = 0;
    for (const item of this.items.controls) {
      const qty  = +item.get('quantity')?.value  || 0;
      const up   = +item.get('unitPrice')?.value || 0;
      const disc = +item.get('discount')?.value  || 0;
      s += (qty * up) - disc;
    }
    return s;
  });

  totalTax = computed(() => {
    let t = 0;
    for (const item of this.items.controls) {
      const qty    = +item.get('quantity')?.value   || 0;
      const up     = +item.get('unitPrice')?.value  || 0;
      const disc   = +item.get('discount')?.value   || 0;
      const taxPct = +item.get('taxPercent')?.value || 0;
      const base   = (qty * up) - disc;
      t += base * taxPct / 100;
    }
    return t;
  });

  taxExclusiveAmount = computed(() => this.subtotal());
  taxInclusiveAmount = computed(() => this.taxExclusiveAmount() + this.totalTax());
  grandTotal         = computed(() => this.taxInclusiveAmount());

  origTotalNum = computed(() => +(this.f('origTotal')?.value || 0));
  diffAmount   = computed(() => this.grandTotal());
  remaining    = computed(() => {
    const orig = this.origTotalNum();
    const diff = this.diffAmount();
    return this.cfg().diffSign === '-' ? orig - diff : orig + diff;
  });

  // ── FormArray accessor ────────────────────────────────────────────
  get items(): FormArray { return this.form.get('items') as FormArray; }

  // ─────────────────────────────────────────────────────────────────
  ngOnInit() {
    // Resolve type from route data: { adjType: 'credit_note' | ... }
    const routeType = this.route.snapshot.data['adjType'] as AdjType;
    if (routeType) this.adjType.set(routeType);

    this.generateDocNumber();
    this.addItem();
  }

  // ── Document number ───────────────────────────────────────────────
  generateDocNumber() {
    const now  = new Date();
    const yyyy = now.getFullYear();
    const mm   = String(now.getMonth() + 1).padStart(2, '0');
    const seq  = String(Math.floor(Math.random() * 9000) + 1000);
    const pfx  = this.cfg().prefix;
    this.form.patchValue({ docNumber: `${pfx}-${yyyy}${mm}-${seq}` });
  }

  // ── Original invoice search ───────────────────────────────────────
  onSearchInput(event: Event) {
    const q = (event.target as HTMLInputElement).value;
    this.invSearchQuery.set(q);
    if (q.length < 2) { this.invSearchResults.set([]); this.showSearchDropdown.set(false); return; }
    this.invSearchLoading.set(true);
    this.showSearchDropdown.set(true);
    // GET /api/invoices?search=q&status=validated&limit=8
    this.http.get<any>(`${this.api}/invoices`, {
      params: { search: q, status: 'validated', limit: '8' }
    }).subscribe({
      next:  (res) => { this.invSearchResults.set(res.data?.invoices ?? []); this.invSearchLoading.set(false); },
      error: ()    => { this.invSearchLoading.set(false); },
    });
  }

  selectOriginalInvoice(result: InvoiceSearchResult) {
    this.invSearchLoading.set(true);
    this.showSearchDropdown.set(false);
    this.invSearchQuery.set(result.invoice_number);
    // GET /api/invoices/:id  — full detail including client snapshot
    this.http.get<any>(`${this.api}/invoices/${result.id}`).subscribe({
      next: (res) => {
        const inv: OriginalInvoice = res.data;
        this.originalInvoice.set(inv);
        const addr = [inv.client_add1, inv.client_add2, inv.client_add3,
                      inv.client_city, inv.client_state,
                      inv.client_postcode, inv.client_country]
                      .filter(Boolean).join(', ');
        this.form.patchValue({
          origInvoiceId:     String(inv.id),
          origInvoiceNumber: inv.invoice_number,
          origLhdnUuid:      inv.lhdn_uuid,
          origIssueDate:     inv.issue_date,
          origTotal:         String(inv.total_payable_amount),
          origCurrency:      inv.currency_code,
          clientName:        inv.client_name,
          clientTin:         inv.client_tin,
          clientIdType:      inv.client_reg_type,
          clientIdNo:        inv.client_reg_no,
          clientSst:         inv.client_sst    || 'NA',
          clientPhone:       inv.client_phone  || 'NA',
          clientEmail:       inv.client_email  || 'NA',
          clientAddress:     addr,
        });
        this.invSearchLoading.set(false);
      },
      error: () => { this.invSearchLoading.set(false); this.error.set('Failed to load invoice details'); },
    });
  }

  clearOriginalInvoice() {
    this.originalInvoice.set(null);
    this.invSearchQuery.set('');
    this.form.patchValue({
      origInvoiceId: '', origInvoiceNumber: '', origLhdnUuid: '',
      origIssueDate: '', origTotal: '', clientName: '', clientTin: '',
      clientIdType: '', clientIdNo: '', clientSst: '',
      clientPhone: '', clientEmail: '', clientAddress: '',
    });
  }

  closeDropdown() { setTimeout(() => this.showSearchDropdown.set(false), 150); }

  // ── Reason presets ────────────────────────────────────────────────
  selectReason(r: string) {
    this.selectedReason.set(r);
    const current = this.f('reason')?.value || '';
    // Only replace if it was a preset value or empty
    if (!current || this.cfg().reasonPresets.includes(current)) {
      this.form.patchValue({ reason: r === 'Other' ? '' : r });
    }
  }

  // ── Items ─────────────────────────────────────────────────────────
  addItem() {
    this.items.push(this.fb.group({
      itemName:    ['', Validators.required],
      classifCode: ['004'],
      unitPrice:   [0, [Validators.required, Validators.min(0)]],
      uom:         ['C62'],
      quantity:    [1, [Validators.required, Validators.min(0.0001)]],
      discount:    [0],
      taxType:     ['01'],
      taxPercent:  [6],
      amount:      [{ value: 0, disabled: true }],
      lineTotal:   [{ value: 0, disabled: true }],
    }));
    this.subscribeItemCalc(this.items.length - 1);
  }

  private subscribeItemCalc(idx: number) {
    const item   = this.items.at(idx) as FormGroup;
    const recalc = () => {
      const qty    = +item.get('quantity')?.value   || 0;
      const up     = +item.get('unitPrice')?.value  || 0;
      const disc   = +item.get('discount')?.value   || 0;
      const taxPct = +item.get('taxPercent')?.value || 0;
      const gross  = qty * up;
      const base   = gross - disc;
      const tax    = item.get('taxType')?.value === 'E' ? 0 : base * taxPct / 100;
      const total  = this.f('taxOption')?.value === 'inclusive' ? base : base + tax;
      item.get('amount')?.setValue(gross.toFixed(2),  { emitEvent: false });
      item.get('lineTotal')?.setValue(total.toFixed(2), { emitEvent: false });
    };
    ['quantity', 'unitPrice', 'discount', 'taxPercent', 'taxType'].forEach(f =>
      item.get(f)?.valueChanges.subscribe(recalc)
    );
    this.form.get('taxOption')?.valueChanges.subscribe(recalc);
  }

  removeItem(i: number) { if (this.items.length > 1) this.items.removeAt(i); }

  // ── Nav ───────────────────────────────────────────────────────────
  scrollTo(section: string) {
    this.activeSection.set(section);
    document.getElementById(`sec-${section}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ── Submit ────────────────────────────────────────────────────────
  submit() {
    this.form.markAllAsTouched();
    if (!this.f('origLhdnUuid')?.value) {
      this.error.set('Please select a validated original invoice before submitting.');
      this.scrollTo('reference');
      return;
    }
    if (this.form.invalid) { this.scrollTo('reference'); return; }

    this.saving.set(true);
    this.error.set('');

    const f   = this.form.getRawValue();
    const cfg = this.cfg();

    if (!f.origInvoiceId) {
        this.error.set('Original invoice is required');
        return;
    }

    const payload = {
      typeCode:             cfg.typeCode,
      originalInvoiceId:    +f.origInvoiceId,
      originalInvoiceUuid:  f.origLhdnUuid,
      originalInvoiceNumber: f.origInvoiceNumber,
      docNumber:            f.docNumber,
      issueDate:            f.issueDate,
      reason:               f.reason,
      currency:             f.origCurrency,
      taxOption:            f.taxOption,
      totalExcludingTax:    this.taxExclusiveAmount(),
      totalTaxAmount:       this.totalTax(),
      totalIncludingTax:    this.taxInclusiveAmount(),
      totalPayableAmount:   this.grandTotal(),
      items: f.items.map((it: any) => ({
        itemName:    it.itemName,
        classifCode: it.classifCode,
        unitPrice:   it.unitPrice,
        uom:         it.uom,
        quantity:    it.quantity,
        discount:    it.discount || 0,
        taxType:     it.taxType,
        taxPercent:  it.taxPercent,
      })),
      ...(cfg.showRefundPayment && f.showRefundPayment ? {
        payment: {
          paymentModeCode: f.refundPaymentMode,
          payeeAccountNo:  f.refundAccountRef,
          prepaymentDate:  f.refundDate,
          prepaymentAmount: f.refundAmount,
        }
      } : {}),
      additionalInfo:  f.additionalInfo || undefined,
      customFormNo:    f.customFormNo   || undefined,
      customK2FormNo:  f.customK2FormNo || undefined,
    };

    this.http.post(`${this.api}/invoices`, payload).subscribe({
      next:  () => { this.saving.set(false); this.router.navigate([cfg.backRoute]); },
      error: (e) => { this.saving.set(false); this.error.set(e.error?.message || 'Failed to save. Please try again.'); },
    });
  }

  cancel() { this.router.navigate([this.cfg().backRoute]); }

  // ── Format helpers ────────────────────────────────────────────────
  formatDate(d: string): string {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('en-MY', { day: '2-digit', month: 'short', year: 'numeric' });
  }
  formatAmount(n: number): string {
    return `RM ${n.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  f(n: string)  { return this.form.get(n); }
  fv(n: string) { return this.form.get(n)?.value; }
}