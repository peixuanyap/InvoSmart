import express from 'express';
import { requireAuth } from '../middlewares/authMiddleware.js';
import { can } from '../middlewares/permissionMiddleware.js';
import { attachPermissions } from '../middlewares/permissionMiddleware.js';
import {
    getInvoiceById,
    getInvoices,
    getNextInvoiceNumber,
    createInvoice,
    updateInvoice,
    updateLhdnStatus,
    cancelInvoice,
    submitForApproval,
    approveInvoice,
    rejectInvoice,
    resubmitInvoice
} from '../controllers/invoiceController.js';

const router = express.Router();

router.use(requireAuth, attachPermissions);

router.get('/next-number', can('can_upload'), getNextInvoiceNumber);
router.get('/', can('can_view_history'), getInvoices);
router.get('/:id', can('can_view_history'), getInvoiceById);
router.post('/', can('can_upload'), createInvoice);
router.put('/:id', can('can_upload'), updateInvoice);
router.patch('/:id/lhdn', updateLhdnStatus);
router.patch('/:id/cancel', can('can_upload'), cancelInvoice);
router.patch('/:id/submit', can('can_upload'), submitForApproval);
router.patch('/:id/approve', can('can_approve_invoices'), approveInvoice);
router.patch('/:id/reject', can('can_approve_invoices'), rejectInvoice);
router.patch('/:id/resubmit', can('can_upload'), resubmitInvoice);

export default router;
