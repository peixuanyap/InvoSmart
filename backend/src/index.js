import suggestionRoutes from './routes/suggestionRoutes.js';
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
import notificationRoutes from './routes/notificationRoutes.js';
import aiRoutes from './routes/aiRoutes.js';
import consolidationRoutes from './routes/consolidationRoutes.js';
import receivedDocumentRoutes from './routes/receivedDocumentRoutes.js';
import exchangeRateRoutes from './routes/exchangeRateRoutes.js';
import captureRoutes from './routes/captureRoutes.js';
import { startBackgroundJobs } from './jobs/index.js';
import errorHandling from './middlewares/errorHandler.js';
import { mountFrontend } from './frontend.js';
import initDatabase from './data/initDatabase.js';
import runMigrations from './data/migrate.js';

import { getAccessToken, validateTaxpayer, buildUblJson, submitDocument, runAsCompany } from './services/lhdnService.js';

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

// Has its own larger JSON limit, so it is mounted before the global parser.
app.use('/api/consolidations', consolidationRoutes);

// Documents carry their attachments as base64 inside the JSON (up to 10 MB a
// file, 20 MB altogether), which is about a third larger once encoded. The
// global parser's 100 KB default refused even a small PDF.
app.use('/api/invoices', express.json({ limit: '30mb' }));

// Middlewares
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Routes
app.use('/api', profileRoutes);
app.use('/api/auth', authRoutes);
app.use('/api/admin', adminRotes);
app.use('/api/clients', clientRoutes);
app.use('/api/invoices', invoiceRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/ai', aiRoutes);
app.use('/api/received-documents', receivedDocumentRoutes);
app.use('/api/exchange-rates', exchangeRateRoutes);
app.use('/api/capture', captureRoutes);
app.use('/api/suggestions', suggestionRoutes);

initDatabase()
  .then(() => runMigrations())
  .then(() => startBackgroundJobs());

// Is the service up and can it reach the database? Render's health check
// calls this; it says nothing about the data.
app.get('/healthz', async (req, res) => {
  try {
    await pool.query('SELECT 1');
    res.json({ status: 'ok', database: 'ok' });
  } catch (err) {
    console.error('Health check: database unreachable:', err.message);
    res.status(503).json({ status: 'error', database: 'unreachable' });
  }
});

// ── Developer test routes ────────────────────────────────────────────────────
// These answer without a login (one returns a live LHDN token, one any
// invoice's full document), so they exist only when ENABLE_TEST_ROUTES=true is
// set in .env. Never set it on a deployed server.
const testRoutesOnly = (req, res, next) =>
  process.env.ENABLE_TEST_ROUTES === 'true' ? next() : res.status(404).json({ message: 'Not found' });
app.use(['/test-db', '/test-token', '/test-tin', '/test-ubl'], testRoutesOnly);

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

// LHDN calls use a company's own saved credentials: add ?company=<company id>.
app.get('/test-token', async (req, res) => {
  try {
    const token = await runAsCompany(req.query.company, () => getAccessToken());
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
    const result = await runAsCompany(req.query.company, () => validateTaxpayer(tin, idType, idValue));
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

// Preview UBL JSON for any invoice by DB id
app.get('/test-ubl/:id', async (req, res) => {
  try {
    const result = await pool.query(
      `SELECT i.*,
              co.name AS comp_name, co.tin AS comp_tin,
              co.registration_type AS comp_reg_type, co.registration_no AS comp_reg_no,
              co.phone AS comp_phone, co.email AS comp_email,
              co.msic_code AS comp_msic_code, co.msic_description AS comp_msic_description,
              coa.add_line1 AS comp_add1, coa.add_line2 AS comp_add2,
              coa.add_line3 AS comp_add3, coa.city AS comp_city,
              coa.state AS comp_state, coa.postcode AS comp_postcode,
              coa.country AS comp_country
       FROM invoices i
       LEFT JOIN companies co ON co.id = i.company_id
       LEFT JOIN addresses coa ON coa.id = co.address_id
       WHERE i.id = $1`, [req.params.id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Invoice not found' });
    const invoice = result.rows[0];

    // Also fetch lines + tax lines
    const lines = await pool.query(
      `SELECT il.*,
              json_agg(DISTINCT jsonb_build_object('tax_type_code',tl.tax_type_code,'tax_percent',tl.tax_percent,'taxable_amount',tl.taxable_amount,'tax_amount',tl.tax_amount)) FILTER (WHERE tl.id IS NOT NULL) AS tax_lines,
              json_agg(DISTINCT jsonb_build_object('charge_indicator',ac.charge_indicator,'amount',ac.amount,'reason',ac.reason)) FILTER (WHERE ac.id IS NOT NULL) AS allowance_charges
       FROM invoice_lines il
       LEFT JOIN invoice_tax_lines tl ON tl.invoice_line_id = il.id
       LEFT JOIN invoice_allowance_charges ac ON ac.invoice_line_id = il.id
       WHERE il.invoice_id = $1
       GROUP BY il.id ORDER BY il.line_number`, [req.params.id]
    );
    invoice.lines = lines.rows;

    const ubl = buildUblJson(invoice);
    res.json(ubl);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── The Angular app (deployed: one service for the app and its API) ─────────
// With no build present (local development with `ng serve`), nothing is
// mounted and "/" just says so.
if (mountFrontend(app)) {
  console.log('Serving the built frontend from this backend');
} else {
  app.get('/', (req, res) => res.send('InvoSmart API is running. The app runs separately (ng serve) in development.'));
}

// Error handling middleware
// Handle body too large (e.g. base64 attachments exceeding limit)
app.use((err, req, res, next) => {
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ statusCode: 413, message: 'The attachments are too large. Each file can be up to 10 MB, and 20 MB altogether.' });
  }
  next(err);
});

app.use(errorHandling);

app.listen(port, () => {
  console.log(`Server is running on port ${port}`);
});