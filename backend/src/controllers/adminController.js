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
  return await bycrpt.hash(password, SALT_ROUNDS);
};

const comparePasswords = async (password, hashedPassword) => {
  return await bycrpt.compare(password, hashedPassword);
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

        const users = await getAllUsersByCompanyService(companyId);
        const invitations = await getInvitationByCompanyService(companyId);

        const totalUsers = users.length;
        const admins = user.filter(u => u.role === 'admin' || u.role === 'super_admin').length;
        const staffOfficers = users.filter(u => u.role === 'staff').length;
        const pendingInvites = invitations.filter(i => i.status === 'pending').length;

        handleResponse(res, 200,'Users retrieved successfully', {
            users,
            invitations,
            status: { totalUsers, admins, staffOfficers, pendingInvites },
        });
    } catch (error) {
        next(error);
    }
}

export const inviteStaff = async (req, res, next) => {
    try {
        const {
            name, email, role = 'staff', department, personalMessage,
            can_uplaod, can_view_history, can_export,
            can_invite_users, can_manage_users, can_manage_companies, can_approve_invoices,
        } = req.body;
    
        if (!name || !email) {
            return handleResponse(res, 400, 'Name and email are required');
        }
        if (!['admin', 'staff'].includes(role)) {
            return handleResponse(res, 400, 'Role must be admin or staff');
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
    
        const token     = generateToken();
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
            inv.name, inv.email, hash, inv.role, inv.company_id
        );
    
        // Mark verified immediately (arrived via email link)
        await markUserVerifiedService(user.id);
    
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

        const inv = findInvitationById(id);
        if (!inv) {
            return handleResponse(res, 404, 'Invitation not found');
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
        await revokeInvitationService(req.params.id);
        handleResponse(res, 200, 'Invitation revoked');
    } catch (error) {
        next(error);
    }
};

export const deactivateUser = async (req, res, next) => {
    try {
        const { id } = req.params;
        if (parseInt(id) === req.user.id) {
            return handleResponse(res, 400, 'You cannot deactivate your own account');
        }
        await deactivateUserService(id);
        handleResponse(res, 200, 'User deactivated');
    } catch (error) {
        next(error);
    }
};
 
export const activateUser = async (req, res, next) => {
    try {
        await activateUserService(req.params.id);
        handleResponse(res, 200, 'User reactivated');
    } catch (error) {
        next(error);
    }
};