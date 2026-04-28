import pool from '../config/db.js';

const createUserTable = async () => {
    const queryText = `
        CREATE TABLE IF NOT EXISTS users (
        id SERIAL PRIMARY KEY,
        name VARCHAR(100) UNIQUE NOT NULL,
        password VARCHAR(255) NOT NULL,
        email VARCHAR(255) UNIQUE NOT NULL,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP)
    `;
    try {
        await pool.query(queryText);
        console.log('User table created successfully');
    } catch (err) {
        console.error('Error creating user table:', err);
    }
};

export default createUserTable;