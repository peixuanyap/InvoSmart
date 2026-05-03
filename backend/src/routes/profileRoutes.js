import express from 'express';

import { 
    updateProfile, 
    getCompany, 
    updateCompany, 
    updateInvoiceSettings 
} from '../controllers/profileController.js';

import { 
    requireAuth, 
    requireAdmin 
} from '../middlewares/authMiddleware.js';
 
const router = express.Router();
 
router.patch('/user/profile', requireAuth, updateProfile);
router.get('/company', requireAuth, getCompany);
router.patch('/company', requireAuth, requireAdmin, updateCompany);
router.patch('/company/invoice-settings', requireAuth, requireAdmin, updateInvoiceSettings);
 
export default router;