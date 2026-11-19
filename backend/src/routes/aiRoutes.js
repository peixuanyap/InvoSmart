import express from 'express';
import { requireAuth, requireAdmin } from '../middlewares/authMiddleware.js';
import { can, attachPermissions } from '../middlewares/permissionMiddleware.js';
import { ALLOWED_RECEIPT_TYPES } from '../services/aiService.js';
import {
  health,
  llmOptions,
  quality,
  annotate,
  compare,
  classify,
  classifyBatch,
  corrections,
  learningStats,
  correctionsExport,
  retrain,
  retrainStatus,
} from '../controllers/aiController.js';
import { extractReceiptDraft } from '../controllers/receiptController.js';

// Every ai-service endpoint, behind the backend's auth. The frontend never
// talks to the ai-service directly.
const router = express.Router();

router.use(requireAuth, attachPermissions);

// Files are sent as the raw request body with their own Content-Type; the
// limit sits just above the ai-service's 10 MB cap so it gives the clearer message.
const rawFile = express.raw({ type: ALLOWED_RECEIPT_TYPES, limit: '11mb' });

router.get('/health', health);
router.get('/llm-options', can('can_upload'), llmOptions);

// Reading receipts (same permission as creating an invoice)
router.post('/extract', can('can_upload'), rawFile, extractReceiptDraft);
router.post('/quality', can('can_upload'), rawFile, quality);
router.post('/annotate', can('can_upload'), rawFile, annotate);
router.post('/compare', can('can_upload'), rawFile, compare);
router.post('/classify', can('can_upload'), classify);
router.post('/classify-batch', can('can_upload'), classifyBatch);
router.post('/corrections', can('can_upload'), corrections);

// Model learning (admins only)
router.get('/learning/stats', requireAdmin, learningStats);
router.get('/corrections/export', requireAdmin, correctionsExport);
router.post('/retrain', requireAdmin, retrain);
router.get('/retrain/status', requireAdmin, retrainStatus);

export default router;
