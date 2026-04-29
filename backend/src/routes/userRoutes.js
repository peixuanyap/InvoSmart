import express from 'express';

import {
  getUserById,
  updateUser,
  deleteUser
} from '../controllers/userController.js';

import validateUserInput from '../middlewares/inputValidator.js';

const router = express.Router();

router.get("/user/:id", getUserById);
router.put("/user/:id", validateUserInput, updateUser);
router.delete("/user/:id", deleteUser);

export default router;