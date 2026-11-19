// User model and company model services
import pool from '../config/db.js';

export const createUserService = async (name, email, password, role, companyId, createdBy = null) => {
  const client = await pool.connect();
  try {
    const existingUser = await client.query(
      `SELECT * FROM users WHERE email = $1`,
      [email]
    );
    if (existingUser.rows.length > 0) {
      throw new Error('A user with this email already exists');
    }
    const result = await client.query(
      `INSERT INTO users(name, email, password, role, company_id, created_by, is_verified) 
      VALUES($1, $2, $3, $4, $5, $6, FALSE) 
      RETURNING id, name, email, role, is_verified, created_at`,
      [name, email, password, role, companyId, createdBy]
    );
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const getUserByEmailService = async (email) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `SELECT u.*, c.name AS company_name
      FROM users u
      LEFT JOIN companies c ON u.company_id = c.id
      WHERE u.email = $1`,
      [email]
    );
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const getUserByIdService = async (id) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `SELECT u.*, c.name AS company_name,
              p.can_upload, p.can_view_history, p.can_export,
              p.can_invite_users, p.can_manage_users,
              p.can_manage_companies, p.can_approve_invoices
       FROM users u
       LEFT JOIN companies c ON u.company_id = c.id
       LEFT JOIN permissions p ON u.permissions_id = p.id
       WHERE u.id = $1`,
      [id]
    );
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const getAllUsersByCompanyService = async (companyId, search = '') => {
  const client = await pool.connect();
  try {
      const params = [companyId];
      let where = 'WHERE u.company_id = $1';

      if (search) {
          params.push(`%${search}%`);
          where += ` AND (
              u.name  ILIKE $${params.length} OR
              u.email ILIKE $${params.length}
          )`;
      }

      const result = await client.query(
          `SELECT u.id, u.name, u.email, u.role, u.is_active, u.is_verified,
                  u.last_login, u.created_at, u.company_id, u.permissions_id, u.department,
                  cb.name AS created_by_name,
                  p.can_upload, p.can_view_history, p.can_export,
                  p.can_invite_users, p.can_manage_users,
                  p.can_manage_companies, p.can_approve_invoices
            FROM users u
            LEFT JOIN users cb ON u.created_by = cb.id
            LEFT JOIN permissions p ON u.permissions_id = p.id
            ${where}
            ORDER BY u.role, u.name`,
          params
      );
      return result.rows;
  } finally {
      client.release();
  }
};

export const markUserVerifiedService = async (id) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `UPDATE users SET is_verified = TRUE, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [id]
    );
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const updateUserPasswordService = async (id, newPassword) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `UPDATE users SET password = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
      [newPassword, id]
    );
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const updateUserLastLoginService = async (id) => {
  const client = await pool.connect();
  try {
    await client.query(
      `UPDATE users SET last_login = NOW() WHERE id = $1`,
      [id]
    );
  } finally {
    client.release();
  }
};

/**
 * A company works only while it has an active owner (role super_admin).
 * Without one — the owner's account was deactivated or deleted — nobody in
 * the company can log in or use the system until an owner exists again.
 */
export const companyHasActiveOwner = async (companyId) => {
  if (!companyId) return true; // no company yet (owner still registering)
  const { rows } = await pool.query(
    `SELECT 1 FROM users
      WHERE company_id = $1 AND role = 'super_admin' AND is_active = TRUE
      LIMIT 1`,
    [companyId],
  );
  return rows.length > 0;
};

export const COMPANY_INACTIVE_MESSAGE =
  "This company's account is inactive because it has no active owner. Nobody in the company can sign in until an owner is restored.";

/**
 * Moves ownership from one user to another in a single transaction, so the
 * company never has two owners or none. Both rows are locked and re-checked
 * inside the transaction.
 * @returns {Promise<{ok: true} | {ok: false, reason: string}>}
 */
export const transferOwnershipService = async (companyId, fromUserId, toUserId) => {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT id, role, is_active, is_verified FROM users
        WHERE company_id = $1 AND id = ANY($2::int[]) ORDER BY id FOR UPDATE`,
      [companyId, [fromUserId, toUserId]],
    );
    const from = rows.find((r) => r.id === fromUserId);
    const to = rows.find((r) => r.id === toUserId);
    const fail = async (reason) => { await client.query('ROLLBACK'); return { ok: false, reason }; };
    if (!from || from.role !== 'super_admin') return fail('not_owner');
    if (!to) return fail('not_found');
    if (to.role !== 'admin') return fail('not_admin');
    if (!to.is_active || to.is_verified === false) return fail('not_active');

    await client.query(`UPDATE users SET role = 'admin', updated_at = NOW() WHERE id = $1`, [fromUserId]);
    await client.query(`UPDATE users SET role = 'super_admin', updated_at = NOW() WHERE id = $1`, [toUserId]);
    await client.query(
      `INSERT INTO ownership_transfers (company_id, from_user_id, to_user_id) VALUES ($1, $2, $3)`,
      [companyId, fromUserId, toUserId],
    );
    await client.query('COMMIT');
    return { ok: true };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
};

export const deactivateUserService = async (id) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `UPDATE users SET is_active = FALSE, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [id]
    );
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const activateUserService = async (id) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `UPDATE users SET is_active = TRUE, updated_at = NOW() WHERE id = $1 RETURNING *`,
      [id]
    );
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const deleteUserService = async (id) => {
  const client = await pool.connect();
  try {
    await client.query('DELETE FROM users WHERE id = $1', [id]);
  } finally {
    client.release();
  }
};

// Company services
export const createAddressService = async (add_line1, add_line2, add_line3, city, state, postcode, country) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `INSERT INTO addresses(add_line1, add_line2, add_line3, city, state, postcode, country)
       VALUES($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [add_line1, add_line2, add_line3, city, state, postcode, country]
    );
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const updateAddressService = async (id, add_line1, add_line2, add_line3, city, state, postcode, country) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `UPDATE addresses SET
        add_line1 = $1,
        add_line2 = $2,
        add_line3 = $3,
        city = $4,
        state = $5,
        postcode = $6,
        country = $7
      WHERE id = $8
      RETURNING *`,
      [add_line1, add_line2, add_line3, city, state, postcode, country, id]
    );

    return result.rows[0];
  } finally {
    client.release();
  }
};

export const createCompanyService = async (name, tin, registration_type, registration_no, sst, phone, email, address_id, tourism_tax_registration_no, msic_code, business_description) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `INSERT INTO companies(name, tin, registration_type, registration_no, sst, phone, email, address_id, tourism_tax_registration_no, msic_code, business_description)
      VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *`,
      [name, tin, registration_type, registration_no, sst || null, phone, email, address_id, tourism_tax_registration_no, msic_code, business_description]
    );
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const updateUserService = async (id, name, email, password) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `UPDATE users SET name = $1, email = $2, password = $3, updated_at = NOW() WHERE id = $4 RETURNING *`,
      [name, email, password, id]
    );
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const updateUserCompanyService = async (userId, companyId) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `UPDATE users SET company_id = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
      [companyId, userId]
    );
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const updateCompanyService = async (id, name, tin, registration_type, registration_no, sst, phone, email, address_id, tourism_tax_registration_no, msic_code, business_description) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `UPDATE companies SET name = $1, tin = $2, registration_type = $3, registration_no = $4, sst = $5, phone = $6, email = $7, address_id = $8, tourism_tax_registration_no = $9, msic_code = $10, business_description = $11, updated_at = NOW() WHERE id = $12 RETURNING *`,
      [name, tin, registration_type, registration_no, sst, phone, email, address_id, tourism_tax_registration_no, msic_code, business_description, id]
    );
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const findCompanyByIdService = async (id) => {
  const client = await pool.connect();
  try {
    const result = await client.query('SELECT * FROM companies WHERE id = $1', [id]);
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const findCompanyByRegistrationNumberService = async (registrationNumber) => {
  const client = await pool.connect(); 
  try {
    const result = await client.query('SELECT * FROM companies WHERE registration_no = $1', [registrationNumber]);
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const findCompanyByTINService = async (tin) => {
  const client = await pool.connect(); 
  try {
    const result = await client.query('SELECT * FROM companies WHERE tin = $1', [tin]);
    return result.rows[0];
  } finally {
    client.release();
  }
};

// OTP services
export const createOTPService = async (userId, email, code, type) => {
    // Invalidate any existing unused codes first
    await pool.query(
        'UPDATE otp_codes SET used = TRUE WHERE user_id = $1 AND type = $2 AND used = FALSE',
        [userId, type]
    );
 
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000); // 15 minutes
    const result = await pool.query(
        `INSERT INTO otp_codes (user_id, email, code, type, expires_at)
         VALUES ($1, $2, $3, $4, $5) RETURNING *`,
        [userId, email, code, type, expiresAt]
    );
    return result.rows[0];
};

export const findOTPService = async (userId, code, type) => {
    const result = await pool.query(
        `SELECT * FROM otp_codes
         WHERE user_id = $1 AND code = $2 AND type = $3
           AND used = FALSE AND expires_at > NOW()
         ORDER BY created_at DESC LIMIT 1`,
        [userId, code, type]
    );
    return result.rows[0];
};

export const findOTPByEmailService = async (email, code, type) => {
    const result = await pool.query(
        `SELECT * FROM otp_codes
         WHERE email = $1 AND code = $2 AND type = $3
           AND used = FALSE AND expires_at > NOW()
         ORDER BY created_at DESC LIMIT 1`,
        [email, code, type]
    );
    return result.rows[0];
};

export const markOTPUsedService = async (id) => {
    await pool.query(
        'UPDATE otp_codes SET used = TRUE WHERE id = $1',
        [id]
    );
}

// Invitation services
export const createInvitationService = async (
  company_id, email, name, role, department, token, permissions_id, personal_message, invited_by, expires_at) => {
  const client = await pool.connect();
  try {
    const existingUser = await client.query(
      `SELECT * FROM users WHERE email = $1`,
      [email]
    );
    if (existingUser.rows.length > 0) {
      throw new Error('A user with this email already exists');
    }
    const existingInvitation = await client.query(
      `SELECT * FROM invitations WHERE email = $1 AND company_id = $2 AND status = 'pending' AND expires_at > NOW()`,
      [email, company_id]
    );
    if (existingInvitation.rows.length > 0) {
      throw new Error('An invitation for this user and company already exists');
    }
    const result = await client.query(
      `INSERT INTO invitations(company_id, email, name, role, department, token, permissions_id, personal_message, invited_by, expires_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [company_id, email, name, role, department, token, permissions_id, personal_message, invited_by, expires_at]
    );
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const findInvitationById = async (id) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      ` SELECT * FROM invitations WHERE id = $1`, [id]
    );
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const findInvitationByTokenService = async (token) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `SELECT i.*, c.name AS company_name, u.name AS invited_by_name
      FROM invitations i
      JOIN companies c ON i.company_id = c.id
      JOIN users u ON i.invited_by = u.id
      WHERE i.token = $1`,
      [token]
    );
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const getInvitationByCompanyService = async (companyId, search = '') => {
  const client = await pool.connect();
  try {
    const params = [companyId];
    let where = 'WHERE i.company_id = $1';

    if (search) {
      params.push(`%${search}%`);
      where += ` AND (
          i.name ILIKE $${params.length} OR
          i.email ILIKE $${params.length}
      )`;
    }

    const result = await client.query(
      `SELECT i.*, u.name AS invited_by_name
      FROM invitations i
      LEFT JOIN users u ON i.invited_by = u.id
      ${where}
      ORDER BY i.created_at DESC`,
      params
    );
    return result.rows;
  } finally {
    client.release();
  }
};

export const markInvitationAcceptedService = async (id) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `UPDATE invitations SET status = 'accepted', accepted_at = NOW() WHERE id = $1 RETURNING *`,
      [id]
    );
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const revokeInvitationService = async (id) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `UPDATE invitations SET status = 'revoked' WHERE id = $1 RETURNING *`,
      [id]
    );
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const updateInvitationTokenService = async (id, newToken, expiresAt) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `UPDATE invitations SET token = $1, expires_at = $2 WHERE id = $3 RETURNING *`,
      [newToken, expiresAt, id]
    );
    return result.rows[0];
  } finally {
    client.release();
  }
};

// Permissions
export const createPermissionService = async ({
  can_upload = false,
  can_view_history = false,
  can_export = false,
  can_invite_users = false,
  can_manage_users = false,
  can_manage_companies = false,
  can_approve_invoices = false,
}) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      `INSERT INTO permissions
       (can_upload, can_view_history, can_export,
        can_invite_users, can_manage_users, can_manage_companies, can_approve_invoices)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       RETURNING *`,
      [
        can_upload, can_view_history, can_export,
        can_invite_users, can_manage_users, can_manage_companies, can_approve_invoices
      ]
    );
    return result.rows[0];
  } finally {
    client.release();
  }
};