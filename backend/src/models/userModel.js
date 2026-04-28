import pool from '../config/db.js';

export const createUserService = async (name, email, password) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      'INSERT INTO users(name, email, password) VALUES($1, $2, $3) RETURNING *',
      [name, email, password]
    );
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const getAllUsersService = async () => {
  const client = await pool.connect();
  try {
    const result = await client.query('SELECT * FROM users');
    return result.rows;
  } finally {
    client.release();
  }
};

export const getUserByIdService = async (id) => {
  const client = await pool.connect();
  try {
    const result = await client.query('SELECT * FROM users WHERE id = $1', [id]);
    return result.rows[0];
  } finally {
    client.release();
  }
};

export const updateUserService = async (id, name, email, password) => {
  const client = await pool.connect();
  try {
    const result = await client.query(
      'UPDATE users SET name = $1, email = $2, password = $3 WHERE id = $4 RETURNING *',
      [name, email, password, id]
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
