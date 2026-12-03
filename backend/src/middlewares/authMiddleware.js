import jwt from 'jsonwebtoken';
import pool from '../config/db.js';
import { COMPANY_INACTIVE_MESSAGE } from '../models/userModel.js';
import { runAsCompany } from '../services/lhdnService.js';

export const requireAuth = async (req, res, next) => {
  const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ message: 'Authorization header missing or malformed' });
    }

    const token = authHeader.split(' ')[1];

    try {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);

        // ── check is_active on every request ────────────────
        // jwt.verify only checks signature + expiry.
        // It does NOT know the user was deactivated after the token
        // was issued. We must hit the DB to verify current status.
        const result = await pool.query(
            `SELECT u.id, u.name, u.role, u.company_id, u.is_active,
                    (u.company_id IS NULL OR EXISTS (
                        SELECT 1 FROM users o
                         WHERE o.company_id = u.company_id AND o.role = 'super_admin' AND o.is_active = TRUE
                    )) AS company_active
               FROM users u WHERE u.id = $1`,
            [decoded.id]
        );
 
        const user = result.rows[0];
 
        if (!user) {
            return res.status(401).json({ message: 'User no longer exists' });
        }
 
        if (!user.is_active) {
            return res.status(403).json({
                message: 'Your account has been deactivated. Please contact your administrator.',
                code: 'ACCOUNT_DEACTIVATED',   // frontend reads this code
            });
        }

        // A company with no active owner is locked for everyone in it.
        if (user.company_active === false) {
            return res.status(403).json({
                message: COMPANY_INACTIVE_MESSAGE,
                code: 'COMPANY_INACTIVE',      // frontend reads this code
            });
        }

        // Role and company come from the database, not from the token: a user
        // who was demoted (or moved) loses the old access at once instead of
        // keeping it until the token expires.
        req.user = { ...decoded, name: user.name, role: user.role, company_id: user.company_id };
        // Everything this request does with LHDN uses this company's own
        // MyInvois credentials (services/lhdnCredentials.js).
        runAsCompany(user.company_id, () => next());
    } catch (error) {
        return res.status(401).json({ message: 'Invalid or expired token' });
    }
};

/**
 * The company owner: the person who registered the company (role super_admin).
 * Admins who were invited later, and staff given extra permissions, do not
 * pass. Used for the company's LHDN credentials.
 */
export const requireOwner = async (req, res, next) => {
    try {
        const { rows } = await pool.query('SELECT role, company_id FROM users WHERE id = $1', [req.user?.id]);
        if (rows[0]?.role !== 'super_admin' || !rows[0]?.company_id) {
            return res.status(403).json({ message: 'Only the company owner can change the LHDN credentials' });
        }
        next();
    } catch (err) {
        next(err);
    }
};

export const requireAdmin = async (req, res, next) => {
    if (!req.user || (req.user.role !== 'admin' && req.user.role !== 'super_admin')) {
        return res.status(403).json({ message: 'Admin access required' });
    }
    next();
};