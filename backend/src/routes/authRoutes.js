import express from 'express';

import {
  registerAdmin,
  verifyEmail,
  resendOTP,
  registerCompany,
  login,
  forgotPassword,
  resetPassword,
  getMe,
  verifyResetOtp,
} from '../controllers/authController.js';

import { requireAuth } from '../middlewares/authMiddleware.js'

const router = express.Router();

router.post("/register/admin", registerAdmin);
router.post("/verify-email", verifyEmail);
router.post('/verify-reset-otp', verifyResetOtp); 
router.post("/resend-otp", resendOTP);
router.post("/register/company", registerCompany);
router.post("/login", login);
router.post("/forgot-password", forgotPassword);
router.post("/reset-password", resetPassword);
router.get("/me", requireAuth, getMe);

export default router;