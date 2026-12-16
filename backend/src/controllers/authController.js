import pool from '../config/db.js';
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';

import {
  createUserService,
  getUserByEmailService,
  getUserByIdService,
  getAllUsersByCompanyService,
  markUserVerifiedService,
  updateUserPasswordService,
  updateUserLastLoginService,
  deactivateUserService,
  activateUserService,
  createAddressService,
  createCompanyService,
  updateUserCompanyService,
  findCompanyByRegistrationNumberService,
  findCompanyByTINService,
  createOTPService,
  findOTPService,
  findOTPByEmailService,
  markOTPUsedService,
  createInvitationService,
  findInvitationByTokenService,
  getInvitationByCompanyService,
  markInvitationAcceptedService,
  revokeInvitationService,
  updateInvitationTokenService,
  companyHasActiveOwner,
  COMPANY_INACTIVE_MESSAGE,
} from '../models/userModel.js';

import {
  generateOTP,
  generateToken,
  sendOTPEmail,
  sendInvitationEmail
} from '../services/emailService.js';
import { FIELD_VALIDATORS, validateRegistration } from '../services/lhdnValidation.js';

// Standardized response function
const handleResponse = (res, statusCode, message, data = null) => {
  res.status(statusCode).json({
    statusCode,
    message,
    data
  });
};

// Any symbol counts as special (not a letter, digit or space), the same rule
// the sign-up, invite and reset pages tick against.
const PASSWORD_REGEX = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9\s]).{8,}$/;
const validatePassword = (password) => {
  if (!password || password.length < 8) {
    return 'Password must be at least 8 characters long';
  }

  if (!PASSWORD_REGEX.test(password)) {
    return 'Password must contain at least one uppercase letter, one lowercase letter, one number, and one special character';
  }
  return null;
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

// Create admin account
export const registerAdmin = async (req, res, next) => {
  try {
    const { name, email, password, confirmPassword, role } = req.body;

    // Input validation
    if (!name || !email || !password || !confirmPassword) {
      return handleResponse(res, 400, 'All fields are required');
    }

    if (name.length < 3 || name.length > 30) {
      return handleResponse(res, 400, 'Name must be between 3 and 30 characters');
    }

    const passwordError = validatePassword(password);
    if (passwordError) {
      return handleResponse(res, 400, passwordError);
    }

    if (password !== confirmPassword) {
      return handleResponse(res, 400, 'Passwords do not match');
    }

    // Check duplicate email
    const existingUser = await getUserByEmailService(email);
    if (existingUser) {
      return handleResponse(res, 400, 'A user with this email already exists');
    }

    // Hash password and create user
    const hashedPassword = await hashPassword(password);
    const newUser = await createUserService(name, email.toLowerCase(), hashedPassword, "super_admin", null);
    
    // Generate OTP and send verification email
    const otp = generateOTP();
    await createOTPService(newUser.id, newUser.email, otp, 'email_verification');
    await sendOTPEmail(newUser.email, newUser.name, otp, 'email_verification');

    console.log(`OTP for ${email} sent.`);

    handleResponse(res, 201, 'User created successfully', { 
      userId: newUser.id,
      email: newUser.email,
    });
  } catch (error) {
    next(error);
  }
};

// Verify email with OTP
export const verifyEmail = async (req, res, next) => {
  try {
    const { userId, otp } = req.body;

    if (!userId || !otp) {
      return handleResponse(res, 400, 'User ID and OTP are required');
    }

    const validOTP = await findOTPService(userId, otp, 'email_verification');
    if (!validOTP) {
      return handleResponse(res, 400, 'Invalid or expired OTP');
    }

    // Mark OTP as used and verify user
    await markOTPUsedService(validOTP.id);
    await markUserVerifiedService(userId);

    console.log(`Email for user ID ${userId} verified successfully.`);

    handleResponse(res, 200, 'Email verified successfully', {
      is_verified: true, userId
    });
  } catch (error) {
    next(error);
  }
};

export const verifyResetOtp = async (req, res, next) => {
  try {
    const { userId, otp } = req.body;
    if (!userId || !otp)
      return handleResponse(res, 400, 'User ID and OTP are required');

    const validOTP = await findOTPService(userId, otp, 'password_reset');

    if (!validOTP)
      return handleResponse(res, 400, 'Invalid or expired reset code. Please request a new one.');

    await markOTPUsedService(validOTP.id);
    
    handleResponse(res, 200, 'Code verified', { verified: true });
  } catch (error) { next(error); }
};

// Resend OTP
export const resendOTP = async (req, res, next) => {
  try {
    const { email, type } = req.body;

    if (!email || !type) {
      return handleResponse(res, 400, 'Email and OTP type are required');
    }

    const user = await getUserByEmailService(email);
    if (!user) {
      return handleResponse(res, 404, 'User not found');
    }

    const otp = generateOTP();
    await createOTPService(user.id, email, otp, type);
    await sendOTPEmail(email, user.name, otp, type);

    console.log(`OTP for ${email} resent.`);

    handleResponse(res, 200, 'OTP resent successfully');
  } catch (error) {
    next(error);
  }
};

/**
 * MSIC, business activity and SST are compulsory in the company profile.
 * SST may be "not registered" (sent to LHDN as NA), but must be answered.
 * @returns {string|null} error message
 */
export const checkCompanyTaxProfile = ({ msicCode, businessDescription, sst, sstRegistered }) => {
  if (!/^\d{5}$/.test(String(msicCode || '').trim())) return 'Choose your 5-digit MSIC code';
  if (!String(businessDescription || '').trim()) return 'Describe your business activity';
  if (sstRegistered !== false && !String(sst || '').trim()) {
    return 'Enter your SST registration number, or tick "Not SST-registered"';
  }
  return null;
};

/**
 * The company details a new company registers with: required fields (a value of
 * only spaces counts as missing) and LHDN's formats, the same rules as the
 * Angular form (lhdn.validators.ts) and the invoice checks (lhdnValidation.js).
 * @returns {string|null} the first problem, as a message for the user
 */
export const checkCompanyDetails = (b = {}) => {
  const s = (v) => String(v ?? '').trim();
  const required = [
    ['companyName', 'Company name'], ['tin', 'TIN'], ['reg_type', 'ID type'],
    ['reg_no', 'Registration number'], ['phone', 'Company phone'], ['email', 'Company email'],
    ['add_line1', 'Address line 1'], ['city', 'City'], ['state', 'State'], ['postcode', 'Postcode'],
  ];
  for (const [k, label] of required) if (!s(b[k])) return `${label} is required`;
  if (s(b.companyName).length < 2) return 'Company name must be at least 2 characters';
  if (!['BRN', 'NRIC', 'PASSPORT', 'ARMY'].includes(s(b.reg_type).toUpperCase())) return 'Choose a valid ID type (BRN, NRIC, passport or army)';
  const checks = [
    FIELD_VALIDATORS.tin(b.tin),
    validateRegistration(b.reg_type, b.reg_no),
    FIELD_VALIDATORS.phone(b.phone),
    FIELD_VALIDATORS.email(b.email),
    FIELD_VALIDATORS.postcode(b.postcode),
    FIELD_VALIDATORS.state(b.state),
  ];
  if (b.sst_registered !== false) checks.push(FIELD_VALIDATORS.sst(b.sst));
  return checks.find((r) => !r.valid)?.message ?? null;
};

// Submit company details and create company
export const registerCompany = async (req, res, next) => {
  try {
    // Trimmed: a stray space must not be saved or sent to LHDN.
    const body = Object.fromEntries(Object.entries(req.body || {})
      .map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));
    const { 
      userId, companyName, reg_type, reg_no, 
      sst, phone, email, 
      tourism_tax_registration_no, msic_code, business_description,
      add_line1, add_line2, add_line3, city, state, postcode,
      sst_registered,
    } = body;
    const tin = String(body.tin || '').toUpperCase();
    const country = body.country || 'MYS';

    // Input validation: present, not just spaces, and in LHDN's formats
    if (!userId) return handleResponse(res, 400, 'All company details are required');
    const detailsError = checkCompanyDetails(body);
    if (detailsError) return handleResponse(res, 400, detailsError);
    // Every e-Invoice carries the supplier's MSIC code and business activity,
    // and the SST number or "NA" — so the profile must answer all three.
    const companyCheck = checkCompanyTaxProfile({ msicCode: msic_code, businessDescription: business_description, sst, sstRegistered: sst_registered });
    if (companyCheck) return handleResponse(res, 400, companyCheck);

    const user = await getUserByIdService(userId);
    if (!user) {
      return handleResponse(res, 404, 'User not found');
    }
    if (!user.is_verified) {
      return handleResponse(res, 403, 'Email not verified');
    }
    if (user.company_id) {
      return handleResponse(res, 409, 'Company already registered for this account')
    }

    // Check if user has already submitted company details
    const existingTIN = await findCompanyByTINService(tin);
    if (existingTIN) {
      return handleResponse(res, 400, 'A company with this TIN already exists');
    }
    const existingRegNo = await findCompanyByRegistrationNumberService(reg_no);
    if (existingRegNo) {
      return handleResponse(res, 400, 'A company with this registration number already exists');
    }

    // Create address
    const newAddress = await createAddressService(add_line1, add_line2 || "", add_line3 || "", city, state, postcode, country);

    // Create company
    const newCompany = await createCompanyService(
      companyName, tin, reg_type, reg_no, sst_registered === false ? null : sst, phone, email,
      newAddress.id, tourism_tax_registration_no || "", msic_code || "", business_description || ""
    );
    await pool.query(`UPDATE companies SET sst_registered = $1 WHERE id = $2`, [sst_registered !== false, newCompany.id]);

    // Link user to company
    await updateUserCompanyService(userId, newCompany.id);

    // Fetch updated user and issue JWT with company info
    const updatedUser = await getUserByIdService(userId);
    const token = generateJWT(updatedUser);

    console.log(`Company ${companyName} created successfully for user ${updatedUser.email}.`);
    handleResponse(res, 201, 'Company created successfully', { 
      token,
      user: {
        id: updatedUser.id,
        name: updatedUser.name,
        email: updatedUser.email,
        role: updatedUser.role,
        company_id: newCompany.id,
        companyName: newCompany.name,
      },
    });
  } catch (error) {
    next(error);
  }
};

// Login
export const login = async (req, res, next) => {
  try {
    const { email, password } = req.body;

    if (!email || !password) {
      return handleResponse(res, 400, 'Email and password are required');
    }

    // Find user
    const user = await getUserByEmailService(email.toLowerCase().trim());
    if (!user) {
      return handleResponse(res, 401, 'Invalid email or password');
    }
    if (!user.is_active) {
      return handleResponse(res, 403, 'Account is deactivated');
    }

    // Verify password
    const isMatch = await comparePasswords(password, user.password);
    if (!isMatch) {
      return handleResponse(res, 401, 'Invalid email or password');
    }

    // A company with no active owner is locked for everyone in it.
    if (!(await companyHasActiveOwner(user.company_id))) {
      return handleResponse(res, 403, COMPANY_INACTIVE_MESSAGE, { code: 'COMPANY_INACTIVE' });
    }

    if (!user.is_verified) {
      // Resend OTP for email verification
      const otp = generateOTP();
      await createOTPService(user.id, email, otp, 'email_verification');
      await sendOTPEmail(email, user.name, otp, 'email_verification');
      console.log(`Resent OTP for email verification to ${email} on login attempt.`);
      return handleResponse(res, 403, 'Email not verified', {
        requireVerify: true,
        userId: user.id,
        email: user.email,
      });
    }

    // Update last login time
    await updateUserLastLoginService(user.id);

    const { password: _pw, ...safeUser } = user;
    const token = generateJWT(user);
    console.log(`User ${email} logged in successfully.`);

    // If company setup was never completed, tell the frontend to redirect there.
    // We still issue the token so the company registration endpoint can
    // authenticate the request (it needs userId from the session).
    if (!user.company_id) {
      return handleResponse(res, 200, 'Login successful — company setup required', {
        ...safeUser,
        token,
        requireCompanySetup: true,
      });
    }

    handleResponse(res, 200, 'Login successful', { ...safeUser, token });
  } catch (error) {
    next(error);
  }
};

// Forgot password
export const forgotPassword = async (req, res, next) => {
  try {
    const { email } = req.body;

    if (!email) {
      return handleResponse(res, 400, 'Email is required');
    }

    const user = await getUserByEmailService(email.toLowerCase().trim());
    if (!user) {
      return handleResponse(res, 200, 'If an account with that email exists, a reset code has been sent.');
    }

    // Generate and send password reset OTP
    const otp = generateOTP();
    await createOTPService(user.id, email, otp, 'password_reset');
    await sendOTPEmail(email, user.name, otp, 'password_reset');

    console.log(`Password reset OTP sent to ${email}.`);
    handleResponse(res, 200, 'Password reset OTP sent successfully', { userId: user.id });
  } catch (error) {
    next(error);
  }
};

export const resetPassword = async (req, res, next) => {
  try {
    const { email, newPassword, confirmNewPassword, confirmPassword } = req.body;
    const confirmedPw = confirmNewPassword || confirmPassword;

    if (!email || !newPassword || !confirmedPw) {
      return handleResponse(res, 400, 'All fields are required');
    }

    if (newPassword !== confirmedPw) {
      return handleResponse(res, 400, 'Passwords do not match');
    }
    
    const passwordError = validatePassword(newPassword);
    if (passwordError) {
      return handleResponse(res, 400, passwordError);
    }

    const user = await getUserByEmailService(email.toLowerCase());
    if (!user) {
      return handleResponse(res, 404, 'User not found');
    }

    const hashedPassword = await hashPassword(newPassword);
    await updateUserPasswordService(user.id, hashedPassword);

    console.log(`Password reset successful for ${email}.`);
    handleResponse(res, 200, 'Password reset successful');
  } catch (error) {
    next(error);
  }
};

export const getMe = async (req, res, next) => {
  try {
    const userId = req.user.id;
    const user = await getUserByIdService(userId);

    if (!user) {
      return handleResponse(res, 404, 'User not found');
    }
    const { password: _pw, ...safeUser } = user;
    res.json(safeUser);

  } catch (error) {
    next(error);
  }
};

// Check a user's verification + company status.
// Called by the frontend before showing the company registration form,
// so unverified users are caught before they waste time filling fields.
export const checkUserStatus = async (req, res, next) => {
  try {
    const userId = parseInt(req.params.userId, 10);
    if (!userId || isNaN(userId)) {
      return handleResponse(res, 400, 'Valid user ID is required');
    }

    const user = await getUserByIdService(userId);
    if (!user) {
      return handleResponse(res, 404, 'User not found');
    }

    return handleResponse(res, 200, 'Status retrieved', {
      is_verified:  user.is_verified,
      has_company:  !!user.company_id,
      email:        user.email,
    });
  } catch (error) {
    next(error);
  }
};