import pool from '../config/db.js';

// Cache permissions briefly (5 minutes) to avoid DB hit on every request
const cache = new Map(); // userId → { perms, expiry }
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

const getPermissions = async (userId) => {
  const cached = cache.get(userId);
  if (cached && Date.now() < cached.expiry) return cached.perms;

  const result = await pool.query(
    `SELECT p.* FROM permissions p
     INNER JOIN users u ON u.permissions_id = p.id
     WHERE u.id = $1`,
    [userId]
  );

  // super_admin and admin have all permissions implicitly
  // (they still go through the check but always pass)
  const perms = result.rows[0] || null;
  cache.set(userId, { perms, expiry: Date.now() + CACHE_TTL });
  return perms;
};

// Call this when a user's permissions are updated so cache is invalidated
export const invalidatePermissionCache = (userId) => {
  cache.delete(userId);
};

// ── can(permissionKey) ────────────────────────────────────────
// Returns Express middleware that checks one permission flag.
// super_admin and admin always pass (they manage the system).
// For staff, the specific permission flag must be TRUE.
export const can = (permissionKey) => async (req, res, next) => {
  try {
    if (!req.user) {
      return res.status(401).json({ message: 'Not authenticated' });
    }

    // Admins always have full access — no need to check table
    if (req.user.role === 'super_admin' || req.user.role === 'admin') {
      return next();
    }

    // For staff: look up their specific permission
    const perms = await getPermissions(req.user.id);

    if (!perms) {
      return res.status(403).json({
        message: 'Access denied — no permission record found for your account',
        required: permissionKey,
      });
    }

    if (!perms[permissionKey]) {
      return res.status(403).json({
        message: `Access denied — you do not have the '${permissionKey}' permission`,
        required: permissionKey,
      });
    }

    // Attach permissions to req so handlers can read them without extra DB call
    req.permissions = perms;
    next();
  } catch (error) {
    next(error);
  }
};

// ── canAny([...keys]) ─────────────────────────────────────────
// Staff must have AT LEAST ONE of the listed permissions.
export const canAny = (permissionKeys) => async (req, res, next) => {
  try {
    if (!req.user) return res.status(401).json({ message: 'Not authenticated' });
    if (req.user.role === 'super_admin' || req.user.role === 'admin') return next();

    const perms = await getPermissions(req.user.id);
    if (!perms) return res.status(403).json({ message: 'Access denied — no permissions found' });

    const hasAny = permissionKeys.some(k => perms[k]);
    if (!hasAny) {
      return res.status(403).json({
        message: `Access denied — requires one of: ${permissionKeys.join(', ')}`,
      });
    }

    req.permissions = perms;
    next();
  } catch (error) {
    next(error);
  }
};

// ── canAll([...keys]) ─────────────────────────────────────────
// Staff must have ALL of the listed permissions.
export const canAll = (permissionKeys) => async (req, res, next) => {
  try {
    if (!req.user) return res.status(401).json({ message: 'Not authenticated' });
    if (req.user.role === 'super_admin' || req.user.role === 'admin') return next();

    const perms = await getPermissions(req.user.id);
    if (!perms) return res.status(403).json({ message: 'Access denied — no permissions found' });

    const missing = permissionKeys.filter(k => !perms[k]);
    if (missing.length > 0) {
      return res.status(403).json({
        message: `Access denied — missing permissions: ${missing.join(', ')}`,
      });
    }

    req.permissions = perms;
    next();
  } catch (error) {
    next(error);
  }
};

// ── Helper: fetch and attach permissions to req (no blocking) ──
// Use on routes where you want to READ permissions but not block
export const attachPermissions = async (req, res, next) => {
  try {
    if (!req.user) return next();
    if (req.user.role === 'super_admin' || req.user.role === 'admin') {
      // Give admins a full-true permissions object
      req.permissions = {
        can_upload: true, can_view_history: true, can_export: true,
        can_invite_users: true, can_manage_users: true,
        can_manage_companies: true, can_approve_invoices: true,
      };
      return next();
    }
    req.permissions = await getPermissions(req.user.id);
    next();
  } catch (error) {
    next(error);
  }
};