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
  updateUserRoleAndPermissions,
  transferOwnership,
} from '../controllers/adminController.js';

import { requireAuth, requireAdmin, requireOwner } from '../middlewares/authMiddleware.js'
import { can, canAny } from '../middlewares/permissionMiddleware.js';

const router = express.Router();

router.get('/invite/validate', validateInviteToken);
router.post('/invite/accept', acceptInvite);

// Protected
router.get('/users', requireAuth, canAny(['can_manage_users', 'can_invite_users']), getCompanyUsers);

router.post('/invite', requireAuth, can('can_invite_users'), inviteStaff);
router.post('/invite/:id/resend', requireAuth, can('can_invite_users'), resendInvite);
router.delete('/invite/:id', requireAuth, can('can_manage_users'), revokeInvite);

router.patch('/users/:id/deactivate', requireAuth, can('can_manage_users'), deactivateUser);
router.patch('/users/:id/activate', requireAuth, can('can_manage_users'), activateUser);
router.patch('/users/:id', requireAuth, can('can_manage_users'), updateUserRoleAndPermissions);

// Hand the company to another admin: the current owner only.
router.post('/transfer-ownership', requireAuth, requireOwner, transferOwnership);

export default router;