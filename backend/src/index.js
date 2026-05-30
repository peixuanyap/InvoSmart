import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
dotenv.config();

import pool from './config/db.js';
import profileRoutes from './routes/profileRoutes.js';
import authRoutes from './routes/authRoutes.js';
import adminRotes from './routes/adminRoutes.js';
import clientRoutes from './routes/clientRoutes.js';
import invoiceRoutes from './routes/invoiceRoutes.js';
import errorHandling from './middlewares/errorHandler.js';
import initDatabase from './data/initDatabase.js';
import runMigrations from './data/migrate.js';

import { getAccessToken, validateTaxpayer } from './services/lhdnService.js';

const app = express();
const port = process.env.PORT || 3000;

app.use(cors({
  origin: ['http://localhost:4200', process.env.FRONTEND_URL].filter(Boolean),
  credentials: true,
}));

app.use((req, res, next) => {
  console.log(`➡️  ${req.method} ${req.url}`);
  next();
});

// Middlewares
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Routes
app.use('/api', profileRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRotes);
app.use('/api/clients', clientRoutes);
app.use('/api/invoices', invoiceRoutes);

initDatabase().then(() => runMigrations());;

// Testing POSTGRESQL connection
app.get('/', async (req, res) => {
  try {
    const result = await pool.query('SELECT current_database()');
    res.send(`The database name is: ${result.rows[0].current_database}`);
  } catch (err) {
    console.error(err);
    res.status(500).send('Database error');
  }
});

app.get('/test-db', async (req, res) => {
  try {
    const client = await pool.connect();
    await client.query('SELECT NOW()');
    client.release();
    res.status(200).json({ message: 'Database connection successful' });
  } catch (error) {
    console.error('Error connecting to the database:', error);
    res.status(500).json({ error: 'Failed to connect to the database' });
  }
});

app.get('/test-token', async (req, res) => {
  try {
    const token = await getAccessToken();
    res.status(200).json({ token });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

app.get('/test-tin', async (req, res) => {
  const { tin, idType, idValue } = req.query;
  if (!tin || !idType || !idValue) {
    return res.status(400).json({
      success: false,
      error:   'Three query parameters are required',
      params: {
        tin:'Your TIN number — e.g. C2345678901',
        idType:  'BRN | NRIC | PASSPORT | ARMY',
        idValue: 'The actual ID number matching the idType'
      },
      examples: {
        company:    '/test-tin?tin=C2345678901&idType=BRN&idValue=202201034567',
        individual: '/test-tin?tin=SG1234567890&idType=NRIC&idValue=901231145678'
      }
    });
  }
  try {
    const result = await validateTaxpayer(tin, idType, idValue);
    res.json({
      success: true,
      message: 'TIN is valid and matches the provided ID',
      data:    result,
      params:  { tin, idType, idValue }
    });
  } catch (error) {
    const lhdnError = error.response?.data;
    const status    = error.response?.status || 500;
    
    let friendlyMessage = 'Validation failed';
    if (status === 400) friendlyMessage = 'Invalid TIN format or missing parameters';
    if (status === 404) friendlyMessage = 'TIN not found — does not exist in LHDN system';
    if (status === 422) friendlyMessage = 'TIN found but ID details do not match';
    if (status === 401) friendlyMessage = 'Token expired — retry';

    res.status(status).json({
      success: false,
      message: friendlyMessage,
      lhdn_error: lhdnError,
      lhdn_status_code: status,
      params: { tin, idType, idValue }
    });
  }
});

// Error handling middleware
// Handle body too large (e.g. base64 attachments exceeding limit)
app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ statusCode: 413, message: 'Request too large. Maximum payload size is 50 MB.' });
  }
  next(err);
});

app.use(errorHandling);

app.listen(port, () => {
  console.log(`Server is running on port ${port}`);
});