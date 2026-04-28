import dotenv from 'dotenv';
dotenv.config();

// Centralized error handling middleware
const errorHandling = (err, req, res, next) => {
  console.error(err.stack);
  res.status(500).json({ 
    status: 500,
    message: 'An unexpected error occurred. Please try again later.',
    error: err.message  });
};

export default errorHandling;