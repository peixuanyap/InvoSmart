import { Injectable, inject } from '@angular/core';
import { LhdnLookupService } from './lhdn-lookup.service';
import { InvoiceDetail } from './invoice.service';
import pdfMake from 'pdfmake/build/pdfmake';
import pdfFonts from 'pdfmake/build/vfs_fonts';

(pdfMake as any).vfs = (pdfFonts as any).pdfMake?.vfs ?? (pdfFonts as any).vfs;

@Injectable({ providedIn: 'root' })
export class InvoicePdfService {
  private readonly lhdn = inject(LhdnLookupService);

  // ── Helpers ──────────────────────────────────────────────────────
  private fmtAmt(n: string | number | null | undefined): string {
    if (n === null || n === undefined || n === '') return '0.00';
    return Number(n).toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  private fmtDate(d: string | null | undefined): string {
    if (!d) return '—';
    return new Date(d).toLocaleDateString('en-MY', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }

  private joinAddr(parts: (string | null | undefined)[]): string {
    return parts.filter(Boolean).join('\n') || '—';
  }

  private compAddress(inv: InvoiceDetail): string {
    return this.joinAddr([
      inv.comp_add1, inv.comp_add2, inv.comp_add3,
      inv.comp_postcode ? `${inv.comp_postcode} ${inv.comp_city || ''}`.trim() : inv.comp_city,
      this.lhdn.getState(inv.comp_state || ''),
      inv.comp_country,
    ]);
  }

  private clientAddress(inv: InvoiceDetail): string {
    return this.joinAddr([
      inv.client_add1, inv.client_add2, inv.client_add3,
      inv.client_postcode ? `${inv.client_postcode} ${inv.client_city || ''}`.trim() : inv.client_city,
      this.lhdn.getState(inv.client_state || ''),
      inv.client_country,
    ]);
  }

  private shippingAddress(inv: InvoiceDetail): string {
    const s = (inv as any).shipping;
    if (!s) return '—';
    return this.joinAddr([
      s.add_line1, s.add_line2, s.add_line3,
      s.postcode ? `${s.postcode} ${s.city || ''}`.trim() : s.city,
      this.lhdn.getState(s.state || ''),
      s.country_code,
    ]);
  }

  private docTypeLabel(code: string): string {
    const map: Record<string, string> = {
      '01': 'INVOICE', '02': 'CREDIT NOTE', '03': 'DEBIT NOTE',
      '04': 'REFUND NOTE', '11': 'SELF-BILLED INVOICE',
    };
    return map[code] || 'INVOICE';
  }

  private statusLabel(s: string): string {
    const m: Record<string, string> = {
      draft: 'DRAFT', pending: 'PENDING APPROVAL', approved: 'APPROVED',
      submitted: 'SUBMITTED TO LHDN', validated: 'VALIDATED',
      cancelled: 'CANCELLED', rejected: 'REJECTED',
    };
    return m[s] ?? s.toUpperCase();
  }

  // ── Public API ───────────────────────────────────────────────────
  generateAndOpen(inv: InvoiceDetail): void {
    pdfMake.createPdf(this.buildDoc(inv)).open();
  }
  
  downloadPdf(inv: InvoiceDetail): void {
    pdfMake.createPdf(this.buildDoc(inv)).download(`${inv.invoice_number || 'invoice'}.pdf`);
  }

  // ── Document definition ──────────────────────────────────────────
  buildDoc(inv: InvoiceDetail): any {
    // Brand Theme Config
    const cPrimary   = '#232F38'; // Dark Slate Blue / Primary Text & th
    const cAccent    = '#872A35'; // Deep Crimson / Document Type Highlights
    const cMuted     = '#929FA8'; // Soft Slate Gray / Secondary Metadata Labels
    const cTint      = '#D9D2BF'; // Warm Linen / Lines & Zebra borders
    const cLightBg   = '#F7F8F9'; 
    const white      = '#ffffff';

    const docType   = this.docTypeLabel(inv.type_code);
    const invoiceNo = inv.invoice_number || '—';
    const payment   = (inv as any).payment;
    const paymentModeLabel = payment?.payment_mode_code
      ? this.lhdn.getPaymentMode(payment.payment_mode_code)
      : '—';
    const payTerms = payment?.payment_terms_note || '—';

    // Compact layout kv row helper
    const kv = (label: string, value: string | null | undefined): any => ({
      columns: [
        { text: label, width: 80, color: cMuted, fontSize: 7.5, bold: true },
        { text: value || '—', fontSize: 8.5, color: cPrimary },
      ],
      margin: [0, 3, 0, 3],
    });

    // Subtotal calculations row helper
    const mkTotal = (label: string, value: string, grand = false): any[] => [
      {
        text: label, alignment: 'right', fontSize: grand ? 9.5 : 8.5, bold: true,
        color: grand ? white : cPrimary,
        fillColor: grand ? cAccent : undefined,
        margin: [0, grand ? 6 : 3, 8, grand ? 6 : 3],
      },
      {
        text: value, alignment: 'right', fontSize: grand ? 9.5 : 8.5, bold: true,
        color: grand ? white : cPrimary,
        fillColor: grand ? cAccent : undefined,
        margin: [0, grand ? 6 : 3, 4, grand ? 6 : 3],
      },
    ];

    // Data Line Items Transform
    const lineRows: any[][] = (inv.lines || []).map((line: any, idx: number) => {
      const tax  = line.tax_lines?.[0];
      const disc = line.allowance_charges?.find((ac: any) => !ac.charge_indicator);
      const taxLabel  = tax ? `${this.lhdn.getTaxType(tax.tax_type_code)} (${Number(tax.tax_percent)}%)` : '—';
      const unitLabel = this.lhdn.getUom(line.unit_code || '');
      return [
        { text: String(idx + 1), style: 'td', alignment: 'center' },
        { text: line.description || '—', style: 'td' },
        { text: String(Number(line.quantity)), style: 'td', alignment: 'center' },
        { text: unitLabel || line.unit_code || '—', style: 'td', alignment: 'center' },
        { text: this.fmtAmt(line.unit_price), style: 'td', alignment: 'right' },
        { text: disc ? this.fmtAmt(disc.amount) : '—', style: 'td', alignment: 'right' },
        { text: taxLabel, style: 'td', alignment: 'center' },
        { text: this.fmtAmt(line.line_extension_amount), style: 'tdBold', alignment: 'right' },
      ];
    });

    if (!lineRows.length) {
      lineRows.push(Array(8).fill({ text: '—', style: 'td' }));
    }

    return {
      pageSize:    'A4',
      pageMargins: [40, 45, 40, 55],
      defaultStyle: { font: 'Roboto', fontSize: 9, color: cPrimary },

      content: [
        // ── Header Layout ─────────────────────────────────────
        {
          columns: [
            {
              stack: [
                { text: docType, fontSize: 24, bold: true, color: cAccent, tracking: 1 },
                { text: inv.comp_name || '—', bold: true, fontSize: 12, margin: [0, 8, 0, 3], color: cPrimary },
                { text: this.compAddress(inv), fontSize: 8.5, color: cPrimary, lineHeight: 1.4 },
              ],
              width: '*',
            },
            {
              width: 180,
              stack: [
                { text: 'DOCUMENT METADATA', fontSize: 7, color: cMuted, bold: true, margin: [0, 0, 0, 6] },
                kv('Doc ID',       invoiceNo),
                kv('Email',        inv.comp_email),
                kv('Reg. No',      inv.comp_reg_no),
                kv('Phone No',     inv.comp_phone),
                kv('TIN',          inv.comp_tin),
                inv.comp_sst ? kv('SST No', inv.comp_sst) : {},
              ],
              margin: [0, 4, 0, 0],
            },
          ],
        },

        // Structural Accent Border Line
        {
          canvas: [{ type: 'line', x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 1.5, lineColor: cAccent }],
          margin: [0, 16, 0, 12],
        },

        // Inline Status Indicator (Only appended when valid)
        ...(inv.status !== 'draft' ? [{
          text: `● ${this.statusLabel(inv.status)}`,
          alignment: 'right' as const,
          color: inv.status === 'validated' ? '#16a34a'
               : inv.status === 'cancelled' ? cMuted
               : inv.status === 'rejected'  ? '#dc2626'
               : cAccent,
          fontSize: 8, bold: true, margin: [0, 0, 0, 14],
        }] : []),

        // ── Side-by-Side Address Blocks ───────────────────────
        {
          columns: [
            {
              width: '50%',
              stack: [
                { text: 'BILL TO', fontSize: 7.5, color: cMuted, bold: true, margin: [0, 0, 0, 4] },
                { text: inv.client_name || '—', bold: true, fontSize: 10, color: cPrimary },
                inv.client_tin      ? { text: `TIN: ${inv.client_tin}`, fontSize: 8, color: cPrimary, margin: [0, 2, 0, 0] } : {},
                inv.client_reg_no   ? { text: `${inv.client_reg_type || 'Reg'}: ${inv.client_reg_no}`, fontSize: 8, color: cPrimary } : {},
                inv.client_sst      ? { text: `SST: ${inv.client_sst}`, fontSize: 8, color: cPrimary } : {},
                inv.client_phone    ? { text: `Tel: ${inv.client_phone}`, fontSize: 8.5, color: cPrimary, margin: [0, 2, 0, 0] } : {},
                inv.client_email    ? { text: inv.client_email, fontSize: 8.5, color: cMuted } : {},
                { text: this.clientAddress(inv), fontSize: 8.5, color: cPrimary, lineHeight: 1.35, margin: [0, 4, 0, 0] },
              ],
              paddingRight: 20,
            },
            {
              width: '50%',
              stack: [
                { text: 'SHIP TO', fontSize: 7.5, color: cMuted, bold: true, margin: [0, 0, 0, 4] },
                { text: (inv as any).shipping?.recipient_name || inv.client_name || '—', bold: true, fontSize: 10, color: cPrimary },
                (inv as any).shipping?.recipient_tin ? { text: `TIN: ${(inv as any).shipping.recipient_tin}`, fontSize: 8, color: cPrimary, margin: [0, 2, 0, 0] } : {},
                { text: this.shippingAddress(inv), fontSize: 8.5, color: cPrimary, lineHeight: 1.35, margin: [0, 4, 0, 0] },
              ],
            },
          ],
          margin: [0, 0, 0, 20],
        },

        // ── Operational Meta Block ──
        {
          style: 'metaTableBox',
          table: {
            widths: ['25%', '25%', '25%', '25%'],
            body: [
              [
                { text: 'ISSUE DATE', style: 'metaLabel' },
                { text: 'PAYMENT TERMS', style: 'metaLabel' },
                { text: 'CURRENCY', style: 'metaLabel' },
                { text: 'BILLING PERIOD', style: 'metaLabel' },
              ],
              [
                { text: this.fmtDate(inv.issue_date), style: 'metaValue' },
                { text: paymentModeLabel, style: 'metaValue' },
                { text: inv.currency_code || '—', style: 'metaValue' },
                { 
                  text: inv.billing_period_start 
                    ? `${this.fmtDate(inv.billing_period_start)}\n${this.fmtDate(inv.billing_period_end)}` 
                    : '—', 
                  style: 'metaValue' 
                },
              ]
            ]
          },
          layout: {
            hLineWidth: (i: number) => (i === 0 || i === 2) ? 1 : 0,
            vLineWidth: (i: number) => (i > 0 && i < 4) ? 0.5 : 0,
            hLineColor: () => cTint,
            vLineColor: () => cTint,
            fillColor: (i: number) => i === 0 ? cLightBg : undefined
          },
          margin: [0, 0, 0, 24],
        },

        // ── Itemized Line Goods Table ─────────────────────────
        {
          table: {
            headerRows: 1,
            widths: [20, '*', 30, 30, 55, 45, 60, 65],
            body: [
              [
                { text: '#',          style: 'th', alignment: 'center' },
                { text: 'DESCRIPTION', style: 'th' },
                { text: 'QTY',        style: 'th', alignment: 'center' },
                { text: 'UNIT',       style: 'th', alignment: 'center' },
                { text: 'PRICE (RM)', style: 'th', alignment: 'right' },
                { text: 'DISC (RM)',  style: 'th', alignment: 'right' },
                { text: 'TAX TYPE',   style: 'th', alignment: 'center' },
                { text: 'AMOUNT (RM)', style: 'th', alignment: 'right' },
              ],
              ...lineRows,
            ],
          },
          layout: {
            hLineWidth:  (i: number, node: any) => i === 0 || i === 1 || i === node.table.body.length ? 1 : 0.5,
            vLineWidth:  () => 0,
            hLineColor:  (i: number) => i === 0 ? cPrimary : cTint,
            fillColor:   (i: number) => i === 0 ? cPrimary : (i % 2 === 0 ? white : cLightBg),
          },
          margin: [0, 0, 0, 20],
        },

        // ── Financial Breakdown & Supporting Info ──────────────
        {
          columns: [
            {
              width: '*',
              stack: [
                // Payment parameters
                { text: 'PAYMENT DETAILS', fontSize: 7.5, bold: true, color: cMuted, margin: [0, 0, 0, 4] },
                kv('Method',    paymentModeLabel),
                kv('Ref Notes', payTerms),
                payment?.payee_account_no ? kv('Account No', payment.payee_account_no) : {},
                payment?.prepayment_ref_id ? kv('Prepay ID', payment.prepayment_ref_id) : {},
                Number(payment?.prepayment_amount) > 0 ? kv('Prepaid Balance', `RM ${this.fmtAmt(payment?.prepayment_amount)}`) : {},

                // Internal Remarks Notes
                { text: 'ADDITIONAL REMARKS', fontSize: 7.5, bold: true, color: cMuted, margin: [0, 14, 0, 4] },
                { text: inv.additional_info || '—', fontSize: 8.5, color: cPrimary, lineHeight: 1.35 },

                // LHDN Digital Pipeline Fields
                { text: 'LHDN MYINVOIS SYSTEM REGISTRY', fontSize: 7.5, bold: true, color: cMuted, margin: [0, 14, 0, 4] },
                kv('UUID Code',  inv.lhdn_uuid),
                kv('Status Flag', inv.lhdn_status),
                kv('Verified On', inv.validation_datetime ? this.fmtDate(inv.validation_datetime) : undefined),
              ],
            },
            {
              width: 210,
              stack: [
                {
                  table: {
                    widths: ['*', 80],
                    body: [
                      mkTotal('Subtotal Excluding Tax', `RM ${this.fmtAmt(inv.total_excluding_tax)}`),
                      mkTotal('Total Tax Amount',       `RM ${this.fmtAmt(inv.total_tax_amount)}`),
                      mkTotal('Total Group Discount',   Number(inv.allowance_total_amount) > 0 ? `- RM ${this.fmtAmt(inv.allowance_total_amount)}` : '—'),
                      mkTotal('Service Charges',        Number(inv.charge_total_amount) > 0 ? `RM ${this.fmtAmt(inv.charge_total_amount)}` : '—'),
                      mkTotal('Rounding Adjustment',    Number(inv.rounding_amount) !== 0 ? `RM ${this.fmtAmt(inv.rounding_amount)}` : '—'),
                      mkTotal('TOTAL PAYABLE NET',     `RM ${this.fmtAmt(inv.total_payable_amount)}`, true),
                    ],
                  },
                  layout: {
                    hLineWidth:  (i: number, node: any) => i === node.table.body.length - 1 ? 1 : 0.5,
                    vLineWidth:  () => 0,
                    hLineColor:  () => cTint,
                    fillColor:   (i: number, node: any) => i === node.table.body.length - 1 ? cAccent : undefined,
                  },
                },

                // Document Metadata Attachments Linkage Array
                ...(inv.attachments?.length > 0 ? [{
                  stack: [
                    { text: 'METADATA ATTACHMENTS', fontSize: 7.5, bold: true, color: cMuted, margin: [0, 14, 0, 4] },
                    ...(inv.attachments as any[]).map((a: any) => ({
                      text: `📎 ${a.file_name} (${a.file_size > 1048576 ? (a.file_size / 1048576).toFixed(1) + ' MB' : (a.file_size / 1024).toFixed(1) + ' KB'})`,
                      fontSize: 8, color: cPrimary, margin: [0, 2, 0, 2],
                    })),
                  ],
                }] : []),
              ],
            },
          ],
        },

        // ── Logistics Block Addendum ───────────────────────────
        ...((inv as any).shipping?.shipment_id || Number((inv as any).shipping?.freight_charge_amount) > 0 ? [{
          stack: [
            { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 0.5, lineColor: cTint }], margin: [0, 16, 0, 10] },
            { text: 'LOGISTICS & FREIGHT DETAILS', fontSize: 7.5, bold: true, color: cMuted, margin: [0, 0, 0, 4] },
            {
              columns: [
                (inv as any).shipping?.shipment_id ? kv('Shipment Tracking', (inv as any).shipping.shipment_id) : {},
                Number((inv as any).shipping?.freight_charge_amount) > 0 ? kv('Freight Charges', `RM ${this.fmtAmt((inv as any).shipping?.freight_charge_amount)}`) : {},
                (inv as any).shipping?.recipient_tin ? kv('Consignee TIN', (inv as any).shipping.recipient_tin) : {},
              ],
            },
          ],
        }] : []),

        // ── Audit Document References Crosslinks ────────────────
        ...((inv as any).document_references?.length > 0 ? [{
          stack: [
            { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 515, y2: 0, lineWidth: 0.5, lineColor: cTint }], margin: [0, 16, 0, 10] },
            { text: 'LINKED DOCUMENT REFERENCES', fontSize: 7.5, bold: true, color: cMuted, margin: [0, 0, 0, 4] },
            {
              columns: (inv as any).document_references.map((ref: any) =>
                kv(ref.ref_type.replace(/_/g, ' ').toUpperCase(), ref.ref_id)
              ),
            },
          ],
        }] : []),
      ],

      footer: (currentPage: number, pageCount: number) => ({
        columns: [
          { text: `System Generator: e-Invoice Hub  •  ${inv.comp_name || ''}`, fontSize: 7, color: cMuted, margin: [40, 0, 0, 0] },
          { text: `Page ${currentPage} of ${pageCount}`, alignment: 'right', fontSize: 7, color: cMuted, margin: [0, 0, 40, 0] },
        ],
        margin: [0, 12, 0, 0],
      }),

      styles: {
        th:        { bold: true, fontSize: 8, color: white, margin: [5, 7, 5, 7] },
        td:        { fontSize: 8.5, color: cPrimary, margin: [5, 6, 5, 6] },
        tdBold:    { fontSize: 8.5, bold: true, color: cPrimary, margin: [5, 6, 5, 6] },
        metaLabel: { fontSize: 7, color: cMuted, bold: true, alignment: 'center', margin: [0, 4, 0, 2] },
        metaValue: { fontSize: 9, color: cPrimary, bold: true, alignment: 'center', margin: [0, 2, 0, 4] },
      },
    };
  }
}