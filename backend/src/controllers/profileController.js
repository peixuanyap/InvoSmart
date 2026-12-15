import { checkCompanyTaxProfile } from './authController.js';
import pool from '../config/db.js';
import { resolveSigningCredentials } from '../services/signingCertificates.js';
import { askLhdnNow, tinRefusal } from '../services/tinCheck.js';

const handleResponse = (res, code, msg, data = null) =>
    res.status(code).json({ statusCode: code, message: msg, data });

export const updateProfile = async (req, res, next) => {
    try {
        const { name, phone } = req.body;
        if (!name || name.trim().length < 2)
            return handleResponse(res, 400, 'Name must be at least 2 characters');

        await pool.query(
            `UPDATE users SET name = $1, updated_at = NOW()
             WHERE id = $2`,
            [name.trim(), req.user.id]
        );

        if (phone !== undefined) {
            await pool.query(
                `UPDATE users SET phone = $1 WHERE id = $2`,
                [phone || null, req.user.id]
            ).catch(() => {}); // silently ignore if column doesn't exist yet
        }

        handleResponse(res, 200, 'Profile updated successfully');
    } catch (error) { next(error); }
};

export const getCompany = async (req, res, next) => {
    try {
        const result = await pool.query(
            `SELECT c.*, a.add_line1, a.add_line2, a.add_line3,
                    a.city, a.state, a.postcode, a.country
             FROM companies c
             LEFT JOIN addresses a ON c.address_id = a.id
             WHERE c.id = $1`,
            [req.user.company_id]
        );
        if (!result.rows[0])
            return handleResponse(res, 404, 'Company not found');
        handleResponse(res, 200, 'Company retrieved', result.rows[0]);
    } catch (error) { next(error); }
};

export const updateCompany = async (req, res, next) => {
    try {
        const {
            name, tin, registrationType, registrationNo,
            sst, tourismTaxRegNo, msicCode, businessDescription, certexNo,
            phone, email,
            addLine1, addLine2, addLine3, city, state, postcode, country,
            sstRegistered,
        } = req.body;

        const taxProfileError = checkCompanyTaxProfile({ msicCode, businessDescription, sst, sstRegistered });
        if (taxProfileError) return handleResponse(res, 400, taxProfileError);

        // Get current company
        const companyRes = await pool.query(
            'SELECT * FROM companies WHERE id = $1',
            [req.user.company_id]
        );
        const company = companyRes.rows[0];
        if (!company) return handleResponse(res, 404, 'Company not found');

        // A changed TIN or ID number is checked with LHDN first (when this
        // company is connected to MyInvois); one LHDN cannot find is not saved.
        const identityChanged =
            String(tin ?? '').trim().toUpperCase() !== String(company.tin ?? '').trim().toUpperCase() ||
            String(registrationType ?? '') !== String(company.registration_type ?? '') ||
            String(registrationNo ?? '').trim() !== String(company.registration_no ?? '').trim();
        if (identityChanged) {
            const identity = { tin, registrationType, registrationNo };
            const verdict = await askLhdnNow(identity);
            if (verdict && verdict.valid === false) return handleResponse(res, 400, tinRefusal(identity));
        }

        // Update address
        if (company.address_id) {
            await pool.query(
                `UPDATE addresses SET add_line1=$1, add_line2=$2, add_line3=$3,
                 city=$4, state=$5, postcode=$6, country=$7 WHERE id=$8`,
                [addLine1, addLine2||'', addLine3||'', city, state, postcode, country || 'Malaysia', company.address_id]
            );
        }

        // Update company
        await pool.query(
            `UPDATE companies SET
             name=$1, tin=$2, registration_type=$3, registration_no=$4,
             sst=$5, tourism_tax_registration_no=$6, msic_code=$7,
             business_description=$8, phone=$9, email=$10,
             certex_no=$11, sst_registered=$13, updated_at=NOW()
             WHERE id=$12`,
            [
                name, tin, registrationType, registrationNo,
                // NULL, not '': companies.sst is UNIQUE, and two unregistered
                // companies would otherwise collide on the empty string.
                sstRegistered === false ? null : (sst || null), tourismTaxRegNo||'', msicCode||'',
                businessDescription||'', phone||'', email||'',
                // NULL rather than '' so the UBL builder omits the element
                // entirely for companies that are not certified exporters.
                certexNo || null,
                req.user.company_id,
                sstRegistered !== false,
            ]
        );

        handleResponse(res, 200, 'Company updated successfully');
    } catch (error) { next(error); }
};

export const updateInvoiceSettings = async (req, res, next) => {
    try {
        // Signing needs a certificate. Without one the switch would be on but
        // every document would still go out unsigned (v1.0), so refuse it.
        if (req.body?.digitalSignature === true && !(await resolveSigningCredentials(req.user.company_id).catch(() => null)))
            return handleResponse(res, 400,
                'Upload your X.509 certificate under MyInvois API before turning on the digital signature.');
        // Store as JSON in a settings column — add to companies table if needed
        const settings = JSON.stringify(req.body);
        await pool.query(
            `UPDATE companies SET invoice_settings = $1, updated_at = NOW() WHERE id = $2`,
            [settings, req.user.company_id]
        ).catch(async () => {
            // Add column if it doesn't exist
            await pool.query(
                `ALTER TABLE companies ADD COLUMN IF NOT EXISTS invoice_settings JSONB`
            );
            await pool.query(
                `UPDATE companies SET invoice_settings = $1 WHERE id = $2`,
                [settings, req.user.company_id]
            );
        });
        handleResponse(res, 200, 'Invoice settings saved');
    } catch (error) { next(error); }
};