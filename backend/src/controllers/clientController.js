import {
    getClientsByCompanyService,
    getClientByIdService,
    createClientService,
    updateClientService,
    deleteClientService,
    getClientStatsService,
} from '../models/clientModel.js';

const handleResponse = (res, statusCode, message, data = null) => {
  res.status(statusCode).json({
    statusCode,
    message,
    data
  });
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
        if (!['general_public', 'exempted'].includes(category) && !tin) {
            return handleResponse(res, 400, 'TIN is required for this client category');
        }
 
        // For company / individual: require registration
        if (['company', 'individual', 'foreign_company', 'foreign_individual'].includes(category)) {
            if (!registrationType || !registrationNo) {
                return handleResponse(res, 400, 'Registration type and number are required');
            }
        }
 
        // Auto-set TIN for general_public and exempted
        const resolvedTIN = ['general_public', 'exempted'].includes(category)
            ? 'EI00000000010'
            : tin;
 
        const newClient = await createClientService({
            companyId, category, name,
            tin: resolvedTIN,
            registrationType, registrationNo,
            sst, msicCode, phone, email, notes,
            createdBy: req.user.id,
            addLine1, addLine2, addLine3, city, state, postcode,
            country: country || 'Malaysia',
        });
 
        console.log(`✓ Client created: ${name} (${category}) by user ${req.user.id}`);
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