// src/app/invoices/adjustment-create/adjustment-create.component.ts
import { Component, OnInit, signal, computed, inject, ElementRef, DestroyRef, afterNextRender } from '@angular/core';
import { CommonModule, Location } from '@angular/common';
import {
  ReactiveFormsModule,
  FormsModule,
  FormBuilder,
  FormArray,
  Validators,
  FormGroup,
} from '@angular/forms';
import { Router, RouterModule, ActivatedRoute } from '@angular/router';
import { HttpClient } from '@angular/common/http';
import { LhdnLookupService } from '../../core/services/lhdn-lookup.service';
import { TourService } from '../../core/tour/tour.service';
import { InvoiceService, LhdnWindow } from '../../core/services/invoice.service';
import { AuthService } from '../../core/services/auth.service';
import { calcInvoice, calcLine, rateForType } from '../../core/einvoice/invoice-calc';

// ── Types ──────────────────────────────────────────────────────────────────────

export type AdjType = 'credit_note' | 'debit_note' | 'refund';

interface AdjConfig {
  title: string;
  subtitle: string;
  typeCode: string;
  prefix: string;
  itemsLabel: string;
  amountLabel: string;
  grandLabel: string;
  diffSign: '+' | '-';
  reasonPresets: string[];
  showRefundPayment: boolean;
  submitLabel: string;
  backRoute: string;
}

const ADJ_CONFIGS: Record<AdjType, AdjConfig> = {
  credit_note: {
    title: 'New Credit Note',
    subtitle: 'Reduces the value of a previously validated invoice',
    typeCode: '02',
    prefix: 'CN',

    itemsLabel: 'Items being credited',
    amountLabel: 'Credited amount (RM)',
    grandLabel: 'Total credit',
    diffSign: '-',
    reasonPresets: [
      'Return of goods',
      'Pricing error',
      'Discount applied',
      'Overbilled',
      'Wrong quantity',
      'Other',
    ],
    showRefundPayment: false,
    submitLabel: 'Issue credit note',
    backRoute: '/credit-notes',
  },
  debit_note: {
    title: 'New Debit Note',
    subtitle: 'Adds charges to a previously validated invoice',
    typeCode: '03',
    prefix: 'DN',
    itemsLabel: 'Additional charges',
    amountLabel: 'Charge amount (RM)',
    grandLabel: 'Total additional charge',
    diffSign: '+',
    reasonPresets: [
      'Additional services',
      'Expedited shipping',
      'Undercharged',
      'Price adjustment',
      'Extra materials',
      'Other',
    ],
    showRefundPayment: false,
    submitLabel: 'Issue debit note',
    backRoute: '/debit-notes',
  },
  refund: {
    title: 'New Refund Note',
    subtitle: 'Confirms money returned to the buyer',
    typeCode: '04',
    prefix: 'RN',
    itemsLabel: 'Items being refunded',
    amountLabel: 'Refunded amount (RM)',
    grandLabel: 'Total refund',
    diffSign: '-',
    reasonPresets: [
      'Faulty goods returned',
      'Service not delivered',
      'Overpayment',
      'Order cancelled',
      'Duplicate payment',
      'Other',
    ],
    showRefundPayment: true,
    submitLabel: 'Issue refund note',
    backRoute: '/refunds',
  },
};

interface OriginalInvoice {
  id: number;
  /** What credit and refund notes can still take back (from the server). */
  adjustable_amount?: number | null;
  invoice_number: string;
  status: string;
  lhdn_uuid: string | null;
  issue_date: string;
  currency_code: string;
  total_payable_amount: number;
  client_name: string;
  client_tin: string;
  client_reg_type: string;
  client_reg_no: string;
  client_sst: string;
  client_phone: string;
  client_email: string;
  client_add1: string;
  client_add2: string;
  client_add3: string;
  client_city: string;
  client_state: string;
  client_postcode: string;
  client_country: string;
  type_code?: string;
  is_consolidated?: boolean;
}

interface InvoiceSearchResult {
  id: number;
  invoice_number: string;
  client_name: string;
  issue_date: string;
  status: string;
  total_payable_amount: number;
  lhdn_uuid: string | null;
  lhdn_status: string | null;
}

// ── Component ─────────────────────────────────────────────────────────────────

@Component({
  selector: 'app-adjustment-create',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, FormsModule, RouterModule],
  templateUrl: './adjustment-create.component.html',
  styleUrls: ['./adjustment-create.component.css'],
})
export class AdjustmentCreateComponent implements OnInit {
  private fb = inject(FormBuilder);
  private http = inject(HttpClient);
  private router = inject(Router);
  private route = inject(ActivatedRoute);
  readonly lhdn = inject(LhdnLookupService);
  private invoiceSvc = inject(InvoiceService);
  private auth = inject(AuthService);
  private readonly tour = inject(TourService);   // first-visit tips

  private readonly api = '/api';

  // ── Doc type — resolved from route data ──────────────────────────
  adjType = signal<AdjType>('credit_note');
  cfg = computed(() => ADJ_CONFIGS[this.adjType()]);

  // ── Edit mode ─────────────────────────────────────────────────────
  editMode = signal(false);
  editId = signal<number | null>(null);
  loadingInvoice = signal(false);
  rejectionReason = signal<string | null>(null);

  // ── Document number state ─────────────────────────────────────────
  numberLoading = signal(false);
  numberConflict = signal(false);

  get taxTypes() {
    return this.lhdn.taxTypes;
  }
  get classifCodes() {
    return this.lhdn.classificationCodes;
  }
  get paymentModes() {
    return this.lhdn.paymentModes;
  }
  get uomCodes() {
    return this.lhdn.uomCodes;
  }

  // ── Original invoice search ───────────────────────────────────────
  invSearchQuery = signal('');
  invSearchResults = signal<InvoiceSearchResult[]>([]);
  invSearchLoading = signal(false);
  showSearchDropdown = signal(false);
  originalInvoice = signal<OriginalInvoice | null>(null);

  // ── Reason presets ────────────────────────────────────────────────
  selectedReason = signal('');

  // ── Nav / UI ─────────────────────────────────────────────────────
  activeSection = signal('reference');
  saving = signal(false);
  error = signal('');

  // ── Main form ─────────────────────────────────────────────────────
  form = this.fb.group({
    // Sec 1 — original invoice ref (read-only display fields)
    origInvoiceId: ['', Validators.required],
    // Type code of the document being adjusted — decides whether this
    // adjustment is standard (02/03/04) or self-billed (12/13/14).
    origTypeCode: ['01'],
    origInvoiceNumber: [''],
    origLhdnUuid: [''], // LHDN-mandatory
    origIssueDate: [''],
    origTotal: [''],
    origCurrency: ['MYR'],

    // Client (read-only, auto-filled from original)
    clientName: [''],
    clientTin: [''],
    clientIdType: [''],
    clientIdNo: [''],
    clientSst: [''],
    clientPhone: [''],
    clientEmail: [''],
    clientAddress: [''],

    // Sec 2 — document info
    docNumber: ['', Validators.required],
    issueDate: [new Date().toISOString().slice(0, 10), Validators.required],
    reason: ['', Validators.required], // maps to line description / note

    // Sec 3 — items
    taxOption: ['exclusive'],
    items: this.fb.array([]),

    // Sec 4 — refund payment (refund note only)
    showRefundPayment: [false],
    refundPaymentMode: ['03'],
    refundAccountRef: [''],
    refundDate: [''],
    refundAmount: [null as number | null],

    // Sec 5 — additional
    additionalInfo: [''],
    customFormNo: [''],
    customK2FormNo: [''],
  });

  // ── Signal bridge — makes computed() reactive to form changes ─────
  private _fv = signal<any>(null);
  private syncFv() {
    this._fv.set(this.form.getRawValue());
  }
  private startFvSync() {
    this.form.valueChanges.subscribe(() => this.syncFv());
    this.syncFv();
  }

  // ── Computed totals (read from signal, never from FormControl) ────
  // invoice-calc.ts follows the same steps as the server, which saves its own figures.
  private readonly location = inject(Location);

  calc = computed(() => {
    const v = this._fv();
    return calcInvoice(v?.items ?? [], { taxOption: v?.taxOption });
  });
  subtotal = computed(() => this.calc().subtotal);
  totalTax = computed(() => this.calc().tax);
  taxExclusiveAmount = computed(() => this.calc().excludingTax);
  taxInclusiveAmount = computed(() => this.calc().includingTax);
  grandTotal = computed(() => this.calc().payable);
  amountProblems = computed(() => this.calc().problems);

  origTotalNum = computed(() => +(this.f('origTotal')?.value || 0));
  /**
   * What a credit or refund note can take back: the original's total, less
   * the notes already issued against it (plus any debit notes).
   */
  adjustable = computed(() => {
    const left = this.originalInvoice()?.adjustable_amount;
    return left != null ? +left : this.origTotalNum();
  });
  /** Credited or refunded already by earlier notes, net of debit notes. */
  alreadyAdjusted = computed(() => Math.round((this.origTotalNum() - this.adjustable()) * 100) / 100);
  overLimit = computed(() => this.cfg().diffSign === '-' && !!this.originalInvoice() && this.grandTotal() > this.adjustable() + 0.005);
  diffAmount = computed(() => this.grandTotal());
  remaining = computed(() => {
    const diff = this.diffAmount();
    return this.cfg().diffSign === '-' ? this.adjustable() - diff : this.adjustable() + diff;
  });

  // ── FormArray accessor ────────────────────────────────────────────
  get items(): FormArray {
    return this.form.get('items') as FormArray;
  }

  // ─────────────────────────────────────────────────────────────────
  ngOnInit() {
    const routeType = this.route.snapshot.data['adjType'] as AdjType;
    if (routeType) this.adjType.set(routeType);

    this.startFvSync();

    const id = this.route.snapshot.paramMap.get('id');
    if (id) {
      // ── Edit mode ──────────────────────────────────────────────
      this.editMode.set(true);
      this.editId.set(+id);
      this.loadingInvoice.set(true);
      this.invoiceSvc.getInvoiceById(+id).subscribe({
        next: (inv: any) => {
          this.loadingInvoice.set(false);
          while (this.items.length) this.items.removeAt(0);

          // Set search query: use original_invoice_number if the backend returns it,
          // otherwise leave blank — the fetch below will fill in the correct number.
          this.invSearchQuery.set(inv.original_invoice_number || '');

          this.form.patchValue({
            origInvoiceId: String(inv.original_invoice_id || ''),
            origTypeCode: (inv as any).original_type_code
              || (['12','13','14'].includes(inv.type_code) ? '11' : '01'),
            origInvoiceNumber: inv.original_invoice_number || '',
            origLhdnUuid: inv.original_invoice_uuid || '',
            origIssueDate: inv.original_issue_date || '',
            origTotal: String(inv.original_total || ''),
            origCurrency: inv.currency_code,
            clientName: inv.client_name || '',
            clientTin: inv.client_tin || '',
            clientIdType: inv.client_reg_type || '',
            clientIdNo: inv.client_reg_no || '',
            clientSst: inv.client_sst || '',
            clientPhone: inv.client_phone || '',
            clientEmail: inv.client_email || '',
            docNumber: inv.invoice_number,
            issueDate: inv.issue_date?.slice(0, 10) || '',
            reason: inv.description || '',
            taxOption: inv.tax_option,
            additionalInfo: inv.additional_info || '',
          });

          if (inv.rejection_reason) this.rejectionReason.set(inv.rejection_reason);

          // ── Restore originalInvoice signal so the snapshot card renders ──
          // Fetch the full original invoice to repopulate the card.
          // Falls back to a lightweight object built from the draft's own
          // snapshot columns if the original can't be loaded.
          if (inv.original_invoice_id) {
            this.http.get<any>(`${this.api}/invoices/${inv.original_invoice_id}`).subscribe({
              next: (res) => {
                const origData = res.data ?? res;
                this.originalInvoice.set(origData);
                this.origHasNoUuid.set(!origData.lhdn_uuid);
                // Replace the raw ID/fallback text with the actual invoice number
                this.invSearchQuery.set(origData.invoice_number || '');
              },
              error: () => {
                // Original invoice may have been deleted or access denied.
                // Build a minimal snapshot from the columns stored on the draft.
                this.originalInvoice.set({
                  id: inv.original_invoice_id,
                  invoice_number: inv.original_invoice_number || '',
                  status: 'unknown',
                  lhdn_uuid: inv.original_invoice_uuid || null,
                  issue_date: inv.original_issue_date || '',
                  currency_code: inv.currency_code,
                  total_payable_amount: inv.original_total || 0,
                  client_name: inv.client_name || '',
                  client_tin: inv.client_tin || '',
                  client_reg_type: inv.client_reg_type || '',
                  client_reg_no: inv.client_reg_no || '',
                  client_sst: inv.client_sst || '',
                  client_phone: inv.client_phone || '',
                  client_email: inv.client_email || '',
                  client_add1: '',
                  client_add2: '',
                  client_add3: '',
                  client_city: '',
                  client_state: '',
                  client_postcode: '',
                  client_country: '',
                } as OriginalInvoice);
                this.origHasNoUuid.set(!inv.original_invoice_uuid);
              },
            });
          }

          for (const line of inv.lines) {
            const taxLine = line.tax_lines?.[0];
            const discount = line.allowance_charges?.find((ac: any) => !ac.charge_indicator);
            this.addItem();
            this.items.at(this.items.length - 1).patchValue({
              itemName: line.description,
              classifCode: line.classification_code || '004',
              uom: line.unit_code,
              quantity: line.quantity,
              unitPrice: line.unit_price,
              discount: discount?.amount || 0,
              taxType: taxLine?.tax_type_code || '01',
              taxPercent: taxLine?.tax_percent || 0,
              taxExemptionReason: taxLine?.tax_exemption_reason || '',
            });
          }
          this.syncFv();
        },
        error: () => {
          this.loadingInvoice.set(false);
          this.error.set('Failed to load document.');
        },
      });
    } else {
      // ── Create mode ────────────────────────────────────────────
      this.addItem();
      this.generateDocNumber();
      // Opened from an invoice or a consolidated batch: preselect the original.
      const preset = Number(this.route.snapshot.queryParamMap.get('invoiceId'));
      if (preset) this.selectOriginalInvoice({ id: preset, invoice_number: '' } as InvoiceSearchResult);
    }
  }

  /**
   * Within 72 hours of validation the original can simply be cancelled in
   * MyInvois (e-Invoice Guideline v4.8 §2.3.6), which is cleaner than a note
   * for a document that was wrong from the start.
   */
  origWindow = signal<LhdnWindow | null>(null);

  private loadOrigWindow(id: number) {
    this.origWindow.set(null);
    this.invoiceSvc.getLhdnWindow(id).subscribe({ next: (w) => this.origWindow.set(w), error: () => {} });
  }

  // ── Document number — sequential from backend ─────────────────────
  generateDocNumber() {
    this.numberLoading.set(true);
    this.numberConflict.set(false);
    this.invoiceSvc.getNextInvoiceNumber(this.cfg().typeCode).subscribe({
      next: (res) => {
        this.form.patchValue({ docNumber: res.invoiceNumber });
        this.numberLoading.set(false);
      },
      error: () => {
        this.numberLoading.set(false);
      },
    });
  }

  origHasNoUuid = signal(false);

  // ── Original invoice search ───────────────────────────────────────
  onSearchInput(event: Event) {
    const q = (event.target as HTMLInputElement).value;
    this.invSearchQuery.set(q);
    if (q.length < 2) {
      this.invSearchResults.set([]);
      this.showSearchDropdown.set(false);
      return;
    }
    this.invSearchLoading.set(true);
    this.showSearchDropdown.set(true);
    // GET /api/invoices?search=q&status=validated&limit=8
    this.http
      .get<any>(`${this.api}/invoices`, {
        // No typeCode filter: an adjustment can be raised against a standard
        // invoice (01) OR a self-billed one (11). Filtering to '01' made
        // self-billed invoices unfindable, so they could never be adjusted.
        params: { search: q, limit: '10' },
      })
      .subscribe({
        next: (res) => {
          const allowed = ['approved', 'submitted', 'validated'];
          const all: InvoiceSearchResult[] = res.data?.invoices ?? [];
          // Only invoices can be adjusted — not other credit/debit/refund notes.
          this.invSearchResults.set(
            all.filter(
              (i: any) =>
                allowed.includes(i.status) && ['01', '11'].includes(i.type_code),
            ),
          );
          this.invSearchLoading.set(false);
        },
        error: () => {
          this.invSearchLoading.set(false);
        },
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
        const addr = [
          inv.client_add1,
          inv.client_add2,
          inv.client_add3,
          inv.client_city,
          inv.client_state,
          inv.client_postcode,
          inv.client_country,
        ]
          .filter(Boolean)
          .join(', ');
        this.form.patchValue({
          origInvoiceId: String(inv.id),
          origTypeCode: (inv as any).type_code || '01',
          origInvoiceNumber: inv.invoice_number,
          origLhdnUuid: inv.lhdn_uuid || '',
          origIssueDate: inv.issue_date,
          origTotal: String(inv.total_payable_amount),
          origCurrency: inv.currency_code,
          clientName: inv.client_name,
          clientTin: inv.client_tin,
          clientIdType: inv.client_reg_type,
          clientIdNo: inv.client_reg_no,
          clientSst: inv.client_sst || 'NA',
          clientPhone: inv.client_phone || 'NA',
          clientEmail: inv.client_email || 'NA',
          clientAddress: addr,
        });
        this.origHasNoUuid.set(!inv.lhdn_uuid);
        if (!this.invSearchQuery()) this.invSearchQuery.set(inv.invoice_number);
        this.loadOrigWindow(inv.id);
        this.invSearchLoading.set(false);
      },
      error: () => {
        this.invSearchLoading.set(false);
        this.error.set('Failed to load invoice details');
      },
    });
  }

  clearOriginalInvoice() {
    this.originalInvoice.set(null);
    this.origWindow.set(null);
    this.invSearchQuery.set('');
    this.origHasNoUuid.set(false);
    this.form.patchValue({
      origInvoiceId: '',
      origInvoiceNumber: '',
      origLhdnUuid: '',
      origIssueDate: '',
      origTotal: '',
      clientName: '',
      clientTin: '',
      clientIdType: '',
      clientIdNo: '',
      clientSst: '',
      clientPhone: '',
      clientEmail: '',
      clientAddress: '',
    });
  }

  closeDropdown() {
    setTimeout(() => this.showSearchDropdown.set(false), 150);
  }

  // ── Reason presets ────────────────────────────────────────────────
  selectReason(r: string) {
    this.selectedReason.set(r);
    const current = this.f('reason')?.value || '';
    // Only replace if it was a preset value or empty
    if (!current || this.cfg().reasonPresets.includes(current)) {
      this.form.patchValue({ reason: r === 'Other' ? '' : r });
    }
  }

  /**
   * Type code for THIS adjustment.
   *
   * An adjustment inherits the self-billed nature of the document it adjusts:
   *   invoice 01 → CN 02 / DN 03 / RN 04
   *   invoice 11 → CN 12 / DN 13 / RN 14
   *
   * LHDN rejects a standard credit note raised against a self-billed invoice,
   * so this is derived rather than left to the user.
   */
  effectiveTypeCode(): string {
    const base = this.cfg().typeCode;                 // '02' | '03' | '04'
    const origSelfBilled = this.form?.get('origTypeCode')?.value === '11';
    if (!origSelfBilled) return base;
    return ({ '02': '12', '03': '13', '04': '14' } as Record<string, string>)[base] ?? base;
  }

  /** True when this adjustment will be issued as self-billed. */
  isSelfBilledAdjustment(): boolean {
    return ['12', '13', '14'].includes(this.effectiveTypeCode());
  }

  // ── Items ─────────────────────────────────────────────────────────
  addItem() {
    this.items.push(
      this.fb.group({
        itemName: ['', Validators.required],
        classifCode: ['004'],
        unitPrice: [0, [Validators.required, Validators.min(0)]],
        uom: ['C62'],
        quantity: [1, [Validators.required, Validators.min(0.0001)]],
        discount: [0],
        taxType: ['01'],
        taxPercent: [10],
        // Required only for an exempt (E) line; see the taxType subscription.
        taxExemptionReason: [''],
        amount: [{ value: 0, disabled: true }],
        lineTotal: [{ value: 0, disabled: true }],
      }),
    );
    this.subscribeItemCalc(this.items.length - 1);
  }

  private subscribeItemCalc(idx: number) {
    const item = this.items.at(idx) as FormGroup;
    const recalc = () => {
      const r = calcLine(item.getRawValue(), this.f('taxOption')?.value === 'inclusive' ? 'inclusive' : 'exclusive');
      item.get('amount')?.setValue(r.amount.toFixed(2), { emitEvent: false });
      item.get('lineTotal')?.setValue(r.total.toFixed(2), { emitEvent: false });
    };
    ['quantity', 'unitPrice', 'discount', 'taxPercent', 'taxType'].forEach((f) =>
      item.get(f)?.valueChanges.subscribe(recalc),
    );
    // Exempt and not-applicable lines carry no tax, so their rate is 0; a
    // sales or service tax line moves to a rate that belongs to it. An exempt
    // line must also say why.
    item.get('taxType')?.valueChanges.subscribe((t) => {
      const rate = +item.get('taxPercent')?.value;
      const next = rateForType(String(t), rate);
      if (next !== rate) item.get('taxPercent')?.setValue(next);
      const reason = item.get('taxExemptionReason');
      if (String(t) === 'E') reason?.setValidators([Validators.required, Validators.maxLength(300)]);
      else { reason?.clearValidators(); reason?.setValue('', { emitEvent: false }); }
      reason?.updateValueAndValidity({ emitEvent: false });
    });
    this.form.get('taxOption')?.valueChanges.subscribe(recalc);
    recalc();
  }

  removeItem(i: number) {
    if (this.items.length > 1) {
      this.items.removeAt(i);
      this.syncFv();
    }
  }

  // ── Nav ───────────────────────────────────────────────────────────
  // The menu highlights the section being read as the page scrolls (inside the
  // app shell's <main class="page-content">). While a menu click glides to its
  // section, the scroll position does not change the highlight.
  private host = inject(ElementRef);
  private destroyRef = inject(DestroyRef);
  private scroller: HTMLElement | null = null;
  private navScrolling = false;
  private navTimer: ReturnType<typeof setTimeout> | undefined;
  private static readonly SECTIONS = ['reference', 'docinfo', 'items', 'refundpay', 'additional'];

  constructor() {
    afterNextRender(() => {
      this.tour.offer('adjustment-form');
      this.scroller = (this.host.nativeElement as HTMLElement).closest('.page-content') as HTMLElement | null;
      const target: HTMLElement | Window = this.scroller ?? window;
      const onScroll = () => {
        if (this.navScrolling) { this.releaseNavSoon(150); return; }
        this.spy();
      };
      target.addEventListener('scroll', onScroll, { passive: true });
      this.destroyRef.onDestroy(() => {
        target.removeEventListener('scroll', onScroll);
        clearTimeout(this.navTimer);
      });
    });
  }

  private releaseNavSoon(ms: number) {
    clearTimeout(this.navTimer);
    this.navTimer = setTimeout(() => { this.navScrolling = false; }, ms);
  }

  /** The last section whose top has passed a line near the top; at the bottom, the last one. */
  private spy() {
    const present = AdjustmentCreateComponent.SECTIONS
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

  scrollTo(section: string) {
    this.activeSection.set(section);
    this.navScrolling = true;
    this.releaseNavSoon(900);
    document
      .getElementById(`sec-${section}`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ── Submit ────────────────────────────────────────────────────────
  saveAsDraft() {
    if (!this.form.get('origInvoiceId')?.value && !this.editMode()) {
      this.form.get('origInvoiceId')?.markAsTouched();
      this.error.set('Choose the invoice this document adjusts, under Original invoice, then save the draft again.');
      this.scrollTo('reference');
      return;
    }
    if (!this.form.get('docNumber')?.value) {
      this.form.get('docNumber')?.markAsTouched();
      this.error.set('Enter a document number under Document info, then save the draft again.');
      this.scrollTo('docinfo');
      return;
    }
    this.error.set('');
    this.postAdjustment(true);
  }

  submit() {
    this.form.markAllAsTouched();
    if (!this.f('origLhdnUuid')?.value && !this.editMode()) {
      this.error.set(
        'The original invoice has not been validated by LHDN yet (no UUID). You can save as draft, but cannot submit until the original invoice is validated.',
      );
      this.scrollTo('reference');
      return;
    }
    if (this.form.invalid) {
      if (this.items.controls.some((c) => c.get('taxExemptionReason')?.invalid)) {
        this.error.set('Give the reason for each tax-exempt line.');
        this.scrollTo('items');
        return;
      }
      this.error.set(!this.f('origInvoiceId')?.value && !this.editMode()
        ? 'Choose the invoice this document adjusts, under Original invoice.'
        : 'Some required fields are missing. They are marked in red.');
      this.scrollTo('reference');
      return;
    }
    if (this.amountProblems().length) {
      this.error.set(`Some amounts cannot be right: ${this.amountProblems().join('; ')}.`);
      this.scrollTo('items');
      return;
    }
    if (!(this.grandTotal() > 0)) {
      this.error.set('A credit, debit or refund note must be for more than RM 0.00.');
      this.scrollTo('items');
      return;
    }
    if (this.overLimit()) {
      this.error.set(
        `This note is RM ${this.grandTotal().toFixed(2)}, but only ${this.formatAmount(this.adjustable())} of invoice ` +
        `${this.fv('origInvoiceNumber')} is left to credit or refund.`,
      );
      this.scrollTo('items');
      return;
    }
    this.error.set('');
    this.postAdjustment(false);
  }

  private postAdjustment(saveAsDraft: boolean) {
    this.saving.set(true);
    this.error.set('');
    const f = this.form.getRawValue();
    const cfg = this.cfg();

    const payload: any = {
      // An adjustment inherits the self-billed nature of what it adjusts: a
      // credit note against a self-billed invoice (11) must itself be
      // self-billed (12). Deriving it removes a choice the user could get
      // wrong, and LHDN rejects the mismatch.
      typeCode: this.effectiveTypeCode(),
      originalInvoiceId: f.origInvoiceId ? +f.origInvoiceId : undefined,
      originalInvoiceUuid: f.origLhdnUuid || undefined,
      docNumber: f.docNumber,
      issueDate: f.issueDate,
      reason: f.reason,
      description: f.reason, // stored in DB description column
      currency: f.origCurrency || 'MYR',
      taxOption: f.taxOption,
      totalExcludingTax: this.taxExclusiveAmount(),
      totalTaxAmount: this.totalTax(),
      totalIncludingTax: this.taxInclusiveAmount(),
      allowanceTotalAmount: 0,
      chargeTotalAmount: 0,
      roundingAmount: 0,
      totalPayableAmount: this.grandTotal(),
      additionalInfo: f.additionalInfo || undefined,
      customFormNo: f.customFormNo || undefined,
      customK2FormNo: f.customK2FormNo || undefined,
      saveAsDraft,
      userRole: this.auth.currentUser()?.role,
      items: f.items.map((it: any) => ({
        itemName: it.itemName,
        classifCode: it.classifCode,
        unitPrice: it.unitPrice,
        uom: it.uom,
        quantity: it.quantity,
        discount: it.discount || 0,
        taxType: it.taxType,
        taxPercent: it.taxPercent,
        taxExemptionReason: it.taxType === 'E' ? (it.taxExemptionReason || '').trim() || undefined : undefined,
      })),
    };

    if (cfg.showRefundPayment && f.showRefundPayment) {
      payload.payment = {
        paymentModeCode: f.refundPaymentMode,
        payeeAccountNo: f.refundAccountRef,
        prepaymentDate: f.refundDate,
        prepaymentAmount: f.refundAmount,
      };
    }

    const req$ = this.editMode()
      ? this.invoiceSvc.updateInvoice(this.editId()!, payload)
      : this.invoiceSvc.createInvoice(payload);

    req$.subscribe({
      next: () => {
        this.saving.set(false);
        this.router.navigate([cfg.backRoute]);
      },
      error: (e: any) => {
        this.saving.set(false);
        // Saved, but only as a draft: keep editing that draft, so pressing the
        // button again after fixing does not create a second copy.
        const draft = e.status === 422 && e.error?.data?.savedAsDraft ? e.error.data.invoice : null;
        if (draft?.id && !this.editMode()) {
          this.editMode.set(true);
          this.editId.set(draft.id);
          this.location.replaceState(`${cfg.backRoute}/${draft.id}/edit`);
        }
        if (e.status === 409) {
          this.numberConflict.set(true);
          this.error.set('Document number already exists. Click refresh to get a new one.');
        } else {
          this.error.set(e.error?.message || 'Failed to save. Please try again.');
        }
      },
    });
  }

  cancel() {
    this.router.navigate([this.cfg().backRoute]);
  }

  // ── Format helpers ────────────────────────────────────────────────
  formatDate(d: string): string {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('en-MY', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    });
  }
  formatAmount(n: number): string {
    return `RM ${n.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }

  f(n: string) {
    return this.form.get(n);
  }
  fv(n: string) {
    return this.form.get(n)?.value;
  }
}