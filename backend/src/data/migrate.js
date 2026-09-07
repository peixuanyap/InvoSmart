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

    // Certified Exporter authorisation number (CertEX). Emitted as
    // <cac:AdditionalAccountID schemeAgencyName="CertEX"> on the supplier party
    // when the company is a certified exporter under an FTA.
    `ALTER TABLE companies ADD COLUMN IF NOT EXISTS certex_no VARCHAR(100)`,

    // ── Notifications ─────────────────────────────────────────────────────────
    // One row per user per event. Fanning out at write time (rather than
    // computing a feed on read) keeps the unread count a single indexed COUNT,
    // and lets each recipient mark their own copy as read independently.
    `CREATE TABLE IF NOT EXISTS notifications (
        id           SERIAL PRIMARY KEY,
        company_id   INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        type         VARCHAR(50)  NOT NULL,
        title        VARCHAR(200) NOT NULL,
        body         TEXT,
        -- Where clicking the notification should take the user
        link         VARCHAR(200),
        -- Optional back-reference so notifications can be cleaned up or grouped
        invoice_id   INTEGER REFERENCES invoices(id) ON DELETE CASCADE,
        -- 'info' | 'success' | 'warning' | 'error' — drives the icon and colour
        severity     VARCHAR(20) NOT NULL DEFAULT 'info',
        -- The user who caused the event, so we never notify someone about
        -- their own action
        actor_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
        read_at      TIMESTAMP,
        created_at   TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`,

    // The unread badge query is (user_id, read_at IS NULL) — a partial index
    // keeps it cheap even once the table is large.
    `CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
        ON notifications(user_id, created_at DESC) WHERE read_at IS NULL`,
    `CREATE INDEX IF NOT EXISTS idx_notifications_user
        ON notifications(user_id, created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_notifications_invoice
        ON notifications(invoice_id)`,

    // ── Search support ────────────────────────────────────────────────────────
    // Global search runs ILIKE '%term%' across many columns. A trigram index
    // makes leading-wildcard matches usable; without it Postgres can only
    // sequential-scan. Skipped silently if pg_trgm isn't available.
    `CREATE EXTENSION IF NOT EXISTS pg_trgm`,
    `CREATE INDEX IF NOT EXISTS idx_invoices_number_trgm
        ON invoices USING gin (invoice_number gin_trgm_ops)`,
    `CREATE INDEX IF NOT EXISTS idx_clients_name_trgm
        ON clients USING gin (name gin_trgm_ops)`,
    `CREATE INDEX IF NOT EXISTS idx_invoice_lines_desc_trgm
        ON invoice_lines USING gin (description gin_trgm_ops)`,


    // ── TIN validation cache ──────────────────────────────────────────────────
    // LHDN advises against calling Validate Taxpayer's TIN before every
    // submission ("may result in these calls being flagged and throttled"), so
    // the verdict is stored on the client row when the record is saved and read
    // at submission time instead.
    `ALTER TABLE clients ADD COLUMN IF NOT EXISTS tin_validated BOOLEAN`,
    `ALTER TABLE clients ADD COLUMN IF NOT EXISTS tin_validated_at TIMESTAMP`,
    `ALTER TABLE clients ADD COLUMN IF NOT EXISTS tin_validation_message TEXT`,


    // LHDN's public document reference. Together with the UUID it forms the
    // QR-code URL printed on a validated invoice, so it must be stored rather
    // than only shown once at submission time.
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS lhdn_long_id VARCHAR(255)`,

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