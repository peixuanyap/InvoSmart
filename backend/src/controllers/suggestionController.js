// backend/src/controllers/suggestionController.js
// Suggestions from the company's past invoices (services/suggestions.js).
//
//   GET  /api/suggestions/items?q=&currency=     past line items like q
//   GET  /api/suggestions/clients/:id/last?typeCode=   the last invoice's details
//   POST /api/suggestions/client-match           { name, tin, regNo, excludeId }
//   POST /api/suggestions/feedback               { kind, key, choice, action }
//   GET  /api/suggestions/stats                  picked / dismissed (admins)

import {
  suggestItems, lastClientDetails, matchClients, recordSuggestionFeedback, suggestionStats,
} from "../services/suggestions.js";

const handleResponse = (res, statusCode, message, data = null) =>
  res.status(statusCode).json({ status: statusCode, message, data });

const KINDS = ["item", "client_details", "client_match"];

export const getItemSuggestions = async (req, res, next) => {
  try {
    const out = await suggestItems({
      companyId: req.user.company_id, user: req.user, perms: req.permissions,
      query: req.query.q, currency: req.query.currency,
    });
    handleResponse(res, 200, "Item suggestions", out);
  } catch (err) {
    next(err);
  }
};

export const getLastClientDetails = async (req, res, next) => {
  try {
    const out = await lastClientDetails({
      companyId: req.user.company_id, user: req.user, perms: req.permissions,
      clientId: Number.parseInt(req.params.id, 10), typeCode: req.query.typeCode,
    });
    handleResponse(res, 200, out ? "Details from the last invoice" : "No earlier invoice to this client", out);
  } catch (err) {
    next(err);
  }
};

export const postClientMatch = async (req, res, next) => {
  try {
    const { name, tin, regNo, excludeId } = req.body || {};
    const matches = await matchClients({ companyId: req.user.company_id, name, tin, regNo, excludeId });
    handleResponse(res, 200, matches.length ? "Possible existing clients" : "No existing client matches", { matches });
  } catch (err) {
    next(err);
  }
};

export const postSuggestionFeedback = async (req, res, next) => {
  try {
    const { kind, key, choice, action } = req.body || {};
    if (!KINDS.includes(kind) || !key || !["picked", "dismissed"].includes(action)) {
      return handleResponse(res, 400, "kind, key and action (picked or dismissed) are required");
    }
    await recordSuggestionFeedback({ companyId: req.user.company_id, userId: req.user.id, kind, key, choice, action });
    handleResponse(res, 201, "Recorded");
  } catch (err) {
    next(err);
  }
};

export const getSuggestionStats = async (req, res, next) => {
  try {
    handleResponse(res, 200, "Suggestion feedback", await suggestionStats(req.user.company_id));
  } catch (err) {
    next(err);
  }
};
