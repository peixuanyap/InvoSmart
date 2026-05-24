import jwt from 'jsonwebtoken';
import pool from '../config/db.js';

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
            'SELECT id, role, company_id, is_active FROM users WHERE id = $1',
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

        req.user = decoded; // decoded still has name, email for logging
        next();
    } catch (error) {
        return res.status(401).json({ message: 'Invalid or expired token' });
    }
};

export const requireAdmin = async (req, res, next) => {
    if (!req.user || (req.user.role !== 'admin' && req.user.role !== 'super_admin')) {
        return res.status(403).json({ message: 'Admin access required' });
    }
    next();
};