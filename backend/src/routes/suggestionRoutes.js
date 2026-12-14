import express from 'express';
import {
  getItemSuggestions, getLastClientDetails, postClientMatch, postSuggestionFeedback, getSuggestionStats,
} from '../controllers/suggestionController.js';
import { requireAuth, requireAdmin } from '../middlewares/authMiddleware.js';
import { attachPermissions, can } from '../middlewares/permissionMiddleware.js';

// Suggestions from the company's past invoices, used while creating one.
const router = express.Router();
router.use(requireAuth, attachPermissions);

router.get('/items', can('can_upload'), getItemSuggestions);
router.get('/clients/:id/last', can('can_upload'), getLastClientDetails);
router.post('/client-match', can('can_upload'), postClientMatch);
router.post('/feedback', can('can_upload'), postSuggestionFeedback);
router.get('/stats', requireAdmin, getSuggestionStats);

export default router;
