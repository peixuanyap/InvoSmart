import express from 'express';

import {
  getCompanyUsers,
  inviteStaff,
  validateInviteToken,
  acceptInvite,
  resendInvite,
  revokeInvite,
  deactivateUser,
  activateUser,
} from '../controllers/adminController.js';

import { requireAuth, requireAdmin } from '../middlewares/authMiddleware.js'

const router = express.Router();

router.get('/invite/validate', validateInviteToken);
router.post('/invite/accept', acceptInvite);

// Protected
router.get('/users', requireAuth, requireAdmin, getCompanyUsers);
router.post('/invite', requireAuth, requireAdmin, inviteStaff);
router.post('/invite/:id/resend', requireAuth, requireAdmin, resendInvite);
router.delete('/invite/:id', requireAuth, requireAdmin, revokeInvite);
router.patch('/users/:id/deactivate', requireAuth, requireAdmin, deactivateUser);
router.patch('/users/:id/activate', requireAuth, requireAdmin, activateUser);

export default router;