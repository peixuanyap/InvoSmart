import { Component, OnInit, signal, computed, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { ReactiveFormsModule, FormsModule, FormBuilder, FormArray, Validators, FormGroup } from '@angular/forms';
import { Router, RouterModule } from '@angular/router';
import { HttpClient } from '@angular/common/http';

// ── Types ──────────────────────────────────────────────────────────
interface Client {
  id: number; name: string; tin: string; registration_type: string;
  registration_no: string; sst: string; phone: string; email: string;
  add_line1: string; add_line2: string; add_line3: string;
  city: string; state: string; postcode: string; country: string;
}

interface ExtractedField {
  label: string;
  key: string;
  value: string;
  confidence: number; // 0-100
  options: string[];  // other possible values from OCR
}

// ── Lookup data ────────────────────────────────────────────────────
const CLASSIFICATION_CODES = [
  { value: '001', label: '001 — Breastfeeding equipment' },
  { value: '002', label: '002 — Child care centres' },
  { value: '003', label: '003 — Fertility treatment' },
  { value: '004', label: '004 — Medical examination' },
  { value: '005', label: '005 — Dental examination' },
  { value: '006', label: '006 — Goods / Services (General)' },
  { value: '007', label: '007 — Insurance' },
  { value: '008', label: '008 — Training' },
  { value: '009', label: '009 — Maintenance or repair' },
  { value: '010', label: '010 — Agriculture / Forestry' },
  { value: '011', label: '011 — Finance' },
  { value: '012', label: '012 — Construction' },
  { value: '013', label: '013 — Wholesale or retail' },
  { value: '014', label: '014 — Hospitality' },
  { value: '015', label: '015 — Professional services' },
];

const TAX_TYPES = [
  { value: '01', label: '01 — Sales Tax (SST)' },
  { value: '02', label: '02 — Service Tax' },
  { value: 'E',  label: 'E — Tax exempt' },
  { value: 'AE', label: 'AE — Zero rated' },
];

const PAYMENT_MODES = [
  { value: '01', label: '01 — Cash' },
  { value: '02', label: '02 — Cheque' },
  { value: '03', label: '03 — Bank transfer' },
  { value: '04', label: '04 — Credit card' },
  { value: '05', label: '05 — Debit card' },
  { value: '06', label: '06 — e-Wallet / Online' },
  { value: '07', label: '07 — Digital bank' },
  { value: '08', label: '08 — Others' },
];

const UOM_OPTIONS = [
  'Unit','Pcs','Box','Kg','Gram','Litre','Metre','Set','Pair','Hour','Day','Month','Job','Lot',
];

const PAYMENT_TERMS = [
  { value: 'net', label: 'Net X days' },
  { value: 'eom', label: 'End of month' },
  { value: 'cod', label: 'Cash on delivery' },
  { value: 'prepaid', label: 'Prepaid' },
  { value: 'custom', label: 'Custom' },
];

const CURRENCIES = ['MYR','USD','SGD','EUR','GBP','JPY','CNY','AUD'];

@Component({
  selector: 'app-new-invoice',
  standalone: true,
  imports: [CommonModule, ReactiveFormsModule, FormsModule, RouterModule],
  templateUrl: './invoice-create.component.html',
  styleUrls: ['./invoice-create.component.css'],
})
export class InvoiceCreateComponent implements OnInit {
  private fb     = inject(FormBuilder);
  private http   = inject(HttpClient);
  private router = inject(Router);
 
  private readonly api = 'http://localhost:5001/api';
 
  // ── Global page step: 'choose' | 'upload' | 'review' | 'form' ──
  pageStep = signal<'choose' | 'upload' | 'review' | 'form'>('choose');
  uploadMethod = signal<'camera' | 'file' | 'manual'>('file');
 
  // ── Upload step ─────────────────────────────────────────────────
  uploadedFile   = signal<File | null>(null);
  uploadedPreview = signal<string>('');
  extracting     = signal(false);
  extractedFields = signal<ExtractedField[]>([]);
 
  // ── Form step nav ───────────────────────────────────────────────
  activeSection = signal<string>('billing');
 
  // ── Lookup data ─────────────────────────────────────────────────
  clients        = signal<Client[]>([]);
  classifCodes   = CLASSIFICATION_CODES;
  taxTypes       = TAX_TYPES;
  paymentModes   = PAYMENT_MODES;
  uomOptions     = UOM_OPTIONS;
  paymentTerms   = PAYMENT_TERMS;
  currencies     = CURRENCIES;
 
  saving = signal(false);
  error  = signal('');
 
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
    recipientName:   [''], shipmentId: [''], freightCharge: [''],
    shippingAddress: [''],
    // payment info
    showPaymentInfo: [false],
    paymentMode:     ['03'], payeeAccountNo: [''],
    paymentTermType: ['net'], paymentDays: [30],
    prepaymentRefId: [''], prepaidAmount: [''], prepaidDate: [''],
 
    // 2. General info
    invoiceNumber:   ['', Validators.required],
    referenceNo:     [''],
    invoiceDate:     [new Date().toISOString().slice(0,10), Validators.required],
    currency:        ['MYR'],
    exchangeRate:    [1],
    description:     [''],
 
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
 
  // ── Computed totals ─────────────────────────────────────────────
  subtotal = computed(() => {
    let s = 0;
    for (const item of this.items.controls) {
      const qty = +item.get('quantity')?.value || 0;
      const up  = +item.get('unitPrice')?.value || 0;
      const disc= +item.get('discount')?.value  || 0;
      s += (qty * up) - disc;
    }
    return s;
  });
 
  totalTax = computed(() => {
    let t = 0;
    for (const item of this.items.controls) {
      const qty   = +item.get('quantity')?.value  || 0;
      const up    = +item.get('unitPrice')?.value  || 0;
      const disc  = +item.get('discount')?.value   || 0;
      const taxPct= +item.get('taxPercent')?.value || 0;
      const base  = (qty * up) - disc;
      t += base * taxPct / 100;
    }
    return t;
  });
 
  chargeTotal = computed(() => +this.f('chargeAmount')?.value || 0);
  discountGiven = computed(() => +this.f('discountAmount')?.value || 0);
 
  taxExclusiveAmount = computed(() => this.subtotal() - this.discountGiven() + this.chargeTotal());
  taxInclusiveAmount = computed(() => this.taxExclusiveAmount() + this.totalTax());
 
  rounding = computed(() => {
    if (!this.form.get('roundingEnabled')?.value) return 0;
    const total = this.taxInclusiveAmount();
    return Math.round(total * 100) / 100 - total;
  });
 
  grandTotal = computed(() => this.taxInclusiveAmount() + this.rounding());
 
  // ── FormArray accessors ─────────────────────────────────────────
  get items(): FormArray { return this.form.get('items') as FormArray; }
  get terms(): FormArray { return this.form.get('terms') as FormArray; }
  get attachments(): FormArray { return this.form.get('attachments') as FormArray; }
 
  ngOnInit() {
    this.loadClients();
    this.generateInvoiceNumber();
    this.addItem(); // start with one empty item row
  }
 
  // ── Clients ──────────────────────────────────────────────────────
  loadClients() {
    this.http.get<any>(`${this.api}/clients`).subscribe({
      next: (res) => this.clients.set(res.data?.clients ?? []),
      error: () => {}
    });
  }
 
  onClientChange(event: Event) {
    const id = +(event.target as HTMLSelectElement).value;
    if (!id) { this.clearClientFields(); return; }
    const client = this.clients().find(c => c.id === id);
    if (!client) return;
    const addr = [client.add_line1, client.add_line2, client.add_line3,
                  client.city, client.state, client.postcode, client.country]
                 .filter(Boolean).join(', ');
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
 
  goAddClient() { this.router.navigate(['/clients/add']); }
 
  // ── Invoice number ───────────────────────────────────────────────
  generateInvoiceNumber() {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm   = String(now.getMonth() + 1).padStart(2, '0');
    const seq  = String(Math.floor(Math.random() * 9000) + 1000); // placeholder
    this.form.patchValue({ invoiceNumber: `INV-${yyyy}${mm}-${seq}` });
  }
 
  // ── Items ────────────────────────────────────────────────────────
  addItem() {
    this.items.push(this.fb.group({
      itemName:       ['', Validators.required],
      classifCode:    ['006'],
      unitPrice:      [0, [Validators.required, Validators.min(0)]],
      uom:            ['Unit'],
      quantity:       [1, [Validators.required, Validators.min(1)]],
      discount:       [0],
      taxType:        ['01'],
      taxPercent:     [6],
      amount:         [{ value: 0, disabled: true }],
      lineTotal:      [{ value: 0, disabled: true }],
    }));
    this.subscribeItemCalc(this.items.length - 1);
  }
 
  private subscribeItemCalc(idx: number) {
    const item = this.items.at(idx) as FormGroup;
    const recalc = () => {
      const qty   = +item.get('quantity')?.value  || 0;
      const up    = +item.get('unitPrice')?.value  || 0;
      const disc  = +item.get('discount')?.value   || 0;
      const taxPct= +item.get('taxPercent')?.value || 0;
      const amount  = qty * up;
      const lineBase= amount - disc;
      const tax     = lineBase * taxPct / 100;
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
 
  removeItem(i: number) { if (this.items.length > 1) this.items.removeAt(i); }
 
  lineTotal(i: number): number {
    const item = this.items.at(i);
    return +(item.get('lineTotal')?.value || 0);
  }
 
  // ── Payment terms ─────────────────────────────────────────────────
  addTerm() {
    const due = new Date();
    due.setDate(due.getDate() + 30);
    this.terms.push(this.fb.group({
      termType:    ['net'],
      days:        [30],
      dueOn:       [due.toISOString().slice(0,10)],
      amount:      [''],
      description: [''],
    }));
  }
  removeTerm(i: number) { this.terms.removeAt(i); }
 
  // ── Attachments ───────────────────────────────────────────────────
  onAttachment(event: Event) {
    const files = (event.target as HTMLInputElement).files;
    if (!files) return;
    Array.from(files).forEach(f => {
      this.attachments.push(this.fb.group({ name: [f.name], size: [f.size] }));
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
    const file = (event.target as HTMLInputElement).files?.[0];
    if (!file) return;
    this.uploadedFile.set(file);
    const reader = new FileReader();
    reader.onload = (e) => this.uploadedPreview.set(e.target?.result as string);
    reader.readAsDataURL(file);
    this.runExtraction(file);
  }
 
  onDrop(event: DragEvent) {
    event.preventDefault();
    const file = event.dataTransfer?.files[0];
    if (!file) return;
    this.uploadedFile.set(file);
    const reader = new FileReader();
    reader.onload = (e) => this.uploadedPreview.set(e.target?.result as string);
    reader.readAsDataURL(file);
    this.runExtraction(file);
  }
 
  onDragOver(event: DragEvent) { event.preventDefault(); }
 
  runExtraction(file: File) {
    this.extracting.set(true);
    // Simulate AI extraction — replace with real Anthropic API call
    setTimeout(() => {
      this.extractedFields.set([
        { key:'supplierName',  label:'Supplier name',   value:'Syarikat Maju Sdn Bhd', confidence:97, options:['Syarikat Maju Sdn Bhd','SYARIKAT MAJU SDN BHD','Maju Sdn Bhd'] },
        { key:'tin',           label:'TIN number',       value:'C2345678901',           confidence:94, options:['C2345678901','C23456789'] },
        { key:'invoiceNumber', label:'Invoice number',   value:'INV-2024-0085',         confidence:92, options:['INV-2024-0085','INV20240085'] },
        { key:'invoiceDate',   label:'Invoice date',     value:'2024-08-15',            confidence:88, options:['2024-08-15','15/08/2024','08-15-2024'] },
        { key:'item',          label:'Item',             value:'Professional Services',  confidence:85, options:['Professional Services','Consulting Services','Professional Consulting'] },
        { key:'totalAmount',   label:'Total amount (RM)',value:'1,345.09',              confidence:72, options:['1,345.09','1345.09','RM1,345.09'] },
      ]);
      this.extracting.set(false);
      this.pageStep.set('review');
    }, 2000);
  }
 
  updateExtracted(idx: number, value: string) {
    const fields = [...this.extractedFields()];
    fields[idx] = { ...fields[idx], value };
    this.extractedFields.set(fields);
  }
 
  applyExtracted() {
    const fields = this.extractedFields();
    const get = (key: string) => fields.find(f => f.key === key)?.value || '';
    this.form.patchValue({
      invoiceNumber: get('invoiceNumber') || this.form.get('invoiceNumber')?.value,
      invoiceDate:   get('invoiceDate')   || this.form.get('invoiceDate')?.value,
      description:   get('item'),
    });
    this.pageStep.set('form');
  }
 
  changeFile() { this.pageStep.set('upload'); this.uploadedFile.set(null); this.uploadedPreview.set(''); }
 
  confidenceClass(c: number): string {
    if (c >= 90) return 'conf-high';
    if (c >= 75) return 'conf-mid';
    return 'conf-low';
  }
  confidenceLabel(c: number): string { return `${c}% confident`; }
 
  // ── Nav helpers ───────────────────────────────────────────────────
  scrollTo(section: string) {
    this.activeSection.set(section);
    document.getElementById(`sec-${section}`)?.scrollIntoView({ behavior:'smooth', block:'start' });
  }
 
  // ── Submit ────────────────────────────────────────────────────────
  submit() {
    this.form.markAllAsTouched();
    if (this.form.invalid) { this.scrollTo('billing'); return; }
    this.saving.set(true);
    // TODO: POST to /api/invoices
    setTimeout(() => { this.saving.set(false); this.router.navigate(['/invoices']); }, 1000);
  }
 
  cancel() { this.router.navigate(['/invoices']); }
 
  f(n: string) { return this.form.get(n); }
  fv(n: string) { return this.form.get(n)?.value; }
}