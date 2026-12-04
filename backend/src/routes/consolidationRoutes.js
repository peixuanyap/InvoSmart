import express from 'express';
import { requireAuth } from '../middlewares/authMiddleware.js';
import { can, attachPermissions } from '../middlewares/permissionMiddleware.js';
import {
  getRules,
  listBatches,
  createBatch,
  getBatch,
  updateBatch,
  addEntries,
  updateEntry,
  deleteEntries,
  addDailyRows,
  importEntries,
  downloadTemplate,
  scanReceipt,
  getAttachment,
  moveOut,
  previewBatch,
  downloadBatchDocument,
  submitBatch,
} from '../controllers/consolidationController.js';
import { IMPORT_TYPES } from '../services/consolidationImport.js';
import { ALLOWED_RECEIPT_TYPES } from '../services/aiService.js';

const router = express.Router();

router.use(requireAuth, attachPermissions);
// Mounted before the app-wide JSON parser (100 kb), because a month of rows
// pasted from Excel is larger. Non-JSON bodies (file uploads) pass through.
router.use(express.json({ limit: '5mb' }));

// Static paths before '/:id'.
router.get('/rules', can('can_view_history'), getRules);
router.get('/template.:format', can('can_upload'), downloadTemplate);

router.get('/', can('can_view_history'), listBatches);
router.post('/', can('can_upload'), createBatch);
router.get('/:id', can('can_view_history'), getBatch);
router.patch('/:id', can('can_upload'), updateBatch);
router.get('/:id/preview', can('can_view_history'), previewBatch);
router.get('/:id/download/:format', can('can_view_history'), downloadBatchDocument);
router.post('/:id/submit', can('can_approve_invoices'), submitBatch);

router.post('/:id/entries', can('can_upload'), addEntries);
router.delete('/:id/entries', can('can_upload'), deleteEntries);
router.put('/:id/entries/:entryId', can('can_upload'), updateEntry);
router.delete('/:id/entries/:entryId', can('can_upload'), deleteEntries);
router.post('/:id/entries/:entryId/move-out', can('can_upload'), moveOut);
router.post('/:id/daily', can('can_upload'), addDailyRows);

// Files arrive as the raw request body, like /api/invoices/extract-receipt.
router.post('/:id/import', can('can_upload'), express.raw({ type: IMPORT_TYPES, limit: '5mb' }), importEntries);
router.post('/:id/scan', can('can_upload'), express.raw({ type: ALLOWED_RECEIPT_TYPES, limit: '11mb' }), scanReceipt);
router.get('/:id/attachments/:attId', can('can_view_history'), getAttachment);

export default router;
