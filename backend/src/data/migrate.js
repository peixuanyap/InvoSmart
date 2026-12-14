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


    // ── Self-billed and the counterparty's MSIC ───────────────────────────────
    // Why the company is issuing on the seller's behalf (Specific Guideline
    // §8.3). Kept for audit: self-billing is only allowed in listed cases.
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS self_billed_reason VARCHAR(40)`,

    // SST is optional for LHDN ("NA" when not registered) but the profile must
    // say which, so a blank SST field is never ambiguous.
    `ALTER TABLE companies ADD COLUMN IF NOT EXISTS sst_registered BOOLEAN`,


    // ── Cancellation / rejection within 72 hours of validation ───────────────
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS lhdn_cancelled_at TIMESTAMP`,
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS lhdn_cancel_reason TEXT`,
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS lhdn_rejection_requested_at TIMESTAMP`,
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS lhdn_rejection_reason TEXT`,

    // Documents other businesses issued TO this company, cached from MyInvois
    // so the buyer can review and reject them within 72 hours.
    `CREATE TABLE IF NOT EXISTS received_documents (
        id                SERIAL PRIMARY KEY,
        company_id        INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        uuid              VARCHAR(100) NOT NULL,
        long_id           VARCHAR(255),
        internal_id       VARCHAR(100),
        type_name         VARCHAR(60),
        supplier_name     VARCHAR(300),
        supplier_tin      VARCHAR(100),
        total             DECIMAL(18,2),
        issued_at         TIMESTAMP,
        validated_at      TIMESTAMP,
        status            VARCHAR(30),
        reject_requested_at TIMESTAMP,
        reject_reason     TEXT,
        synced_at         TIMESTAMP NOT NULL DEFAULT NOW(),
        CONSTRAINT uq_received_doc UNIQUE (company_id, uuid)
    )`,


    // ── Monthly consolidated e-Invoices ───────────────────────────────────────
    // A batch is one month of receipts (or payment vouchers) that becomes one
    // consolidated e-Invoice. Rows are receipts or receipt ranges, never
    // product lines (Specific Guideline §3.6.3).
    `CREATE TABLE IF NOT EXISTS consolidation_batch (
        id            SERIAL PRIMARY KEY,
        company_id    INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        period_month  DATE NOT NULL,
        type          VARCHAR(30) NOT NULL CHECK (type IN ('public_sales','individual_payments')),
        sb_reason     VARCHAR(40) CHECK (sb_reason IN
                        ('individual_not_in_business','interest_to_public','insurance_payout','overseas_branch')),
        branch        VARCHAR(100),
        status        VARCHAR(20) NOT NULL DEFAULT 'open'
                        CHECK (status IN ('open','submitted','validated','rejected','cancelled')),
        deadline      DATE NOT NULL,
        grouping      VARCHAR(20) NOT NULL DEFAULT 'range' CHECK (grouping IN ('range','receipt','branch')),
        invoice_id    INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
        lhdn_uuid     VARCHAR(100),
        submitted_at  TIMESTAMP,
        validated_at  TIMESTAMP,
        rejection_reason TEXT,
        created_by    INTEGER REFERENCES users(id),
        created_at    TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at    TIMESTAMP NOT NULL DEFAULT NOW()
    )`,
    // One batch per company, month, type and branch. COALESCE so that two
    // "whole company" batches (branch NULL) also collide.
    `CREATE UNIQUE INDEX IF NOT EXISTS uq_consolidation_batch
        ON consolidation_batch (company_id, period_month, type, COALESCE(branch, ''))`,

    `CREATE TABLE IF NOT EXISTS consolidation_attachment (
        id         SERIAL PRIMARY KEY,
        batch_id   INTEGER NOT NULL REFERENCES consolidation_batch(id) ON DELETE CASCADE,
        file_name  VARCHAR(255) NOT NULL,
        mime_type  VARCHAR(100),
        file_size  INTEGER NOT NULL DEFAULT 0,
        file_data  TEXT NOT NULL,
        created_at TIMESTAMP NOT NULL DEFAULT NOW()
    )`,

    `CREATE TABLE IF NOT EXISTS consolidation_entry (
        id            SERIAL PRIMARY KEY,
        batch_id      INTEGER NOT NULL REFERENCES consolidation_batch(id) ON DELETE CASCADE,
        entry_date    DATE NOT NULL,
        ref_from      VARCHAR(100) NOT NULL,
        ref_to        VARCHAR(100),
        description   TEXT,
        amount_excl   DECIMAL(18,2) NOT NULL DEFAULT 0,
        tax_type      VARCHAR(5) NOT NULL DEFAULT '06',
        tax_rate      DECIMAL(8,4) NOT NULL DEFAULT 0,
        tax_amount    DECIMAL(18,2) NOT NULL DEFAULT 0,
        branch        VARCHAR(100),
        source        VARCHAR(10) NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','csv','photo','daily')),
        attachment_id INTEGER REFERENCES consolidation_attachment(id) ON DELETE SET NULL,
        status        VARCHAR(20) NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','warning','error','moved_out')),
        issues        JSONB NOT NULL DEFAULT '[]',
        moved_to_invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
        created_at    TIMESTAMP NOT NULL DEFAULT NOW(),
        updated_at    TIMESTAMP NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_consolidation_entry_batch ON consolidation_entry(batch_id)`,
    `CREATE INDEX IF NOT EXISTS idx_consolidation_batch_company ON consolidation_batch(company_id, period_month)`,

    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS consolidation_batch_id
        INTEGER REFERENCES consolidation_batch(id) ON DELETE SET NULL`,

    // Why LHDN marked a document Invalid (JSON array of reasons), shown on the
    // document so the author can fix it and submit again.
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS lhdn_validation_errors TEXT`,

    // Who handed a company's ownership to whom, and when.
    `CREATE TABLE IF NOT EXISTS ownership_transfers (
        id            SERIAL PRIMARY KEY,
        company_id    INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        from_user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
        to_user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at    TIMESTAMP NOT NULL DEFAULT NOW()
    )`,

    // Each company's own MyInvois API credentials. The secrets are encrypted
    // by the backend before they are stored (services/lhdnCredentials.js).
    `CREATE TABLE IF NOT EXISTS company_lhdn_credentials (
        company_id          INTEGER PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
        environment         VARCHAR(20) NOT NULL DEFAULT 'sandbox'
                              CHECK (environment IN ('sandbox', 'production')),
        client_id           VARCHAR(255) NOT NULL,
        client_secret1_enc  TEXT NOT NULL,
        client_secret2_enc  TEXT,
        updated_by          INTEGER REFERENCES users(id) ON DELETE SET NULL,
        updated_at          TIMESTAMP NOT NULL DEFAULT NOW()
    )`,

    // The last answer MyInvois gave to these credentials, so the LHDN
    // Connection panel still says "Connected" after a reload or a restart.
    `ALTER TABLE company_lhdn_credentials ADD COLUMN IF NOT EXISTS last_check_ok BOOLEAN`,
    `ALTER TABLE company_lhdn_credentials ADD COLUMN IF NOT EXISTS last_check_at TIMESTAMP`,
    `ALTER TABLE company_lhdn_credentials ADD COLUMN IF NOT EXISTS last_check_message TEXT`,

    // Each company's own digital signature certificate (version 1.1). LHDN
    // only accepts a signature whose certificate carries the seller's TIN and
    // BRN, so it is kept per company, like the Client ID and Secret. The
    // private key is encrypted (services/signingCertificates.js); the
    // certificate is public. Uploaded on Profile → MyInvois API.
    `CREATE TABLE IF NOT EXISTS company_signing_certificates (
        company_id     INTEGER PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
        cert_pem       TEXT NOT NULL,
        key_pem_enc    TEXT NOT NULL,
        subject        TEXT,
        issuer         TEXT,
        serial_number  TEXT,
        cert_tin       VARCHAR(50),
        cert_brn       VARCHAR(50),
        valid_from     TIMESTAMPTZ,
        valid_to       TIMESTAMPTZ,
        uploaded_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        uploaded_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )`,

    // Pending Approvals: when a document was sent for approval (its "waiting
    // since", not when the draft was first saved) and when it was approved
    // ("Approved today" must keep counting it after it is sent to LHDN).
    // A trigger sets both, so every path that changes the status is covered:
    // create, edit, Send for approval, approve, resubmit after a rejection.
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS pending_since TIMESTAMPTZ`,
    `ALTER TABLE invoices ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ`,
    // Received e-Invoices: the supplier's document as LHDN returned it
    // (Get Document), kept so it is fetched from LHDN only once.
    `ALTER TABLE received_documents ADD COLUMN IF NOT EXISTS raw_document TEXT`,
    `ALTER TABLE received_documents ADD COLUMN IF NOT EXISTS raw_fetched_at TIMESTAMP`,
    // A document's history: one row per action (services/documentEvents.js).
    `CREATE TABLE IF NOT EXISTS document_events (
        id          SERIAL PRIMARY KEY,
        invoice_id  INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
        company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        event       VARCHAR(40) NOT NULL,
        actor_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        actor_name  VARCHAR(150),
        at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        note        TEXT,
        changes     JSONB
    )`,
    `CREATE INDEX IF NOT EXISTS idx_document_events_invoice ON document_events (invoice_id, at)`,
    `CREATE OR REPLACE FUNCTION invoices_track_approval() RETURNS trigger AS $$
     BEGIN
       IF NEW.status = 'pending' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'pending') THEN
         NEW.pending_since := NOW();
       END IF;
       IF NEW.status = 'approved' AND (TG_OP = 'INSERT' OR OLD.status IS DISTINCT FROM 'approved') THEN
         NEW.approved_at := NOW();
       END IF;
       RETURN NEW;
     END $$ LANGUAGE plpgsql`,
    `DROP TRIGGER IF EXISTS invoices_track_approval ON invoices`,
    `CREATE TRIGGER invoices_track_approval BEFORE INSERT OR UPDATE OF status ON invoices
       FOR EACH ROW EXECUTE FUNCTION invoices_track_approval()`,
    // Documents already waiting: the best known time is their last change.
    `UPDATE invoices SET pending_since = updated_at WHERE status = 'pending' AND pending_since IS NULL`,

    // ── Pre-submission check: what users do with each finding ─────
    // Applied or dismissed, per finding, so dismissed warnings stay hidden
    // for that document and the acceptance rate can be reported.
    `CREATE TABLE IF NOT EXISTS precheck_feedback (
        id          SERIAL PRIMARY KEY,
        company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
        invoice_id  INTEGER REFERENCES invoices(id) ON DELETE CASCADE,
        finding_id  VARCHAR(120) NOT NULL,
        kind        VARCHAR(60)  NOT NULL,
        source      VARCHAR(10),
        action      VARCHAR(10)  NOT NULL CHECK (action IN ('applied', 'dismissed')),
        created_at  TIMESTAMP    NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_precheck_feedback_invoice ON precheck_feedback (invoice_id)`,
    `CREATE INDEX IF NOT EXISTS idx_precheck_feedback_company ON precheck_feedback (company_id, kind)`,

    // ── LHDN rejection explanations written by the LLM, cached ────
    // Keyed by a hash of LHDN's message, so each distinct message is
    // explained once whichever company receives it (no invoice data stored).
    `CREATE TABLE IF NOT EXISTS lhdn_error_explanations (
        key          CHAR(64) PRIMARY KEY,
        explanation  JSONB     NOT NULL,
        created_at   TIMESTAMP NOT NULL DEFAULT NOW()
    )`,

    // ── Suggestions from past invoices: what users pick or dismiss ──
    // kind: item | client_details | client_match. For items, choice says which
    // price was used (last | usual), so each item learns which one to offer.
    `CREATE TABLE IF NOT EXISTS suggestion_feedback (
        id          SERIAL PRIMARY KEY,
        company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
        kind        VARCHAR(20)  NOT NULL,
        key         VARCHAR(200) NOT NULL,
        choice      VARCHAR(20),
        action      VARCHAR(10)  NOT NULL CHECK (action IN ('picked', 'dismissed')),
        created_at  TIMESTAMP    NOT NULL DEFAULT NOW()
    )`,
    `CREATE INDEX IF NOT EXISTS idx_suggestion_feedback ON suggestion_feedback (company_id, kind, key)`,

    // ── Compliance alerts already sent (one per document, kind and deadline) ──
    `CREATE TABLE IF NOT EXISTS compliance_alerts (
        id          SERIAL PRIMARY KEY,
        company_id  INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
        invoice_id  INTEGER REFERENCES invoices(id) ON DELETE CASCADE,
        kind        VARCHAR(40)  NOT NULL,
        ref         VARCHAR(80)  NOT NULL DEFAULT '',
        sent_at     TIMESTAMP    NOT NULL DEFAULT NOW(),
        UNIQUE (company_id, invoice_id, kind, ref)
    )`,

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