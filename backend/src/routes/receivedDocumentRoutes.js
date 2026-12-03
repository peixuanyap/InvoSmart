import express from 'express';
import { requireAuth } from '../middlewares/authMiddleware.js';
import { can, attachPermissions } from '../middlewares/permissionMiddleware.js';
import { listReceived, getReceived, downloadReceived, rejectReceived } from '../controllers/receivedDocumentController.js';

const router = express.Router();

router.use(requireAuth, attachPermissions);

router.get('/', can('can_view_history'), listReceived);
router.get('/:uuid', can('can_view_history'), getReceived);
router.get('/:uuid/download', can('can_view_history'), downloadReceived);
router.post('/:uuid/reject', can('can_approve_invoices'), rejectReceived);

export default router;
