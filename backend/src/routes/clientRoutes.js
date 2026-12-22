import express from 'express';

import {
    getClientById,
    getClients,
    createClient,
    updateClient,
    deleteClient,
    getRemovedClients,
    restoreClient,
    verifyClientTin,
    findClientTin
} from '../controllers/clientController.js';

import { requireAdmin, requireAuth } from '../middlewares/authMiddleware.js';
import { can } from '../middlewares/permissionMiddleware.js';
 
const router = express.Router();

router.get( '/', requireAuth, can('can_view_history'), getClients);

// Before '/:id': LHDN's Search Taxpayer's TIN, by ID number (or name).
router.get( '/find-tin', requireAuth, can('can_upload'), findClientTin);

router.get( '/removed', requireAuth, requireAdmin, getRemovedClients);
router.patch('/:id/restore', requireAuth, requireAdmin, restoreClient);

router.get( '/:id', requireAuth, can('can_view_history'), getClientById);
router.post('/', requireAuth, can('can_upload'), createClient);
router.put( '/:id', requireAuth, can('can_upload'), updateClient);
router.post('/:id/verify-tin', requireAuth, can('can_upload'), verifyClientTin);
router.delete('/:id', requireAuth, can('can_upload'), deleteClient);

export default router;