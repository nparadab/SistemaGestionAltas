require('dotenv').config();

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { Pool } = require('pg');
const { validRut } = require('../src/domain');

const root = path.join(__dirname, '..');
const sourceFile = path.resolve(process.env.JSON_IMPORT_FILE || path.join(root, 'data.json'));
const sourceUploads = path.resolve(process.env.LEGACY_UPLOAD_DIR || path.join(root, 'uploads'));
const targetUploads = path.resolve(process.env.UPLOAD_DIR || path.join(root, 'uploads-private'));

function documentMime(extension) {
    return ({
        '.pdf': 'application/pdf',
        '.doc': 'application/msword',
        '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        '.ppt': 'application/vnd.ms-powerpoint',
        '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.png': 'image/png'
    })[extension] || null;
}

function looksLikeAllowedFile(file, extension) {
    if (extension === '.pdf') return file.subarray(0, 5).toString() === '%PDF-';
    if (extension === '.png') return file.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
    if (extension === '.jpg' || extension === '.jpeg') return file[0] === 0xff && file[1] === 0xd8 && file[2] === 0xff;
    if (extension === '.doc' || extension === '.ppt') {
        return file.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]));
    }
    return ['.docx', '.pptx'].includes(extension) && file.subarray(0, 4).toString() === 'PK\u0003\u0004';
}

async function copyLegacyDocument(documentUrl) {
    if (typeof documentUrl !== 'string' || !documentUrl.startsWith('/uploads/')) return null;
    const name = path.basename(decodeURIComponent(documentUrl.slice('/uploads/'.length)));
    if (!name || name === '.' || name === '..') return null;
    const sourcePath = path.resolve(sourceUploads, name);
    if (!sourcePath.startsWith(`${sourceUploads}${path.sep}`)) return null;
    let content;
    try {
        const info = await fs.lstat(sourcePath);
        if (!info.isFile() || info.isSymbolicLink()) return null;
        content = await fs.readFile(sourcePath);
    } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
    }
    const extension = path.extname(name).toLowerCase();
    const mimeType = documentMime(extension);
    if (!mimeType || content.length > 10 * 1024 * 1024 || !looksLikeAllowedFile(content, extension)) return null;
    await fs.mkdir(targetUploads, { recursive: true, mode: 0o700 });
    const storageKey = `${crypto.randomBytes(24).toString('hex')}${extension}`;
    await fs.writeFile(path.join(targetUploads, storageKey), content, { flag: 'wx', mode: 0o600 });
    return { storageKey, name: name.replace(/[\r\n"]/g, '_').slice(0, 200), mimeType, size: content.length };
}

async function insertAudit(client, counts, legacyEvents, memberships, userIds) {
    await client.query('SELECT pg_advisory_xact_lock($1)', [71203641]);
    const previous = await client.query('SELECT event_hash FROM audit_events ORDER BY id DESC LIMIT 1');
    let previousHash = previous.rows[0]?.event_hash || null;
    const companyByUser = new Map(memberships.map(membership => [membership.user_id, membership.empresa_id]));
    const events = legacyEvents
        .slice()
        .sort((left, right) => Date.parse(left.fecha) - Date.parse(right.fecha))
        .map(event => ({
            occurred_at: Number.isNaN(Date.parse(event.fecha)) ? new Date().toISOString() : new Date(event.fecha).toISOString(),
            company_id: userIds.has(event.user_id) ? companyByUser.get(event.user_id) || null : null,
            actor_id: userIds.has(event.user_id) ? event.user_id : null,
            actor_username: String(event.username || 'ANONIMO').slice(0, 80),
            action: String(event.accion || 'LEGACY_EVENTO').slice(0, 80),
            resource: String(event.recurso || 'LEGACY').slice(0, 120),
            ip_address: String(event.ip || '').slice(0, 64),
            details: {
                legacy_source: true,
                legacy_id: event.id || null,
                legacy_details: event.detalles || ''
            }
        }));
    events.push({
        occurred_at: new Date().toISOString(),
        company_id: null,
        actor_id: null,
        actor_username: 'MIGRACION',
        action: 'DATOS_LEGACY_IMPORTADOS',
        resource: 'MIGRACION',
        ip_address: '',
        details: { ...counts, legacy_audit_events_imported: legacyEvents.length }
    });

    for (const event of events) {
        const eventHash = crypto.createHash('sha256')
            .update(`${previousHash || ''}\n${JSON.stringify(event)}`).digest('hex');
        await client.query(
            `INSERT INTO audit_events
                (occurred_at, company_id, actor_id, actor_username, action, resource, ip_address,
                 details, previous_hash, event_hash)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [
                event.occurred_at, event.company_id, event.actor_id, event.actor_username,
                event.action, event.resource, event.ip_address, event.details, previousHash, eventHash
            ]
        );
        previousHash = eventHash;
    }
}

async function main() {
    const connectionString = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
    if (!connectionString) throw new Error('Configura MIGRATION_DATABASE_URL antes de importar');
    const data = JSON.parse(await fs.readFile(sourceFile, 'utf8'));
    for (const key of ['users', 'empresas', 'empresa_usuarios', 'clients', 'contratos']) {
        if (!Array.isArray(data[key])) throw new Error(`El archivo legacy no contiene la lista ${key}`);
    }
    if (!Array.isArray(data.auditoria)) data.auditoria = [];

    const pool = new Pool({ connectionString });
    const copiedFiles = [];
    const client = await pool.connect();
    try {
        const target = await client.query(
            `SELECT
                (SELECT count(*) FROM companies) +
                (SELECT count(*) FROM users) +
                (SELECT count(*) FROM clients) +
                (SELECT count(*) FROM contracts) AS total`
        );
        if (Number(target.rows[0].total) !== 0) {
            throw new Error('La base destino no está vacía; no se modificó ningún dato');
        }

        await client.query('BEGIN');
        for (const company of data.empresas) {
            await client.query(
                `INSERT INTO companies (id, name, address, phone, email, created_at)
                 VALUES ($1, $2, $3, $4, $5, COALESCE($6::timestamptz, now()))`,
                [company.id, company.nombre, company.direccion || '', company.telefono || '', company.correo || '', company.created_at || null]
            );
        }
        for (const user of data.users) {
            if (!/^\$2[aby]\$/.test(user.password_hash || '')) throw new Error(`El usuario ${user.username} no tiene un hash bcrypt importable`);
            await client.query(
                `INSERT INTO users (id, username, email, password_hash, created_at)
                 VALUES ($1, $2, $3, $4, COALESCE($5::timestamptz, now()))`,
                [user.id, user.username, user.email.toLowerCase(), user.password_hash, user.created_at || null]
            );
        }
        for (const membership of data.empresa_usuarios) {
            await client.query(
                'INSERT INTO company_users (company_id, user_id, role) VALUES ($1, $2, $3)',
                [membership.empresa_id, membership.user_id, membership.role]
            );
        }
        for (const customer of data.clients) {
            await client.query(
                `INSERT INTO clients
                    (id, company_id, rut, name, description, address, phone, email, active, created_at, deleted_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10::timestamptz, now()), $11)`,
                [
                    customer.id, customer.empresa_id, customer.rut, customer.nombre,
                    customer.descripcion || '', customer.direccion || '', customer.telefono || '',
                    (customer.email || '').toLowerCase(), customer.activo !== false,
                    customer.created_at || null, customer.deleted_at || null
                ]
            );
        }
        let documentsImported = 0;
        let documentsSkipped = 0;
        for (const contract of data.contratos) {
            const document = await copyLegacyDocument(contract.documento_url);
            if (document) copiedFiles.push(path.join(targetUploads, document.storageKey));
            else if (contract.documento_url) documentsSkipped++;
            if (document) documentsImported++;
            await client.query(
                `INSERT INTO contracts
                    (id, client_id, title, description, start_date, end_date,
                     document_storage_key, document_name, document_mime, document_size, created_at)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11::timestamptz, now()))`,
                [
                    contract.id, contract.cliente_id, contract.titulo, contract.descripcion || '',
                    contract.fecha_inicio, contract.fecha_termino,
                    document?.storageKey || null, document?.name || null, document?.mimeType || null, document?.size || null,
                    contract.created_at || null
                ]
            );
        }
        for (const table of ['companies', 'users', 'clients', 'contracts']) {
            await client.query(
                `SELECT setval(pg_get_serial_sequence($1, 'id'),
                    COALESCE((SELECT MAX(id) FROM ${table}), 1),
                    EXISTS (SELECT 1 FROM ${table}))`,
                [table]
            );
        }
        const counts = {
            companies: data.empresas.length,
            users: data.users.length,
            memberships: data.empresa_usuarios.length,
            clients: data.clients.length,
            contracts: data.contratos.length,
            documents_imported: documentsImported,
            documents_skipped: documentsSkipped,
            clients_with_invalid_legacy_rut: data.clients.filter(customer => !validRut(customer.rut)).length
        };
        await insertAudit(client, counts, data.auditoria, data.empresa_usuarios, new Set(data.users.map(user => user.id)));
        await client.query('COMMIT');
        console.log('Importación JSON completada sin modificar el archivo origen.');
        console.log(JSON.stringify(counts, null, 2));
    } catch (error) {
        await client.query('ROLLBACK');
        await Promise.all(copiedFiles.map(file => fs.rm(file, { force: true })));
        throw error;
    } finally {
        client.release();
        await pool.end();
    }
}

main().catch(error => {
    console.error('Importación de datos JSON fallida:', error);
    process.exitCode = 1;
});
