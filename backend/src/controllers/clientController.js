import {
    getClientsByCompanyService,
    getClientByIdService,
    createClientService,
    updateClientService,
    deleteClientService,
    getClientStatsService,
    getRemovedClientsByCompanyService,
    restoreClientService,
} from '../models/clientModel.js';
import pool from '../config/db.js';
import { generalTinFor, RESERVED_TINS } from '../services/lhdnValidation.js';
import { validateTaxpayer } from '../services/lhdnService.js';

const handleResponse = (res, statusCode, message, data = null) => {
  res.status(statusCode).json({
    statusCode,
    message,
    data
  });
};


/**
 * Validates a client's TIN against LHDN and caches the verdict on the row.
 *
 * LHDN explicitly advises against calling Validate Taxpayer's TIN before every
 * submission — doing so "may result in these calls being flagged and
 * throttled". So the check runs HERE, when the record is saved, and submission
 * reads the stored verdict instead.
 *
 * Deliberately fire-and-forget: a slow or unavailable LHDN endpoint must never
 * block the user from saving a client. The verdict lands a moment later and the
 * UI picks it up on the next read.
 *
 * Reserved general TINs (EI000000000x0) are placeholders for parties with no
 * TIN of their own, so there is nothing to validate against.
 */
const cacheTinVerdict = async (clientId, { tin, registrationType, registrationNo }) => {
  const value = String(tin || "").trim().toUpperCase();
  if (!value || RESERVED_TINS.has(value)) return;
  if (!registrationNo) return;

  try {
    const idType = String(registrationType || "BRN").toUpperCase();
    const result = await validateTaxpayer(value, idType, registrationNo);
    await pool.query(
      `UPDATE clients
          SET tin_validated = $1,
              tin_validated_at = NOW(),
              tin_validation_message = $2
        WHERE id = $3`,
      [result.valid, result.message || null, clientId],
    );
    console.log(
      `  TIN ${value}: ${result.valid ? "valid" : "INVALID"}` +
      `${result.cached ? " (cached)" : ""} — ${result.message}`,
    );
  } catch (err) {
    // Network or auth failure is not the user's problem; leave the verdict
    // unset so it is retried next time the record is saved.
    console.warn(`  TIN validation unavailable for client ${clientId}: ${err.message}`);
  }
};

export const getClients = async (req, res, next) => {
    try {
        const companyId = req.user.company_id;
        if (!companyId) 
            return handleResponse(res, 400, 'Your account is not linked to a company');
 
        const { search = '', category = '' } = req.query;
        const [clients, stats] = await Promise.all([
            getClientsByCompanyService(companyId, search, category),
            getClientStatsService(companyId),
        ]);
 
        handleResponse(res, 200, 'Clients retrieved', { 
            clients, stats });
    } catch (error) { next(error); }
};

export const getClientById = async (req, res, next) => {
    try {
        const id = parseInt(req.params.id);

        const client = await getClientByIdService(req.params.id, req.user.company_id);
        if (!client) 
            return handleResponse(res, 404, 'Client not found');

        handleResponse(res, 200, 'Client retrieved', client);
    } catch (error) { next(error); }
};

export const createClient = async (req, res, next) => {
    try {
        const companyId = req.user.company_id;
        if (!companyId) 
            return handleResponse(res, 400, 'Your account is not linked to a company');
 
        const {
            category, name, tin, registrationType, registrationNo,
            sst, msicCode, phone, email, notes,
            addLine1, addLine2, addLine3, city, state, postcode, country,
        } = req.body;
 
        // Validation
        if (!category || !name || !phone || !addLine1 || !city || !state || !postcode) {
            return handleResponse(res, 400, 'Fields are required');
        }
 
        // For non-general-public / non-exempted: require TIN
        if (!generalTinFor(category) && !tin) {
            return handleResponse(res, 400, 'TIN is required for this client category');
        }
 
        // For company / individual: require registration
        if (['company', 'individual', 'foreign_company', 'foreign_individual'].includes(category)) {
            if (!registrationType || !registrationNo) {
                return handleResponse(res, 400, 'Registration type and number are required');
            }
        }
 
        // Auto-set the general TIN that matches the category. The four codes
        // are NOT interchangeable — 010 general public, 020 foreign buyer,
        // 030 foreign supplier, 040 government/exempt — and LHDN treats the
        // wrong one as misstating the transaction. This mirrors the frontend
        // rule, because a direct API call bypasses the form entirely.
        const resolvedTIN = generalTinFor(category) || tin;
 
        const newClient = await createClientService({
            companyId, category, name,
            tin: resolvedTIN,
            registrationType, registrationNo,
            sst, msicCode, phone, email, notes,
            createdBy: req.user.id,
            addLine1, addLine2, addLine3, city, state, postcode,
            country,
        });
 
        console.log(`✓ Client created: ${name} (${category}) by user ${req.user.id}`);

        // Fire-and-forget: the response does not wait on LHDN.
        cacheTinVerdict(newClient.id, {
            tin: resolvedTIN, registrationType, registrationNo,
        });

        handleResponse(res, 201, 'Client created successfully', newClient);
    } catch (error) { next(error); }
};

export const updateClient = async (req, res, next) => {
    try {
        const id = parseInt(req.params.id);

        const updated = await updateClientService(
            id, req.user.company_id, req.body
        );

        if (!updated)
            return handleResponse(res, 404, 'Client not found');

        // Re-validate only when an identity field actually changed, so editing
        // a phone number does not spend an LHDN call.
        const { tin, registrationType, registrationNo } = req.body;
        if (tin || registrationNo) {
            cacheTinVerdict(id, {
                tin: tin ?? updated.tin,
                registrationType: registrationType ?? updated.registration_type,
                registrationNo: registrationNo ?? updated.registration_no,
            });
        }

        handleResponse(res, 200, 'Client updated', updated);
    } catch (error) { next(error); }
};

export const deleteClient = async (req, res, next) => {
    try {
        const id = parseInt(req.params.id);
        await deleteClientService(req.params.id, req.user.company_id);
        handleResponse(res, 200, 'Client removed');
    } catch (error) { next(error); }
};

export const getRemovedClients = async (req, res, next) => {
    try {
        const companyId = req.user.company_id;
        if (!companyId)
            return handleResponse(res, 400, 'Your account is not linked to a company');
 
        const role = req.user.role;
        if (!['admin', 'super_admin'].includes(role))
            return handleResponse(res, 403, 'Only admins can view removed clients');
 
        const search = (req.query.search || '').trim();
        const clients = await getRemovedClientsByCompanyService(companyId, search);
 
        handleResponse(res, 200, 'Removed clients retrieved', { clients });
    } catch (error) { next(error); }
};

export const restoreClient = async (req, res, next) => {
    try {
        const companyId = req.user.company_id;
        const id = parseInt(req.params.id);
 
        const role = req.user.role;
        if (!['admin', 'super_admin'].includes(role))
            return handleResponse(res, 403, 'Only admins can restore clients');
 
        const restored = await restoreClientService(id, companyId);
 
        if (!restored)
            return handleResponse(res, 404, 'Client not found or is already active');
 
        console.log(`✓ Client ${id} restored by user ${req.user.id}`);
        handleResponse(res, 200, 'Client restored successfully', restored);
    } catch (error) { next(error); }
};