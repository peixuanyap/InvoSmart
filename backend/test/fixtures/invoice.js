// backend/test/fixtures/invoice.js
// A complete, valid invoice record in the shape getInvoiceByIdService returns
// (comp_* / client_* columns, lines, tax lines). Tests start from this and
// override only the fields they care about.

const pad = (n) => String(n).padStart(2, "0");

/** HH:MM:SS of a Date in the process's local timezone. */
const localTime = (d) =>
  `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

export const makeInvoice = (overrides = {}) => {
  // Issued a minute ago, so the 72-hour / no-future-date rule passes.
  const issued = new Date(Date.now() - 60 * 1000);

  return {
    invoice_number: "INV-0001",
    type_code: "01",
    issue_date: issued,
    issue_time: localTime(issued),
    currency_code: "MYR",
    tax_currency_code: "MYR",
    version: "1.0",
    is_consolidated: false,

    comp_name: "InvoSmart Test Sdn Bhd",
    comp_tin: "C25845632020",
    comp_reg_type: "BRN",
    comp_reg_no: "202001234567",
    comp_sst: "A01-2301-32000060",
    comp_ttx: "NA",
    comp_msic_code: "46510",
    comp_msic_description: "Wholesale of computer hardware",
    comp_phone: "+60123456789",
    comp_email: "billing@invosmart.test",
    comp_add1: "Lot 66, Bangunan Merdeka",
    comp_add2: "Persiaran Jaya",
    comp_add3: "",
    comp_city: "Kuala Lumpur",
    comp_state: "14",
    comp_postcode: "50480",
    comp_country: "MYS",

    client_category: "company",
    client_name: "Buyer Trading Sdn Bhd",
    client_tin: "C20880050010",
    client_reg_type: "BRN",
    client_reg_no: "201901234567",
    client_sst: "NA",
    client_ttx: "NA",
    client_phone: "03-1234 5678",
    client_email: "ap@buyer.test",
    client_add1: "No. 1, Jalan Ampang",
    client_add2: "",
    client_add3: "",
    client_city: "Kuala Lumpur",
    client_state: "14",
    client_postcode: "50450",
    client_country: "MYS",

    lines: [
      {
        line_number: 1,
        description: "Laptop",
        quantity: 2,
        unit_price: 1500,
        line_extension_amount: 3000,
        classification_code: "022",
        unit_code: "C62",
        tax_lines: [
          {
            tax_type_code: "02",
            tax_percent: 8,
            taxable_amount: 3000,
            tax_amount: 240,
          },
        ],
      },
      {
        line_number: 2,
        description: "Installation service",
        quantity: 1,
        unit_price: 200,
        line_extension_amount: 200,
        classification_code: "022",
        tax_lines: [
          {
            tax_type_code: "E",
            tax_percent: 0,
            taxable_amount: 200,
            tax_amount: 0,
            tax_exemption_reason: "Exempt service",
          },
        ],
      },
    ],

    total_excluding_tax: 3200,
    total_tax_amount: 240,
    total_including_tax: 3440,
    total_payable_amount: 3440,

    ...overrides,
  };
};
