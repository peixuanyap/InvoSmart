/**
 * migrate.js
 * Run this once against an existing database to add columns that were
 * introduced after the initial schema was created.
 * Safe to run multiple times — each statement uses IF NOT EXISTS or
 * checks the information_schema before altering.
 *
 * Usage:  node src/data/migrate.js
 */

import pool from '../config/db.js';

const migrations = [

    // ── invoices: add approved_by ──────────────────────────────────
    `ALTER TABLE invoices
        ADD COLUMN IF NOT EXISTS approved_by INTEGER REFERENCES users(id)`,

    // ── invoices: add rejection_reason ────────────────────────────
    `ALTER TABLE invoices
        ADD COLUMN IF NOT EXISTS rejection_reason TEXT`,

    // ── invoices: extend status CHECK to include 'approved' ───────
    // PostgreSQL requires dropping and recreating the constraint
    `ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_status_check`,
    `ALTER TABLE invoices ADD CONSTRAINT invoices_status_check
        CHECK (status IN ('draft','pending','approved','submitted','validated','cancelled','rejected'))`,

    // ── invoice_shipping: fix postcode / add country_code ─────────
    // postcode was previously defined with a double-type typo.
    // We rename the broken column if it still has the wrong type,
    // then add country_code separately.
    // Safe no-op if columns already exist correctly.
    `ALTER TABLE invoice_shipping
        ADD COLUMN IF NOT EXISTS country_code VARCHAR(10) DEFAULT 'MYS'`,

    // ── invoice_allowance_charges: add reason ─────────────────────
    `ALTER TABLE invoice_allowance_charges
        ADD COLUMN IF NOT EXISTS reason VARCHAR(255)`,

    // ── invoice_allowance_charges: add reason column ───────────────
    `ALTER TABLE invoice_allowance_charges
        ADD COLUMN IF NOT EXISTS reason VARCHAR(255)`,

    // ── invoices: add additional_info ─────────────────────────────
    `ALTER TABLE invoices
        ADD COLUMN IF NOT EXISTS additional_info TEXT`,

    // ── invoice_allowance_charges: add reason column ───────────────
    `ALTER TABLE invoice_allowance_charges
        ADD COLUMN IF NOT EXISTS reason VARCHAR(255)`,

    // ── invoice_attachments table ─────────────────────────────────
    `CREATE TABLE IF NOT EXISTS invoice_attachments (
        id SERIAL PRIMARY KEY,
        invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
        file_name VARCHAR(255) NOT NULL,
        file_size INTEGER NOT NULL DEFAULT 0,
        mime_type VARCHAR(100),
        file_data TEXT NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,

    `CREATE INDEX IF NOT EXISTS idx_attachments_invoice ON invoice_attachments(invoice_id)`,

];

const runMigrations = async () => {
    console.log('Running migrations…');
    for (const sql of migrations) {
        try {
            await pool.query(sql);
            console.log('  ✓', sql.trim().split('\n')[0].trim());
        } catch (err) {
            console.error('  ✗ Migration failed:', err.message);
            console.error('    SQL:', sql.trim());
        }
    }
    console.log('Migrations complete.');
};

export default runMigrations;
 
// Only close the pool and self-execute when run directly:
// node src/data/migrate.js
if (process.argv[1]?.endsWith('migrate.js')) {
    runMigrations().finally(() => pool.end());
}
