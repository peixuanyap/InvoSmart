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
import { generalTinFor, RESERVED_TINS, normalizeIdNumber, validateRegistration } from '../services/lhdnValidation.js';
import { clientAddressError } from '../services/clientAddress.js';
import { validateTaxpayer, searchTaxpayerTin, connectionState, CONNECT_WHERE } from '../services/lhdnService.js';
import { askLhdnNow, tinRefusal, tinQuestion } from '../services/tinCheck.js';

const LHDN_UNREACHABLE = 'LHDN did not answer the check of this TIN with the ID number, so the client was not saved. ' +
    'Try again in a moment.';

/**
 * The company has no MyInvois Client ID and Secret: LHDN cannot be asked about
 * this TIN, and nobody but the owner can fix that. Told apart from LHDN being
 * slow or down (503), so the screen can say who to ask (code LHDN_NOT_CONFIGURED).
 */
const notConnected = async (res, req) => {
    const { state } = await connectionState(req.user.company_id);
    if (state !== 'missing') return false;
    const owner = req.user.role === 'super_admin';
    handleResponse(res, 409,
        'This company is not connected to MyInvois yet, so LHDN cannot check this TIN and the client was not saved. ' +
        (owner ? `Add your MyInvois Client ID and Secret under ${CONNECT_WHERE}, then save again.`
               : 'Ask the company owner to add the MyInvois Client ID and Secret, then save again. ' +
                 'A client with a general TIN (for example the general public) can be saved now.'),
        { code: 'LHDN_NOT_CONFIGURED' });
    return true;
};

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
const storeTinVerdict = (clientId, valid, message) =>
  pool.query(
    `UPDATE clients
        SET tin_validated = $1,
            tin_validated_at = CASE WHEN $1::boolean IS NULL THEN NULL ELSE NOW() END,
            tin_validation_message = $2
      WHERE id = $3`,
    [valid, message, clientId],
  );

const cacheTinVerdict = async (clientId, identity) => {
  const q = tinQuestion(identity);
  try {
    // The previous answer was about the old TIN / ID number: it no longer
    // applies, whether or not LHDN can be asked again right now.
    await storeTinVerdict(clientId, null, null);
    if (!q) return;
    const result = await validateTaxpayer(q.tin, q.idType, q.idValue);
    await storeTinVerdict(clientId, result.valid, result.message || null);
    console.log(
      `  TIN ${q.tin}: ${result.valid ? "valid" : "INVALID"}` +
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

// A client is saved only after LHDN confirms its TIN (see createClient).
export const createClient = async (req, res, next) => {
    try {
        const companyId = req.user.company_id;
        if (!companyId) 
            return handleResponse(res, 400, 'Your account is not linked to a company');
 
        let {
            category, name, tin, registrationType, registrationNo,
            sst, msicCode, phone, email, notes,
            addLine1, addLine2, addLine3, city, state, postcode, country,
        } = req.body;

        // General Public is the buyer of a sale where nobody asked for their
        // own e-Invoice. LHDN fixes every field of that party: the name
        // "General Public", TIN EI00000000010 and "NA" for the rest (the
        // builder sends exactly those), so nothing else is asked for.
        if (category === 'general_public') {
            name = 'General Public';
            phone = phone || 'NA';
            addLine1 = addLine1 || 'NA';
            city = city || 'NA';
            state = state || '17';
            country = country || 'MYS';
        }

        // Validation
        const isGeneralPublic = category === 'general_public';

        if (!category || !name || !phone || !addLine1 || !city) {
            return handleResponse(res, 400, 'Fields are required');
        }

        country = String(country ?? '').trim().toUpperCase();
        state = String(state ?? '').trim();
        postcode = String(postcode ?? '').trim();

        const issue = clientAddressError({
            category,
            country,
            state,
            postcode
        });

        if (issue) {
            return handleResponse(res, 400, issue);
        }

        // For non-general-public / non-exempted: require TIN
        if (!generalTinFor(category) && !tin) {
            return handleResponse(res, 400, 'TIN is required for this client category');
        }
 
        // A foreign business with no registration number to give: LHDN takes "NA".
        if (category === 'foreign_company' && !String(registrationNo || '').trim()) {
            registrationType = registrationType || 'BRN';
            registrationNo = 'NA';
        }

        // Company / individual: their own; a foreign individual: passport (or MyPR / MyKAS)
        if (['company', 'individual', 'foreign_company', 'foreign_individual'].includes(category)) {
            if (!registrationType || !registrationNo) {
                return handleResponse(res, 400, 'Registration type and number are required');
            }
        }

        // An email is needed to send the buyer their e-Invoice; General
        // Public has no one to send it to.
        if (!isGeneralPublic && !String(email || '').trim()) {
            return handleResponse(res, 400, 'Email address is required');
        }

        // 040821-10-0604 is saved and sent to LHDN as 040821100604.
        if (registrationNo && registrationNo !== 'NA') {
            registrationNo = normalizeIdNumber(registrationType, registrationNo);
            const idCheck = validateRegistration(registrationType, registrationNo);
            if (!idCheck.valid) return handleResponse(res, 400, idCheck.message);
        }
 
        // Auto-set the general TIN that matches the category. The four codes
        // are NOT interchangeable — 010 general public, 020 foreign buyer,
        // 030 foreign supplier, 040 government/exempt — and LHDN treats the
        // wrong one as misstating the transaction. This mirrors the frontend
        // rule, because a direct API call bypasses the form entirely.
        const resolvedTIN = generalTinFor(category) || tin;

        // With a MyInvois connection, LHDN is asked first: a TIN it cannot
        // find with this ID number is not saved.
        const identity = { tin: resolvedTIN, registrationType, registrationNo };
        if (tinQuestion(identity) && await notConnected(res, req)) return;
        const verdict = await askLhdnNow(identity);
        if (verdict && verdict.valid === false) return handleResponse(res, 400, tinRefusal(identity));
        // A client is saved only once LHDN has confirmed its TIN with its ID
        // number (general TINs aside), so every client on an invoice is one
        // LHDN will accept.
        if (tinQuestion(identity) && !verdict) return handleResponse(res, 503, LHDN_UNREACHABLE);
 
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

        // LHDN's answer is kept on the record; without one, ask again in the
        // background so the result shows a moment later.
        if (verdict) await storeTinVerdict(newClient.id, verdict.valid, verdict.message || null);
        else cacheTinVerdict(newClient.id, identity);

        handleResponse(res, 201, 'Client created successfully', newClient);
    } catch (error) { next(error); }
};

export const updateClient = async (req, res, next) => {
    try {
        const id = parseInt(req.params.id);
        const before = await getClientByIdService(id, req.user.company_id);
        if (!before) {
            return handleResponse(res, 404, 'Client not found');
        }

        for (const key of ['country', 'state', 'postcode']) {
            if (req.body[key] !== undefined) {
                req.body[key] = String(req.body[key] ?? '').trim();
            }
        }

        if (req.body.country) {
            req.body.country = req.body.country.toUpperCase();
        }

        const issue = clientAddressError(req.body, before);

        if (issue) {
            return handleResponse(res, 400, issue);
        }

        // Preserve existing address fields when omitted
        if (req.body.addLine1 && req.body.city) {
            for (const key of ['country', 'state', 'postcode']) {
                if (req.body[key] === undefined) {
                    req.body[key] = before[key];
                }
            }
        }

        const category = req.body.category ?? before.category;
        if (category !== 'general_public' && req.body.email !== undefined && !String(req.body.email || '').trim()) {
            return handleResponse(res, 400, 'Email address is required');
        }
        if (req.body.registrationNo && req.body.registrationNo !== 'NA') {
            const type = req.body.registrationType ?? before.registration_type;
            req.body.registrationNo = normalizeIdNumber(type, req.body.registrationNo);
            const idCheck = validateRegistration(type, req.body.registrationNo);
            if (!idCheck.valid) return handleResponse(res, 400, idCheck.message);
        }

        // Re-validate only when an identity field actually changed, so editing
        // a phone number does not spend an LHDN call.
        const { tin, registrationType, registrationNo } = req.body;
        const identityChanged =
            (tin !== undefined && String(tin ?? '').trim().toUpperCase() !== String(before?.tin ?? '').trim().toUpperCase()) ||
            (registrationType !== undefined && String(registrationType ?? '') !== String(before?.registration_type ?? '')) ||
            (registrationNo !== undefined && String(registrationNo ?? '').trim() !== String(before?.registration_no ?? '').trim());
        const identity = {
            tin: tin ?? before.tin,
            registrationType: registrationType ?? before.registration_type,
            registrationNo: registrationNo ?? before.registration_no,
        };
        // A changed TIN or ID number is checked with LHDN before it is saved.
        if (identityChanged && tinQuestion(identity) && await notConnected(res, req)) return;
        const verdict = identityChanged ? await askLhdnNow(identity) : null;
        if (verdict && verdict.valid === false) return handleResponse(res, 400, tinRefusal(identity));
        if (identityChanged && tinQuestion(identity) && !verdict) return handleResponse(res, 503, LHDN_UNREACHABLE);

        const updated = await updateClientService(
            id, req.user.company_id, req.body
        );

        if (!updated)
            return handleResponse(res, 404, 'Client not found');

        if (verdict) await storeTinVerdict(id, verdict.valid, verdict.message || null);
        else if (identityChanged || before?.tin_validated == null) cacheTinVerdict(id, identity);

        handleResponse(res, 200, 'Client updated', updated);
    } catch (error) { next(error); }
};

// ── POST /api/clients/:id/verify-tin ──────────────────────────────────────────
// Asks LHDN now ("Check with LHDN" on the client) and waits for the answer,
// skipping the cache: the user may just have fixed the TIN on the portal side.
export const verifyClientTin = async (req, res, next) => {
    try {
        const id = parseInt(req.params.id);
        const client = await getClientByIdService(id, req.user.company_id);
        if (!client) return handleResponse(res, 404, 'Client not found');

        const q = tinQuestion({
            tin: client.tin,
            registrationType: client.registration_type,
            registrationNo: client.registration_no,
        });
        if (!q) {
            await storeTinVerdict(id, null, null);
            return handleResponse(res, 200, 'Nothing to check: this client uses a general TIN or has no ID number', {
                tin_validated: null, tin_validated_at: null, tin_validation_message: null,
            });
        }

        let result;
        try {
            result = await validateTaxpayer(q.tin, q.idType, q.idValue, { fresh: true });
        } catch (err) {
            // No credentials, LHDN down, throttled: say so, keep the last answer.
            return handleResponse(res, 503, `LHDN could not be asked: ${err.message}`);
        }
        await storeTinVerdict(id, result.valid, result.message || null);
        const fresh = await getClientByIdService(id, req.user.company_id);
        handleResponse(res, 200, result.valid ? 'LHDN confirmed this TIN' : 'LHDN did not accept this TIN', {
            tin_validated: fresh.tin_validated,
            tin_validated_at: fresh.tin_validated_at,
            tin_validation_message: fresh.tin_validation_message,
        });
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

/**
 * GET /api/clients/find-tin?idType=BRN&idValue=202201034567[&name=...]
 * Asks LHDN for the TIN that belongs to an ID number, so the user does not
 * have to look it up on MyTax. The TIN found still goes through the usual
 * check when the client is saved.
 */
export const findClientTin = async (req, res, next) => {
    try {
        const idType = String(req.query.idType || '').trim().toUpperCase();
        const name = String(req.query.name || '').trim();
        let idValue = String(req.query.idValue || '').trim();
        if (['NRIC', 'ARMY'].includes(idType)) idValue = idValue.replace(/[\s-]/g, '');
        const hasId = ['BRN', 'NRIC', 'PASSPORT', 'ARMY'].includes(idType) && !!idValue;
        if (!hasId && !name) {
            return handleResponse(res, 400, 'Enter the ID type and number (or the name) to find the TIN.');
        }
        if (await notConnected(res, req)) return;
        const r = await searchTaxpayerTin({ idType: hasId ? idType : '', idValue: hasId ? idValue : '', name: hasId ? '' : name });
        return handleResponse(res, 200, r.message, { found: r.found, tin: r.tin ?? null });
    } catch (err) {
        if (!err.statusCode || err.statusCode >= 500) {
            return handleResponse(res, 503, 'LHDN did not answer the TIN search. Try again in a moment, or type the TIN yourself.');
        }
        next(err);
    }
};