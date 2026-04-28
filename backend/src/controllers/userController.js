import {
  createUserService,
  getAllUsersService,
  getUserByIdService,
  updateUserService,
  deleteUserService
} from '../models/userModel.js';

// Standardized response function
const handleResponse = (res, statusCode, message, data = null) => {
  res.status(statusCode).json({
    statusCode,
    message,
    data
  });
};

export const createUser = async (req, res, next) => {
  try {
    const { name, email, password } = req.body;
    const newUser = await createUserService(name, email, password);
    handleResponse(res, 201, 'User created successfully', newUser);
  } catch (error) {
    next(error);
  }
};

export const getAllUsers = async (req, res, next) => {
  try {
    const users = await getAllUsersService();
    handleResponse(res, 200, 'Users retrieved successfully', users);
  } catch (error) {
    next(error);
  }
};

export const getUserById = async (req, res, next) => {
  try {
    const { id } = req.params;
    const user = await getUserByIdService(id);
    if (user) {
      handleResponse(res, 200, 'User retrieved successfully', user);
    } else {
      handleResponse(res, 404, 'User not found');
    }
  } catch (error) {
    next(error);
  }
};

export const updateUser = async (req, res, next) => {
  try {
    const { id } = req.params;
    const { name, email, password } = req.body;
    const updatedUser = await updateUserService(id, name, email, password);
    if (updatedUser) {
      handleResponse(res, 200, 'User updated successfully', updatedUser);
    } else {
      handleResponse(res, 404, 'User not found');
    }
  } catch (error) {
    next(error);
  }
};

export const deleteUser = async (req, res, next) => {
  try {
    const { id } = req.params;
    const deletedUser = await deleteUserService(id);
    if (deletedUser) {
      handleResponse(res, 200, 'User deleted successfully');
    } else {
      handleResponse(res, 404, 'User not found');
    }
  } catch (error) {
    next(error);
  }
};


