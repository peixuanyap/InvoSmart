import express from 'express';

import {
    getClientById,
    getClients,
    createClient,
    updateClient,
    deleteClient,
} from '../controllers/clientController.js';

import { requireAuth } from '../middlewares/authMiddleware.js';
import { can } from '../middlewares/permissionMiddleware.js';
 
const router = express.Router();

router.get( '/', requireAuth, can('can_view_history'), getClients);
router.get( '/:id', requireAuth, can('can_view_history'), getClientById);
router.post('/', requireAuth, can('can_upload'), createClient);
router.put( '/:id', requireAuth, can('can_upload'), updateClient);
router.delete('/:id', requireAuth, can('can_manage_users'), deleteClient);
 
export default router;