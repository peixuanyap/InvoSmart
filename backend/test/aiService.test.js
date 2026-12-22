import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toInvoiceDraft, toConsolidationRow, classifyItems, extractReceipt, summariseLlm, getLlmOptions } from '../src/services/aiService.js';

// A trimmed /extract?page=true response from the ai-service. Names and
// numbers are placeholders.
const ai = () => ({
  accepted: true,
  extraction_id: 'abc123',
  fields: {
    supplier_name: { value: 'Kedai Maju Sdn Bhd', confidence: 92, source: 'position', candidates: [] },
    supplier_address: { value: '12 Jalan Contoh, 47300 Petaling Jaya, Selangor', confidence: 80, source: 'anchor', candidates: [] },
    buyer_name: { value: 'Pelanggan Satu', confidence: 80, source: 'anchor', candidates: [] },
    buyer_phone: { value: '0123456789', confidence: 82, source: 'anchor', candidates: [] },
    buyer_address: { value: '8 Jalan Lain, 50450 Kuala Lumpur', confidence: 82, source: 'anchor', candidates: [] },
    shipping_name: { value: 'Gudang Pelanggan', confidence: 80, source: 'anchor', candidates: [] },
    shipping_address: { value: 'Lot 7, Jalan Industri 2, 81100 Johor Bahru, Johor', confidence: 82, source: 'anchor', candidates: [] },
    invoice_number: { value: 'INV-77', confidence: 90, source: 'anchor', candidates: [] },
    issue_date: { value: '2026-11-14', confidence: 90, source: 'anchor', candidates: [] },
    total_payable: { value: '5.00', confidence: 96, source: 'printed', candidates: [] },
  },
  items: [{ description: 'MILO', quantity: 1, unit_price: 5, classification_code: '022', confidence: 92 }],
  summary: { total_payable: 5, subtotal: 5 },
  addresses: {
    supplier: { lines: ['12 Jalan Contoh', '47300 Petaling Jaya', 'Selangor'], postcode: '47300', city: 'Petaling Jaya',
                state: 'Selangor', state_code: '10', state_from: 'printed', country: 'Malaysia', country_code: 'MYS' },
    buyer: { lines: ['8 Jalan Lain', '50450 Kuala Lumpur'], postcode: '50450', city: 'Kuala Lumpur',
             state: 'Wilayah Persekutuan Kuala Lumpur', state_code: '14', state_from: 'printed', country: 'Malaysia', country_code: 'MYS' },
    shipping: { lines: ['Lot 7', 'Jalan Industri 2', '81100 Johor Bahru', 'Johor'], postcode: '81100', city: 'Johor Bahru',
                state: 'Johor', state_code: '01', state_from: 'printed', country: 'Malaysia', country_code: 'MYS' },
  },
  page: {
    image: 'data:image/jpeg;base64,AAAA', image_scale: 1, width: 800, height: 600,
    words: [['INV-77', 500, 40, 560, 52], ['MILO', 40, 300, 80, 312], ['1', 430, 300, 436, 312]],
    field_words: { invoice_number: [0] },
    item_words: [{ description: [1], quantity: [2] }],
  },
});

test('the draft carries the page, the word ids and the extraction id for the review screen', () => {
  const d = toInvoiceDraft(ai());
  assert.equal(d.extractionId, 'abc123');
  assert.equal(d.page.words.length, 3);
  assert.equal(d.page.imageScale, 1);
  const inv = d.review.find((r) => r.key === 'invoice_number');
  assert.deepEqual(inv.words, [0]);
  assert.deepEqual(d.review.find((r) => r.key === 'supplier_name').words, []);   // read, but no box sent
  assert.deepEqual(d.draft.items[0].words, { description: [1], quantity: [2] });
});

test('new review fields: phones, addresses and the shipping block', () => {
  const keys = toInvoiceDraft(ai()).review.map((r) => r.key);
  for (const k of ['supplier_phone', 'supplier_address', 'buyer_phone', 'buyer_address', 'shipping_name', 'shipping_address'])
    assert.ok(keys.includes(k), k);
});

test("the customer's TIN, registration and SST, and the payment method, reach the review and the parties", () => {
  const a = ai();
  Object.assign(a.fields, {
    buyer_tin: { value: 'C00000000611', confidence: 90, source: 'anchor', candidates: ['C00000000611'] },
    buyer_registration_no: { value: '202600000611', confidence: 90, source: 'anchor', candidates: [] },
    buyer_sst: { value: null, confidence: 0, source: 'anchor', candidates: [] },
    payment_mode: { value: '03', confidence: 88, source: 'anchor', candidates: ['03'] },
  });
  a.page.field_words.buyer_tin = [2];
  const d = toInvoiceDraft(a);
  const keys = d.review.map((r) => r.key);
  for (const k of ['buyer_tin', 'buyer_registration_no', 'buyer_sst', 'payment_mode']) assert.ok(keys.includes(k), k);
  assert.deepEqual(d.review.find((r) => r.key === 'buyer_tin').words, [2]);
  assert.equal(d.review.find((r) => r.key === 'payment_mode').value, '03');
  assert.equal(d.parties.buyerTin, 'C00000000611');
  assert.equal(d.parties.buyerRegNo, '202600000611');
  assert.equal(d.parties.buyerSst, null);
  assert.equal(d.draft.paymentMode, '03');
  // An older ai-service without them: empty, not an error.
  assert.equal(toInvoiceDraft(ai()).parties.buyerTin, null);
});

test('discount, service charge and rounding are on the review screen', () => {
  const a = ai();
  Object.assign(a.fields, {
    charge_amount: { value: '7.87', confidence: 85, source: 'anchor', candidates: [] },
    rounding_amount: { value: '-0.02', confidence: 90, source: 'anchor', candidates: [] },
  });
  const review = toInvoiceDraft(a).review;
  const keys = review.map((r) => r.key);
  for (const k of ['discount_amount', 'charge_amount', 'rounding_amount']) assert.ok(keys.includes(k), k);
  // In bill order: after the subtotal, before the tax.
  assert.ok(keys.indexOf('subtotal') < keys.indexOf('charge_amount') && keys.indexOf('rounding_amount') < keys.indexOf('tax_rate'));
  assert.equal(review.find((r) => r.key === 'charge_amount').label, 'Service charge');
  assert.equal(review.find((r) => r.key === 'rounding_amount').value, '-0.02');
});

test('a service charge keeps its printed name as the reason', () => {
  const a = ai();
  a.summary = { ...(a.summary || {}), charge_amount: 7.87, charge_label: 'Service Charge@10% RM', rounding_amount: -0.02 };
  const d = toInvoiceDraft(a).draft;
  assert.equal(d.chargeAmount, 7.87);
  assert.equal(d.chargeReason, 'Service Charge 10%');
  assert.equal(d.roundingEnabled, true);
  a.summary = { ...a.summary, charge_amount: 0, charge_label: null };
  assert.equal(toInvoiceDraft(a).draft.chargeReason, null);
});

test('addresses are split into what the client and shipping forms hold', () => {
  const d = toInvoiceDraft(ai());
  assert.deepEqual(d.parties.buyerAddress,
    { line1: '8 Jalan Lain', line2: '', line3: '', postcode: '50450', city: 'Kuala Lumpur', stateCode: '14',
      stateFrom: 'printed', countryCode: 'MYS' });
  assert.equal(d.parties.buyerPhone, '0123456789');
  assert.equal(d.parties.supplierAddress.stateCode, '10');
  assert.deepEqual(d.draft.shipping.address,
    { line1: 'Lot 7', line2: 'Jalan Industri 2', line3: '', postcode: '81100', city: 'Johor Bahru', stateCode: '01',
      stateFrom: 'printed', countryCode: 'MYS' });
  assert.equal(d.draft.shipping.name, 'Gudang Pelanggan');
});

test('an older ai-service response without page or addresses still maps', () => {
  const old = ai();
  delete old.page; delete old.addresses; delete old.extraction_id;
  const d = toInvoiceDraft(old);
  assert.equal(d.page, null);
  assert.equal(d.extractionId, null);
  assert.equal(d.parties.buyerAddress, null);
  assert.equal(d.draft.shipping.address, null);
  assert.deepEqual(d.review.find((r) => r.key === 'invoice_number').words, []);
});

test('consolidation rows are unchanged', () => {
  const r = toConsolidationRow(ai());
  assert.equal(r.row.refFrom, 'INV-77');
  assert.equal(r.row.entryDate, '2026-11-14');
});

test('classify-batch sends every line once and passes the LLM report through', async () => {
  const realFetch = globalThis.fetch;
  let sent;
  globalThis.fetch = async (url, init) => {
    sent = { url: String(url), body: JSON.parse(init.body) };
    return new Response(JSON.stringify({ items: [{ code: '022', source: 'llm' }], llm: { used: true, asked: 1 } }),
      { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const out = await classifyItems({ items: [{ description: 'Prototype', extra: 'x' }], supplierName: 'Saldo Apps' });
    assert.ok(sent.url.endsWith('/classify/batch'));
    assert.deepEqual(sent.body, { items: [{ description: 'Prototype' }], supplier_name: 'Saldo Apps', context: null, use_llm: true });
    assert.equal(out.items[0].source, 'llm');
    assert.equal(out.llm.used, true);
  } finally { globalThis.fetch = realFetch; }
});

// ── The LLM switch on the upload page ──────────────────────────────────────
const withFetch = async (reply, fn) => {
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push(String(url));
    return new Response(JSON.stringify(reply), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try { await fn(seen); } finally { globalThis.fetch = realFetch; }
};

test('the chosen LLM is passed to the ai-service; an unknown one is not', async () => {
  await withFetch({ accepted: true }, async (seen) => {
    await extractReceipt(Buffer.from('x'), 'image/png', 'r.png', { page: true, llm: 'gemini' });
    await extractReceipt(Buffer.from('x'), 'image/png', 'r.png', { llm: 'chatgpt' });
    await extractReceipt(Buffer.from('x'), 'image/png', 'r.png', {});
    assert.match(seen[0], /\/extract\?.*llm=gemini/);
    assert.doesNotMatch(seen[1], /llm=/);
    assert.doesNotMatch(seen[2], /llm=/);
  });
});

test('the LLM options come from the ai-service', async () => {
  await withFetch({ default: 'off', options: [{ id: 'off', available: true }] }, async (seen) => {
    const o = await getLlmOptions();
    assert.ok(seen[0].endsWith('/llm/options'));
    assert.equal(o.default, 'off');
  });
});

test('the review gets a short LLM summary: field names and reasons only', () => {
  const s = summariseLlm({
    choice: 'gemini', used: true, provider: 'gemini', model: 'model-b', ms: 2100,
    filled: [{ field: 'buyer_name', value: 'X' }], replaced: [{ field: 'issue_date', rules: 'a', llm: 'b' }],
    agree: ['invoice_number'], disagree: [{ field: 'total_payable' }], rejected: [{ field: 'tin', value: 'secret' }],
  });
  assert.deepEqual(s, { choice: 'gemini', used: true, provider: 'gemini', model: 'model-b', ms: 2100,
    filled: ['buyer_name'], replaced: ['issue_date'], agreed: ['invoice_number'], skipped: null, error: null });
  assert.deepEqual(summariseLlm({ used: false, choice: 'off' }).choice, 'off');
  assert.equal(summariseLlm(undefined), null);
  assert.equal(toInvoiceDraft({ ...ai(), llm: { used: false, choice: 'ollama', error: 'Ollama not reachable' } }).llm.error, 'Ollama not reachable');
});


test('toConsolidationRow: no tax line printed — tax 0 is as sure as the totals, not 0 %', () => {
  const r = toConsolidationRow({
    fields: { total_tax_amount: { value: null, confidence: 0 }, total_excluding_tax: { value: '90.86', confidence: 70 } },
    summary: { tax_lines: [], total_tax_amount: null, total_excluding_tax: 90.86, total_payable: 90.85,
               rounding_amount: -0.01, confidence: { total_tax_amount: 70 } },
  });
  assert.equal(r.row.taxAmount, 0);
  assert.equal(r.row.amountExcl, 90.86);
  assert.equal(r.confidence.taxAmount, 70);
});
