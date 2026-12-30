import pool from '../config/db.js';

export const getClientsByCompanyService = async (companyId, search = '', category = '') => {
    let query = `
        SELECT
            c.id, c.company_id, c.category, c.name, c.tin,
            c.registration_type, c.registration_no, c.sst, c.msic_code,
            c.phone, c.email, c.notes, c.is_active, c.total_invoices,
            c.address_id, c.created_by, c.created_at, c.updated_at,
            c.tin_validated, c.tin_validated_at, c.tin_validation_message,
            a.add_line1, a.add_line2, a.add_line3,
            a.city, a.state, a.postcode, a.country
        FROM clients c
        LEFT JOIN addresses a ON c.address_id = a.id
        WHERE c.company_id = $1 AND c.is_active = TRUE
    `;
    const params = [companyId];
 
    if (search) {
        params.push(`%${search}%`);
        query += `
            AND (
                c.name ILIKE $${params.length} OR
                c.email ILIKE $${params.length} OR
                c.tin ILIKE $${params.length} OR
                c.phone ILIKE $${params.length} OR
                c.registration_no ILIKE $${params.length} OR
                a.city ILIKE $${params.length} OR
                a.country ILIKE $${params.length} OR
                c.sst ILIKE $${params.length}
            )
        `;
    }
    if (category) {
        params.push(category);
        query += ` AND c.category = $${params.length}`;
    }
 
    query += ' ORDER BY c.name ASC';
 
    const result = await pool.query(query, params);
    return result.rows;
}

export const getClientByIdService = async (id, companyId) => {
    const result = await pool.query(
        `SELECT c.*, a.add_line1, a.add_line2, a.add_line3, a.city, a.state, a.postcode, a.country
        FROM clients c
        LEFT JOIN addresses a ON c.address_id = a.id
        WHERE c.id = $1 AND c.company_id = $2`,
        [id, companyId]
    );
    return result.rows[0] || null;
};

export const createClientService = async ({
    companyId, category, name, tin, registrationType, registrationNo,
    sst, msicCode, phone, email, notes, createdBy,
    addLine1, addLine2, addLine3, city, state, postcode, country,
}) => {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');

        let addressId = null;
        if (addLine1 && city && state && country) {
            const addrResult = await client.query(
                `INSERT INTO addresses (add_line1, add_line2, add_line3, city, state, postcode, country)
                VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
                [addLine1, addLine2 || '', addLine3 || '', city, state, postcode || '', country]            
            );
            addressId = addrResult.rows[0].id;
        }
 
        const result = await client.query(
            `INSERT INTO clients
            (company_id, category, name, tin, registration_type, registration_no,
            sst, msic_code, phone, email, address_id, notes, created_by)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
            RETURNING *`,
            [
                companyId, category, name,
                tin || null,
                registrationType || null,
                registrationNo || null,
                sst || null,
                msicCode || null,
                phone || null,
                email || null,
                addressId,
                notes || null,
                createdBy,
            ]
        );
 
        await client.query('COMMIT');
        return result.rows[0];
    } catch (err) {
        await client.query('ROLLBACK');
        throw err;
    } finally {
        client.release();
    }
};

export const updateClientService = async (id, companyId, fields) => {
    const dbClient = await pool.connect();
    try {
        await dbClient.query('BEGIN');
 
        let newAddressId = null;
        if (fields.addLine1 && fields.city) {
            const existing = await dbClient.query(
                'SELECT address_id FROM clients WHERE id = $1 AND company_id = $2',
                [id, companyId]
            );
            const currentAddressId = existing.rows[0]?.address_id ?? null;
 
            if (currentAddressId) {
                // Update existing address row
                await dbClient.query(
                    `UPDATE addresses SET
                     add_line1=$1, add_line2=$2, add_line3=$3,
                     city=$4, state=$5, postcode=$6, country=$7
                     WHERE id=$8`,
                    [
                        fields.addLine1, fields.addLine2 || '', fields.addLine3 || '',
                        fields.city, fields.state || '', fields.postcode || '',
                        fields.country, currentAddressId,
                    ]
                );
                newAddressId = currentAddressId;
            } else {
                // Client had no address — create one and link it
                const addrResult = await dbClient.query(
                    `INSERT INTO addresses (add_line1, add_line2, add_line3, city, state, postcode, country)
                     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
                    [
                        fields.addLine1, fields.addLine2 || '', fields.addLine3 || '',
                        fields.city, fields.state || '', fields.postcode || '',
                        fields.country,
                    ]
                );
                newAddressId = addrResult.rows[0].id;
            }
        }
 
        // Build UPDATE query — only set address_id if we have one
        const params = [
            fields.category, fields.name, fields.tin || null,
            fields.registrationType || null, fields.registrationNo || null,
            fields.sst || null, fields.msicCode || null,
            fields.phone || null, fields.email || null,
            fields.notes || null, id, companyId,
        ];
 
        let sql = `UPDATE clients SET
             category=$1, name=$2, tin=$3, registration_type=$4, registration_no=$5,
             sst=$6, msic_code=$7, phone=$8, email=$9, notes=$10`;
 
        if (newAddressId !== null) {
            params.push(newAddressId);
            sql += `, address_id=$${params.length}`;
        }
 
        sql += `, updated_at=NOW() WHERE id=$11 AND company_id=$12 RETURNING *`;
 
        const result = await dbClient.query(sql, params);
 
        await dbClient.query('COMMIT');
        return result.rows[0] || null;
    } catch (err) {
        await dbClient.query('ROLLBACK');
        throw err;
    } finally {
        dbClient.release();
    }
};

export const deleteClientService = async (id, companyId) => {
    await pool.query(
        'UPDATE clients SET is_active = FALSE, updated_at = NOW() WHERE id = $1 AND company_id = $2',
        [id, companyId]
    );
};

export const getClientStatsService = async (companyId) => {
    const result = await pool.query(
        `SELECT
            COUNT(*) FILTER (WHERE is_active = TRUE) AS total,
            COUNT(*) FILTER (WHERE category = 'company' AND is_active = TRUE) AS companies,
            COUNT(*) FILTER (WHERE category = 'individual' AND is_active = TRUE) AS individuals,
            COUNT(*) FILTER (WHERE category = 'foreign_company' AND is_active = TRUE) AS foreign_companies,
            COUNT(*) FILTER (WHERE category = 'foreign_individual' AND is_active = TRUE) AS foreign_individuals
         FROM clients WHERE company_id = $1`,
        [companyId]
    );
    return result.rows[0];
};

export const getRemovedClientsByCompanyService = async (companyId, search = '') => {
    const params = [companyId];
    let query = `
        SELECT
            c.id, c.company_id, c.category, c.name, c.tin,
            c.registration_type, c.registration_no, c.sst, c.msic_code,
            c.phone, c.email, c.notes, c.is_active, c.total_invoices,
            c.address_id, c.created_by, c.created_at, c.updated_at,
            a.add_line1, a.add_line2, a.add_line3,
            a.city, a.state, a.postcode, a.country
        FROM clients c
        LEFT JOIN addresses a ON c.address_id = a.id
        WHERE c.company_id = $1 AND c.is_active = FALSE
    `;
 
    if (search) {
        params.push(`%${search}%`);
        query += ` AND (
            c.name ILIKE $${params.length} OR
            c.email ILIKE $${params.length} OR
            c.tin ILIKE $${params.length}
        )`;
    }
 
    query += ' ORDER BY c.updated_at DESC';
 
    const result = await pool.query(query, params);
    return result.rows;
};

export const restoreClientService = async (id, companyId) => {
    const result = await pool.query(
        `UPDATE clients
         SET is_active = TRUE, updated_at = NOW()
         WHERE id = $1 AND company_id = $2 AND is_active = FALSE
         RETURNING *`,
        [id, companyId]
    );
    return result.rows[0] ?? null;
};
