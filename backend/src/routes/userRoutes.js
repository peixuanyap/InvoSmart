import express from 'express';

import {
  registerAdmin,
  verifyEmail,
  resendOTP,
  registerCompany,
  login,
  forgotPassword,
  resetPassword,
  getMe
} from '../controllers/userController.js';

import validateUserInput from '../middlewares/inputValidator.js';

const router = express.Router();

router.post("/auth/register/admin", registerAdmin);
router.post("/auth/verify-email", verifyEmail);
router.post("/auth/resend-otp", resendOTP);
router.post("/auth/register/company", registerCompany);
router.post("/auth/login", validateUserInput, login);
router.post("/auth/forgot-password", forgotPassword);
router.post("/auth/reset-password", resetPassword);
router.get("/auth/me", getMe);
// router.get("/user/:id", getUserById);
// router.post("/user", validateUserInput, createUser);
// router.put("/user/:id", validateUserInput, updateUser);
// router.delete("/user/:id", deleteUser);

export default router;