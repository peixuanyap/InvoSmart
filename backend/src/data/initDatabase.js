import pool from '../config/db.js';

const initDatabase = async () => {
    const queryText = `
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
            role VARCHAR(50) NOT NULL DEFAULT 'admin'
                CHECK (role IN ('super_admin', 'admin', 'staff')),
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
            type VARCHAR(20) NOT NULL 
                CHECK (type IN ('email_verification', 'password_reset')),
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
            status VARCHAR(20) NOT NULL 
                CHECK (status IN ('pending', 'accepted', 'declined', 'expired', 'revoked')) 
                DEFAULT 'pending',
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
    `;
    try {
        await pool.query(queryText);
        console.log('Database initialized successfully');
    } catch (err) {
        console.error('Error initializing database:', err);
    }
};

export default initDatabase;