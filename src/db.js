require('dotenv').config();

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Pool } = require('pg');

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
    throw new Error('DATABASE_URL es obligatorio para conectar a PostgreSQL');
}

const pool = new Pool({
    connectionString,
    options: process.env.PGOPTIONS,
    max: Number.parseInt(process.env.PG_POOL_SIZE || '20', 10),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
    ssl: process.env.PGSSL === 'true' ? { rejectUnauthorized: true } : undefined
});

async function initialize() {
    if (process.env.NODE_ENV !== 'test') {
        await pool.query('SELECT 1');
        return;
    }
    const schema = await fs.readFile(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8');
    await pool.query(schema);
}

async function logAudit(event) {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        await client.query('SELECT pg_advisory_xact_lock($1)', [71203641]);
        const previous = await client.query(
            'SELECT event_hash FROM audit_events ORDER BY id DESC LIMIT 1'
        );
        const occurredAt = new Date().toISOString();
        const entry = {
            occurred_at: occurredAt,
            company_id: event.company_id || null,
            actor_id: event.actor_id || null,
            actor_username: event.actor_username || 'ANONIMO',
            action: event.action,
            resource: event.resource,
            ip_address: event.ip_address || '',
            details: event.details || {}
        };
        const previousHash = previous.rows[0]?.event_hash || null;
        const eventHash = crypto
            .createHash('sha256')
            .update(`${previousHash || ''}\n${JSON.stringify(entry)}`)
            .digest('hex');
        const result = await client.query(
            `INSERT INTO audit_events
                (occurred_at, company_id, actor_id, actor_username, action, resource,
                 ip_address, details, previous_hash, event_hash)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
             RETURNING id, occurred_at, company_id, actor_id, actor_username,
                       action, resource, ip_address, details, previous_hash, event_hash`,
            [
                occurredAt,
                entry.company_id,
                entry.actor_id,
                entry.actor_username,
                entry.action,
                entry.resource,
                entry.ip_address,
                entry.details,
                previousHash,
                eventHash
            ]
        );
        await client.query('COMMIT');
        return result.rows[0];
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

async function seedDemo() {
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const existing = await client.query('SELECT id FROM users WHERE lower(username) = lower($1)', ['admin_test']);
        if (existing.rowCount) {
            await client.query('COMMIT');
            return;
        }

        const company = await client.query(
            `INSERT INTO companies (name, address, phone, email)
             VALUES ($1, $2, $3, $4) RETURNING id`,
            ['CreaLab SpA', 'Av. Providencia 1208, Oficina 502, Santiago', '+56987654321', 'contacto@crealab.cl']
        );
        const companyId = company.rows[0].id;
        const adminHash = await require('bcryptjs').hash('Pass1234!#2026', 12);
        const editorHash = await require('bcryptjs').hash('Pass1234!#2026', 12);
        const admin = await client.query(
            `INSERT INTO users (username, email, password_hash) VALUES ($1, $2, $3) RETURNING id`,
            ['admin_test', 'admin@crealab.cl', adminHash]
        );
        const editor = await client.query(
            `INSERT INTO users (username, email, password_hash) VALUES ($1, $2, $3) RETURNING id`,
            ['editor_test', 'editor@crealab.cl', editorHash]
        );
        await client.query(
            `INSERT INTO company_users (company_id, user_id, role)
             VALUES ($1, $2, 'Administrador'), ($1, $3, 'Editor')`,
            [companyId, admin.rows[0].id, editor.rows[0].id]
        );
        const clients = await client.query(
            `INSERT INTO clients (company_id, rut, name, description, address, phone, email)
             VALUES
                ($1, '76.432.198-7', 'Servicios Tecnológicos Austral SpA', 'Pyme de tecnología', 'Calle Prat 450, Concepción', '+56412987654', 'contacto@australtech.cl'),
                ($1, '77.102.340-1', 'Distribuidora Norte Ltda', 'Distribución mayorista', 'Av. Brasil 890, Antofagasta', '+56552345678', 'ventas@norteltda.cl'),
                ($1, '78.990.123-6', 'Transportes Valparaíso S.A.', 'Transporte y logística', 'Blanco 120, Valparaíso', '+56322887766', 'operaciones@transvalpo.cl')
             RETURNING id`,
            [companyId]
        );
        await client.query(
            `INSERT INTO contracts (client_id, title, description, start_date, end_date)
             VALUES ($1, 'Contrato de Mantenimiento Atlas 2026', 'Soporte mensual', '2026-01-01', '2026-12-31'),
                    ($2, 'Acuerdo de Confidencialidad y SLA', 'Acuerdo NDA y nivel de servicio', '2026-02-01', '2027-04-30')`,
            [clients.rows[0].id, clients.rows[1].id]
        );
        await client.query('COMMIT');
    } catch (error) {
        await client.query('ROLLBACK');
        throw error;
    } finally {
        client.release();
    }
}

async function close() {
    await pool.end();
}

module.exports = { pool, initialize, logAudit, seedDemo, close };
