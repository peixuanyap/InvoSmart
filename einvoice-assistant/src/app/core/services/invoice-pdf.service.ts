import { rejectionPending } from '../einvoice/rejection-request';
import { Injectable, inject } from '@angular/core';
import { LhdnLookupService } from './lhdn-lookup.service';
import { InvoiceDetail } from './invoice.service';
import pdfMake from 'pdfmake/build/pdfmake';
import pdfFonts from 'pdfmake/build/vfs_fonts';
import { formatQuantity } from '../einvoice/quantity';
import { linesTotal } from '../einvoice/invoice-calc';

(pdfMake as any).vfs = (pdfFonts as any).pdfMake?.vfs ?? (pdfFonts as any).vfs;

// ─────────────────────────────────────────────────────────────────────────────
// The PDF of an invoice, credit / debit / refund note.
//
// A quiet, document-like layout: black text on white, one typeface (Inter,
// served from /fonts and loaded on first use), hairline rules instead of
// boxes and fills. For a validated document it carries what LHDN asks a
// printed e-Invoice to show: the UUID, the date and time of validation, and a
// QR code that opens the document on the MyInvois portal.
// ─────────────────────────────────────────────────────────────────────────────

const INK = '#111111';
const MUTED = '#6b7280';
const RULE = '#e5e7eb';

const FONT_FILES = {
  'Inter-Regular.ttf': '/fonts/Inter-Regular.ttf',
  'Inter-Medium.ttf': '/fonts/Inter-Medium.ttf',
  'Inter-SemiBold.ttf': '/fonts/Inter-SemiBold.ttf',
};

const TITLES: Record<string, string> = {
  '01': 'Invoice', '02': 'Credit Note', '03': 'Debit Note', '04': 'Refund Note',
  '11': 'Self-billed Invoice', '12': 'Self-billed Credit Note', '13': 'Self-billed Debit Note', '14': 'Self-billed Refund Note',
};

@Injectable({ providedIn: 'root' })
export class InvoicePdfService {
  private readonly lhdn = inject(LhdnLookupService);
  private fontsReady: Promise<boolean> | null = null;

  // ── Fonts ─────────────────────────────────────────────────────────
  /** Loads Inter into pdfmake once. Falls back to the built-in Roboto if the files cannot be fetched. */
  private loadFonts(): Promise<boolean> {
    this.fontsReady ??= (async () => {
      try {
        const vfs: Record<string, string> = {};
        await Promise.all(Object.entries(FONT_FILES).map(async ([name, url]) => {
          const res = await fetch(url);
          if (!res.ok) throw new Error(`${url}: ${res.status}`);
          const bytes = new Uint8Array(await res.arrayBuffer());
          let bin = '';
          for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
          vfs[name] = btoa(bin);
        }));
        (pdfMake as any).addVirtualFileSystem(vfs);
        (pdfMake as any).addFonts({
          Inter: { normal: 'Inter-Regular.ttf', bold: 'Inter-SemiBold.ttf', italics: 'Inter-Regular.ttf', bolditalics: 'Inter-SemiBold.ttf' },
          InterMedium: { normal: 'Inter-Medium.ttf', bold: 'Inter-SemiBold.ttf', italics: 'Inter-Medium.ttf', bolditalics: 'Inter-SemiBold.ttf' },
        });
        return true;
      } catch (e) {
        console.warn('PDF: Inter could not be loaded, using Roboto.', e);
        this.fontsReady = null;            // try again next time
        return false;
      }
    })();
    return this.fontsReady;
  }

  // ── Public API ───────────────────────────────────────────────────
  /** Opens the PDF in a new tab. The tab is opened at once (inside the click) so the browser does not block it. */
  /** `win`: a tab already opened on the click, when the document had to be loaded first. */
  async generateAndOpen(inv: InvoiceDetail, opened?: Window | null): Promise<void> {
    const win = opened ?? window.open('', '_blank');
    const inter = await this.loadFonts();
    await pdfMake.createPdf(this.buildDoc(inv, inter)).open(win as any);
  }

  /** A buyer's rejection request that can still be acted on (72 hours from validation). */
  private rejectionOpen(inv: InvoiceDetail): boolean {
    return rejectionPending({ status: String(inv.status), lhdn_rejection_requested_at: (inv as any).rejection_requested_at,
      validation_datetime: inv.validation_datetime });
  }

  async downloadPdf(inv: InvoiceDetail): Promise<void> {
    const inter = await this.loadFonts();
    // A copy that no longer counts says so in its name too.
    const st = String(inv.status);
    const suffix = st === 'cancelled' ? '_CANCELLED' : st === 'invalid' ? '_INVALID'
      : this.rejectionOpen(inv) ? '_REJECTION-REQUESTED' : '';
    await pdfMake.createPdf(this.buildDoc(inv, inter)).download(`${inv.invoice_number || 'invoice'}${suffix}.pdf`);
  }

  // ── Formatting ───────────────────────────────────────────────────
  private money(n: string | number | null | undefined, currency = 'MYR'): string {
    const v = Number(n ?? 0);
    const s = Math.abs(v).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const sym = currency === 'MYR' ? 'RM' : currency;
    return `${v < 0 ? '−' : ''}${sym} ${s}`;
  }

  /** 1 December 2026 */
  private longDate(d: string | null | undefined): string {
    if (!d) return '—';
    const day = String(d).slice(0, 10);
    const dt = new Date(/^\d{4}-\d{2}-\d{2}$/.test(day) ? `${day}T00:00:00+08:00` : d);
    return dt.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' });
  }

  /** 2 December 2026, 9:39 PM (Malaysia time) */
  private dateTime(d: string | null | undefined): string {
    if (!d) return '—';
    const dt = new Date(d);
    return `${dt.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kuala_Lumpur' })}, ${
      dt.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kuala_Lumpur' })}`;
  }

  /** Issue date with its Malaysian time of issue: "1 December 2026, 9:39 PM". */
  private issued(inv: InvoiceDetail): string {
    const day = String(inv.issue_date || '').slice(0, 10);
    const m = String(inv.issue_time || '').match(/^(\d{2}):(\d{2})/);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return this.longDate(inv.issue_date);
    if (!m) return this.longDate(day);
    return this.dateTime(`${day}T${m[1]}:${m[2]}:00+08:00`);
  }

  private lines(parts: (string | null | undefined | false | 0)[]): string[] {
    return parts.map((p) => (p ? String(p).trim() : '')).filter(Boolean);
  }

  private compAddress(inv: InvoiceDetail): string[] {
    return this.lines([
      inv.comp_add1, inv.comp_add2, inv.comp_add3,
      [inv.comp_postcode, inv.comp_city].filter(Boolean).join(' '),
      [this.lhdn.getState(inv.comp_state || ''), this.lhdn.getCountry(inv.comp_country || '')].filter(Boolean).join(', '),
    ]);
  }

  private clientAddress(inv: InvoiceDetail): string[] {
    return this.lines([
      inv.client_add1, inv.client_add2, inv.client_add3,
      [inv.client_postcode, inv.client_city].filter(Boolean).join(' '),
      [this.lhdn.getState(inv.client_state || ''), this.lhdn.getCountry(inv.client_country || '')].filter(Boolean).join(', '),
    ]);
  }

  private shipping(inv: InvoiceDetail): { name: string; address: string[]; tin: string | null } | null {
    const s = (inv as any).shipping;
    if (!s) return null;
    const address = this.lines([
      s.add_line1, s.add_line2, s.add_line3,
      [s.postcode, s.city].filter(Boolean).join(' '),
      s.add_line1 || s.city ? [this.lhdn.getState(s.state || ''), this.lhdn.getCountry(s.country_code || '')].filter(Boolean).join(', ') : '',
    ]);
    if (!s.recipient_name && !address.length) return null;
    return { name: s.recipient_name || inv.client_name || '—', address, tin: s.recipient_tin || null };
  }

  // ── Building blocks ──────────────────────────────────────────────
  private label(text: string, margin: number[] = [0, 0, 0, 5]): any {
    return { text, font: 'InterMedium', fontSize: 7.5, color: MUTED, margin };
  }

  private party(title: string, name: string | null, address: string[], ids: string[], contact: string[]): any {
    return {
      stack: [
        this.label(title),
        { text: name || '—', bold: true, fontSize: 9, margin: [0, 0, 0, 3] },
        ...address.map((a) => ({ text: a })),
        ...ids.map((t, i) => ({ text: t, color: MUTED, margin: [0, i === 0 ? 4 : 0, 0, 0] })),
        ...contact.map((c, i) => ({ text: c, margin: [0, i === 0 ? 4 : 0, 0, 0] })),
      ],
      fontSize: 8.5,
      lineHeight: 1.3,
    };
  }

  /** "Service tax 8%", "Exempt", or "—". */
  private taxLabel(t: any): string {
    if (!t) return '—';
    if (t.tax_type_code === 'E') return t.tax_exemption_reason ? `Exempt: ${t.tax_exemption_reason}` : 'Exempt';
    if (t.tax_type_code === '06') return 'Not applicable';
    const name = this.lhdn.getTaxType(t.tax_type_code).replace(/\s*\(.*\)\s*$/, '');
    return `${name} ${Number(t.tax_percent)}%`;
  }

  // ── Document definition ──────────────────────────────────────────
  buildDoc(inv: InvoiceDetail, inter = true): any {
    const font = inter ? 'Inter' : 'Roboto';
    const medium = inter ? 'InterMedium' : 'Roboto';
    const cur = inv.currency_code || 'MYR';
    const m = (n: any) => this.money(n, cur);
    const title = TITLES[inv.type_code] || 'Invoice';
    const isNote = ['02', '03', '04', '12', '13', '14'].includes(inv.type_code);
    const selfBilled = inv.is_self_billed || ['11', '12', '13', '14'].includes(inv.type_code);
    const pay = (inv as any).payment || null;
    const ship = this.shipping(inv);
    const lines = inv.lines || [];
    const anyDiscount = lines.some((l: any) => (l.allowance_charges || []).some((a: any) => !a.charge_indicator && Number(a.amount) > 0));
    const validated = inv.status === 'validated' && !!inv.lhdn_uuid;

    // ── Header: title, and who issues it ───────────────────────────
    const issuerName = inv.comp_name || '—';
    const header = {
      columns: [
        { text: title, fontSize: 22, bold: true, width: '*' },
        { text: issuerName, bold: true, fontSize: 10, alignment: 'right', width: 220, margin: [0, 8, 0, 0] },
      ],
      margin: [0, 0, 0, 18],
    };

    // ── Document facts ─────────────────────────────────────────────
    const facts: [string, string][] = [
      [`${title.replace(/^Self-billed /, '')} number`, inv.invoice_number || '—'],
      ['Date of issue', this.issued(inv)],
    ];
    if (isNote) {
      facts.push(['Original invoice', [inv.original_invoice_number, (inv as any).original_invoice_uuid].filter(Boolean).join('   ') || '—']);
    }
    if (inv.reference_no) facts.push(['Reference', inv.reference_no]);
    if (inv.billing_period_start) {
      facts.push(['Billing period', `${this.longDate(inv.billing_period_start)} – ${this.longDate(inv.billing_period_end)}`]);
    }
    if (cur !== 'MYR') facts.push(['Currency', `${cur} (1 ${cur} = MYR ${Number(inv.currency_exchange_rate)})`]);
    if (inv.is_consolidated) facts.push(['Type', 'Consolidated e-Invoice']);
    if (validated) {
      facts.push(['LHDN UUID', inv.lhdn_uuid || '—']);
      facts.push(['Validated', this.dateTime(inv.validation_datetime)]);
    }

    const factsBlock = {
      table: {
        widths: [92, '*'],
        body: facts.map(([k, v]) => [
          { text: k, font: medium, fontSize: 8.5 },
          { text: v, fontSize: 8.5 },
        ]),
      },
      layout: { hLineWidth: () => 0, vLineWidth: () => 0, paddingLeft: () => 0, paddingRight: () => 8, paddingTop: () => 1.5, paddingBottom: () => 1.5 },
    };
    // A validated document carries LHDN's QR code (it opens the document on the MyInvois portal).
    const qr = validated && inv.validation_link
      ? { width: 80, stack: [
          { qr: inv.validation_link, fit: 76, foreground: INK, alignment: 'right' },
          { text: 'Scan to verify', fontSize: 6.5, color: MUTED, alignment: 'right', margin: [0, 3, 0, 0] },
        ] }
      : null;
    const factsRow = {
      columns: [{ ...factsBlock, width: '*' }, ...(qr ? [qr] : [])],
      columnGap: 16,
      margin: [0, 0, 0, 22],
    };

    // ── Parties ────────────────────────────────────────────────────
    const company = {
      name: inv.comp_name,
      address: this.compAddress(inv),
      ids: this.lines([inv.comp_tin && `TIN ${inv.comp_tin}`, inv.comp_reg_no && `${inv.comp_reg_type || 'Reg'} ${inv.comp_reg_no}`, inv.comp_sst && `SST ${inv.comp_sst}`]),
      contact: this.lines([inv.comp_email, inv.comp_phone]),
    };
    const client = {
      name: inv.client_name,
      address: this.clientAddress(inv),
      ids: this.lines([inv.client_tin && `TIN ${inv.client_tin}`, inv.client_reg_no && `${inv.client_reg_type || 'Reg'} ${inv.client_reg_no}`, inv.client_sst && `SST ${inv.client_sst}`]),
      contact: this.lines([inv.client_email, inv.client_phone]),
    };
    // Self-billed: the company is the buyer issuing it; the client is the supplier.
    const [first, second] = selfBilled
      ? [this.party('Supplier', client.name, client.address, client.ids, client.contact),
         this.party('Buyer (issuer)', company.name, company.address, company.ids, company.contact)]
      : [this.party('From', company.name, company.address, company.ids, company.contact),
         this.party('Bill to', client.name, client.address, client.ids, client.contact)];
    const parties = {
      columns: [
        { ...first, width: '*' },
        { ...second, width: '*' },
        ...(ship ? [{ ...this.party('Ship to', ship.name, ship.address, ship.tin ? [`TIN ${ship.tin}`] : [], []), width: '*' }] : []),
      ],
      columnGap: 20,
      margin: [0, 0, 0, 26],
    };

    // ── Headline amount ────────────────────────────────────────────
    const headline = {
      stack: [
        { text: `${m(inv.total_payable_amount)} ${isNote && ['02', '04', '12', '14'].includes(inv.type_code) ? 'credited' : 'payable'}`, fontSize: 15, bold: true },
        ...(pay?.payment_terms_note ? [{ text: pay.payment_terms_note, fontSize: 8.5, color: MUTED, margin: [0, 3, 0, 0] }] : []),
      ],
      margin: [0, 0, 0, 22],
    };

    // ── Lines ──────────────────────────────────────────────────────
    const th = (text: string, alignment: string = 'left') => ({ text, font: medium, fontSize: 7.5, color: MUTED, alignment });
    const widths = anyDiscount ? ['*', 50, 62, 52, 70, 68] : ['*', 50, 66, 78, 74];
    const headRow = [th('Description'), th('Qty', 'right'), th('Unit price', 'right'),
      ...(anyDiscount ? [th('Discount', 'right')] : []), th('Tax'), th('Amount', 'right')];
    const bodyRows = lines.map((l: any) => {
      const tax = (l.tax_lines || [])[0];
      const disc = (l.allowance_charges || []).filter((a: any) => !a.charge_indicator).reduce((s: number, a: any) => s + Number(a.amount || 0), 0);
      const unit = l.unit_code && l.unit_code !== 'C62' ? this.lhdn.getUom(l.unit_code) : '';
      return [
        { stack: [
            { text: l.description || '—' },
            ...(l.classification_code ? [{ text: `${l.classification_code} · ${this.lhdn.getClassification(l.classification_code)}`, fontSize: 7.5, color: MUTED, margin: [0, 1, 0, 0] }] : []),
          ] },
        { text: formatQuantity(l.quantity, unit), alignment: 'right' },
        { text: m(l.unit_price), alignment: 'right' },
        ...(anyDiscount ? [{ text: disc > 0 ? m(disc) : '—', alignment: 'right' }] : []),
        { text: this.taxLabel(tax) },
        { text: m(l.line_extension_amount), alignment: 'right' },
      ];
    });
    const itemsTable = {
      table: { headerRows: 1, widths, body: [headRow, ...(bodyRows.length ? bodyRows : [[{ text: '—', colSpan: widths.length }, ...Array(widths.length - 1).fill({})]])] },
      layout: {
        hLineWidth: (i: number) => (i === 1 ? 0.9 : 0),
        hLineColor: () => INK,
        vLineWidth: () => 0,
        paddingLeft: (i: number) => (i === 0 ? 0 : 6),
        paddingRight: (i: number, node: any) => (i === node.table.widths.length - 1 ? 0 : 6),
        paddingTop: (i: number) => (i === 0 ? 0 : 7),
        paddingBottom: (i: number) => (i === 0 ? 5 : 3),
      },
      fontSize: 8.5,
      margin: [0, 0, 0, 16],
    };

    // ── Totals ─────────────────────────────────────────────────────
    // Tax per type and rate, from the lines: "Service tax 8% on RM 3,000.00".
    const taxGroups = new Map<string, { label: string; taxable: number; amount: number }>();
    for (const l of lines as any[]) {
      for (const t of l.tax_lines || []) {
        if (!['01', '02', '03', '04', '05'].includes(t.tax_type_code) || !Number(t.tax_amount)) continue;
        const key = `${t.tax_type_code}|${Number(t.tax_percent)}`;
        const g = taxGroups.get(key) || { label: this.taxLabel(t), taxable: 0, amount: 0 };
        g.taxable += Number(t.taxable_amount || 0);
        g.amount += Number(t.tax_amount || 0);
        taxGroups.set(key, g);
      }
    }
    const totalRows: any[][] = [];
    const row = (k: string, v: string, strong = false) =>
      totalRows.push([{ text: k, bold: strong }, { text: v, alignment: 'right', bold: strong }]);
    // Subtotal is the lines, before the invoice discount and charge shown under it.
    row('Subtotal', m(linesTotal(inv)));
    if (Number(inv.allowance_total_amount) > 0) row('Discount', `−${m(inv.allowance_total_amount)}`);
    if (Number(inv.charge_total_amount) > 0) row('Charges', m(inv.charge_total_amount));
    if (taxGroups.size) {
      for (const g of taxGroups.values()) row(`${g.label} on ${m(g.taxable)}`, m(g.amount));
    } else {
      row('Tax', m(inv.total_tax_amount));
    }
    if (Number(inv.rounding_amount) !== 0) row('Rounding', m(inv.rounding_amount));
    row('Total', m(inv.total_including_tax ?? inv.total_payable_amount));
    row(isNote && ['02', '04', '12', '14'].includes(inv.type_code) ? 'Amount credited' : 'Amount payable',
      `${m(inv.total_payable_amount)} ${cur}`, true);

    const totals = {
      columns: [
        { width: '*', text: '' },
        {
          width: 250,
          table: { widths: ['*', 'auto'], body: totalRows },
          layout: {
            hLineWidth: (i: number, node: any) => (i === 0 || i === node.table.body.length ? 0 : 0.6),
            hLineColor: () => RULE,
            vLineWidth: () => 0,
            paddingLeft: () => 0, paddingRight: () => 0,
            paddingTop: () => 4, paddingBottom: () => 4,
          },
          fontSize: 8.5,
        },
      ],
      margin: [0, 0, 0, 24],
    };

    // ── Payment, remarks, shipment ─────────────────────────────────
    const notes: any[] = [];
    const payFacts = this.lines([
      pay?.payment_mode_code && `Payment mode: ${this.lhdn.getPaymentMode(pay.payment_mode_code)}`,
      pay?.payee_account_no && `Account no.: ${pay.payee_account_no}`,
      pay?.billing_reference_no && `Bill reference: ${pay.billing_reference_no}`,
      Number(pay?.prepayment_amount) > 0 && `Prepaid ${m(pay.prepayment_amount)}${pay.prepayment_date ? ` on ${this.longDate(pay.prepayment_date)}` : ''}${pay.prepayment_ref_id ? ` (ref ${pay.prepayment_ref_id})` : ''}`,
    ] as any[]);
    if (payFacts.length) {
      notes.push({ stack: [this.label(inv.type_code === '04' || inv.type_code === '14' ? 'Refund' : 'Payment'), ...payFacts.map((t) => ({ text: t }))], margin: [0, 0, 0, 14] });
    }
    const remarks = this.lines([isNote ? inv.description && `Reason: ${inv.description}` : inv.description, inv.additional_info]);
    if (remarks.length) notes.push({ stack: [this.label('Notes'), ...remarks.map((t) => ({ text: t }))], margin: [0, 0, 0, 14] });
    const s = (inv as any).shipping;
    if (s?.shipment_id || Number(s?.freight_charge_amount) > 0) {
      notes.push({ stack: [this.label('Shipment'), ...this.lines([
        s.shipment_id && `Shipment ID ${s.shipment_id}`,
        Number(s.freight_charge_amount) > 0 && `Freight ${m(s.freight_charge_amount)}`,
      ] as any[]).map((t) => ({ text: t }))], margin: [0, 0, 0, 14] });
    }

    // ── LHDN status line ───────────────────────────────────────────
    const rejectAt = (inv as any).rejection_requested_at;
    const lhdnNote = validated
      ? 'This document is a visual representation of an e-Invoice validated by LHDN MyInvois.' +
        (rejectAt ? ` The buyer asked for it to be cancelled on ${new Date(rejectAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}` +
          `${(inv as any).rejection_reason ? ` (${(inv as any).rejection_reason})` : ''}` +
          (this.rejectionOpen(inv)
            ? '; it stays valid until the supplier cancels it.'
            : '; it was not cancelled within the 72 hours LHDN allows, so it remains valid.') : '')
      : inv.status === 'cancelled'
        ? (inv.lhdn_uuid ? `Cancelled in LHDN MyInvois (UUID ${inv.lhdn_uuid}). This document is no longer valid.` : 'Cancelled before it was sent to LHDN.')
        : (inv.status as string) === 'invalid'
          ? `LHDN MyInvois found this document invalid (UUID ${inv.lhdn_uuid || '—'}). It is not a valid e-Invoice.`
          : inv.status === 'submitted'
            ? `Submitted to LHDN MyInvois and waiting for validation (UUID ${inv.lhdn_uuid || '—'}).`
            : 'Not yet validated by LHDN MyInvois. It becomes an e-Invoice once LHDN validates it.';
    const lhdnBlock = {
      stack: [
        { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 499, y2: 0, lineWidth: 0.6, lineColor: RULE }], margin: [0, 4, 0, 8] },
        { text: lhdnNote, color: MUTED, fontSize: 7.5 },
      ],
      unbreakable: true,
    };

    return {
      pageSize: 'A4',
      pageMargins: [48, 48, 48, 56],
      info: { title: `${title} ${inv.invoice_number || ''}`.trim(), author: inv.comp_name || 'InvoSmart', creator: 'InvoSmart' },
      defaultStyle: { font, fontSize: 8.5, color: INK, lineHeight: 1.2 },
      ...(['draft', 'pending', 'rejected'].includes(inv.status)
        ? { watermark: { text: inv.status === 'pending' ? 'PENDING APPROVAL' : inv.status.toUpperCase(), color: INK, opacity: 0.04, bold: true, fontSize: 72 } }
        // No longer valid: stamped clearly so the copy is not paid or claimed.
        : ['cancelled', 'invalid'].includes(inv.status as string)
          ? { watermark: { text: (inv.status as string).toUpperCase(), color: '#991B1B', opacity: 0.14, bold: true, fontSize: 80 } }
          : {}),
      content: [header, factsRow, parties, headline, itemsTable, totals, ...notes, lhdnBlock],
      footer: (page: number, pages: number) => ({
        columns: [
          { text: `${inv.invoice_number || ''} · ${m(inv.total_payable_amount)} ${isNote && ['02', '04', '12', '14'].includes(inv.type_code) ? 'credited' : 'payable'}`, color: MUTED },
          { text: `Page ${page} of ${pages}`, alignment: 'right', color: MUTED },
        ],
        fontSize: 7.5,
        margin: [48, 18, 48, 0],
      }),
    };
  }
}
