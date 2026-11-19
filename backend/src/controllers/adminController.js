import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';

import {
    createUserService,
    getUserByEmailService,
    getUserByIdService,
    getAllUsersByCompanyService,
    markUserVerifiedService,
    updateUserPasswordService,
    deactivateUserService,
    activateUserService,
    createInvitationService,
    findInvitationByTokenService,
    getInvitationByCompanyService,
    markInvitationAcceptedService,
    revokeInvitationService,
    updateInvitationTokenService,
    updateUserCompanyService,
    createPermissionService,
    findCompanyByIdService,
    findInvitationById,
} from '../models/userModel.js';

import { generateToken, sendInvitationEmail } from '../services/emailService.js';
import pool from '../config/db.js';
import { invalidatePermissionCache } from '../middlewares/permissionMiddleware.js';
import { transferOwnershipService } from '../models/userModel.js';
import { notifyOwnershipTransferred } from '../services/notificationService.js';

// Standardized response function
const handleResponse = (res, statusCode, message, data = null) => {
  res.status(statusCode).json({
    statusCode,
    message,
    data
  });
};

const SALT_ROUNDS = 12;
const hashPassword = async (password) => {
  return await bcrypt.hash(password, SALT_ROUNDS);
};

const comparePasswords = async (password, hashedPassword) => {
  return await bcrypt.compare(password, hashedPassword);
};

const generateJWT = (user) => {
  const payload = {
    id: user.id,
    email: user.email,
    role: user.role,
    company_id: user.company_id
  };
  return jwt.sign(payload, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN
  });
};

export const getCompanyUsers = async (req, res, next) => {
    try {
        const companyId = req.user.company_id;
        if (!companyId) {
            return handleResponse(res, 400, 'Your account is not linked to a company');
        }

        const search = (req.query.search || '').trim();
        
        const [users, invitations] = await Promise.all([
            getAllUsersByCompanyService(companyId, search),
            getInvitationByCompanyService(companyId, search),
        ]);


        const totalUsers = users.length;
        const admins = users.filter(u => u.role === 'admin' || u.role === 'super_admin').length;
        const staffOfficers = users.filter(u => u.role === 'staff').length;
        const pendingInvites = invitations.filter(i => i.status === 'pending').length;

        handleResponse(res, 200,'Users retrieved successfully', {
            users,
            invitations,
            stats: { totalUsers, admins, staffOfficers, pendingInvites },
        });
    } catch (error) {
        next(error);
    }
}

export const inviteStaff = async (req, res, next) => {
    try {
        const {
            name, email, role = 'staff', department, personalMessage,
            can_upload, can_view_history, can_export,
            can_invite_users, can_manage_users, can_manage_companies, can_approve_invoices,
        } = req.body;
    
        if (!name || !email) {
            return handleResponse(res, 400, 'Name and email are required');
        }
        if (!['admin', 'staff'].includes(role)) {
            return handleResponse(res, 400, 'Role must be admin or staff');
        }
        if (role === 'admin' && !isOwner(req)) {
            return handleResponse(res, 403, 'Only the company owner can invite an admin');
        }

        const companyId = req.user.company_id;
        const invitedBy = req.user.id;
        if (!companyId) {
            return handleResponse(res, 400, 'Your account is not linked to a company');
        }
    
        // Check if email already has an active user account
        const existing = await getUserByEmailService(email.toLowerCase());
        if (existing) {
            return handleResponse(res, 409, 'A user with this email already exists');
        }
    
        const permission = await createPermissionService({
            can_upload,
            can_view_history,
            can_export,
            can_invite_users,
            can_manage_users,
            can_manage_companies,
            can_approve_invoices
        })
    
        const token = generateToken();
        const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000); // 48 hours
    
        const invitation = await createInvitationService(
            companyId, email.toLowerCase(), name, role, department || null, token,
            permission.id, personalMessage || null, invitedBy, expiresAt
        );
    
        // Fetch inviter and company names for the email
        const inviter  = await getUserByIdService(invitedBy);
        const company = await findCompanyByIdService(companyId);
        if (!company) {
            return handleResponse(res, 404, 'Company not found')
        }

        await sendInvitationEmail( 
            email, name, inviter.name, company.name, role, token, personalMessage
        );
    
        console.log(`Invitation sent to ${email} by ${inviter.name}`);
        handleResponse(res, 201, `Invitation sent to ${email}`, {
            invitationId: invitation.id,
        });
    } catch (error) {
        // Surface duplicate invitation error clearly
        if (error.message?.includes('already exists')) {
            return handleResponse(res, 409, error.message);
        }
        next(error);
    }
};

export const validateInviteToken = async (req, res, next) => {
    try {
        const { token } = req.query;
        if (!token) {
            return handleResponse(res, 400, 'Token is required');
        }

        const inv = await findInvitationByTokenService(token);
        if (!inv) {
            return handleResponse(res, 404, 'Invalid invitation link');
        }

        if (inv.status === 'revoked') {
            return handleResponse(res, 410, 'This invitation has been revoked');
        }
        if (inv.status === 'accepted') {
            return handleResponse(res, 410, 'This invitation has already been accepted');
        }
        if (new Date(inv.expires_at) < new Date()) {
            return handleResponse(res, 410, 'This invitation has expired. Ask your admin to resend.');
        }
    
        handleResponse(res, 200, 'Token is valid', {
            email: inv.email,
            name: inv.name,
            role: inv.role,
            companyName: inv.company_name,
            invitedBy: inv.invited_by_name,
            expiresAt: inv.expires_at,
        });
    } catch (error) {
        next(error);
    }
};

export const acceptInvite = async (req, res, next) => {
    try {
        const { token, password, confirmPassword } = req.body;

        if (!token || !password || !confirmPassword) {
            return handleResponse(res, 400, 'All fields are required');
        }

        if (password !== confirmPassword) {
            return handleResponse(res, 400, 'Passwords do not match');
        }

        if (password.length < 8) {
            return handleResponse(res, 400, 'Password must be at least 8 characters');
        }
        
        const inv = await findInvitationByTokenService(token);
        if (!inv) {
            return handleResponse(res, 404, 'Invalid invitation link');
        }
        if (inv.status !== 'pending') {
            return handleResponse(res, 410, 'This invitation is no longer valid');
        }
        if (new Date(inv.expires_at) < new Date()) {
            return handleResponse(res, 410, 'This invitation has expired');
        }

        // Check email not already taken
        const existing = await getUserByEmailService(inv.email);
        if (existing) {
            return handleResponse(res, 409, 'An account with this email already exists');
        }

        // Create the staff user
        const hash = await bcrypt.hash(password, SALT_ROUNDS);
        const user = await createUserService(
            inv.name, inv.email, hash, inv.role, inv.company_id, inv.invited_by
        );
    
        // Mark verified immediately (arrived via email link)
        await markUserVerifiedService(user.id);
    
        if (inv.permissions_id) {
            const { default: pool } = await import('../config/db.js');
            await pool.query(
                'UPDATE users SET permissions_id = $1 WHERE id = $2',
                [inv.permissions_id, user.id]
            );
        }

        // Mark invitation accepted
        await markInvitationAcceptedService(inv.id);
    
        // Issue JWT so they're logged in right away
        const freshUser = await getUserByIdService(user.id);
        const jwtToken  = generateJWT(freshUser);
    
        console.log(`Invitation accepted: ${inv.email}`);
        handleResponse(res, 201, 'Account created successfully. Welcome!', {
            token: jwtToken,
            user: {
                id: freshUser.id,
                name: freshUser.name,
                email: freshUser.email,
                role: freshUser.role,
                company_id: freshUser.company_id,
                companyName: freshUser.company_name,
            },
        });
    } catch (error) {
        next(error);
    }
}

export const resendInvite = async (req, res, next) => {
    try {
        const { id } = req.params;

        const inv = await findInvitationById(id);
        if (!inv || inv.company_id !== req.user.company_id) {
            return handleResponse(res, 404, 'Invitation not found');
        }
        if (inv.role === 'admin' && !isOwner(req)) {
            return handleResponse(res, 403, 'Only the company owner can invite an admin');
        }
        if (inv.status === 'accepted') {
            return handleResponse(res, 400, 'Invitation already accepted');
        }
    
        const newToken = generateToken();
        const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000);
        await updateInvitationTokenService(id, newToken, expiresAt);
    
        const inviter = await getUserByIdService(req.user.id);
        const company = await findCompanyByIdService(inv.company_id);
    
        await sendInvitationEmail(inv.email, inv.name, inviter.name, company.name, inv.role, newToken, null);
    
        handleResponse(res, 200, 'Invitation resent successfully');
    } catch (error) {
        next(error);
    }
};

export const revokeInvite = async (req, res, next) => {
    try {
        const inv = await findInvitationById(req.params.id);
        if (!inv || inv.company_id !== req.user.company_id) {
            return handleResponse(res, 404, 'Invitation not found');
        }
        await revokeInvitationService(req.params.id);
        handleResponse(res, 200, 'Invitation revoked');
    } catch (error) {
        next(error);
    }
};

// ── POST /api/admin/transfer-ownership ───────────────────────────────────────
// Body: { userId, password }. Owner only (requireOwner on the route).
// The chosen admin becomes the owner and the current owner becomes an admin,
// together. The owner's own password is asked again because this cannot be
// undone by the person who did it.
export const transferOwnership = async (req, res, next) => {
    try {
        const toUserId = parseInt(req.body?.userId);
        const password = String(req.body?.password || '');
        if (!toUserId) return handleResponse(res, 400, 'Choose the admin who will become the owner');
        if (toUserId === req.user.id) return handleResponse(res, 400, 'You are already the owner');
        if (!password) return handleResponse(res, 400, 'Enter your password to confirm');

        const me = await getUserByIdService(req.user.id);
        const { rows } = await pool.query('SELECT password FROM users WHERE id = $1', [req.user.id]);
        if (!me || !rows[0] || !(await bcrypt.compare(password, rows[0].password))) {
            return handleResponse(res, 401, 'The password is not correct', { code: 'WRONG_PASSWORD' });
        }

        const result = await transferOwnershipService(req.user.company_id, req.user.id, toUserId);
        if (!result.ok) {
            const why = {
                not_owner: [403, 'Only the company owner can transfer ownership'],
                not_found: [404, 'User not found'],
                not_admin: [400, 'Ownership can only go to an admin. Make this person an admin first.'],
                not_active: [400, 'This admin is deactivated or has not verified their email'],
            }[result.reason] || [400, 'Ownership could not be transferred'];
            return handleResponse(res, why[0], why[1]);
        }

        invalidatePermissionCache(req.user.id);
        invalidatePermissionCache(toUserId);
        const to = await getUserByIdService(toUserId);
        console.log(`Ownership of company ${req.user.company_id} transferred from user ${req.user.id} to user ${toUserId}`);
        notifyOwnershipTransferred(req.user.company_id, { id: req.user.id, name: me.name }, { id: toUserId, name: to?.name });
        handleResponse(res, 200, `${to?.name || 'The admin'} is now the company owner. You are now an admin.`, {
            newOwnerId: toUserId,
        });
    } catch (error) {
        next(error);
    }
};

// ── Who may manage whom ──────────────────────────────────────────────────────
//   owner (super_admin, registered the company): manages everyone but themself;
//   admin, or staff with can_manage_users: manage staff only.
// Nobody can change, deactivate or demote the owner, and only the owner can
// create, change or deactivate an admin. Users of another company are treated
// as not found.
const isOwner = (req) => req.user?.role === 'super_admin';

const refuseToManage = async (req, targetId, loaded = null) => {
    const target = loaded || (await getUserByIdService(targetId));
    if (!target || target.company_id !== req.user.company_id) {
        return { status: 404, message: 'User not found' };
    }
    if (target.role === 'super_admin') {
        return { status: 403, message: "The company owner's account cannot be changed" };
    }
    if (target.role === 'admin' && !isOwner(req)) {
        return { status: 403, message: 'Only the company owner can change an admin' };
    }
    return null;
};

export const deactivateUser = async (req, res, next) => {
    try {
        const { id } = req.params;
        if (parseInt(id) === req.user.id) {
            return handleResponse(res, 400, 'You cannot deactivate your own account');
        }
        const refusal = await refuseToManage(req, parseInt(id));
        if (refusal) return handleResponse(res, refusal.status, refusal.message);
        await deactivateUserService(id);
        handleResponse(res, 200, 'User deactivated');
    } catch (error) {
        next(error);
    }
};
 
export const activateUser = async (req, res, next) => {
    try {
        const refusal = await refuseToManage(req, parseInt(req.params.id));
        if (refusal) return handleResponse(res, refusal.status, refusal.message);
        await activateUserService(req.params.id);
        handleResponse(res, 200, 'User reactivated');
    } catch (error) {
        next(error);
    }
};

export const updateUserRoleAndPermissions = async (req, res, next) => {
    try {
        const { id } = req.params;
        const {
            role,
            department,
            can_upload, can_view_history, can_export,
            can_invite_users, can_manage_users, can_manage_companies, can_approve_invoices,
        } = req.body;

        const targetId = parseInt(id);
        if (targetId === req.user.id)
            return handleResponse(res, 400, 'You cannot edit your own role or permissions');

        if (role && !['admin', 'staff'].includes(role))
            return handleResponse(res, 400, 'Role must be admin or staff');

        const { default: pool } = await import('../config/db.js');
        
        const existing = await getUserByIdService(targetId);
        if (!existing) 
            return handleResponse(res, 404, 'User not found');
        if (existing.company_id !== req.user.company_id)
            return handleResponse(res, 403, 'Cannot edit users from another company');
        const refusal = await refuseToManage(req, targetId, existing);
        if (refusal) return handleResponse(res, refusal.status, refusal.message);
        if (role === 'admin' && existing.role !== 'admin' && !isOwner(req))
            return handleResponse(res, 403, 'Only the company owner can make someone an admin');

        if (role) {
            await pool.query(
                'UPDATE users SET role = $1, updated_at = NOW() WHERE id = $2',
                [role, targetId]
            );
        }

        if (department !== undefined) {
            await pool.query(
                'UPDATE users SET department = $1, updated_at = NOW() WHERE id = $2',
                [department || null, targetId]
            );
        }

        const hasPermChanges = [
            can_upload, can_view_history, can_export,
            can_invite_users, can_manage_users, can_manage_companies, can_approve_invoices
        ].some(v => v !== undefined);
 
        if (hasPermChanges) {
            if (existing.permissions_id) {
                // Update existing permissions row
                await pool.query(
                `UPDATE permissions SET
                can_upload = COALESCE($1, can_upload),
                can_view_history = COALESCE($2, can_view_history),
                can_export = COALESCE($3, can_export),
                can_invite_users = COALESCE($4, can_invite_users),
                can_manage_users = COALESCE($5, can_manage_users),
                can_manage_companies = COALESCE($6, can_manage_companies),
                can_approve_invoices = COALESCE($7, can_approve_invoices)
                WHERE id = $8`,
                [
                    can_upload ?? null, can_view_history ?? null, can_export ?? null,
                    can_invite_users ?? null, can_manage_users ?? null,
                    can_manage_companies ?? null, can_approve_invoices ?? null,
                    existing.permissions_id,
                ]
                );
            } else {
                const perm = await createPermissionService({
                    can_upload: can_upload ?? false,
                    can_view_history: can_view_history ?? false,
                    can_export: can_export ?? false,
                    can_invite_users: can_invite_users ?? false,
                    can_manage_users: can_manage_users ?? false,
                    can_manage_companies: can_manage_companies ?? false,
                    can_approve_invoices: can_approve_invoices ?? false,
                });
                await pool.query(
                'UPDATE users SET permissions_id = $1 WHERE id = $2',
                [perm.id, targetId]
                );
            }
        
            // Invalidate permission cache so next request picks up new values
            const { invalidatePermissionCache } = await import('../middlewares/permissionMiddleware.js');
            invalidatePermissionCache(targetId);
        }
    
        handleResponse(res, 200, 'User updated successfully');
    } catch (error) {
        next(error); 
    }
};