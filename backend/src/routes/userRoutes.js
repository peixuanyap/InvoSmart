import express from 'express';

import {
  getAllUsers,
  getUserById,
  createUser,
  updateUser,
  deleteUser
} from '../controllers/userController.js';

import validateUserInput from '../middlewares/inputValidator.js';

const router = express.Router();

router.get("/user", getAllUsers);
router.get("/user/:id", getUserById);
router.post("/user", validateUserInput, createUser);
router.put("/user/:id", validateUserInput, updateUser);
router.delete("/user/:id", deleteUser);

export default router;