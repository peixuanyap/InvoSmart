import express from 'express';
import { getPrecheck, postPrecheckFeedback, getPrecheckStats, getLhdnHelp } from '../controllers/precheckController.js';
import { requireAuth, requireAdmin, requireOwner } from '../middlewares/authMiddleware.js';
import { can, canAny } from '../middlewares/permissionMiddleware.js';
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
    resubmitInvoice,
    submitInvoiceToLhdn,
    getLhdnDocumentDetails,
    previewUbl,
    downloadUbl,
    validateInvoice,
    validateSingleField,
    getDashboard,
    searchInvoices,
    getSigningStatus,
    uploadSigningCertificate,
    removeSigningCertificate,
    previewSignature,
    getLhdnWindow,
    cancelInvoiceInLhdn,
    getLhdnConnection, getLhdnStatus,
    saveLhdnCredentials,
    removeLhdnCredentials, getInvoiceAttachment } from '../controllers/invoiceController.js';
import { extractReceiptDraft } from '../controllers/receiptController.js';
import { ALLOWED_RECEIPT_TYPES } from '../services/aiService.js';

const router = express.Router();

router.use(requireAuth, attachPermissions);

// Static paths must be declared before '/:id', otherwise Express matches them
// as an id parameter and they never reach their handler.
router.get('/next-number', can('can_upload'), getNextInvoiceNumber);
router.get('/dashboard', can('can_view_history'), getDashboard);
router.get('/search', can('can_view_history'), searchInvoices);
router.get('/signing-status', can('can_view_history'), getSigningStatus);
router.get('/lhdn-connection', requireAdmin, getLhdnConnection);
router.get('/lhdn-status', getLhdnStatus);
// The company's own MyInvois Client ID and Secret: owner only, never readable.
router.put('/lhdn-credentials', requireOwner, saveLhdnCredentials);
router.delete('/lhdn-credentials', requireOwner, removeLhdnCredentials);
// The company's own digital signature certificate (owner only).
router.put('/lhdn-certificate', requireOwner, express.json({ limit: '200kb' }), uploadSigningCertificate);
router.delete('/lhdn-certificate', requireOwner, removeSigningCertificate);
router.post('/validate-field', validateSingleField);
// How users respond to the pre-submission check's findings (admins).
router.get('/precheck/stats', requireAdmin, getPrecheckStats);

// Read a receipt with the ai-service and return a prefilled draft (nothing is
// saved). The file is sent as the raw request body; the limit sits just above
// the ai-service's own 10 MB cap so oversize files get its clearer message.
router.post(
  '/extract-receipt',
  can('can_upload'),
  express.raw({ type: ALLOWED_RECEIPT_TYPES, limit: '11mb' }),
  extractReceiptDraft,
);
// My Documents (createdByMe=true) lists the caller's own documents, so anyone
// who can create documents may load it; the company-wide list needs history.
router.get('/', (req, res, next) =>
  (req.query.createdByMe === 'true' ? canAny(['can_view_history', 'can_upload']) : can('can_view_history'))(req, res, next),
  getInvoices);
// A creator may always open their own document; anything else needs history.
router.get('/:id', canAny(['can_view_history', 'can_upload']), getInvoiceById);
// Pre-submission check: findings with suggested fixes, and what users did with them.
router.get('/:id/precheck', canAny(['can_view_history', 'can_upload']), getPrecheck);
router.post('/:id/precheck/feedback', canAny(['can_view_history', 'can_upload']), postPrecheckFeedback);
// Plain-language help for LHDN's rejection reasons (table, then the LLM).
router.get('/:id/lhdn-help', canAny(['can_view_history', 'can_upload']), getLhdnHelp);
// One attached file, to view (PDF, image) or download (Excel).
router.get('/:id/attachments/:attId', canAny(['can_view_history', 'can_upload']), getInvoiceAttachment);
router.post('/', can('can_upload'), createInvoice);
router.put('/:id', can('can_upload'), updateInvoice);
router.patch('/:id/lhdn', updateLhdnStatus);
router.patch('/:id/cancel', can('can_upload'), cancelInvoice);
router.patch('/:id/submit', can('can_upload'), submitForApproval);
router.patch('/:id/approve', can('can_approve_invoices'), approveInvoice);
router.patch('/:id/reject', can('can_approve_invoices'), rejectInvoice);
router.patch('/:id/resubmit', can('can_upload'), resubmitInvoice);

// ── LHDN MyInvois ──────────────────────────────────────────────────────────────
router.post('/:id/submit-lhdn', can('can_approve_invoices'), submitInvoiceToLhdn);
router.get ('/:id/lhdn-details', can('can_view_history'), getLhdnDocumentDetails);
router.get ('/:id/lhdn-window',  can('can_view_history'), getLhdnWindow);
router.post('/:id/lhdn-cancel',  can('can_approve_invoices'), cancelInvoiceInLhdn);
router.get ('/:id/preview-ubl',  can('can_view_history'), previewUbl);

// ── UBL document download (format = json | xml) ──────────────────────────
// Gated on can_export, matching the existing PDF export permission.
router.get ('/:id/download/:format', can('can_export'), downloadUbl);

// ── Pre-submission validation ───────────────────────────────────────
// Dry-run the LHDN field checks without submitting.
router.get ('/:id/validate', can('can_view_history'), validateInvoice);

// Sign the document and verify it locally, without submitting.
router.get ('/:id/signature', can('can_view_history'), previewSignature);

export default router;