import { receivedAsInvoice, receivedStatusSuffix } from './received-documents.service';

/** A received e-Invoice printed like one of the company's own, stamped by status. */
describe('receivedAsInvoice', () => {
  const party = (name: string, tin: string) => ({ name, tin, registration: '202001000001', registrationType: 'BRN', sst: null,
    address: '1 Jalan A, 50000 Kuala Lumpur', phone: '0123456789', email: 'a@b.my', msic: null, activity: null });
  const doc = (over: any = {}) => ({
    id: 1, uuid: 'U1', long_id: 'L1', internal_id: 'INV-1', type_name: 'Invoice', supplier_name: 'Seller', supplier_tin: 'C1',
    total: 106, issued_at: null, validated_at: '2026-12-01T00:00:00Z', status: 'Valid', reject_requested_at: null, reject_reason: null,
    reject_closes_at: null, can_reject: false, format: 'json', validation_link: 'https://x/U1/share/L1', raw_fetched_at: null,
    details: {
      number: 'INV-1', typeCode: '01', typeName: 'Invoice', issueDate: '2026-12-01', issueTime: '00:00:00Z', currency: 'MYR',
      exchangeRate: null, reference: null, supplier: party('Seller Sdn Bhd', 'C1'), buyer: party('Buyer Sdn Bhd', 'C2'),
      lines: [{ no: '1', description: 'Apple', classification: '022', quantity: 2, unit: 'C62', unitPrice: 50, discount: null,
        subtotal: 100, taxType: '02', taxTypeName: 'Service Tax', taxRate: 6, taxAmount: 6 }],
      taxes: [], totals: { subtotal: 100, excludingTax: 100, tax: 6, includingTax: 106, discount: null, charges: null, rounding: null, payable: 106 },
      paymentMode: null, paymentTerms: null, signed: false,
    },
    ...over,
  });

  it('puts the supplier as issuer and the buyer as the other party', () => {
    const inv: any = receivedAsInvoice(doc() as any);
    expect(inv.comp_name).toBe('Seller Sdn Bhd');
    expect(inv.client_name).toBe('Buyer Sdn Bhd');
    expect(inv.status).toBe('validated');
    expect(inv.lines[0].tax_lines[0]).toEqual({ tax_type_code: '02', tax_percent: 6, tax_amount: 6 });
    expect(inv.total_payable_amount).toBe(106);
  });

  it('a self-billed document is issued by the buyer', () => {
    const d = doc(); d.details.typeCode = '11';
    const inv: any = receivedAsInvoice(d as any);
    expect(inv.comp_name).toBe('Buyer Sdn Bhd');
    expect(inv.is_self_billed).toBe(true);
  });

  it('a cancelled or invalid copy is marked as such', () => {
    expect((receivedAsInvoice(doc({ status: 'Cancelled' }) as any) as any).status).toBe('cancelled');
    expect(receivedStatusSuffix({ status: 'Cancelled' })).toBe('_CANCELLED');
    expect(receivedStatusSuffix({ status: 'Invalid' })).toBe('_INVALID');
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3600e3).toISOString();
    expect(receivedStatusSuffix({ status: 'Valid', validated_at: hoursAgo(5), reject_requested_at: hoursAgo(2) })).toBe('_REJECTION-REQUESTED');
    // After 72 hours the request has lapsed: the document is simply valid.
    expect(receivedStatusSuffix({ status: 'Valid', validated_at: hoursAgo(100), reject_requested_at: hoursAgo(98) })).toBe('');
    expect(receivedStatusSuffix({ status: 'Valid' })).toBe('');
  });
});
