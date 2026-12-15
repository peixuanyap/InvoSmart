import pool from "../config/db.js";

const snapAddress = (client) => ({
  add_line1: client.add_line1 ?? null,
  add_line2: client.add_line2 ?? null,
  add_line3: client.add_line3 ?? null,
  city: client.city ?? null,
  state: client.state ?? null,
  postcode: client.postcode ?? null,
  country: client.country ?? null,
});

export const getInvoicesByCompanyService = async (
  companyId,
  {
    search = "",
    status = "",
    typeCode = "",
    page = 1,
    limit = 20,
    unapprovedOnly = false,
    createdByMe = null,
    includeSelfBilled = false,
  } = {},
) => {
  const offset = (page - 1) * limit;
  const params = [companyId];
  let where = "WHERE i.company_id = $1";

  if (status) {
    params.push(status);
    where += ` AND i.status = $${params.length}`;
  }
  if (typeCode) {
    // typeCode may be a comma list. includeSelfBilled adds each kind's
    // self-billed twin, so a self-billed invoice shows under Invoices, a
    // self-billed credit note under Credit Notes, and so on.
    const SELF_BILLED = { "01": "11", "02": "12", "03": "13", "04": "14" };
    const codes = String(typeCode).split(",").map((c) => c.trim()).filter(Boolean);
    if (includeSelfBilled) codes.push(...codes.map((c) => SELF_BILLED[c]).filter(Boolean));
    params.push(codes);
    where += ` AND i.type_code = ANY($${params.length}::text[])`;
  }
  if (unapprovedOnly) {
    where += ` AND i.approved_by IS NULL`;
  }
  if (createdByMe) {
    params.push(createdByMe);
    where += ` AND i.created_by = $${params.length}`;
  }

  // Drafts are private — never appear in public lists.
  // My Invoices (createdByMe) is the only place drafts are visible.
  if (!createdByMe) {
    where += ` AND i.status != 'draft'`;
  }
  if (search) {
    params.push(`%${search}%`);
    where += ` AND (
            i.invoice_number ILIKE $${params.length}
            OR c.name        ILIKE $${params.length}
            OR i.lhdn_uuid   ILIKE $${params.length}
            OR i.reference_no ILIKE $${params.length}
            OR u.name        ILIKE $${params.length}
        )`;
  }

  const countRes = await pool.query(
    `SELECT COUNT(*) FROM invoices i
         LEFT JOIN clients c ON c.id = i.client_id
         LEFT JOIN users   u ON u.id = i.created_by
         ${where}`,
    params,
  );
  const total = parseInt(countRes.rows[0].count, 10);

  params.push(limit, offset);
  const res = await pool.query(
    `SELECT
            i.id, i.invoice_number, i.type_code, i.status, i.lhdn_status,
            i.issue_date, i.issue_time, i.currency_code, i.currency_exchange_rate,
            i.total_payable_amount,
            i.total_tax_amount, i.is_self_billed, i.is_consolidated,
            i.lhdn_uuid, i.created_at, i.updated_at, i.pending_since, i.approved_at,
            i.created_by, i.lhdn_rejection_requested_at, i.validation_datetime,
            c.id AS client_id, c.name AS client_name, c.tin AS client_tin,
            u.name AS created_by_name,
            a.name AS approved_by_name,
            -- Credit / debit / refund notes: the number of the invoice they correct
            oi.invoice_number AS original_invoice_number
         FROM invoices i
         LEFT JOIN clients c ON c.id = i.client_id
         LEFT JOIN users   u ON u.id = i.created_by
         LEFT JOIN users   a ON a.id = i.approved_by
         LEFT JOIN invoices oi ON oi.id = i.original_invoice_id AND oi.company_id = i.company_id
         ${where}
         ORDER BY i.issue_date DESC, i.created_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
    params,
  );

  return { invoices: res.rows, total, page, limit };
};

export const getInvoiceByIdService = async (id, companyId) => {
  const inv = await pool.query(
    `SELECT i.*,
                c.name AS client_name, c.tin AS client_tin,
                c.tin_validated AS client_tin_validated,
                c.tin_validation_message AS client_tin_message,
                c.category AS client_category,
                c.registration_type AS client_reg_type,
                c.registration_no  AS client_reg_no,
                c.sst AS client_sst, c.phone AS client_phone,
                c.email AS client_email,
                c.msic_code AS client_msic_code,
                ca.add_line1 AS client_add1, ca.add_line2 AS client_add2,
                ca.add_line3 AS client_add3, ca.city AS client_city,
                ca.state AS client_state, ca.postcode AS client_postcode,
                ca.country AS client_country,
                co.name AS comp_name, co.tin AS comp_tin,
                co.registration_type AS comp_reg_type,
                co.registration_no AS comp_reg_no,
                co.sst AS comp_sst, co.phone AS comp_phone,
                co.email AS comp_email,
                coa.add_line1 AS comp_add1, coa.add_line2 AS comp_add2,
                coa.add_line3 AS comp_add3, coa.city AS comp_city,
                coa.state AS comp_state, coa.postcode AS comp_postcode,
                coa.country AS comp_country,
                uc.name AS created_by_name,
                ua.name AS approved_by_name,
                -- The original's own number is what BillingReference carries on
                -- a credit/debit/refund note, not our database id.
                oi.invoice_number AS original_invoice_number,
                oi.lhdn_uuid AS original_lhdn_uuid,
                oi.is_consolidated AS original_is_consolidated
         FROM invoices i
         LEFT JOIN clients c ON c.id = i.client_id
         LEFT JOIN invoices oi ON oi.id = i.original_invoice_id AND oi.company_id = i.company_id
         LEFT JOIN addresses ca ON ca.id = c.address_id
         LEFT JOIN companies co ON co.id = i.company_id
         LEFT JOIN addresses coa ON coa.id = co.address_id
         LEFT JOIN users uc ON uc.id = i.created_by
         LEFT JOIN users ua ON ua.id = i.approved_by
         WHERE i.id = $1 AND i.company_id = $2`,
    [id, companyId],
  );
  if (!inv.rows[0]) return null;

  const invoice = inv.rows[0];

  const [lines, shipping, payment, docRefs] = await Promise.all([
    // lines + their allowances + their tax lines
    pool.query(
      `SELECT l.*,
                    json_agg(DISTINCT jsonb_build_object(
                        'id', ac.id, 'charge_indicator', ac.charge_indicator,
                        'reason', ac.reason, 'amount', ac.amount,
                        'multiplier_factor', ac.multiplier_factor
                    )) FILTER (WHERE ac.id IS NOT NULL) AS allowance_charges,
                    json_agg(DISTINCT jsonb_build_object(
                        'id', tl.id, 'tax_type_code', tl.tax_type_code,
                        'taxable_amount', tl.taxable_amount,
                        'tax_amount', tl.tax_amount, 'tax_percent', tl.tax_percent,
                        'tax_exemption_reason', tl.tax_exemption_reason
                    )) FILTER (WHERE tl.id IS NOT NULL) AS tax_lines
             FROM invoice_lines l
             LEFT JOIN invoice_allowance_charges ac ON ac.invoice_line_id = l.id
             LEFT JOIN invoice_tax_lines tl ON tl.invoice_line_id = l.id
             WHERE l.invoice_id = $1
             GROUP BY l.id
             ORDER BY l.line_number`,
      [id],
    ),
    pool.query(`SELECT * FROM invoice_shipping WHERE invoice_id = $1 LIMIT 1`, [
      id,
    ]),
    pool.query(`SELECT * FROM invoice_payment WHERE invoice_id = $1 LIMIT 1`, [
      id,
    ]),
    pool.query(
      `SELECT * FROM invoice_document_references WHERE invoice_id = $1
             ORDER BY id`,
      [id],
    ),
  ]);

  // Doc-level allowances & taxes
  const [docAllowances, docTaxLines, attachments] = await Promise.all([
    pool.query(
      `SELECT * FROM invoice_allowance_charges
             WHERE invoice_id = $1 AND invoice_line_id IS NULL`,
      [id],
    ),
    pool.query(
      `SELECT * FROM invoice_tax_lines
             WHERE invoice_id = $1 AND invoice_line_id IS NULL`,
      [id],
    ),
    pool.query(
      `SELECT id, file_name, file_size, mime_type, created_at
             FROM invoice_attachments WHERE invoice_id = $1 ORDER BY id`,
      [id],
      // Note: file_data (base64) excluded from list — fetch individually on download
    ),
  ]);

  return {
    ...invoice,
    // A note refers to its original by the original's UUID as it is now, not
    // as copied when the note was first saved (empty if the original had none
    // yet, stale if it was later resubmitted).
    original_invoice_uuid: invoice.original_lhdn_uuid || invoice.original_invoice_uuid || null,
    lines: lines.rows,
    shipping: shipping.rows[0] ?? null,
    payment: payment.rows[0] ?? null,
    document_references: docRefs.rows,
    doc_allowance_charges: docAllowances.rows,
    doc_tax_lines: docTaxLines.rows,
    attachments: attachments.rows,
  };
};

export const createInvoiceService = async (
  data,
  companyId,
  userId,
  initialStatus = "draft",
) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    const {
      clientId,
      invoiceNumber,
      referenceNo,
      typeCode = "01",
      issueDate,
      currency = "MYR",
      exchangeRate = 1,
      billingPeriodStart,
      billingPeriodEnd,
      billingFrequency,
      description,
      taxOption = "exclusive",
      incoterms,
      additionalInfo = null,
      // Totals
      totalExcludingTax,
      totalTaxAmount,
      totalIncludingTax,
      allowanceTotalAmount = 0,
      chargeTotalAmount = 0,
      roundingAmount = 0,
      totalPayableAmount,
      // Sub-objects
      items = [],
      shipping = null,
      payment = null,
      chargeAmount = 0,
      chargeReason = "",
      discountAmount = 0,
      discountReason = "",
      // Doc refs
      customFormNo,
      customK2FormNo,
      // Original invoice for CN/DN/RN
      originalInvoiceId = null,
      originalInvoiceUuid = null,
      // Pre-approved (admin creating directly)
      approvedBy = null,
      // Payment terms array
      terms = [],
      // Attachments (base64)
      attachments = [],
    } = data;

    const isSelfBilled = ["11", "12", "13", "14"].includes(typeCode);
    const isConsolidated = data.isConsolidated ?? false;
    // Version is determined by the MyInvois SDK target, not the document type.
    // Update this constant when LHDN releases a new SDK version.
    const version = data.version || "1.0";

    // ── 1. Insert master invoice ────────────────────────────────────────
    const invRes = await client.query(
      `INSERT INTO invoices (
                company_id, client_id, invoice_number, reference_no,
                type_code, version, is_self_billed, is_consolidated,
                issue_date, issue_time,
                currency_code, tax_currency_code, currency_exchange_rate,
                billing_period_start, billing_period_end, billing_frequency,
                description, tax_option, incoterms, additional_info,
                total_excluding_tax, total_tax_amount, total_including_tax,
                allowance_total_amount, charge_total_amount,
                rounding_amount, total_payable_amount,
                status, created_by, approved_by,
                original_invoice_id, original_invoice_uuid,
                self_billed_reason, consolidation_batch_id
            ) VALUES (
                $1,$2,$3,$4,$5,$6,$7,$8,$9,
                (NOW() AT TIME ZONE 'Asia/Kuala_Lumpur')::time,   -- Malaysian clock time
                $10,$10,$11,$12,$13,$14,$15,$16,$17,$18,
                $19,$20,$21,$22,$23,$24,$25,
                $26,$27,$28,$29,$30,$31,$32
            ) RETURNING *`,
      [
        companyId,
        clientId,
        invoiceNumber,
        referenceNo || null,
        typeCode,
        version,
        isSelfBilled,
        isConsolidated,
        issueDate,
        currency,
        exchangeRate,
        billingPeriodStart || null,
        billingPeriodEnd || null,
        billingFrequency || null,
        description || null,
        taxOption,
        incoterms || null,
        additionalInfo || null,
        totalExcludingTax,
        totalTaxAmount,
        totalIncludingTax,
        allowanceTotalAmount,
        chargeTotalAmount,
        roundingAmount,
        totalPayableAmount,
        initialStatus,
        userId,
        approvedBy || null,
        originalInvoiceId || null,
        originalInvoiceUuid || null,
        isSelfBilled ? data.selfBilledReason || null : null,
        data.consolidationBatchId || null,
      ],
    );
    const invoice = invRes.rows[0];
    const invoiceId = invoice.id;

    // ── 2. Document-level allowance/charge (discount + service charge) ──
    if (Number(discountAmount) > 0) {
      await client.query(
        `INSERT INTO invoice_allowance_charges
                 (invoice_id, charge_indicator, reason, amount)
                 VALUES ($1, false, $2, $3)`,
        [invoiceId, discountReason || null, discountAmount],
      );
    }
    if (Number(chargeAmount) > 0) {
      await client.query(
        `INSERT INTO invoice_allowance_charges
                 (invoice_id, charge_indicator, reason, amount)
                 VALUES ($1, true, $2, $3)`,
        [invoiceId, chargeReason || null, chargeAmount],
      );
    }

    // ── 3. Line items ───────────────────────────────────────────────────
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      // The controller recalculates every line (invoiceCalc.js) and passes the
      // line amount; fall back to quantity x price for callers that do not.
      const lineExt = (
        it.lineExtensionAmount != null
          ? Number(it.lineExtensionAmount)
          : Number(it.quantity) * Number(it.unitPrice)
      ).toFixed(2);

      const lineRes = await client.query(
        `INSERT INTO invoice_lines (
                    invoice_id, line_number, description,
                    classification_code, ptc_code,
                    quantity, unit_code, unit_price,
                    line_extension_amount, origin_country_code
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [
          invoiceId,
          i + 1,
          it.itemName,
          it.classifCode || null,
          it.ptcCode || null,
          it.quantity,
          it.uom || "C62",
          it.unitPrice,
          lineExt,
          it.originCountryCode || "MYS",
        ],
      );
      const lineId = lineRes.rows[0].id;

      // Line-level discount
      if (Number(it.discount) > 0) {
        await client.query(
          `INSERT INTO invoice_allowance_charges
                     (invoice_line_id, charge_indicator, reason, amount, multiplier_factor)
                     VALUES ($1, false, $2, $3, $4)`,
          [lineId, it.discountReason || null, it.discount, 0],
        );
      }

      // Line-level tax
      const taxBase = Number(lineExt) - Number(it.discount || 0);
      // A consolidated line carries the tax actually charged on its receipts,
      // which can differ by rounding from a recomputation over the range.
      const taxAmt =
        it.taxType === "E"
          ? 0
          : it.taxAmount != null && it.taxAmount !== ""
            ? Number(it.taxAmount)
            : (taxBase * Number(it.taxPercent || 0)) / 100;
      await client.query(
        `INSERT INTO invoice_tax_lines (
                    invoice_line_id, tax_type_code,
                    taxable_amount, tax_amount, tax_percent,
                    tax_exemption_reason
                ) VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          lineId,
          it.taxType || "01",
          taxAmt === 0 && it.taxType === "E" ? 0 : taxBase,
          taxAmt,
          it.taxPercent || 0,
          it.taxType === "E" ? it.taxExemptionReason || null : null,
        ],
      );
    }

    // ── 4. Doc-level tax summary (aggregated by tax type) ───────────────
    // Group line taxes → one summary row per tax type code
    const taxSummary = await client.query(
      `SELECT tl.tax_type_code,
                    SUM(tl.taxable_amount) AS total_taxable,
                    SUM(tl.tax_amount)     AS total_tax
             FROM invoice_tax_lines tl
             JOIN invoice_lines l ON l.id = tl.invoice_line_id
             WHERE l.invoice_id = $1
             GROUP BY tl.tax_type_code`,
      [invoiceId],
    );
    for (const row of taxSummary.rows) {
      await client.query(
        `INSERT INTO invoice_tax_lines
                 (invoice_id, tax_type_code, taxable_amount, tax_amount)
                 VALUES ($1,$2,$3,$4)`,
        [invoiceId, row.tax_type_code, row.total_taxable, row.total_tax],
      );
    }

    // ── 5. Shipping ─────────────────────────────────────────────────────
    if (shipping?.recipientName || shipping?.shipmentId || shipping?.addLine1) {
      await client.query(
        `INSERT INTO invoice_shipping (
                    invoice_id, recipient_name, recipient_tin, recipient_brn,
                    add_line1, add_line2, add_line3, city, state, postcode, country_code,
                    shipment_id, freight_charge_amount, freight_charge_reason
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [
          invoiceId,
          shipping.recipientName || null,
          shipping.recipientTin || null,
          shipping.recipientBrn || null,

          shipping.addLine1 || null,
          shipping.addLine2 || null,
          shipping.addLine3 || null,
          shipping.city || null,
          shipping.state || null,
          shipping.postcode || null,
          shipping.countryCode || "MYS",
          shipping.shipmentId || null,
          Number(shipping.freightCharge) || 0,
          shipping.freightChargeReason || null,
        ],
      );
    }
    if (payment?.paymentModeCode || payment?.prepaymentRefId) {
      let termNote =
        payment.paymentTermType === "net"
          ? `Net ${payment.paymentDays || 30} days`
          : payment.paymentTermType === "cod"
            ? "Cash on delivery"
            : payment.paymentTermType === "eom"
              ? "End of month"
              : payment.paymentTermNote || null;

      if (terms.length > 0) {
        termNote =
          terms.length > 1
            ? JSON.stringify(terms) // multiple terms stored as JSON note
            : terms[0].termType === "net"
              ? `Net ${terms[0].days || 30} days`
              : terms[0].termType === "cod"
                ? "Cash on delivery"
                : terms[0].termType === "eom"
                  ? "End of month"
                  : terms[0].description || termNote;
      }
      await client.query(
        `INSERT INTO invoice_payment (
                    invoice_id, payment_mode_code, payee_account_no,
                    payment_terms_note,
                    prepayment_ref_id, prepayment_amount,
                    prepayment_date, prepayment_time,
                    billing_reference_no
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          invoiceId,
          payment.paymentModeCode || null,
          payment.payeeAccountNo || null,
          termNote,
          payment.prepaymentRefId || null,
          Number(payment.prepaidAmount) || 0,
          payment.prepaidDate || null,
          null,
          payment.billingReferenceNo || null,
        ],
      );
    }

    // ── 7. Document references ──────────────────────────────────────────
    const docRefs = [];

    if (customFormNo) {
      docRefs.push({
        ref_type: "customs_import",
        ref_id: customFormNo,
        document_type: "CustomsImportForm",
      });
    }
    if (customK2FormNo) {
      docRefs.push({
        ref_type: "k2",
        ref_id: customK2FormNo,
        document_type: "K2",
      });
    }
    if (incoterms) {
      docRefs.push({
        ref_type: "incoterms",
        ref_id: incoterms,
        document_type: null,
      });
    }
    if (data.ftaName) {
      docRefs.push({
        ref_type: "fta",
        ref_id: "FTA",
        document_type: "FreeTradeAgreement",
        description: data.ftaName,
      });
    }
    // BillingReference for CN/DN/RN
    if (originalInvoiceId) {
      docRefs.push({
        ref_type: "billing",
        ref_id: data.originalInvoiceNumber || "",
        ref_uuid: originalInvoiceUuid || null,
        document_type: null,
      });
    }

    for (const ref of docRefs) {
      await client.query(
        `INSERT INTO invoice_document_references
                 (invoice_id, ref_type, ref_id, ref_uuid, document_type, description)
                 VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          invoiceId,
          ref.ref_type,
          ref.ref_id,
          ref.ref_uuid ?? null,
          ref.document_type ?? null,
          ref.description ?? null,
        ],
      );
    }

    // ── 8. Increment client invoice counter ─────────────────────────────
    await client.query(
      `UPDATE clients SET total_invoices = total_invoices + 1 WHERE id = $1`,
      [clientId],
    );

    // ── 9. Payment terms array ───────────────────────────────────────────
    // The form has a `terms` array for multiple payment schedule entries.
    // We serialise them as JSON in payment_terms_note on the payment row,
    // or store the first one's data in the structured payment row if payment
    // was not already provided.
    if (terms.length > 0 && !payment) {
      const first = terms[0];
      const termNote =
        first.termType === "net"
          ? `Net ${first.days || 30} days`
          : first.termType === "cod"
            ? "Cash on delivery"
            : first.termType === "eom"
              ? "End of month"
              : first.description || null;
      await client.query(
        `INSERT INTO invoice_payment (invoice_id, payment_terms_note)
                 VALUES ($1, $2)`,
        [
          invoiceId,
          terms.length > 1
            ? JSON.stringify(terms) // multiple terms stored as JSON note
            : termNote,
        ],
      );
    }

    // ── 10. Attachments (base64) ────────────────────────────────────────
    for (const att of attachments) {
      if (!att.data) continue; // skip if no base64 data
      await client.query(
        `INSERT INTO invoice_attachments
                 (invoice_id, file_name, file_size, mime_type, file_data)
                 VALUES ($1,$2,$3,$4,$5)`,
        [
          invoiceId,
          att.name || "attachment",
          att.size || 0,
          att.mimeType || null,
          att.data,
        ],
      );
    }

    await client.query("COMMIT");
    return invoice;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
};

export const updateInvoiceLhdnStatusService = async (
  invoiceId,
  companyId,
  { lhdnUuid, lhdnStatus, validationDatetime, status, lhdnLongId },
) => {
  const res = await pool.query(
    `UPDATE invoices SET
            lhdn_uuid = COALESCE($1, lhdn_uuid),
            lhdn_status = COALESCE($2, lhdn_status),
            validation_datetime = COALESCE($3, validation_datetime),
            status = COALESCE($4, status),
            lhdn_long_id = COALESCE($5, lhdn_long_id),
            updated_at = NOW()
         WHERE id = $6 AND company_id = $7
         RETURNING *`,
    [lhdnUuid, lhdnStatus, validationDatetime, status, lhdnLongId, invoiceId, companyId],
  );
  return res.rows[0] ?? null;
};

export const cancelInvoiceService = async (invoiceId, companyId) => {
  const res = await pool.query(
    `UPDATE invoices SET status = 'cancelled', updated_at = NOW()
         WHERE id = $1 AND company_id = $2
           AND status NOT IN ('cancelled','submitted','validated')
         RETURNING id, status, company_id, invoice_number, created_by, approved_by,
                   type_code, total_payable_amount, currency_code, client_id`,
    [invoiceId, companyId],
  );
  return res.rows[0] ?? null;
};

export const updateInvoiceService = async (
  invoiceId,
  companyId,
  data,
  userId = null,
) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    // Editable states: anything not yet lodged with LHDN.
    //
    //   draft / rejected  — edit freely, no approval to invalidate
    //   pending / approved — edit allowed, but the approval is VOIDED and the
    //                        document returns to draft for re-approval
    //   submitted / validated / cancelled — immutable
    //
    // Approval is a financial control: if an approved invoice could be edited
    // and still count as approved, someone could get a small amount signed off
    // and then raise it before submission. Reverting to draft keeps the
    // flexibility without breaking segregation of duties.
    //
    // Once a document reaches LHDN it can never be edited — LHDN's own model
    // requires a credit, debit or refund note to adjust it.
    const EDITABLE = ["draft", "rejected", "pending", "approved"];
    const VOIDS_APPROVAL = ["pending", "approved"];

    const existing = await client.query(
      `SELECT id, status, client_id FROM invoices WHERE id = $1 AND company_id = $2`,
      [invoiceId, companyId],
    );
    if (!existing.rows[0])
      throw Object.assign(new Error("Invoice not found"), { statusCode: 404 });

    const currentStatus = existing.rows[0].status;
    if (!EDITABLE.includes(currentStatus)) {
      const why = ["submitted", "validated"].includes(currentStatus)
        ? "It has already been sent to LHDN — issue a credit, debit or refund note instead."
        : "Cancelled invoices cannot be edited.";
      throw Object.assign(
        new Error(`This invoice can no longer be edited. ${why}`),
        { statusCode: 400 },
      );
    }

    /** True when this edit invalidates an existing approval. */
    const approvalVoided = VOIDS_APPROVAL.includes(currentStatus);

    const {
      clientId,
      invoiceNumber,
      referenceNo,
      issueDate,
      currency = "MYR",
      exchangeRate = 1,
      billingPeriodStart,
      billingPeriodEnd,
      billingFrequency,
      description,
      taxOption = "exclusive",
      incoterms,
      additionalInfo = null,
      totalExcludingTax,
      totalTaxAmount,
      totalIncludingTax,
      allowanceTotalAmount = 0,
      chargeTotalAmount = 0,
      roundingAmount = 0,
      totalPayableAmount,
      items = [],
      shipping = null,
      payment = null,
      chargeAmount = 0,
      chargeReason = "",
      discountAmount = 0,
      discountReason = "",
      customFormNo,
      customK2FormNo,
      terms = [],
      attachments,
      saveAsDraft = false,
    } = data;

    // An approval attaches to a specific version of the document, so an edit
    // always re-derives the status rather than preserving the old one.
    // An editor who holds approval rights re-approves by their own authority;
    // anyone else sends it back for approval. Either way the previous
    // approved_by is cleared, so the record shows who signed off on THIS
    // version.
    const isAdminRole = ["super_admin", "admin"].includes(data.userRole || "");
    const newStatus = saveAsDraft
      ? "draft"
      : isAdminRole
        ? "approved"
        : "pending";
    const approvedBy = !saveAsDraft && isAdminRole ? userId : null;

    if (approvalVoided) {
      console.log(
        `  Invoice ${invoiceId} was ${currentStatus}; edit voids that approval ` +
        `\u2192 now ${newStatus}`,
      );
    }

    // ── Resolve clientId ─────────────────────────────────────────────────
    // Adjustment notes (CN/DN/RN) never send clientId in the payload —
    // their client is always inherited from the original invoice.
    // Regular invoice edits send clientId directly.
    // Fallback: keep the existing client_id so we never write null.
    let resolvedClientId = clientId || null;

    // A note's original invoice can be changed while the note is edited: the
    // note then points at the newly chosen one (its id and UUID, and its client).
    let newOriginal = null;
    if (data.originalInvoiceId) {
      const origRow = await client.query(
        `SELECT id, client_id, lhdn_uuid FROM invoices WHERE id = $1 AND company_id = $2`,
        [data.originalInvoiceId, companyId],
      );
      newOriginal = origRow.rows[0] ?? null;
      if (!resolvedClientId) resolvedClientId = newOriginal?.client_id ?? null;
    }

    if (!resolvedClientId) {
      // Ultimate fallback: keep whatever client_id is already on the invoice
      resolvedClientId = existing.rows[0].client_id;
    }

    // ── 1. Update master invoice row ────────────────────────────────────
    await client.query(
      `UPDATE invoices SET
                client_id = $1,
                invoice_number = $2,
                reference_no = $3,
                issue_date = $4,
                -- Dated today, it is issued now: the current Malaysian time.
                -- (Keeping the time of the first save could put an evening
                -- draft moved to today later than now, which LHDN rejects.)
                -- A past day keeps its time.
                issue_time = CASE
                  WHEN $4::date = (NOW() AT TIME ZONE 'Asia/Kuala_Lumpur')::date
                  THEN (NOW() AT TIME ZONE 'Asia/Kuala_Lumpur')::time
                  ELSE issue_time
                END,
                currency_code = $5,
                currency_exchange_rate = $6,
                billing_period_start = $7,
                billing_period_end = $8,
                billing_frequency = $9,
                description = $10,
                tax_option = $11,
                incoterms = $12,
                additional_info = $13,
                total_excluding_tax = $14,
                total_tax_amount = $15,
                total_including_tax = $16,
                allowance_total_amount = $17,
                charge_total_amount = $18,
                rounding_amount = $19,
                total_payable_amount = $20,
                status = $21,
                approved_by = $22,
                rejection_reason = NULL,
                self_billed_reason = COALESCE($25, self_billed_reason),
                original_invoice_id = COALESCE($26, original_invoice_id),
                original_invoice_uuid = CASE WHEN $26::int IS NULL THEN original_invoice_uuid ELSE $27 END,
                updated_at = NOW()
             WHERE id = $23 AND company_id = $24`,
      [
        resolvedClientId,
        invoiceNumber,
        referenceNo || null,
        issueDate,
        currency,
        exchangeRate,
        billingPeriodStart || null,
        billingPeriodEnd || null,
        billingFrequency || null,
        description || null,
        taxOption,
        incoterms || null,
        additionalInfo || null,
        totalExcludingTax,
        totalTaxAmount,
        totalIncludingTax,
        allowanceTotalAmount,
        chargeTotalAmount,
        roundingAmount,
        totalPayableAmount,
        newStatus,
        approvedBy,
        invoiceId,
        companyId,
        data.selfBilledReason || null,
        newOriginal?.id ?? null,
        newOriginal?.lhdn_uuid ?? null,
      ],
    );

    // ── 2. Replace doc-level allowance/charges ──────────────────────────
    await client.query(
      `DELETE FROM invoice_allowance_charges WHERE invoice_id = $1 AND invoice_line_id IS NULL`,
      [invoiceId],
    );
    if (Number(discountAmount) > 0) {
      await client.query(
        `INSERT INTO invoice_allowance_charges (invoice_id, charge_indicator, reason, amount)
                 VALUES ($1, false, $2, $3)`,
        [invoiceId, discountReason || null, discountAmount],
      );
    }
    if (Number(chargeAmount) > 0) {
      await client.query(
        `INSERT INTO invoice_allowance_charges (invoice_id, charge_indicator, reason, amount)
                 VALUES ($1, true, $2, $3)`,
        [invoiceId, chargeReason || null, chargeAmount],
      );
    }

    // ── 3. Replace line items ────────────────────────────────────────────
    // Delete old lines (cascades to their allowances and tax lines)
    await client.query(`DELETE FROM invoice_lines WHERE invoice_id = $1`, [
      invoiceId,
    ]);

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      // The controller recalculates every line (invoiceCalc.js) and passes the
      // line amount; fall back to quantity x price for callers that do not.
      const lineExt = (
        it.lineExtensionAmount != null
          ? Number(it.lineExtensionAmount)
          : Number(it.quantity) * Number(it.unitPrice)
      ).toFixed(2);

      const lineRes = await client.query(
        `INSERT INTO invoice_lines (
                    invoice_id, line_number, description,
                    classification_code, ptc_code,
                    quantity, unit_code, unit_price,
                    line_extension_amount, origin_country_code
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [
          invoiceId,
          i + 1,
          it.itemName,
          it.classifCode || null,
          it.ptcCode || null,
          it.quantity,
          it.uom || "C62",
          it.unitPrice,
          lineExt,
          it.originCountryCode || "MYS",
        ],
      );
      const lineId = lineRes.rows[0].id;

      if (Number(it.discount) > 0) {
        await client.query(
          `INSERT INTO invoice_allowance_charges
                     (invoice_line_id, charge_indicator, reason, amount, multiplier_factor)
                     VALUES ($1, false, $2, $3, $4)`,
          [lineId, it.discountReason || null, it.discount, 0],
        );
      }

      const taxBase = Number(lineExt) - Number(it.discount || 0);
      // A consolidated line carries the tax actually charged on its receipts,
      // which can differ by rounding from a recomputation over the range.
      const taxAmt =
        it.taxType === "E"
          ? 0
          : it.taxAmount != null && it.taxAmount !== ""
            ? Number(it.taxAmount)
            : (taxBase * Number(it.taxPercent || 0)) / 100;
      await client.query(
        `INSERT INTO invoice_tax_lines (
                    invoice_line_id, tax_type_code,
                    taxable_amount, tax_amount, tax_percent, tax_exemption_reason
                ) VALUES ($1,$2,$3,$4,$5,$6)`,
        [
          lineId,
          it.taxType || "01",
          it.taxType === "E" ? 0 : taxBase,
          taxAmt,
          it.taxPercent || 0,
          it.taxType === "E" ? it.taxExemptionReason || null : null,
        ],
      );
    }

    // ── 4. Replace doc-level tax summary ────────────────────────────────
    await client.query(
      `DELETE FROM invoice_tax_lines WHERE invoice_id = $1 AND invoice_line_id IS NULL`,
      [invoiceId],
    );
    const taxSummary = await client.query(
      `SELECT tl.tax_type_code,
                    SUM(tl.taxable_amount) AS total_taxable,
                    SUM(tl.tax_amount)     AS total_tax
             FROM invoice_tax_lines tl
             JOIN invoice_lines l ON l.id = tl.invoice_line_id
             WHERE l.invoice_id = $1
             GROUP BY tl.tax_type_code`,
      [invoiceId],
    );
    for (const row of taxSummary.rows) {
      await client.query(
        `INSERT INTO invoice_tax_lines (invoice_id, tax_type_code, taxable_amount, tax_amount)
                 VALUES ($1,$2,$3,$4)`,
        [invoiceId, row.tax_type_code, row.total_taxable, row.total_tax],
      );
    }

    // ── 5. Replace shipping ──────────────────────────────────────────────
    await client.query(`DELETE FROM invoice_shipping WHERE invoice_id = $1`, [
      invoiceId,
    ]);
    if (shipping?.recipientName || shipping?.shipmentId || shipping?.addLine1) {
      await client.query(
        `INSERT INTO invoice_shipping (
                    invoice_id, recipient_name, recipient_tin, recipient_brn,
                    add_line1, add_line2, add_line3, city, state, postcode, country_code,
                    shipment_id, freight_charge_amount, freight_charge_reason
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [
          invoiceId,
          shipping.recipientName || null,
          shipping.recipientTin || null,
          shipping.recipientBrn || null,
          shipping.addLine1 || null,
          shipping.addLine2 || null,
          shipping.addLine3 || null,
          shipping.city || null,
          shipping.state || null,
          shipping.postcode || null,
          shipping.countryCode || "MYS",
          shipping.shipmentId || null,
          Number(shipping.freightCharge) || 0,
          shipping.freightChargeReason || null,
        ],
      );
    }

    // ── 6. Replace payment ───────────────────────────────────────────────
    await client.query(`DELETE FROM invoice_payment WHERE invoice_id = $1`, [
      invoiceId,
    ]);
    if (payment?.paymentModeCode || payment?.prepaymentRefId) {
      let termNote =
        payment.paymentTermType === "net"
          ? `Net ${payment.paymentDays || 30} days`
          : payment.paymentTermType === "cod"
            ? "Cash on delivery"
            : payment.paymentTermType === "eom"
              ? "End of month"
              : payment.paymentTermNote || null;
      if (terms.length > 0) {
        termNote =
          terms.length > 1
            ? JSON.stringify(terms) // multiple terms stored as JSON note
            : terms[0].termType === "net"
              ? `Net ${terms[0].days || 30} days`
              : terms[0].termType === "cod"
                ? "Cash on delivery"
                : terms[0].termType === "eom"
                  ? "End of month"
                  : terms[0].description || null;
      }
      await client.query(
        `INSERT INTO invoice_payment (
                    invoice_id, payment_mode_code, payee_account_no,
                    payment_terms_note, prepayment_ref_id, prepayment_amount,
                    prepayment_date, prepayment_time, billing_reference_no
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          invoiceId,
          payment.paymentModeCode || null,
          payment.payeeAccountNo || null,
          termNote,
          payment.prepaymentRefId || null,
          Number(payment.prepaidAmount) || 0,
          payment.prepaidDate || null,
          null,
          payment.billingReferenceNo || null,
        ],
      );
    }

    // ── 7. Replace document references ───────────────────────────────────
    await client.query(
      `DELETE FROM invoice_document_references WHERE invoice_id = $1`,
      [invoiceId],
    );
    const docRefs = [];
    if (customFormNo)
      docRefs.push({
        ref_type: "customs_import",
        ref_id: customFormNo,
        document_type: "CustomsImportForm",
      });
    if (customK2FormNo)
      docRefs.push({
        ref_type: "k2",
        ref_id: customK2FormNo,
        document_type: "K2",
      });
    if (incoterms)
      docRefs.push({
        ref_type: "incoterms",
        ref_id: incoterms,
        document_type: null,
      });
    if (data.ftaName)
      docRefs.push({
        ref_type: "fta",
        ref_id: "FTA",
        document_type: "FreeTradeAgreement",
        description: data.ftaName,
      });
    for (const ref of docRefs) {
      await client.query(
        `INSERT INTO invoice_document_references
                 (invoice_id, ref_type, ref_id, document_type, description)
                 VALUES ($1,$2,$3,$4,$5)`,
        [
          invoiceId,
          ref.ref_type,
          ref.ref_id,
          ref.document_type ?? null,
          ref.description ?? null,
        ],
      );
    }

    // ── 9. Replace payment terms array ───────────────────────────────────
    if (terms.length > 0 && !payment) {
      const first = terms[0];
      const termNote =
        first.termType === "net"
          ? `Net ${first.days || 30} days`
          : first.termType === "cod"
            ? "Cash on delivery"
            : first.termType === "eom"
              ? "End of month"
              : first.description || termNote;
      await client.query(
        `INSERT INTO invoice_payment (invoice_id, payment_terms_note)
                 VALUES ($1, $2)`,
        [invoiceId, terms.length > 1 ? JSON.stringify(terms) : termNote],
      );
    }

    // ── 10. Attachments ──────────────────────────────────────────────────
    // The form sends the files it shows: ones already saved by their id
    // (without their data, which the page never loads), new ones with their
    // base64 data. Saved files left out were removed by the user. No list
    // at all leaves the attachments as they are.
    if (Array.isArray(attachments)) {
      const keep = attachments.map((a) => Number(a.id)).filter((n) => Number.isInteger(n) && n > 0);
      await client.query(
        `DELETE FROM invoice_attachments WHERE invoice_id = $1 AND NOT (id = ANY($2::int[]))`,
        [invoiceId, keep],
      );
    }
    for (const att of Array.isArray(attachments) ? attachments : []) {
      if (att.id || !att.data) continue;
      await client.query(
        `INSERT INTO invoice_attachments
                 (invoice_id, file_name, file_size, mime_type, file_data)
                 VALUES ($1,$2,$3,$4,$5)`,
        [
          invoiceId,
          att.name || "attachment",
          att.size || 0,
          att.mimeType || null,
          att.data,
        ],
      );
    }

    await client.query("COMMIT");
    return await getInvoiceByIdService(invoiceId, companyId);
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
};

export const submitForApprovalService = async (invoiceId, companyId) => {
  const res = await pool.query(
    `UPDATE invoices SET
            status = 'pending',
            approved_by = NULL,
            rejection_reason = NULL,
            updated_at = NOW()
         WHERE id = $1 AND company_id = $2
           AND status = 'draft'
         RETURNING id, status, company_id, invoice_number, created_by, approved_by,
                   type_code, total_payable_amount, currency_code, client_id`,
    [invoiceId, companyId],
  );
  return res.rows[0] ?? null;
};

export const approveInvoiceService = async (
  invoiceId,
  companyId,
  approvedBy,
) => {
  const res = await pool.query(
    `UPDATE invoices SET
            status = 'approved',
            approved_by = $1,
            rejection_reason = NULL,
            updated_at = NOW()
         WHERE id = $2 AND company_id = $3
           AND status = 'pending'
           AND approved_by IS NULL
         RETURNING id, status, company_id, invoice_number, created_by, approved_by,
                   type_code, total_payable_amount, currency_code, client_id`,
    [approvedBy, invoiceId, companyId],
  );
  return res.rows[0] ?? null;
};

export const rejectInvoiceService = async (
  invoiceId,
  companyId,
  rejectedBy,
  reason,
) => {
  const res = await pool.query(
    `UPDATE invoices SET
            status = 'rejected',
            approved_by = NULL,
            rejection_reason = $1,
            updated_at = NOW()
         WHERE id = $2 AND company_id = $3
           AND status = 'pending'
         RETURNING id, status, company_id, invoice_number, created_by, approved_by,
                   type_code, total_payable_amount, currency_code, client_id`,
    [reason || null, invoiceId, companyId],
  );
  return res.rows[0] ?? null;
};

export const resubmitInvoiceService = async (invoiceId, companyId) => {
  const res = await pool.query(
    `UPDATE invoices SET
            status = 'draft',
            rejection_reason = NULL,
            updated_at = NOW()
         WHERE id = $1 AND company_id = $2
           AND status = 'rejected'
         RETURNING id, status, company_id, invoice_number, created_by, approved_by,
                   type_code, total_payable_amount, currency_code, client_id`,
    [invoiceId, companyId],
  );
  return res.rows[0] ?? null;
};

// createdBy limits the figures to one user's documents (My Documents).
export const getInvoiceStatsService = async (companyId, createdBy = null) => {
  const res = await pool.query(
    `SELECT
            COUNT(*)                                                             AS total,
            COUNT(*) FILTER (WHERE status = 'draft')                             AS drafts,
            COUNT(*) FILTER (WHERE status = 'pending')                           AS pending_approval,
            COUNT(*) FILTER (WHERE status = 'approved')                          AS approved,
            -- Approvals of someone's request made today (Malaysia time), whatever
            -- has happened to the document since. An owner's or admin's own
            -- document, approved as it was created, never waited (no pending_since).
            COUNT(*) FILTER (WHERE pending_since IS NOT NULL
                               AND approved_at IS NOT NULL
                               AND (approved_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date
                                 = (NOW() AT TIME ZONE 'Asia/Kuala_Lumpur')::date)  AS approved_today,
            COUNT(*) FILTER (WHERE status = 'submitted')                         AS submitted,
            COUNT(*) FILTER (WHERE status = 'validated')                         AS validated,
            COUNT(*) FILTER (WHERE status = 'cancelled')                         AS cancelled,
            COUNT(*) FILTER (WHERE status = 'rejected')                          AS rejected,
            COALESCE(SUM(total_payable_amount) FILTER (
                WHERE status IN ('submitted','validated')), 0)                    AS total_revenue
         FROM invoices
         WHERE company_id = $1
           AND ($2::int IS NULL OR created_by = $2)`,
    [companyId, createdBy],
  );
  return res.rows[0];
};

// ── Dashboard aggregate ───────────────────────────────────────────────────────
// One round trip that returns every figure the dashboard renders. Each CTE maps
// to one widget, so adding a widget means adding a CTE rather than another
// endpoint and another network round trip.
//
// Status vocabulary note: `status` is our internal workflow state
// (draft → pending → approved → submitted → validated), while `lhdn_status` is
// the verdict LHDN returned (Valid / Invalid / Submitted / Cancelled). The
// dashboard reports the LHDN view where one exists and falls back to the
// workflow state otherwise.
//
// Period filter (optional): `range` limits every widget except "needs
// attention" to documents whose issue date falls in [from, to), and the chart
// is bucketed by `trunc` (month for a year, day for a month or week). Without a
// range the dashboard covers all documents and charts the last `months` months
// by creation date, as before.
export const getDashboardDataService = async (companyId, { months = 12, range = null } = {}) => {
  const series = range
    ? { from: range.from, last: range.last, step: range.trunc === 'month' ? '1 month' : '1 day', trunc: range.trunc, fmt: range.labelFmt, byIssue: true }
    : { from: null, last: null, step: '1 month', trunc: 'month', fmt: 'Mon', byIssue: false };
  const { rows } = await pool.query(
    `
    WITH base_all AS (
      SELECT i.*,
             c.name AS client_name
        FROM invoices i
        LEFT JOIN clients c ON c.id = i.client_id
       WHERE i.company_id = $1
    ),
    -- The documents in the chosen period (all of them when no period is set)
    base AS (
      SELECT * FROM base_all
       WHERE ($3::date IS NULL OR issue_date >= $3::date)
         AND ($4::date IS NULL OR issue_date <  $4::date)
    ),
    -- Headline counters
    totals AS (
      SELECT
        COUNT(*)                                                          AS total,
        COUNT(*) FILTER (WHERE status IN ('submitted','validated'))        AS submitted,
        COUNT(*) FILTER (WHERE lhdn_status = 'Valid')                      AS valid,
        COUNT(*) FILTER (WHERE status = 'submitted'
                           AND COALESCE(lhdn_status,'') <> 'Valid'
                           AND COALESCE(lhdn_status,'') <> 'Invalid')      AS pending,
        COUNT(*) FILTER (WHERE lhdn_status = 'Invalid'
                            OR status = 'rejected')                        AS invalid,
        COUNT(*) FILTER (WHERE status = 'cancelled')                       AS cancelled,
        COUNT(*) FILTER (WHERE status = 'draft')                           AS drafts,
        COUNT(*) FILTER (WHERE status = 'pending')                         AS pending_approval,
        COUNT(*) FILTER (WHERE status = 'approved')                        AS approved,
        COUNT(*) FILTER (WHERE created_at >= date_trunc('month', CURRENT_DATE))
                                                                           AS this_month,
        COALESCE(SUM(total_payable_amount) FILTER (
          WHERE status IN ('submitted','validated')), 0)                   AS total_value,
        COALESCE(SUM(total_tax_amount) FILTER (
          WHERE status IN ('submitted','validated')), 0)                   AS total_tax
      FROM base
    ),
    -- Submissions per bucket (month or day), zero-filled so the chart never
    -- has gaps. Without a period: the last $2 months.
    month_series AS (
      SELECT generate_series(
               COALESCE($5::timestamp, date_trunc('month', CURRENT_DATE) - ($2::int - 1) * INTERVAL '1 month'),
               COALESCE($6::timestamp, date_trunc('month', CURRENT_DATE)),
               $7::interval
             ) AS m
    ),
    monthly AS (
      SELECT
        to_char(ms.m, $9)                                                 AS label,
        to_char(ms.m, 'YYYY-MM-DD')                                       AS ym,
        COUNT(b.id) FILTER (WHERE b.status IN ('submitted','validated'))   AS submitted,
        COUNT(b.id) FILTER (WHERE b.lhdn_status = 'Valid')                 AS valid
      FROM month_series ms
      LEFT JOIN base b
        ON date_trunc($8, CASE WHEN $10::boolean THEN b.issue_date::timestamp ELSE b.created_at END) = ms.m
      GROUP BY ms.m
      ORDER BY ms.m
    ),
    -- Document type mix
    types AS (
      SELECT type_code, COUNT(*) AS count
        FROM base
       WHERE status IN ('submitted','validated')
       GROUP BY type_code
       ORDER BY count DESC
    ),
    -- Classification mix, derived from line items
    classes AS (
      SELECT l.classification_code AS code, COUNT(*) AS count
        FROM invoice_lines l
        JOIN base b ON b.id = l.invoice_id
       WHERE l.classification_code IS NOT NULL
       GROUP BY l.classification_code
       ORDER BY count DESC
       LIMIT 7
    ),
    -- Busiest clients by submitted document count
    top_clients AS (
      SELECT COALESCE(client_name, 'Unknown') AS name,
             COUNT(*) AS count,
             COALESCE(SUM(total_payable_amount), 0) AS value
        FROM base
       WHERE status IN ('submitted','validated')
       GROUP BY client_name
       ORDER BY count DESC
       LIMIT 5
    ),
    -- Anything the user needs to act on
    attention AS (
      SELECT id, invoice_number, COALESCE(client_name,'Unknown') AS client,
             CASE
               WHEN lhdn_status = 'Invalid' THEN 'Invalid'
               WHEN status = 'rejected'     THEN 'Rejected'
               WHEN status = 'submitted'    THEN 'Pending'
               WHEN status IN ('draft','pending','approved') THEN 'Deadline'
               ELSE COALESCE(lhdn_status, status)
             END AS status,
             COALESCE(rejection_reason,
                      CASE WHEN status = 'submitted'
                           THEN 'Awaiting LHDN validation'
                           -- LHDN accepts a document only within 72 hours of its issue date
                           WHEN issue_date + issue_time < (NOW() AT TIME ZONE 'Asia/Kuala_Lumpur') - INTERVAL '72 hours'
                           THEN 'Issue date is past LHDN''s 72-hour limit: change it to today before submitting'
                           ELSE 'Not yet sent to LHDN: submit within 72 hours of the issue date' END) AS reason,
             updated_at
        FROM base_all
       WHERE lhdn_status = 'Invalid'
          OR status IN ('rejected','submitted')
          OR (status IN ('draft','pending','approved') AND consolidation_batch_id IS NULL
              AND issue_date + issue_time < (NOW() AT TIME ZONE 'Asia/Kuala_Lumpur') - INTERVAL '48 hours'
              AND issue_date >= (NOW() AT TIME ZONE 'Asia/Kuala_Lumpur')::date - 14)
       ORDER BY CASE WHEN lhdn_status = 'Invalid' OR status = 'rejected' THEN 0
                     WHEN status IN ('draft','pending','approved') THEN 1 ELSE 2 END,
                updated_at DESC
       LIMIT 6
    ),
    -- Latest activity
    recent AS (
      SELECT id, invoice_number, COALESCE(client_name,'Unknown') AS client,
             total_payable_amount AS amount, currency_code,
             COALESCE(lhdn_status, status) AS status,
             type_code, created_at
        FROM base
       ORDER BY created_at DESC
       LIMIT 6
    )
    SELECT
      (SELECT row_to_json(t)            FROM totals t)                     AS totals,
      (SELECT json_agg(m)               FROM monthly m)                    AS monthly,
      (SELECT json_agg(t)               FROM types t)                      AS types,
      (SELECT json_agg(c)               FROM classes c)                    AS classes,
      (SELECT json_agg(tc)              FROM top_clients tc)               AS top_clients,
      (SELECT json_agg(a)               FROM attention a)                  AS attention,
      (SELECT json_agg(r)               FROM recent r)                     AS recent
    `,
    [companyId, months, range?.from ?? null, range?.to ?? null,
     series.from, series.last, series.step, series.trunc, series.fmt, series.byIssue],
  );

  const r = rows[0] || {};
  return {
    totals: r.totals || {},
    monthly: r.monthly || [],
    types: r.types || [],
    classes: r.classes || [],
    topClients: r.top_clients || [],
    attention: r.attention || [],
    recent: r.recent || [],
  };
};

// ── Global search ─────────────────────────────────────────────────────────────
// Searches every meaningful text and numeric field on an invoice, its client,
// its line items and the people who touched it.
//
// Design notes:
//   • Line items are matched via EXISTS rather than a JOIN, so an invoice with
//     five matching lines still comes back once instead of five times.
//   • Amounts are matched by casting to text, which lets "1060" find both
//     1060.00 and 21060.50. A numeric equality check is layered on top so an
//     exact amount ranks higher than an incidental substring.
//   • `rank` orders results by how direct the match is: an invoice number match
//     is what the user almost always meant; a line-item description match is
//     the loosest.
//   • Dates are deliberately excluded, as requested — they are better served by
//     the existing date filters on the invoice list.
export const searchInvoicesService = async (companyId, term, { limit = 30 } = {}) => {
  const q = String(term || '').trim();
  if (q.length < 2) return [];

  const like = `%${q}%`;
  // Only treat the term as a number when it is entirely numeric, so "INV-01"
  // doesn't get parsed as 1.
  const asNumber = /^\d+(\.\d+)?$/.test(q) ? Number(q) : null;

  const { rows } = await pool.query(
    `
    SELECT
      i.id,
      i.invoice_number,
      i.reference_no,
      i.lhdn_uuid,
      i.type_code,
      i.status,
      i.lhdn_status,
      i.issue_date,
      i.currency_code,
      i.total_payable_amount,
      c.name  AS client_name,
      c.tin   AS client_tin,
      u.name  AS created_by_name,

      -- What actually matched, so the UI can show the user why this row is here
      CASE
        WHEN i.invoice_number ILIKE $2 THEN 'Invoice number'
        WHEN i.reference_no   ILIKE $2 THEN 'Reference'
        WHEN i.lhdn_uuid      ILIKE $2 THEN 'LHDN UUID'
        WHEN c.name           ILIKE $2 THEN 'Client'
        WHEN c.tin            ILIKE $2 THEN 'Client TIN'
        WHEN c.registration_no ILIKE $2 THEN 'Client registration no.'
        WHEN c.email          ILIKE $2 THEN 'Client email'
        WHEN c.phone          ILIKE $2 THEN 'Client phone'
        WHEN u.name           ILIKE $2 THEN 'Created by'
        WHEN $3::numeric IS NOT NULL
             AND i.total_payable_amount = $3::numeric THEN 'Amount'
        WHEN i.total_payable_amount::text ILIKE $2 THEN 'Amount'
        WHEN i.total_excluding_tax::text ILIKE $2 THEN 'Amount'
        WHEN i.description      ILIKE $2 THEN 'Description'
        WHEN i.additional_info  ILIKE $2 THEN 'Notes'
        WHEN i.rejection_reason ILIKE $2 THEN 'Rejection reason'
        WHEN i.status           ILIKE $2 THEN 'Status'
        WHEN i.lhdn_status      ILIKE $2 THEN 'LHDN status'
        WHEN i.currency_code    ILIKE $2 THEN 'Currency'
        WHEN i.incoterms        ILIKE $2 THEN 'Incoterms'
        WHEN u.email            ILIKE $2 THEN 'Created by'
        WHEN EXISTS (SELECT 1 FROM invoice_lines l
                      WHERE l.invoice_id = i.id AND l.description ILIKE $2)
             THEN 'Line item'
        WHEN EXISTS (SELECT 1 FROM invoice_lines l
                      WHERE l.invoice_id = i.id
                        AND (l.classification_code ILIKE $2 OR l.ptc_code ILIKE $2))
             THEN 'Item code'
        WHEN EXISTS (SELECT 1 FROM invoice_lines l
                      WHERE l.invoice_id = i.id
                        AND (l.unit_price::text ILIKE $2
                          OR ($3::numeric IS NOT NULL AND (
                                l.unit_price = $3::numeric
                             OR l.line_extension_amount = $3::numeric))))
             THEN 'Line amount'
        ELSE 'Other'
      END AS matched_on,

      -- Lower rank = more direct match
      CASE
        WHEN i.invoice_number ILIKE $2 THEN 1
        WHEN c.name           ILIKE $2 THEN 2
        WHEN $3::numeric IS NOT NULL
             AND i.total_payable_amount = $3::numeric THEN 3
        WHEN i.reference_no   ILIKE $2 OR i.lhdn_uuid ILIKE $2 THEN 4
        WHEN c.tin ILIKE $2 OR c.registration_no ILIKE $2 THEN 5
        ELSE 6
      END AS rank

    FROM invoices i
    LEFT JOIN clients c ON c.id = i.client_id
    LEFT JOIN users   u ON u.id = i.created_by
    WHERE i.company_id = $1
      AND (
        -- Invoice identifiers
        i.invoice_number ILIKE $2
        OR i.reference_no ILIKE $2
        OR i.lhdn_uuid    ILIKE $2
        OR i.description  ILIKE $2
        OR i.additional_info ILIKE $2
        OR i.incoterms    ILIKE $2
        OR i.rejection_reason ILIKE $2

        -- Status vocabulary, so "rejected" or "valid" works as a search
        OR i.status      ILIKE $2
        OR i.lhdn_status ILIKE $2
        OR i.currency_code ILIKE $2

        -- Client
        OR c.name            ILIKE $2
        OR c.tin             ILIKE $2
        OR c.registration_no ILIKE $2
        OR c.email           ILIKE $2
        OR c.phone           ILIKE $2

        -- People
        OR u.name  ILIKE $2
        OR u.email ILIKE $2

        -- Amounts: exact numeric match, or substring of the rendered value
        OR ($3::numeric IS NOT NULL AND (
              i.total_payable_amount  = $3::numeric
           OR i.total_excluding_tax   = $3::numeric
           OR i.total_including_tax   = $3::numeric
           OR i.total_tax_amount      = $3::numeric))
        OR i.total_payable_amount::text ILIKE $2
        OR i.total_excluding_tax::text  ILIKE $2

        -- Line items (EXISTS, so one invoice appears once)
        OR EXISTS (
             SELECT 1 FROM invoice_lines l
              WHERE l.invoice_id = i.id
                AND (l.description         ILIKE $2
                  OR l.classification_code ILIKE $2
                  OR l.ptc_code            ILIKE $2
                  OR l.unit_price::text    ILIKE $2
                  OR ($3::numeric IS NOT NULL AND (
                        l.unit_price            = $3::numeric
                     OR l.line_extension_amount = $3::numeric
                     OR l.quantity              = $3::numeric)))
           )
      )
    ORDER BY rank, i.issue_date DESC, i.id DESC
    LIMIT $4
    `,
    [companyId, like, asNumber, limit],
  );

  return rows;
};