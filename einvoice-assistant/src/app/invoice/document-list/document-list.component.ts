// frontend/src/app/invoices/document-list/document-list.component.ts
import { Component, Input, OnInit, signal, computed, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { RouterModule, Router } from '@angular/router';
import { PermissionsService } from '../../core/services/permissions.service';

export type DocType = 'invoice' | 'credit_note' | 'debit_note' | 'refund';

interface DocConfig {
  title: string;
  subtitle: string;
  newLabel: string;
  newRoute: string;
  idPrefix: string;
  statuses: string[];
  typeCode: string;
}

const DOC_CONFIGS: Record<DocType, DocConfig> = {
  invoice: {
    title: 'Invoices', subtitle: 'Manage all your invoices in one place',
    newLabel: 'New Invoice', newRoute: '/invoices/new',
    idPrefix: 'INV', typeCode: '01',
    statuses: ['All statuses','Draft','Pending','Approved','Validated','Paid','Overdue','Cancelled'],
  },
  credit_note: {
    title: 'Credit Notes', subtitle: 'Corrections that reduce the original invoice value',
    newLabel: 'New Credit Note', newRoute: '/credit-notes/new',
    idPrefix: 'CN', typeCode: '02',
    statuses: ['All statuses','Draft','Pending','Approved','Validated','Cancelled'],
  },
  debit_note: {
    title: 'Debit Notes', subtitle: 'Additional charges on top of an existing invoice',
    newLabel: 'New Debit Note', newRoute: '/debit-notes/new',
    idPrefix: 'DN', typeCode: '03',
    statuses: ['All statuses','Draft','Pending','Approved','Validated','Cancelled'],
  },
  refund: {
    title: 'Refund Notes', subtitle: 'Return of money to buyers',
    newLabel: 'New Refund Note', newRoute: '/refunds/new',
    idPrefix: 'RN', typeCode: '04',
    statuses: ['All statuses','Draft','Pending','Approved','Validated','Cancelled'],
  },
};

export interface DocumentRow {
  id: number;
  docId: string;
  clientName: string;
  clientInitial: string;
  amount: number;
  date: string;
  status: string;
  refDocId?: string;      // CN/DN/RN only — links to original invoice
  createdBy?: string;     // name of staff who created it
  approvedBy?: string;    // name of admin who approved it
  submittedAt?: string;   // date submitted to LHDN MyInvois
}

@Component({
  selector: 'app-document-list',
  standalone: true,
  imports: [CommonModule, FormsModule, RouterModule],
  templateUrl: './document-list.component.html',
  styleUrls: ['./document-list.component.css'],
})
export class DocumentListComponent implements OnInit {
  @Input() docType: DocType = 'invoice';

  private readonly perms  = inject(PermissionsService);
  private readonly router = inject(Router);

  cfg = computed(() => DOC_CONFIGS[this.docType]);

  canUpload  = computed(() => this.perms.canUpload());
  canApprove = computed(() => this.perms.canApproveInvoices());

  searchText   = '';
  dateFrom     = '';
  dateTo       = '';
  statusFilter = '';
  amountMin    = '';
  amountMax    = '';

  loading       = signal(false);
  activeFilters = signal<{ label: string; key: string }[]>([]);

  allDocs = signal<DocumentRow[]>([
    { id:1, docId:'INV-2024-001', clientName:'Acme Corp Sdn Bhd',       clientInitial:'A', amount:2450.00, date:'2026-04-20', status:'Paid',      createdBy:'Ali Hassan',   approvedBy:'Siti Rahimah', submittedAt:'2026-04-20' },
    { id:2, docId:'INV-2024-002', clientName:'Tech Solutions Sdn Bhd',  clientInitial:'T', amount:1890.00, date:'2026-04-19', status:'Pending',    createdBy:'Lee Wei Ming', approvedBy:undefined,      submittedAt:undefined },
    { id:3, docId:'INV-2024-003', clientName:'Global Trading Inc',      clientInitial:'G', amount:3200.00, date:'2026-04-18', status:'Validated',  createdBy:'Nur Farhana',  approvedBy:'Admin',        submittedAt:'2026-04-18' },
    { id:4, docId:'INV-2024-004', clientName:'StartupXYZ Sdn Bhd',      clientInitial:'S', amount:1250.00, date:'2026-04-15', status:'Overdue',    createdBy:'Ali Hassan',   approvedBy:'Siti Rahimah', submittedAt:'2026-04-15' },
    { id:5, docId:'INV-2024-005', clientName:'Enterprise Solutions LLC', clientInitial:'E', amount:5600.00, date:'2026-04-14', status:'Draft',      createdBy:'Lee Wei Ming', approvedBy:undefined,      submittedAt:undefined },
  ]);

  filteredDocs = computed(() => {
    let docs = this.allDocs();
    const q = this.searchText.toLowerCase();
    if (q) docs = docs.filter(d =>
      d.docId.toLowerCase().includes(q) ||
      d.clientName.toLowerCase().includes(q) ||
      (d.createdBy || '').toLowerCase().includes(q)
    );
    if (this.dateFrom) docs = docs.filter(d => d.date >= this.dateFrom);
    if (this.dateTo)   docs = docs.filter(d => d.date <= this.dateTo);
    if (this.statusFilter && this.statusFilter !== 'All statuses')
      docs = docs.filter(d => d.status === this.statusFilter);
    if (this.amountMin) docs = docs.filter(d => d.amount >= +this.amountMin);
    if (this.amountMax) docs = docs.filter(d => d.amount <= +this.amountMax);
    return docs;
  });

  ngOnInit() {
    if (this.docType !== 'invoice') {
      this.allDocs.set([
        { id:1, docId:`${this.cfg().idPrefix}-001`, clientName:'Acme Corp Sdn Bhd',      clientInitial:'A', amount:320.00, date:'2026-04-20', status:'Approved',  refDocId:'INV-2024-001', createdBy:'Ali Hassan',   approvedBy:'Admin' },
        { id:2, docId:`${this.cfg().idPrefix}-002`, clientName:'Tech Solutions Sdn Bhd', clientInitial:'T', amount:180.00, date:'2026-04-18', status:'Validated', refDocId:'INV-2024-002', createdBy:'Lee Wei Ming', approvedBy:'Admin', submittedAt:'2026-04-18' },
        { id:3, docId:`${this.cfg().idPrefix}-003`, clientName:'Global Trading Inc',     clientInitial:'G', amount:450.00, date:'2026-04-15', status:'Draft',     refDocId:'INV-2024-003', createdBy:'Nur Farhana',  approvedBy:undefined },
      ]);
    }
  }

  applyFilters() {
    const chips: { label: string; key: string }[] = [];
    if (this.searchText)   chips.push({ label:`"${this.searchText}"`,                    key:'search' });
    if (this.dateFrom)     chips.push({ label:`From ${this.formatDate(this.dateFrom)}`,  key:'dateFrom' });
    if (this.dateTo)       chips.push({ label:`To ${this.formatDate(this.dateTo)}`,      key:'dateTo' });
    if (this.statusFilter && this.statusFilter !== 'All statuses')
                           chips.push({ label:this.statusFilter,                         key:'status' });
    if (this.amountMin || this.amountMax)
                           chips.push({ label:`RM ${this.amountMin||'0'} – ${this.amountMax||'∞'}`, key:'amount' });
    this.activeFilters.set(chips);
  }

  removeFilter(key: string) {
    if (key === 'search')   this.searchText   = '';
    if (key === 'dateFrom') this.dateFrom     = '';
    if (key === 'dateTo')   this.dateTo       = '';
    if (key === 'status')   this.statusFilter = '';
    if (key === 'amount') { this.amountMin = ''; this.amountMax = ''; }
    this.applyFilters();
  }

  clearAll() {
    this.searchText = ''; this.dateFrom = ''; this.dateTo = '';
    this.statusFilter = ''; this.amountMin = ''; this.amountMax = '';
    this.activeFilters.set([]);
  }

  newDocument()            { this.router.navigate([this.cfg().newRoute]); }
  viewDocument(id: number) { this.router.navigate([`/${this.docType.replace('_','-')}s`, id]); }
  editDocument(id: number) { this.router.navigate([`/${this.docType.replace('_','-')}s`, id, 'edit']); }
  downloadDocument(_id: number) { /* TODO: PDF generation */ }

  approveDocument(doc: DocumentRow) {
    if (!confirm(`Approve ${doc.docId} for LHDN submission?`)) return;
    // TODO: PATCH /api/invoices/:id/approve
    console.log('Approve', doc.docId);
  }

  cancelDocument(doc: DocumentRow) {
    if (!confirm(`Cancel ${doc.docId}? This cannot be undone.`)) return;
    // TODO: PATCH /api/invoices/:id/cancel
    console.log('Cancel', doc.docId);
  }

  // Row-level action visibility
  canEdit(doc: DocumentRow):    boolean { return this.canUpload()  && ['Draft','Pending'].includes(doc.status); }
  canApprovDoc(doc: DocumentRow): boolean { return this.canApprove() && doc.status === 'Pending'; }
  canCancel(doc: DocumentRow):  boolean { return this.canUpload()  && ['Draft','Pending'].includes(doc.status); }

  statusClass(status: string): string {
    const map: Record<string,string> = {
      Paid:'st-paid', Pending:'st-pending', Overdue:'st-overdue',
      Draft:'st-draft', Approved:'st-approved', Validated:'st-validated', Cancelled:'st-cancelled',
    };
    return map[status] ?? 'st-draft';
  }

  formatDate(d: string): string {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('en-MY', { day:'2-digit', month:'short', year:'numeric' });
  }

  formatAmount(n: number): string {
    return `RM ${n.toLocaleString('en-MY', { minimumFractionDigits:2, maximumFractionDigits:2 })}`;
  }

  get isRefType(): boolean { return this.docType !== 'invoice'; }
}