import pool from '../config/db.js';

const snapAddress = (client) => ({
    add_line1: client.add_line1 ?? null,
    add_line2: client.add_line2 ?? null,
    add_line3: client.add_line3 ?? null,
    city:      client.city      ?? null,
    state:     client.state     ?? null,
    postcode:  client.postcode  ?? null,
    country:   client.country   ?? null,
});

export const getInvoicesByCompanyService = async (
    companyId,
    { search = '', status = '', typeCode = '', page = 1, limit = 20, unapprovedOnly = false, createdByMe = null } = {}
) => {
    const offset = (page - 1) * limit;
    const params = [companyId];
    let where = 'WHERE i.company_id = $1';

    if (status)   { params.push(status);   where += ` AND i.status = $${params.length}`; }
    if (typeCode) { params.push(typeCode); where += ` AND i.type_code = $${params.length}`; }
    if (unapprovedOnly) { where += ` AND i.approved_by IS NULL`; }
    if (createdByMe) { params.push(createdByMe); where += ` AND i.created_by = $${params.length}`; }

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
        params
    );
    const total = parseInt(countRes.rows[0].count, 10);
 
    params.push(limit, offset);
    const res = await pool.query(
        `SELECT
            i.id, i.invoice_number, i.type_code, i.status, i.lhdn_status,
            i.issue_date, i.currency_code, i.total_payable_amount,
            i.total_tax_amount, i.is_self_billed, i.is_consolidated,
            i.lhdn_uuid, i.created_at, i.updated_at,
            i.created_by,
            c.id AS client_id, c.name AS client_name, c.tin AS client_tin,
            u.name AS created_by_name,
            a.name AS approved_by_name
         FROM invoices i
         LEFT JOIN clients c ON c.id = i.client_id
         LEFT JOIN users   u ON u.id = i.created_by
         LEFT JOIN users   a ON a.id = i.approved_by
         ${where}
         ORDER BY i.issue_date DESC, i.created_at DESC
         LIMIT $${params.length - 1} OFFSET $${params.length}`,
        params
    );
 
    return { invoices: res.rows, total, page, limit };
};

export const getInvoiceByIdService = async (id, companyId) => {
    const inv = await pool.query(
        `SELECT i.*,
                c.name AS client_name, c.tin AS client_tin,
                c.registration_type AS client_reg_type,
                c.registration_no  AS client_reg_no,
                c.sst AS client_sst, c.phone AS client_phone,
                c.email AS client_email,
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
                ua.name AS approved_by_name
         FROM invoices i
         LEFT JOIN clients c ON c.id = i.client_id
         LEFT JOIN addresses ca ON ca.id = c.address_id
         LEFT JOIN companies co ON co.id = i.company_id
         LEFT JOIN addresses coa ON coa.id = co.address_id
         LEFT JOIN users uc ON uc.id = i.created_by
         LEFT JOIN users ua ON ua.id = i.approved_by
         WHERE i.id = $1 AND i.company_id = $2`,
        [id, companyId]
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
            [id]
        ),
        pool.query(
            `SELECT * FROM invoice_shipping WHERE invoice_id = $1 LIMIT 1`, [id]
        ),
        pool.query(
            `SELECT * FROM invoice_payment WHERE invoice_id = $1 LIMIT 1`, [id]
        ),
        pool.query(
            `SELECT * FROM invoice_document_references WHERE invoice_id = $1
             ORDER BY id`, [id]
        ),
    ]);
 
    // Doc-level allowances & taxes
    const [docAllowances, docTaxLines, attachments] = await Promise.all([
        pool.query(
            `SELECT * FROM invoice_allowance_charges
             WHERE invoice_id = $1 AND invoice_line_id IS NULL`, [id]
        ),
        pool.query(
            `SELECT * FROM invoice_tax_lines
             WHERE invoice_id = $1 AND invoice_line_id IS NULL`, [id]
        ),
        pool.query(
            `SELECT id, file_name, file_size, mime_type, created_at
             FROM invoice_attachments WHERE invoice_id = $1 ORDER BY id`, [id]
            // Note: file_data (base64) excluded from list — fetch individually on download
        ),
    ]);
 
    return {
        ...invoice,
        lines:                lines.rows,
        shipping:             shipping.rows[0] ?? null,
        payment:              payment.rows[0]  ?? null,
        document_references:  docRefs.rows,
        doc_allowance_charges: docAllowances.rows,
        doc_tax_lines:         docTaxLines.rows,
        attachments:           attachments.rows,
    };
};

export const createInvoiceService = async (data, companyId, userId, initialStatus = 'draft') => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
 
        const {
            clientId, invoiceNumber, referenceNo, typeCode = '01',
            issueDate, currency = 'MYR', exchangeRate = 1,
            billingPeriodStart, billingPeriodEnd, billingFrequency,
            description, taxOption = 'exclusive', incoterms,
            additionalInfo = null,
            // Totals
            totalExcludingTax, totalTaxAmount, totalIncludingTax,
            allowanceTotalAmount = 0, chargeTotalAmount = 0,
            roundingAmount = 0, totalPayableAmount,
            // Sub-objects
            items = [], shipping = null, payment = null,
            chargeAmount = 0, chargeReason = '', discountAmount = 0, discountReason = '',
            // Doc refs
            customFormNo, customK2FormNo,
            // Original invoice for CN/DN/RN
            originalInvoiceId = null, originalInvoiceUuid = null,
            // Pre-approved (admin creating directly)
            approvedBy = null,
            // Payment terms array
            terms = [],
            // Attachments (base64)
            attachments = [],
        } = data;
 
        const isSelfBilled  = ['11','12','13','14'].includes(typeCode);
        const isConsolidated = data.isConsolidated ?? false;
        // Version is determined by the MyInvois SDK target, not the document type.
        // Update this constant when LHDN releases a new SDK version.
        const version = data.version || '1.0';
 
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
                original_invoice_id, original_invoice_uuid
            ) VALUES (
                $1,$2,$3,$4,$5,$6,$7,$8,$9,
                CURRENT_TIME,
                $10,$10,$11,$12,$13,$14,$15,$16,$17,$18,
                $19,$20,$21,$22,$23,$24,$25,
                $26,$27,$28,$29,$30
            ) RETURNING *`,
            [
                companyId, clientId, invoiceNumber, referenceNo || null,
                typeCode, version, isSelfBilled, isConsolidated,
                issueDate,
                currency, exchangeRate,
                billingPeriodStart || null, billingPeriodEnd || null, billingFrequency || null,
                description || null, taxOption, incoterms || null, additionalInfo || null,
                totalExcludingTax, totalTaxAmount, totalIncludingTax,
                allowanceTotalAmount, chargeTotalAmount,
                roundingAmount, totalPayableAmount,
                initialStatus, userId, approvedBy || null,
                originalInvoiceId || null, originalInvoiceUuid || null,
            ]
        );
        const invoice = invRes.rows[0];
        const invoiceId = invoice.id;
 
        // ── 2. Document-level allowance/charge (discount + service charge) ──
        if (Number(discountAmount) > 0) {
            await client.query(
                `INSERT INTO invoice_allowance_charges
                 (invoice_id, charge_indicator, reason, amount)
                 VALUES ($1, false, $2, $3)`,
                [invoiceId, discountReason || null, discountAmount]
            );
        }
        if (Number(chargeAmount) > 0) {
            await client.query(
                `INSERT INTO invoice_allowance_charges
                 (invoice_id, charge_indicator, reason, amount)
                 VALUES ($1, true, $2, $3)`,
                [invoiceId, chargeReason || null, chargeAmount]
            );
        }
 
        // ── 3. Line items ───────────────────────────────────────────────────
        for (let i = 0; i < items.length; i++) {
            const it = items[i];
            const lineExt = (Number(it.quantity) * Number(it.unitPrice)).toFixed(2);
 
            const lineRes = await client.query(
                `INSERT INTO invoice_lines (
                    invoice_id, line_number, description,
                    classification_code, ptc_code,
                    quantity, unit_code, unit_price,
                    line_extension_amount, origin_country_code
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
                [
                    invoiceId, i + 1, it.itemName,
                    it.classifCode || null, it.ptcCode || null,
                    it.quantity, it.uom || 'C62', it.unitPrice,
                    lineExt, it.originCountryCode || 'MYS',
                ]
            );
            const lineId = lineRes.rows[0].id;
 
            // Line-level discount
            if (Number(it.discount) > 0) {
                await client.query(
                    `INSERT INTO invoice_allowance_charges
                     (invoice_line_id, charge_indicator, reason, amount, multiplier_factor)
                     VALUES ($1, false, $2, $3, $4)`,
                    [lineId, it.discountReason || null, it.discount, 0]
                );
            }
 
            // Line-level tax
            const taxBase  = (Number(lineExt) - Number(it.discount || 0));
            const taxAmt   = it.taxType === 'E' ? 0 : (taxBase * Number(it.taxPercent || 0) / 100);
            await client.query(
                `INSERT INTO invoice_tax_lines (
                    invoice_line_id, tax_type_code,
                    taxable_amount, tax_amount, tax_percent,
                    tax_exemption_reason
                ) VALUES ($1,$2,$3,$4,$5,$6)`,
                [
                    lineId, it.taxType || '01',
                    taxAmt === 0 && it.taxType === 'E' ? 0 : taxBase,
                    taxAmt,
                    it.taxPercent || 0,
                    it.taxType === 'E' ? (it.taxExemptionReason || null) : null,
                ]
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
            [invoiceId]
        );
        for (const row of taxSummary.rows) {
            await client.query(
                `INSERT INTO invoice_tax_lines
                 (invoice_id, tax_type_code, taxable_amount, tax_amount)
                 VALUES ($1,$2,$3,$4)`,
                [invoiceId, row.tax_type_code, row.total_taxable, row.total_tax]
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
                    shipping.recipientTin  || null,
                    shipping.recipientBrn  || null,
                    
                    shipping.addLine1 || null,
                    shipping.addLine2 || null,
                    shipping.addLine3 || null, shipping.city || null,
                    shipping.state || null, shipping.postcode || null,
                    shipping.countryCode || 'MYS',
                    shipping.shipmentId || null,
                    Number(shipping.freightCharge) || 0,
                    shipping.freightChargeReason || null,
                ]
            );
        }
        if (payment?.paymentModeCode || payment?.prepaymentRefId) {
            let termNote = payment.paymentTermType === 'net'
                ? `Net ${payment.paymentDays || 30} days`
                : payment.paymentTermType === 'cod' ? 'Cash on delivery'
                : payment.paymentTermType === 'eom' ? 'End of month'
                : payment.paymentTermNote || null;
 
            if (terms.length > 0) {
                termNote = terms.length > 1
                    ? JSON.stringify(terms)   // multiple terms stored as JSON note
                    : (terms[0].termType === 'net' 
                        ? `Net ${terms[0].days || 30} days`
                        : terms[0].termType === 'cod' ? 'Cash on delivery'
                        : terms[0].termType === 'eom' ? 'End of month'
                        : terms[0].description || termNote);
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
                ]
            );
        }
 
        // ── 7. Document references ──────────────────────────────────────────
        const docRefs = [];
 
        if (customFormNo) {
            docRefs.push({ ref_type: 'customs_import', ref_id: customFormNo,
                           document_type: 'CustomsImportForm' });
        }
        if (customK2FormNo) {
            docRefs.push({ ref_type: 'k2', ref_id: customK2FormNo, document_type: 'K2' });
        }
        if (incoterms) {
            docRefs.push({ ref_type: 'incoterms', ref_id: incoterms, document_type: null });
        }
        if (data.ftaName) {
            docRefs.push({ ref_type: 'fta', ref_id: 'FTA',
                           document_type: 'FreeTradeAgreement', description: data.ftaName });
        }
        // BillingReference for CN/DN/RN
        if (originalInvoiceId) {
            docRefs.push({
                ref_type: 'billing', ref_id: data.originalInvoiceNumber || '',
                ref_uuid: originalInvoiceUuid || null, document_type: null
            });
        }
 
        for (const ref of docRefs) {
            await client.query(
                `INSERT INTO invoice_document_references
                 (invoice_id, ref_type, ref_id, ref_uuid, document_type, description)
                 VALUES ($1,$2,$3,$4,$5,$6)`,
                [invoiceId, ref.ref_type, ref.ref_id, ref.ref_uuid ?? null,
                 ref.document_type ?? null, ref.description ?? null]
            );
        }
 
        // ── 8. Increment client invoice counter ─────────────────────────────
        await client.query(
            `UPDATE clients SET total_invoices = total_invoices + 1 WHERE id = $1`,
            [clientId]
        );

        // ── 9. Payment terms array ───────────────────────────────────────────
        // The form has a `terms` array for multiple payment schedule entries.
        // We serialise them as JSON in payment_terms_note on the payment row,
        // or store the first one's data in the structured payment row if payment
        // was not already provided.
        if (terms.length > 0 && !payment) {
            const first = terms[0];
            const termNote = first.termType === 'net'
                ? `Net ${first.days || 30} days`
                : first.termType === 'cod' ? 'Cash on delivery'
                : first.termType === 'eom' ? 'End of month'
                : first.description || null;
            await client.query(
                `INSERT INTO invoice_payment (invoice_id, payment_terms_note)
                 VALUES ($1, $2)`,
                [invoiceId, terms.length > 1
                    ? JSON.stringify(terms)   // multiple terms stored as JSON note
                    : termNote]
            );
        }

        // ── 10. Attachments (base64) ────────────────────────────────────────
        for (const att of attachments) {
            if (!att.data) continue;   // skip if no base64 data
            await client.query(
                `INSERT INTO invoice_attachments
                 (invoice_id, file_name, file_size, mime_type, file_data)
                 VALUES ($1,$2,$3,$4,$5)`,
                [
                    invoiceId,
                    att.name || 'attachment',
                    att.size || 0,
                    att.mimeType || null,
                    att.data,
                ]
            );
        }
 
        await client.query('COMMIT');
        return invoice;
 
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
};

export const updateInvoiceLhdnStatusService = async (invoiceId, companyId, {
    lhdnUuid, lhdnStatus, validationDatetime, status
}) => {
    const res = await pool.query(
        `UPDATE invoices SET
            lhdn_uuid = COALESCE($1, lhdn_uuid),
            lhdn_status = COALESCE($2, lhdn_status),
            validation_datetime = COALESCE($3, validation_datetime),
            status = COALESCE($4, status),
            updated_at = NOW()
         WHERE id = $5 AND company_id = $6
         RETURNING *`,
        [lhdnUuid, lhdnStatus, validationDatetime, status, invoiceId, companyId]
    );
    return res.rows[0] ?? null;
};

export const cancelInvoiceService = async (invoiceId, companyId) => {
    const res = await pool.query(
        `UPDATE invoices SET status = 'cancelled', updated_at = NOW()
         WHERE id = $1 AND company_id = $2
           AND status NOT IN ('cancelled','submitted','validated')
         RETURNING id, status`,
        [invoiceId, companyId]
    );
    return res.rows[0] ?? null;
};

export const updateInvoiceService = async (invoiceId, companyId, data, userId = null) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        // Only draft or rejected invoices can be edited
        const existing = await client.query(
            `SELECT id, status FROM invoices WHERE id = $1 AND company_id = $2`,
            [invoiceId, companyId]
        );
        if (!existing.rows[0]) throw Object.assign(new Error('Invoice not found'), { statusCode: 404 });
        if (!['draft', 'rejected'].includes(existing.rows[0].status))
            throw Object.assign(new Error('Only draft or rejected invoices can be edited'), { statusCode: 400 });

        const {
            clientId, invoiceNumber, referenceNo, issueDate,
            currency = 'MYR', exchangeRate = 1,
            billingPeriodStart, billingPeriodEnd, billingFrequency,
            description, taxOption = 'exclusive', incoterms,
            additionalInfo = null,
            totalExcludingTax, totalTaxAmount, totalIncludingTax,
            allowanceTotalAmount = 0, chargeTotalAmount = 0,
            roundingAmount = 0, totalPayableAmount,
            items = [], shipping = null, payment = null,
            chargeAmount = 0, chargeReason = '', discountAmount = 0, discountReason = '',
            customFormNo, customK2FormNo,
            terms = [],
            attachments = [],
            saveAsDraft = false,
        } = data;

        const isAdminRole = ['super_admin', 'admin'].includes(data.userRole || '');
        const newStatus = saveAsDraft ? 'draft'
                        : isAdminRole ? 'approved'
                        : 'pending';
        const approvedBy = (!saveAsDraft && isAdminRole) ? userId : null;

        // ── 1. Update master invoice row ────────────────────────────────────
        await client.query(
            `UPDATE invoices SET
                client_id = $1,
                invoice_number = $2,
                reference_no = $3,
                issue_date = $4,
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
                updated_at = NOW()
             WHERE id = $23 AND company_id = $24`,
            [
                clientId, invoiceNumber, referenceNo || null,
                issueDate, currency, exchangeRate,
                billingPeriodStart || null, billingPeriodEnd || null, billingFrequency || null,
                description || null, taxOption, incoterms || null,
                additionalInfo || null,
                totalExcludingTax, totalTaxAmount, totalIncludingTax,
                allowanceTotalAmount, chargeTotalAmount, roundingAmount, totalPayableAmount,
                newStatus, approvedBy,
                invoiceId, companyId,
            ]
        );

        // ── 2. Replace doc-level allowance/charges ──────────────────────────
        await client.query(
            `DELETE FROM invoice_allowance_charges WHERE invoice_id = $1 AND invoice_line_id IS NULL`,
            [invoiceId]
        );
        if (Number(discountAmount) > 0) {
            await client.query(
                `INSERT INTO invoice_allowance_charges (invoice_id, charge_indicator, reason, amount)
                 VALUES ($1, false, $2, $3)`,
                [invoiceId, discountReason || null, discountAmount]
            );
        }
        if (Number(chargeAmount) > 0) {
            await client.query(
                `INSERT INTO invoice_allowance_charges (invoice_id, charge_indicator, reason, amount)
                 VALUES ($1, true, $2, $3)`,
                [invoiceId, chargeReason || null, chargeAmount]
            );
        }

        // ── 3. Replace line items ────────────────────────────────────────────
        // Delete old lines (cascades to their allowances and tax lines)
        await client.query(`DELETE FROM invoice_lines WHERE invoice_id = $1`, [invoiceId]);

        for (let i = 0; i < items.length; i++) {
            const it = items[i];
            const lineExt = (Number(it.quantity) * Number(it.unitPrice)).toFixed(2);

            const lineRes = await client.query(
                `INSERT INTO invoice_lines (
                    invoice_id, line_number, description,
                    classification_code, ptc_code,
                    quantity, unit_code, unit_price,
                    line_extension_amount, origin_country_code
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
                [
                    invoiceId, i + 1, it.itemName,
                    it.classifCode || null, it.ptcCode || null,
                    it.quantity, it.uom || 'C62', it.unitPrice,
                    lineExt, it.originCountryCode || 'MYS',
                ]
            );
            const lineId = lineRes.rows[0].id;

            if (Number(it.discount) > 0) {
                await client.query(
                    `INSERT INTO invoice_allowance_charges
                     (invoice_line_id, charge_indicator, reason, amount, multiplier_factor)
                     VALUES ($1, false, $2, $3, $4)`,
                    [lineId, it.discountReason || null, it.discount, 0]
                );
            }

            const taxBase = Number(lineExt) - Number(it.discount || 0);
            const taxAmt  = it.taxType === 'E' ? 0 : (taxBase * Number(it.taxPercent || 0) / 100);
            await client.query(
                `INSERT INTO invoice_tax_lines (
                    invoice_line_id, tax_type_code,
                    taxable_amount, tax_amount, tax_percent, tax_exemption_reason
                ) VALUES ($1,$2,$3,$4,$5,$6)`,
                [
                    lineId, it.taxType || '01',
                    it.taxType === 'E' ? 0 : taxBase, taxAmt,
                    it.taxPercent || 0,
                    it.taxType === 'E' ? (it.taxExemptionReason || null) : null,
                ]
            );
        }

        // ── 4. Replace doc-level tax summary ────────────────────────────────
        await client.query(
            `DELETE FROM invoice_tax_lines WHERE invoice_id = $1 AND invoice_line_id IS NULL`,
            [invoiceId]
        );
        const taxSummary = await client.query(
            `SELECT tl.tax_type_code,
                    SUM(tl.taxable_amount) AS total_taxable,
                    SUM(tl.tax_amount)     AS total_tax
             FROM invoice_tax_lines tl
             JOIN invoice_lines l ON l.id = tl.invoice_line_id
             WHERE l.invoice_id = $1
             GROUP BY tl.tax_type_code`,
            [invoiceId]
        );
        for (const row of taxSummary.rows) {
            await client.query(
                `INSERT INTO invoice_tax_lines (invoice_id, tax_type_code, taxable_amount, tax_amount)
                 VALUES ($1,$2,$3,$4)`,
                [invoiceId, row.tax_type_code, row.total_taxable, row.total_tax]
            );
        }

        // ── 5. Replace shipping ──────────────────────────────────────────────
        await client.query(`DELETE FROM invoice_shipping WHERE invoice_id = $1`, [invoiceId]);
        if (shipping?.recipientName || shipping?.shipmentId || shipping?.addLine1) {
            await client.query(
                `INSERT INTO invoice_shipping (
                    invoice_id, recipient_name, recipient_tin, recipient_brn,
                    add_line1, add_line2, add_line3, city, state, postcode, country_code,
                    shipment_id, freight_charge_amount, freight_charge_reason
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
                [
                    invoiceId,
                    shipping.recipientName || null, shipping.recipientTin || null,
                    shipping.recipientBrn || null,
                    shipping.addLine1 || null,
                    shipping.addLine2 || null,
                    shipping.addLine3 || null, shipping.city || null,
                    shipping.state || null, shipping.postcode || null,
                    shipping.countryCode || 'MYS',
                    shipping.shipmentId || null,
                    Number(shipping.freightCharge) || 0,
                    shipping.freightChargeReason || null,
                ]
            );
        }

        // ── 6. Replace payment ───────────────────────────────────────────────
        await client.query(`DELETE FROM invoice_payment WHERE invoice_id = $1`, [invoiceId]);
        if (payment?.paymentModeCode || payment?.prepaymentRefId) {
            let termNote = payment.paymentTermType === 'net'
                ? `Net ${payment.paymentDays || 30} days`
                : payment.paymentTermType === 'cod' ? 'Cash on delivery'
                : payment.paymentTermType === 'eom' ? 'End of month'
                : payment.paymentTermNote || null;
            if (terms.length > 0) {
                termNote = terms.length > 1
                    ? JSON.stringify(terms)   // multiple terms stored as JSON note
                    : (terms[0].termType === 'net'
                        ? `Net ${terms[0].days || 30} days`
                        : terms[0].termType === 'cod' ? 'Cash on delivery'
                        : terms[0].termType === 'eom' ? 'End of month'
                        : terms[0].description || null);
            }
            await client.query(
                `INSERT INTO invoice_payment (
                    invoice_id, payment_mode_code, payee_account_no,
                    payment_terms_note, prepayment_ref_id, prepayment_amount,
                    prepayment_date, prepayment_time, billing_reference_no
                ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
                [
                    invoiceId,
                    payment.paymentModeCode || null, payment.payeeAccountNo || null,
                    termNote,
                    payment.prepaymentRefId || null, Number(payment.prepaidAmount) || 0,
                    payment.prepaidDate || null, null,
                    payment.billingReferenceNo || null,
                ]
            );
        }

        // ── 7. Replace document references ───────────────────────────────────
        await client.query(
            `DELETE FROM invoice_document_references WHERE invoice_id = $1`, [invoiceId]
        );
        const docRefs = [];
        if (customFormNo)   docRefs.push({ ref_type: 'customs_import', ref_id: customFormNo, document_type: 'CustomsImportForm' });
        if (customK2FormNo) docRefs.push({ ref_type: 'k2', ref_id: customK2FormNo, document_type: 'K2' });
        if (incoterms)      docRefs.push({ ref_type: 'incoterms', ref_id: incoterms, document_type: null });
        if (data.ftaName)   docRefs.push({ ref_type: 'fta', ref_id: 'FTA', document_type: 'FreeTradeAgreement', description: data.ftaName });
        for (const ref of docRefs) {
            await client.query(
                `INSERT INTO invoice_document_references
                 (invoice_id, ref_type, ref_id, document_type, description)
                 VALUES ($1,$2,$3,$4,$5)`,
                [invoiceId, ref.ref_type, ref.ref_id, ref.document_type ?? null, ref.description ?? null]
            );
        }

        // ── 9. Replace payment terms array ───────────────────────────────────
        if (terms.length > 0 && !payment) {
            const first = terms[0];
            const termNote = first.termType === 'net'
                ? `Net ${first.days || 30} days`
                : first.termType === 'cod' ? 'Cash on delivery'
                : first.termType === 'eom' ? 'End of month'
                : first.description || termNote;
            await client.query(
                `INSERT INTO invoice_payment (invoice_id, payment_terms_note)
                 VALUES ($1, $2)`,
                [invoiceId, terms.length > 1 ? JSON.stringify(terms) : termNote]
            );
        }

        // ── 10. Replace attachments ──────────────────────────────────────────
        // Delete existing, re-insert all (base64)
        await client.query(`DELETE FROM invoice_attachments WHERE invoice_id = $1`, [invoiceId]);
        for (const att of attachments) {
            if (!att.data) continue;
            await client.query(
                `INSERT INTO invoice_attachments
                 (invoice_id, file_name, file_size, mime_type, file_data)
                 VALUES ($1,$2,$3,$4,$5)`,
                [invoiceId, att.name || 'attachment', att.size || 0, att.mimeType || null, att.data]
            );
        }

        await client.query('COMMIT');
        return await getInvoiceByIdService(invoiceId, companyId);

    } catch (err) {
        await client.query('ROLLBACK');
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
         RETURNING id, status`,
        [invoiceId, companyId]
    );
    return res.rows[0] ?? null;
};

export const approveInvoiceService = async (invoiceId, companyId, approvedBy) => {
    const res = await pool.query(
        `UPDATE invoices SET
            status = 'approved',
            approved_by = $1,
            rejection_reason = NULL,
            updated_at = NOW()
         WHERE id = $2 AND company_id = $3
           AND status = 'pending'
           AND approved_by IS NULL
         RETURNING id, status, approved_by`,
        [approvedBy, invoiceId, companyId]
    );
    return res.rows[0] ?? null;
};

export const rejectInvoiceService = async (invoiceId, companyId, rejectedBy, reason) => {
    const res = await pool.query(
        `UPDATE invoices SET
            status = 'rejected',
            approved_by = NULL,
            rejection_reason = $1,
            updated_at = NOW()
         WHERE id = $2 AND company_id = $3
           AND status = 'pending'
         RETURNING id, status`,
        [reason || null, invoiceId, companyId]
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
         RETURNING id, status`,
        [invoiceId, companyId]
    );
    return res.rows[0] ?? null;
};

export const getInvoiceStatsService = async (companyId) => {
    const res = await pool.query(
        `SELECT
            COUNT(*)                                                             AS total,
            COUNT(*) FILTER (WHERE status = 'draft')                             AS drafts,
            COUNT(*) FILTER (WHERE status = 'pending')                           AS pending_approval,
            COUNT(*) FILTER (WHERE status = 'approved')                          AS approved,
            COUNT(*) FILTER (WHERE status = 'submitted')                         AS submitted,
            COUNT(*) FILTER (WHERE status = 'validated')                         AS validated,
            COUNT(*) FILTER (WHERE status = 'cancelled')                         AS cancelled,
            COUNT(*) FILTER (WHERE status = 'rejected')                          AS rejected,
            COALESCE(SUM(total_payable_amount) FILTER (
                WHERE status IN ('submitted','validated')), 0)                    AS total_revenue
         FROM invoices
         WHERE company_id = $1`,
        [companyId]
    );
    return res.rows[0];
};