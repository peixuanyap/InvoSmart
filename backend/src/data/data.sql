CREATE TABLE IF NOT EXISTS addresses (
    id SERIAL PRIMARY KEY,
    add_line1 VARCHAR(255) NOT NULL,
    add_line2 VARCHAR(255),
    add_line3 VARCHAR(255),
    city VARCHAR(100) NOT NULL,
    state VARCHAR(100) NOT NULL,
    postcode VARCHAR(20) NOT NULL,
    country VARCHAR(100) NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS companies (
    id SERIAL PRIMARY KEY,
    name VARCHAR(255) NOT NULL,
    tin VARCHAR(100) UNIQUE NOT NULL,
    registration_type VARCHAR(50) NOT NULL,
    registration_no VARCHAR(100) UNIQUE NOT NULL,
    sst VARCHAR(100) UNIQUE,
    phone VARCHAR(20),
    email VARCHAR(255) UNIQUE,
    address_id INTEGER REFERENCES addresses(id),
    tourism_tax_registration_no VARCHAR(100),
    msic_code VARCHAR(100),
    business_description TEXT,
    invoice_settings JSONB,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS permissions (
    id SERIAL PRIMARY KEY,
    can_upload BOOLEAN DEFAULT FALSE,
    can_view_history BOOLEAN DEFAULT FALSE,
    can_export BOOLEAN DEFAULT FALSE,
    can_invite_users BOOLEAN DEFAULT FALSE,
    can_manage_users BOOLEAN DEFAULT FALSE,
    can_manage_companies BOOLEAN DEFAULT FALSE,
    can_approve_invoices BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS users (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    password VARCHAR(255) NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    role VARCHAR(50) NOT NULL DEFAULT 'staff' CHECK (role IN ('super_admin', 'admin', 'staff')),
    company_id INTEGER REFERENCES companies(id),
    department VARCHAR(100),
    permissions_id INTEGER REFERENCES permissions(id),
    created_by INTEGER REFERENCES users(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    is_verified BOOLEAN DEFAULT FALSE,
    is_active BOOLEAN DEFAULT TRUE,
    last_login TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS otp_codes (
    id SERIAL PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email VARCHAR(255) NOT NULL,
    code VARCHAR(6) NOT NULL,
    type VARCHAR(20) NOT NULL CHECK (type IN ('email_verification', 'password_reset')),
    expires_at TIMESTAMP NOT NULL,
    used BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS invitations (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    email VARCHAR(255) NOT NULL,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    invited_by INTEGER REFERENCES users(id),
    role VARCHAR(50) NOT NULL CHECK (role IN ('admin', 'staff')),
    permissions_id INTEGER REFERENCES permissions(id),
    department VARCHAR(100),
    personal_message TEXT,
    token VARCHAR(255) UNIQUE NOT NULL,
    status VARCHAR(20) NOT NULL CHECK (status IN ('pending', 'accepted', 'declined', 'expired', 'revoked')) DEFAULT 'pending',
    expires_at TIMESTAMP NOT NULL,
    accepted_at TIMESTAMP,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS clients (
    id SERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    category VARCHAR(30) NOT NULL DEFAULT 'company' CHECK (category IN (
        'company', 'individual', 'general_public',
        'foreign_company', 'foreign_individual', 'exempted')),
    name VARCHAR(255) NOT NULL,
    tin VARCHAR(100),
    registration_type VARCHAR(20) CHECK (registration_type IN ('BRN','NRIC','PASSPORT','ARMY','NA')),
    registration_no VARCHAR(100),
    sst VARCHAR(100),
    msic_code VARCHAR(10),
    phone VARCHAR(20),
    email VARCHAR(255),
    address_id INTEGER REFERENCES addresses(id),
    notes TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    total_invoices INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER REFERENCES users(id),
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS invoices (
    id SERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    client_id INTEGER NOT NULL REFERENCES clients(id),
    invoice_number VARCHAR(50)  NOT NULL,
    reference_no VARCHAR(100),
    lhdn_uuid VARCHAR(100),
    lhdn_status VARCHAR(30),
    validation_datetime TIMESTAMP,
    type_code VARCHAR(5) NOT NULL DEFAULT '01' CHECK (type_code IN ('01','02','03','04','11','12','13','14')),
    version VARCHAR(5) NOT NULL DEFAULT '1.0',
    is_self_billed BOOLEAN NOT NULL DEFAULT FALSE,
    is_consolidated BOOLEAN NOT NULL DEFAULT FALSE,
    issue_date DATE NOT NULL DEFAULT CURRENT_DATE,
    issue_time TIME NOT NULL DEFAULT CURRENT_TIME,
    currency_code VARCHAR(5) NOT NULL DEFAULT 'MYR',
    tax_currency_code VARCHAR(5) NOT NULL DEFAULT 'MYR',
    currency_exchange_rate DECIMAL(18,6) NOT NULL DEFAULT 1,
    billing_frequency VARCHAR(20), 
    billing_period_start DATE,
    billing_period_end DATE,
    description TEXT,
    total_excluding_tax DECIMAL(18,2) NOT NULL DEFAULT 0,   -- LineExtensionAmount = TaxExclusiveAmount
    total_tax_amount DECIMAL(18,2) NOT NULL DEFAULT 0,
    total_including_tax DECIMAL(18,2) NOT NULL DEFAULT 0,   -- TaxInclusiveAmount
    allowance_total_amount DECIMAL(18,2) NOT NULL DEFAULT 0,
    charge_total_amount DECIMAL(18,2) NOT NULL DEFAULT 0,
    rounding_amount DECIMAL(18,2) NOT NULL DEFAULT 0,
    total_payable_amount DECIMAL(18,2) NOT NULL DEFAULT 0,   -- PayableAmount (what gets paid)
    tax_option VARCHAR(15) NOT NULL DEFAULT 'exclusive' CHECK (tax_option IN ('exclusive','inclusive')),
    incoterms VARCHAR(10),
    additional_info TEXT,
    signature_value TEXT,
    status VARCHAR(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending','approved','submitted','validated','cancelled','rejected')),
    created_by INTEGER REFERENCES users(id),
    approved_by INTEGER REFERENCES users(id),
    rejection_reason TEXT,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    original_invoice_id INTEGER REFERENCES invoices(id),
    original_invoice_uuid VARCHAR(100),  -- LHDN UUID of the referenced invoice
    CONSTRAINT uq_invoice_number_company UNIQUE (company_id, invoice_number)
);

CREATE TABLE IF NOT EXISTS invoice_shipping (
    id SERIAL PRIMARY KEY,
    invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    recipient_name VARCHAR(255),
    recipient_tin VARCHAR(100),
    recipient_brn VARCHAR(100),
    add_line1 VARCHAR(255),
    add_line2 VARCHAR(255),
    add_line3 VARCHAR(255),
    city VARCHAR(100),
    state VARCHAR(100),
    postcode VARCHAR(20),
    country_code VARCHAR(10) DEFAULT 'MYS',
    shipment_id VARCHAR(100),
    freight_charge_amount DECIMAL(18,2) DEFAULT 0,
    freight_charge_reason VARCHAR(255),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS invoice_payment (
    id SERIAL PRIMARY KEY,
    invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    payment_mode_code VARCHAR(5),
    payee_account_no VARCHAR(100),
    payment_terms_note TEXT,
    prepayment_ref_id VARCHAR(100),  -- LHDN validated UUID of prepayment e-Invoice
    prepayment_amount DECIMAL(18,2) DEFAULT 0,
    prepayment_date DATE,
    prepayment_time TIME,
    billing_reference_no VARCHAR(100),
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS invoice_lines (
    id SERIAL PRIMARY KEY,
    invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    line_number INTEGER NOT NULL,
    description TEXT NOT NULL,
    classification_code VARCHAR(10),
    ptc_code VARCHAR(30),
    quantity DECIMAL(18,4) NOT NULL DEFAULT 1,
    unit_code VARCHAR(10)  NOT NULL DEFAULT 'C62',
    unit_price DECIMAL(18,4) NOT NULL DEFAULT 0,
    line_extension_amount DECIMAL(18,2) NOT NULL DEFAULT 0, 
    origin_country_code VARCHAR(10)  DEFAULT 'MYS',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT uq_line_per_invoice UNIQUE (invoice_id, line_number)
);

CREATE TABLE IF NOT EXISTS invoice_allowance_charges (
    id SERIAL PRIMARY KEY,
    invoice_id INTEGER REFERENCES invoices(id) ON DELETE CASCADE,
    invoice_line_id INTEGER REFERENCES invoice_lines(id) ON DELETE CASCADE,
    charge_indicator BOOLEAN NOT NULL DEFAULT FALSE,
    reason VARCHAR(255),
    amount DECIMAL(18,2) NOT NULL DEFAULT 0,
    multiplier_factor DECIMAL(10,4) DEFAULT 0,
    CONSTRAINT chk_allowance_level CHECK (
        (invoice_id IS NOT NULL AND invoice_line_id IS NULL) OR
        (invoice_id IS NULL AND invoice_line_id IS NOT NULL)
    )
);

CREATE TABLE IF NOT EXISTS invoice_tax_lines (
    id SERIAL PRIMARY KEY,
    invoice_id INTEGER REFERENCES invoices(id) ON DELETE CASCADE,
    invoice_line_id INTEGER REFERENCES invoice_lines(id) ON DELETE CASCADE,
    tax_type_code VARCHAR(5) NOT NULL DEFAULT '01',
    taxable_amount DECIMAL(18,2) NOT NULL DEFAULT 0,
    tax_amount DECIMAL(18,2) NOT NULL DEFAULT 0,
    tax_percent DECIMAL(8,4)  DEFAULT 0,
    per_unit_amount DECIMAL(18,4) DEFAULT NULL,
    base_unit_measure DECIMAL(18,4) DEFAULT NULL,
    base_unit_code VARCHAR(10),
    tax_exemption_reason TEXT,
    CONSTRAINT chk_tax_level CHECK (
        (invoice_id IS NOT NULL AND invoice_line_id IS NULL) OR
        (invoice_id IS NULL AND invoice_line_id IS NOT NULL)
    )
);

CREATE TABLE IF NOT EXISTS invoice_document_references (
    id SERIAL PRIMARY KEY,
    invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    ref_type VARCHAR(30)  NOT NULL,
    ref_id VARCHAR(255) NOT NULL,
    ref_uuid VARCHAR(100),
    document_type VARCHAR(50),
    description TEXT
);

CREATE INDEX IF NOT EXISTS idx_users_email ON users(email);
CREATE INDEX IF NOT EXISTS idx_users_company ON users(company_id);
CREATE INDEX IF NOT EXISTS idx_users_permissions ON users(permissions_id);
CREATE INDEX IF NOT EXISTS idx_otp_user_type ON otp_codes(user_id, type);
CREATE INDEX IF NOT EXISTS idx_otp_code ON otp_codes(code);
CREATE INDEX IF NOT EXISTS idx_invitations_token ON invitations(token);
CREATE INDEX IF NOT EXISTS idx_invitations_company ON invitations(company_id);
CREATE INDEX IF NOT EXISTS idx_invitations_email ON invitations(email);
CREATE INDEX IF NOT EXISTS idx_clients_company ON clients(company_id);
CREATE INDEX IF NOT EXISTS idx_clients_tin ON clients(tin);
CREATE INDEX IF NOT EXISTS idx_clients_email ON clients(email);
CREATE INDEX IF NOT EXISTS idx_clients_category ON clients(category);
CREATE INDEX IF NOT EXISTS idx_invoices_company ON invoices(company_id);
CREATE INDEX IF NOT EXISTS idx_invoices_client ON invoices(client_id);
CREATE INDEX IF NOT EXISTS idx_invoices_number ON invoices(invoice_number);
CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices(status);
CREATE INDEX IF NOT EXISTS idx_invoices_lhdn_uuid ON invoices(lhdn_uuid);
CREATE INDEX IF NOT EXISTS idx_invoices_issue_date ON invoices(issue_date);
CREATE INDEX IF NOT EXISTS idx_invoice_lines_invoice ON invoice_lines(invoice_id);
CREATE INDEX IF NOT EXISTS idx_tax_lines_invoice ON invoice_tax_lines(invoice_id);
CREATE INDEX IF NOT EXISTS idx_tax_lines_line ON invoice_tax_lines(invoice_line_id);
CREATE INDEX IF NOT EXISTS idx_allowances_invoice ON invoice_allowance_charges(invoice_id);
CREATE INDEX IF NOT EXISTS idx_allowances_line ON invoice_allowance_charges(invoice_line_id);

CREATE TABLE IF NOT EXISTS invoice_attachments (
    id SERIAL PRIMARY KEY,
    invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    file_name VARCHAR(255) NOT NULL,
    file_size INTEGER NOT NULL DEFAULT 0,
    mime_type VARCHAR(100),
    file_data TEXT NOT NULL,   -- base64 encoded file content
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
 
CREATE INDEX IF NOT EXISTS idx_attachments_invoice ON invoice_attachments(invoice_id);

ALTER TABLE invoice_allowance_charges
ADD COLUMN IF NOT EXISTS reason VARCHAR(255);

-- ── Added by migrate.js (kept here as a reference of the full schema) ──────────
ALTER TABLE invoices  ADD COLUMN IF NOT EXISTS self_billed_reason VARCHAR(40);
ALTER TABLE companies ADD COLUMN IF NOT EXISTS sst_registered BOOLEAN;
ALTER TABLE invoices  ADD COLUMN IF NOT EXISTS lhdn_cancelled_at TIMESTAMP;
ALTER TABLE invoices  ADD COLUMN IF NOT EXISTS lhdn_cancel_reason TEXT;
ALTER TABLE invoices  ADD COLUMN IF NOT EXISTS lhdn_validation_errors TEXT;

-- Who handed a company's ownership to whom, and when.
CREATE TABLE IF NOT EXISTS ownership_transfers (
    id            SERIAL PRIMARY KEY,
    company_id    INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    from_user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
    to_user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at    TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Each company's own MyInvois API credentials (secrets encrypted by the backend).
CREATE TABLE IF NOT EXISTS company_lhdn_credentials (
    company_id          INTEGER PRIMARY KEY REFERENCES companies(id) ON DELETE CASCADE,
    environment         VARCHAR(20) NOT NULL DEFAULT 'sandbox' CHECK (environment IN ('sandbox', 'production')),
    client_id           VARCHAR(255) NOT NULL,
    client_secret1_enc  TEXT NOT NULL,
    client_secret2_enc  TEXT,
    updated_by          INTEGER REFERENCES users(id) ON DELETE SET NULL,
    updated_at          TIMESTAMP NOT NULL DEFAULT NOW(),
    last_check_ok       BOOLEAN,            -- MyInvois's last answer to these credentials
    last_check_at       TIMESTAMP,
    last_check_message  TEXT
);
ALTER TABLE invoices  ADD COLUMN IF NOT EXISTS lhdn_rejection_requested_at TIMESTAMP;
ALTER TABLE invoices  ADD COLUMN IF NOT EXISTS lhdn_rejection_reason TEXT;

CREATE TABLE IF NOT EXISTS received_documents (
    id SERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    uuid VARCHAR(100) NOT NULL,
    long_id VARCHAR(255),
    internal_id VARCHAR(100),
    type_name VARCHAR(60),
    supplier_name VARCHAR(300),
    supplier_tin VARCHAR(100),
    total DECIMAL(18,2),
    issued_at TIMESTAMP,
    validated_at TIMESTAMP,
    status VARCHAR(30),
    reject_requested_at TIMESTAMP,
    reject_reason TEXT,
    synced_at TIMESTAMP NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_received_doc UNIQUE (company_id, uuid)
);

CREATE TABLE IF NOT EXISTS consolidation_batch (
    id SERIAL PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
    period_month DATE NOT NULL,
    type VARCHAR(30) NOT NULL CHECK (type IN ('public_sales','individual_payments')),
    sb_reason VARCHAR(40) CHECK (sb_reason IN ('individual_not_in_business','interest_to_public','insurance_payout','overseas_branch')),
    branch VARCHAR(100),
    status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open','submitted','validated','rejected','cancelled')),
    deadline DATE NOT NULL,
    grouping VARCHAR(20) NOT NULL DEFAULT 'range' CHECK (grouping IN ('range','receipt','branch')),
    invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
    lhdn_uuid VARCHAR(100),
    submitted_at TIMESTAMP,
    validated_at TIMESTAMP,
    rejection_reason TEXT,
    created_by INTEGER REFERENCES users(id),
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_consolidation_batch
    ON consolidation_batch (company_id, period_month, type, COALESCE(branch, ''));

CREATE TABLE IF NOT EXISTS consolidation_attachment (
    id SERIAL PRIMARY KEY,
    batch_id INTEGER NOT NULL REFERENCES consolidation_batch(id) ON DELETE CASCADE,
    file_name VARCHAR(255) NOT NULL,
    mime_type VARCHAR(100),
    file_size INTEGER NOT NULL DEFAULT 0,
    file_data TEXT NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS consolidation_entry (
    id SERIAL PRIMARY KEY,
    batch_id INTEGER NOT NULL REFERENCES consolidation_batch(id) ON DELETE CASCADE,
    entry_date DATE NOT NULL,
    ref_from VARCHAR(100) NOT NULL,
    ref_to VARCHAR(100),
    description TEXT,
    amount_excl DECIMAL(18,2) NOT NULL DEFAULT 0,
    tax_type VARCHAR(5) NOT NULL DEFAULT '06',
    tax_rate DECIMAL(8,4) NOT NULL DEFAULT 0,
    tax_amount DECIMAL(18,2) NOT NULL DEFAULT 0,
    branch VARCHAR(100),
    source VARCHAR(10) NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','csv','photo','daily')),
    attachment_id INTEGER REFERENCES consolidation_attachment(id) ON DELETE SET NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','warning','error','moved_out')),
    issues JSONB NOT NULL DEFAULT '[]',
    moved_to_invoice_id INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_consolidation_entry_batch ON consolidation_entry(batch_id);
CREATE INDEX IF NOT EXISTS idx_consolidation_batch_company ON consolidation_batch(company_id, period_month);

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS consolidation_batch_id INTEGER REFERENCES consolidation_batch(id) ON DELETE SET NULL;
