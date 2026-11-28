require('dotenv').config();

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const path = require('node:path');
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const db = require('./db');
const { normalizeRut, validDate } = require('./domain');

const app = express();
const PORT = Number.parseInt(process.env.PORT || '3000', 10);
const configuredSecret = process.env.JWT_SECRET;
if (process.env.NODE_ENV === 'production' && (!configuredSecret || configuredSecret.length < 32)) {
    throw new Error('En producción, JWT_SECRET debe tener al menos 32 caracteres');
}
const jwtSecret = configuredSecret || crypto.randomBytes(48).toString('hex');
const uploadDir = path.resolve(process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads-private'));
const allowedOrigins = (process.env.CORS_ORIGIN || 'http://localhost:3000,http://127.0.0.1:3000,http://localhost:5173,http://127.0.0.1:5173')
    .split(',').map(value => value.trim()).filter(Boolean);

app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : false);
if (process.env.NODE_ENV === 'production') {
    app.use((req, res, next) => {
        if (!req.secure) return res.status(400).json({ error: 'Se requiere una conexión HTTPS' });
        return next();
    });
}
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'"],
            styleSrc: ["'self'", "'unsafe-inline'"],
            imgSrc: ["'self'", 'data:'],
            connectSrc: ["'self'"],
            objectSrc: ["'none'"],
            frameAncestors: ["'none'"],
            upgradeInsecureRequests: process.env.NODE_ENV === 'production' ? [] : null
        }
    },
    crossOriginEmbedderPolicy: false
}));
app.use(cors({
    origin(origin, callback) {
        if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
        return callback(apiError(403, 'Origen no permitido por política CORS'));
    }
}));
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));
app.use('/api', rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: Number.parseInt(process.env.API_RATE_LIMIT_MAX || '600', 10),
    standardHeaders: 'draft-8',
    legacyHeaders: false
}));
app.use('/api/auth/login', rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Demasiados intentos de inicio de sesión; vuelva a intentar más tarde.' }
}));

const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 5 * 1024 * 1024, files: 1 }
});

function apiError(status, message) {
    const error = new Error(message);
    error.status = status;
    return error;
}

function cleanText(value, maxLength, field, required = false) {
    if (typeof value !== 'string') throw apiError(400, `${field} debe ser texto`);
    const result = value.trim();
    if (required && !result) throw apiError(400, `${field} es obligatorio`);
    if (result.length > maxLength) throw apiError(400, `${field} supera el máximo de ${maxLength} caracteres`);
    return result;
}

function requireObjectBody(req, res, next) {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        return next(apiError(400, 'El cuerpo de la solicitud debe ser un objeto JSON'));
    }
    return next();
}

function validEmail(value) {
    if (typeof value !== 'string' || value.length > 254) return false;
    const email = value.trim();
    const separator = email.indexOf('@');
    if (separator <= 0 || separator !== email.lastIndexOf('@') || separator === email.length - 1) return false;

    const local = email.slice(0, separator);
    const domain = email.slice(separator + 1);
    if (local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
    if (/\s/.test(local) || domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) return false;

    const labels = domain.split('.');
    return labels.length >= 2 && labels.every(label =>
        label.length <= 63 &&
        /^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label)
    );
}

function validPassword(value) {
    return typeof value === 'string' &&
        /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[^A-Za-z0-9]).{12,128}$/.test(value);
}

function positiveInteger(value, fallback, field, maximum = Number.MAX_SAFE_INTEGER) {
    if (value === undefined || value === '') return fallback;
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
        throw apiError(400, `${field} debe ser un entero entre 1 y ${maximum}`);
    }
    return parsed;
}

function actor(req) {
    return {
        company_id: req.user?.company_id || null,
        actor_id: req.user?.id || null,
        actor_username: req.user?.username || 'ANONIMO',
        ip_address: req.ip || ''
    };
}

async function audit(req, action, resource, details = {}) {
    return db.logAudit({ ...actor(req), action, resource, details });
}

async function authenticateToken(req, res, next) {
    const authorization = req.get('authorization') || '';
    const [scheme, token] = authorization.split(' ');
    if (scheme !== 'Bearer' || !token) {
        return res.status(401).json({ error: 'Se requiere un token de acceso válido' });
    }
    try {
        const claims = jwt.verify(token, jwtSecret, {
            algorithms: ['HS256'],
            issuer: 'atlas-crealab',
            audience: 'atlas-api'
        });
        const access = await db.pool.query(
            `SELECT cu.role,
                    EXISTS (
                        SELECT 1 FROM revoked_tokens
                        WHERE jti = $3 AND expires_at > now()
                    ) AS revoked
             FROM company_users cu
             WHERE cu.company_id = $1 AND cu.user_id = $2`,
            [claims.company_id, claims.id, claims.jti]
        );
        if (!access.rowCount) return res.status(401).json({ error: 'La membresía ya no está activa' });
        if (access.rows[0].revoked) return res.status(401).json({ error: 'La sesión fue cerrada' });
        req.user = {
            id: claims.id,
            username: claims.username,
            email: claims.email,
            company_id: claims.company_id,
            role: access.rows[0].role,
            jti: claims.jti,
            exp: claims.exp
        };
        req.token = token;
        return next();
    } catch (error) {
        if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
            return res.status(401).json({ error: 'Token inválido o expirado' });
        }
        return next(error);
    }
}

async function requireTenant(req, res, next) {
    const companyId = Number(req.params.id);
    if (!Number.isSafeInteger(companyId) || companyId !== Number(req.user.company_id)) {
        await audit(req, 'ACCESO_CRUZADO_TENANT_DENEGADO', req.originalUrl, { requested_company_id: req.params.id });
        return res.status(403).json({ error: 'Acceso denegado: el recurso no pertenece a la empresa activa' });
    }
    return next();
}

function requireRole(roleRequired) {
    return async (req, res, next) => {
        if (req.user?.role !== roleRequired) {
            await audit(req, 'ACCESO_DENEGADO_RBAC', req.originalUrl, { required_role: roleRequired });
            return res.status(403).json({ error: `Se requiere el rol ${roleRequired}` });
        }
        return next();
    };
}

function companyFields(input) {
    const name = cleanText(input.name, 160, 'Nombre de empresa', true);
    const address = cleanText(input.address, 240, 'Dirección', true);
    const phone = cleanText(input.phone, 32, 'Teléfono', true);
    const email = cleanText(input.email, 254, 'Correo de empresa', true);
    if (!validEmail(email)) throw apiError(400, 'El correo de empresa no es válido');
    return [name, address, phone, email.toLowerCase()];
}

function userFields(input) {
    const username = cleanText(input.username, 80, 'Nombre de usuario', true);
    const email = cleanText(input.email, 254, 'Correo', true).toLowerCase();
    const password = input.password;
    if (!/^[\p{L}\p{N}_.-]+$/u.test(username)) throw apiError(400, 'El nombre de usuario contiene caracteres no permitidos');
    if (!validEmail(email)) throw apiError(400, 'El correo no es válido');
    if (!validPassword(password)) throw apiError(400, 'La contraseña debe tener 12-128 caracteres e incluir mayúscula, minúscula, número y símbolo');
    return { username, email, password };
}

async function registerCompany(input, client) {
    const { username, email, password } = userFields(input);
    const companyValues = companyFields(input.company || {});
    const passwordHash = await bcrypt.hash(password, 12);
    const company = await client.query(
        'INSERT INTO companies (name, address, phone, email) VALUES ($1, $2, $3, $4) RETURNING *',
        companyValues
    );
    const user = await client.query(
        'INSERT INTO users (username, email, password_hash) VALUES ($1, $2, $3) RETURNING id, username, email, created_at',
        [username, email, passwordHash]
    );
    await client.query(
        `INSERT INTO company_users (company_id, user_id, role) VALUES ($1, $2, 'Administrador')`,
        [company.rows[0].id, user.rows[0].id]
    );
    return { company: company.rows[0], user: user.rows[0] };
}

function authenticateRequest(req, res, next) {
    return authenticateToken(req, res, next);
}

function handleUpload(req, res, next) {
    upload.single('documento')(req, res, error => {
        if (!error) return next();
        if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
            return res.status(413).json({ error: 'El archivo supera el límite de 5 MB' });
        }
        return res.status(400).json({ error: 'No se pudo procesar el archivo' });
    });
}

function validateFile(file) {
    if (!file) throw apiError(400, 'Seleccione un archivo');
    const ext = path.extname(file.originalname).toLowerCase();
    const signatures = {
        '.pdf': file.buffer.subarray(0, 5).toString() === '%PDF-',
        '.png': file.buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])),
        '.jpg': file.buffer[0] === 0xff && file.buffer[1] === 0xd8 && file.buffer[2] === 0xff,
        '.jpeg': file.buffer[0] === 0xff && file.buffer[1] === 0xd8 && file.buffer[2] === 0xff,
        '.doc': file.buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])),
        '.ppt': file.buffer.subarray(0, 8).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])),
        '.docx': file.buffer.subarray(0, 4).toString() === 'PK\\u0003\\u0004',
        '.pptx': file.buffer.subarray(0, 4).toString() === 'PK\\u0003\\u0004'
    };
    if (!Object.hasOwn(signatures, ext) || !signatures[ext]) {
        throw apiError(400, 'El contenido del archivo no coincide con un formato permitido');
    }
    const baseName = path.basename(file.originalname).replace(/[\r\n"]/g, '_').slice(0, 200);
    const mimeTypes = {
        '.pdf': 'application/pdf',
        '.png': 'image/png',
        '.jpg': 'image/jpeg',
        '.jpeg': 'image/jpeg',
        '.doc': 'application/msword',
        '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        '.ppt': 'application/vnd.ms-powerpoint',
        '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
    };
    return { ext, safeName: baseName, mimeType: mimeTypes[ext] };
}

async function getContractForCompany(contractId, companyId, client = db.pool) {
    const result = await client.query(
        `SELECT c.*, cl.company_id, cl.name AS client_name
         FROM contracts c JOIN clients cl ON cl.id = c.client_id
         WHERE c.id = $1 AND cl.company_id = $2 AND c.active = true`,
        [contractId, companyId]
    );
    return result.rows[0] || null;
}

async function sendDocument(res, storageKey, fileName, mimeType) {
    const absolute = path.resolve(uploadDir, storageKey);
    if (!absolute.startsWith(`${uploadDir}${path.sep}`)) throw apiError(404, 'Documento no encontrado');
    try {
        await fs.access(absolute);
    } catch (error) {
        if (error.code === 'ENOENT') throw apiError(404, 'Documento no encontrado');
        throw error;
    }
    res.setHeader('Content-Type', mimeType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.sendFile(absolute);
}

app.get('/api/health', async (req, res, next) => {
    try {
        await db.pool.query('SELECT 1');
        return res.json({ status: 'UP', database: 'PostgreSQL', timestamp: new Date().toISOString() });
    } catch (error) {
        return next(error);
    }
});

app.post('/api/auth/register', requireObjectBody, async (req, res, next) => {
    const client = await db.pool.connect();
    try {
        await client.query('BEGIN');
        const created = await registerCompany(req.body, client);
        await client.query('COMMIT');
        await db.logAudit({
            company_id: created.company.id, actor_id: created.user.id, actor_username: created.user.username,
            ip_address: req.ip, action: 'EMPRESA_Y_ADMIN_CREADOS', resource: 'EMPRESAS',
            details: { company_id: created.company.id }
        });
        return res.status(201).json({
            message: 'Empresa y usuario administrador creados',
            user: created.user,
            company: created.company
        });
    } catch (error) {
        await client.query('ROLLBACK');
        if (error.code === '23505') return res.status(409).json({ error: 'El usuario o correo ya existe' });
        return next(error);
    } finally {
        client.release();
    }
});

app.post('/api/auth/login', requireObjectBody, async (req, res, next) => {
    try {
        const login = String(req.body.username || req.body.email || '').trim().toLowerCase();
        const password = req.body.password;
        if (!login || typeof password !== 'string' || password.length > 128) {
            return res.status(400).json({ error: 'Ingrese usuario/correo y contraseña' });
        }
        const userResult = await db.pool.query(
            'SELECT id, username, email, password_hash FROM users WHERE lower(username) = $1 OR lower(email) = $1',
            [login]
        );
        const user = userResult.rows[0];
        if (!user || !(await bcrypt.compare(password, user.password_hash))) {
            await db.logAudit({
                actor_username: login.slice(0, 80), ip_address: req.ip,
                action: 'LOGIN_FALLIDO', resource: 'AUTH', details: {}
            });
            return res.status(401).json({ error: 'Credenciales inválidas' });
        }
        const memberships = await db.pool.query(
            `SELECT c.id AS company_id, c.name AS company_name, cu.role
             FROM company_users cu JOIN companies c ON c.id = cu.company_id
             WHERE cu.user_id = $1 ORDER BY c.id`,
            [user.id]
        );
        if (!memberships.rowCount) return res.status(403).json({ error: 'La cuenta no tiene empresas activas' });
        const chosen = req.body.company_id
            ? memberships.rows.find(item => Number(item.company_id) === Number(req.body.company_id))
            : memberships.rows.length === 1 ? memberships.rows[0] : null;
        if (!chosen) {
            return res.status(409).json({
                error: 'Seleccione una empresa para iniciar sesión',
                companies: memberships.rows.map(({ company_id, company_name, role }) => ({ id: company_id, name: company_name, role }))
            });
        }
        const token = jwt.sign({
            jti: crypto.randomUUID(), id: user.id, username: user.username, email: user.email,
            company_id: chosen.company_id, role: chosen.role
        }, jwtSecret, {
            expiresIn: '15m', issuer: 'atlas-crealab', audience: 'atlas-api', algorithm: 'HS256'
        });
        await db.logAudit({
            company_id: chosen.company_id, actor_id: user.id, actor_username: user.username, ip_address: req.ip,
            action: 'LOGIN_EXITOSO', resource: 'AUTH', details: {}
        });
        return res.json({
            token,
            user: {
                id: user.id, username: user.username, email: user.email,
                company_id: chosen.company_id, company_name: chosen.company_name, role: chosen.role
            },
            companies: memberships.rows.map(({ company_id, company_name, role }) => ({ id: company_id, name: company_name, role }))
        });
    } catch (error) {
        return next(error);
    }
});

app.post('/api/auth/logout', authenticateRequest, async (req, res, next) => {
    try {
        await db.pool.query(
            'INSERT INTO revoked_tokens (jti, expires_at) VALUES ($1, to_timestamp($2)) ON CONFLICT (jti) DO NOTHING',
            [req.user.jti, req.user.exp]
        );
        await audit(req, 'LOGOUT', 'AUTH');
        return res.json({ message: 'Sesión cerrada' });
    } catch (error) {
        return next(error);
    }
});

app.get('/api/companies', authenticateRequest, async (req, res, next) => {
    try {
        const result = await db.pool.query(
            `SELECT c.id, c.name, cu.role FROM companies c
             JOIN company_users cu ON cu.company_id = c.id WHERE cu.user_id = $1 ORDER BY c.name`,
            [req.user.id]
        );
        return res.json(result.rows);
    } catch (error) {
        return next(error);
    }
});

app.post('/api/companies', authenticateRequest, requireRole('Administrador'), requireObjectBody, async (req, res, next) => {
    const client = await db.pool.connect();
    try {
        const values = companyFields(req.body);
        await client.query('BEGIN');
        const company = await client.query(
            'INSERT INTO companies (name, address, phone, email) VALUES ($1, $2, $3, $4) RETURNING *', values
        );
        await client.query(
            `INSERT INTO company_users (company_id, user_id, role) VALUES ($1, $2, 'Administrador')`,
            [company.rows[0].id, req.user.id]
        );
        await client.query('COMMIT');
        await audit(req, 'EMPRESA_CREADA', 'EMPRESAS', { company_id: company.rows[0].id });
        return res.status(201).json(company.rows[0]);
    } catch (error) {
        await client.query('ROLLBACK');
        if (error.code === '23505') return res.status(409).json({ error: 'La empresa ya existe' });
        return next(error);
    } finally {
        client.release();
    }
});

app.get('/api/empresas/:id/users', authenticateRequest, requireTenant, requireRole('Administrador'), async (req, res, next) => {
    try {
        const users = await db.pool.query(
            `SELECT u.id, u.username, u.email, cu.role, cu.created_at
             FROM company_users cu JOIN users u ON u.id = cu.user_id
             WHERE cu.company_id = $1 ORDER BY u.username`,
            [req.user.company_id]
        );
        return res.json(users.rows);
    } catch (error) {
        return next(error);
    }
});

app.post('/api/empresas/:id/users', authenticateRequest, requireTenant, requireRole('Administrador'), requireObjectBody, async (req, res, next) => {
    const client = await db.pool.connect();
    try {
        const username = cleanText(req.body.username, 80, 'Nombre de usuario', true);
        const email = cleanText(req.body.email, 254, 'Correo', true).toLowerCase();
        const role = req.body.role;
        if (!validEmail(email) || !['Administrador', 'Editor'].includes(role)) throw apiError(400, 'Correo o rol inválido');
        await client.query('BEGIN');
        let user = await client.query(
            'SELECT id, username, email FROM users WHERE lower(email) = $1 OR lower(username) = lower($2)',
            [email, username]
        );
        if (user.rowCount) {
            const existing = user.rows[0];
            if (existing.email.toLowerCase() !== email || existing.username.toLowerCase() !== username.toLowerCase()) {
                throw apiError(409, 'El correo y el nombre de usuario deben corresponder a la misma cuenta');
            }
            user = { rows: [existing] };
        } else {
            if (!validPassword(req.body.password)) throw apiError(400, 'La contraseña debe tener 12-128 caracteres e incluir mayúscula, minúscula, número y símbolo');
            const hash = await bcrypt.hash(req.body.password, 12);
            user = await client.query(
                'INSERT INTO users (username, email, password_hash) VALUES ($1, $2, $3) RETURNING id, username, email',
                [username, email, hash]
            );
        }
        await client.query(
            'INSERT INTO company_users (company_id, user_id, role) VALUES ($1, $2, $3)',
            [req.user.company_id, user.rows[0].id, role]
        );
        await client.query('COMMIT');
        await audit(req, 'USUARIO_AGREGADO_A_EMPRESA', 'USUARIOS', { user_id: user.rows[0].id, role });
        return res.status(201).json({ ...user.rows[0], role });
    } catch (error) {
        await client.query('ROLLBACK');
        if (error.code === '23505') return res.status(409).json({ error: 'La cuenta ya pertenece a esta empresa' });
        return next(error);
    } finally {
        client.release();
    }
});

app.put('/api/empresas/:id/users/:userId', authenticateRequest, requireTenant, requireRole('Administrador'), requireObjectBody, async (req, res, next) => {
    const client = await db.pool.connect();
    try {
        const userId = Number(req.params.userId);
        const role = req.body.role;
        if (!Number.isSafeInteger(userId) || !['Administrador', 'Editor'].includes(role)) {
            throw apiError(400, 'Usuario o rol inválido');
        }
        await client.query('BEGIN');
        await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE', [req.user.company_id]);
        const target = await client.query(
            'SELECT role FROM company_users WHERE company_id = $1 AND user_id = $2 FOR UPDATE',
            [req.user.company_id, userId]
        );
        if (!target.rowCount) throw apiError(404, 'Usuario no encontrado en esta empresa');
        if (target.rows[0].role === 'Administrador' && role !== 'Administrador') {
            const admins = await client.query(
                `SELECT count(*)::int AS total FROM company_users WHERE company_id = $1 AND role = 'Administrador'`,
                [req.user.company_id]
            );
            if (admins.rows[0].total <= 1) throw apiError(409, 'No se puede quitar el último administrador');
        }
        const updated = await client.query(
            'UPDATE company_users SET role = $3 WHERE company_id = $1 AND user_id = $2 RETURNING role',
            [req.user.company_id, userId, role]
        );
        await client.query('COMMIT');
        await audit(req, 'ROL_USUARIO_MODIFICADO', 'USUARIOS', { user_id: userId, role });
        return res.json({ user_id: userId, role: updated.rows[0].role });
    } catch (error) {
        await client.query('ROLLBACK');
        return next(error);
    } finally {
        client.release();
    }
});

app.delete('/api/empresas/:id/users/:userId', authenticateRequest, requireTenant, requireRole('Administrador'), async (req, res, next) => {
    const client = await db.pool.connect();
    try {
        const userId = Number(req.params.userId);
        if (!Number.isSafeInteger(userId)) throw apiError(400, 'Usuario inválido');
        if (userId === Number(req.user.id)) throw apiError(409, 'No puede quitar su propia membresía');
        await client.query('BEGIN');
        await client.query('SELECT id FROM companies WHERE id=$1 FOR UPDATE', [req.user.company_id]);
        const target = await client.query(
            'SELECT role FROM company_users WHERE company_id = $1 AND user_id = $2 FOR UPDATE',
            [req.user.company_id, userId]
        );
        if (!target.rowCount) throw apiError(404, 'Usuario no encontrado en esta empresa');
        if (target.rows[0].role === 'Administrador') {
            const admins = await client.query(
                `SELECT count(*)::int AS total FROM company_users WHERE company_id = $1 AND role = 'Administrador'`,
                [req.user.company_id]
            );
            if (admins.rows[0].total <= 1) throw apiError(409, 'No se puede eliminar el último administrador');
        }
        await client.query('DELETE FROM company_users WHERE company_id = $1 AND user_id = $2', [req.user.company_id, userId]);
        await client.query('COMMIT');
        await audit(req, 'USUARIO_REMOVIDO_DE_EMPRESA', 'USUARIOS', { user_id: userId });
        return res.status(204).end();
    } catch (error) {
        await client.query('ROLLBACK');
        return next(error);
    } finally {
        client.release();
    }
});

app.get('/api/empresas/:id/clients', authenticateRequest, requireTenant, async (req, res, next) => {
    try {
        const page = positiveInteger(req.query.page, 1, 'page');
        const pageSize = positiveInteger(req.query.page_size, 20, 'page_size', 100);
        const includeDeleted = req.query.include_deleted === 'true';
        const search = String(req.query.search || '').trim().slice(0, 160);
        const values = [req.user.company_id];
        let filters = 'company_id = $1';
        if (!includeDeleted) filters += ' AND active = true';
        if (search) {
            values.push(`%${search}%`);
            filters += ` AND (name ILIKE $${values.length} OR rut ILIKE $${values.length} OR email ILIKE $${values.length})`;
        }
        values.push(pageSize, (page - 1) * pageSize);
        const result = await db.pool.query(
            `WITH filtered AS MATERIALIZED (
                SELECT id, company_id, rut, name, description, address, phone, email, active, created_at, updated_at
                FROM clients WHERE ${filters}
             ),
             paged AS (
                SELECT * FROM filtered ORDER BY id
                LIMIT $${values.length - 1} OFFSET $${values.length}
             )
             SELECT paged.*, totals.total_count
             FROM (SELECT count(*)::int AS total_count FROM filtered) totals
             LEFT JOIN paged ON true
             ORDER BY paged.id`,
            values
        );
        const total = result.rows[0]?.total_count || 0;
        const items = result.rows.filter(row => row.id !== null).map(row => {
            const item = { ...row };
            delete item.total_count;
            return item;
        });
        return res.json({ items, total, page, page_size: pageSize });
    } catch (error) {
        return next(error);
    }
});

app.post('/api/empresas/:id/clients', authenticateRequest, requireTenant, requireRole('Administrador'), requireObjectBody, async (req, res, next) => {
    try {
        const rutInput = cleanText(req.body.rut, 16, 'RUT', true).toUpperCase();
        const rut = normalizeRut(rutInput);
        const name = cleanText(req.body.nombre, 160, 'Nombre', true);
        const description = cleanText(req.body.descripcion || '', 500, 'Descripción');
        const address = cleanText(req.body.direccion || '', 240, 'Dirección');
        const phone = cleanText(req.body.telefono || '', 32, 'Teléfono');
        const email = cleanText(req.body.email || '', 254, 'Correo');
        if (!rut) throw apiError(400, 'El RUT no es válido');
        if (email && !validEmail(email)) throw apiError(400, 'El correo de contacto no es válido');
        const created = await db.pool.query(
            `INSERT INTO clients (company_id, rut, name, description, address, phone, email)
             VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
            [req.user.company_id, rut, name, description, address, phone, email]
        );
        await audit(req, 'CLIENTE_CREADO', 'CLIENTES', { client_id: created.rows[0].id });
        return res.status(201).json({ client: created.rows[0] });
    } catch (error) {
        if (error.code === '23505') return res.status(409).json({ error: 'Ya existe un cliente con ese RUT en la empresa' });
        return next(error);
    }
});

app.put('/api/empresas/:id/clients/:clientId', authenticateRequest, requireTenant, requireRole('Administrador'), requireObjectBody, async (req, res, next) => {
    try {
        const clientId = Number(req.params.clientId);
        if (!Number.isSafeInteger(clientId)) throw apiError(400, 'Cliente inválido');
        const existing = await db.pool.query(
            'SELECT * FROM clients WHERE id = $1 AND company_id = $2 AND active = true',
            [clientId, req.user.company_id]
        );
        if (!existing.rowCount) throw apiError(404, 'Cliente no encontrado');
        const current = existing.rows[0];
        const rutInput = req.body.rut === undefined ? current.rut : cleanText(req.body.rut, 16, 'RUT', true);
        const rut = normalizeRut(rutInput);
        const name = req.body.nombre === undefined ? current.name : cleanText(req.body.nombre, 160, 'Nombre', true);
        const description = req.body.descripcion === undefined ? current.description : cleanText(req.body.descripcion, 500, 'Descripción');
        const address = req.body.direccion === undefined ? current.address : cleanText(req.body.direccion, 240, 'Dirección');
        const phone = req.body.telefono === undefined ? current.phone : cleanText(req.body.telefono, 32, 'Teléfono');
        const email = req.body.email === undefined ? current.email : cleanText(req.body.email, 254, 'Correo');
        if (!rut) throw apiError(400, 'El RUT no es válido');
        if (email && !validEmail(email)) throw apiError(400, 'El correo de contacto no es válido');
        const updated = await db.pool.query(
            `UPDATE clients SET rut=$3, name=$4, description=$5, address=$6, phone=$7, email=$8, updated_at=now()
             WHERE id=$1 AND company_id=$2 RETURNING *`,
            [clientId, req.user.company_id, rut, name, description, address, phone, email]
        );
        await audit(req, 'CLIENTE_MODIFICADO', 'CLIENTES', { client_id: clientId });
        return res.json({ client: updated.rows[0] });
    } catch (error) {
        if (error.code === '23505') return res.status(409).json({ error: 'Ya existe un cliente con ese RUT en la empresa' });
        return next(error);
    }
});

app.delete('/api/empresas/:id/clients/:clientId', authenticateRequest, requireTenant, requireRole('Administrador'), async (req, res, next) => {
    try {
        const clientId = Number(req.params.clientId);
        const deleted = await db.pool.query(
            `UPDATE clients SET active=false, deleted_at=now(), deleted_by=$3, updated_at=now()
             WHERE id=$1 AND company_id=$2 AND active=true RETURNING id`,
            [clientId, req.user.company_id, req.user.id]
        );
        if (!deleted.rowCount) throw apiError(404, 'Cliente no encontrado');
        await audit(req, 'CLIENTE_ELIMINACION_LOGICA', 'CLIENTES', { client_id: clientId });
        return res.json({ id: clientId, activo: false });
    } catch (error) {
        return next(error);
    }
});

app.get('/api/contratos', authenticateRequest, async (req, res, next) => {
    try {
        const values = [req.user.company_id];
        let filter = 'cl.company_id = $1 AND c.active = true';
        if (req.query.cliente_id !== undefined) {
            values.push(positiveInteger(req.query.cliente_id, undefined, 'cliente_id'));
            filter += ` AND c.client_id = $${values.length}`;
        }
        const contracts = await db.pool.query(
            `SELECT c.id, c.client_id AS cliente_id, cl.name AS cliente_nombre, c.title AS titulo,
                    c.description AS descripcion, c.start_date AS fecha_inicio, c.end_date AS fecha_termino,
                    c.document_name AS documento_nombre, c.document_mime AS documento_mime,
                    CASE WHEN CURRENT_DATE < c.start_date THEN 'programado'
                         WHEN c.end_date < CURRENT_DATE THEN 'expirado'
                         WHEN c.end_date <= CURRENT_DATE + 30 THEN 'por_vencer'
                         ELSE 'activo' END AS estado
             FROM contracts c JOIN clients cl ON cl.id = c.client_id
             WHERE ${filter} ORDER BY c.id`,
            values
        );
        return res.json(contracts.rows);
    } catch (error) {
        return next(error);
    }
});

app.post('/api/contratos', authenticateRequest, requireRole('Administrador'), requireObjectBody, async (req, res, next) => {
    try {
        const clientId = Number(req.body.cliente_id);
        const title = cleanText(req.body.titulo, 180, 'Título', true);
        const description = cleanText(req.body.descripcion || '', 1000, 'Descripción');
        const startDate = req.body.fecha_inicio;
        const endDate = req.body.fecha_termino;
        if (!Number.isSafeInteger(clientId) || !validDate(startDate) || !validDate(endDate) || endDate < startDate) {
            throw apiError(400, 'Cliente y rango de fechas válidos son obligatorios');
        }
        const client = await db.pool.query(
            'SELECT id FROM clients WHERE id=$1 AND company_id=$2 AND active=true',
            [clientId, req.user.company_id]
        );
        if (!client.rowCount) throw apiError(404, 'Cliente no encontrado en la empresa');
        const created = await db.pool.query(
            `INSERT INTO contracts (client_id, title, description, start_date, end_date)
             VALUES ($1, $2, $3, $4, $5) RETURNING *`,
            [clientId, title, description, startDate, endDate]
        );
        await audit(req, 'CONTRATO_CREADO', 'CONTRATOS', { contract_id: created.rows[0].id });
        return res.status(201).json({ contrato: created.rows[0] });
    } catch (error) {
        return next(error);
    }
});

app.put('/api/contratos/:id', authenticateRequest, requireRole('Administrador'), requireObjectBody, async (req, res, next) => {
    try {
        const contractId = Number(req.params.id);
        const existing = await getContractForCompany(contractId, req.user.company_id);
        if (!existing) throw apiError(404, 'Contrato no encontrado');
        const title = req.body.titulo === undefined ? existing.title : cleanText(req.body.titulo, 180, 'Título', true);
        const description = req.body.descripcion === undefined ? existing.description : cleanText(req.body.descripcion, 1000, 'Descripción');
        const toDateString = value => value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
        const startDate = req.body.fecha_inicio === undefined ? toDateString(existing.start_date) : req.body.fecha_inicio;
        const endDate = req.body.fecha_termino === undefined ? toDateString(existing.end_date) : req.body.fecha_termino;
        if (!validDate(startDate) || !validDate(endDate) || endDate < startDate) throw apiError(400, 'Rango de fechas inválido');
        const updated = await db.pool.query(
            `UPDATE contracts SET title=$2, description=$3, start_date=$4, end_date=$5, updated_at=now()
             WHERE id=$1 RETURNING *`,
            [contractId, title, description, startDate, endDate]
        );
        await audit(req, 'CONTRATO_MODIFICADO', 'CONTRATOS', { contract_id: contractId });
        return res.json({ contrato: updated.rows[0] });
    } catch (error) {
        return next(error);
    }
});

app.delete('/api/contratos/:id', authenticateRequest, requireRole('Administrador'), async (req, res, next) => {
    try {
        const contractId = Number(req.params.id);
        const contract = await getContractForCompany(contractId, req.user.company_id);
        if (!contract) throw apiError(404, 'Contrato no encontrado');
        await db.pool.query('UPDATE contracts SET active=false, updated_at=now() WHERE id=$1', [contractId]);
        await db.pool.query('UPDATE contract_share_links SET revoked_at=now() WHERE contract_id=$1 AND revoked_at IS NULL', [contractId]);
        await audit(req, 'CONTRATO_ELIMINADO', 'CONTRATOS', { contract_id: contractId });
        return res.status(204).end();
    } catch (error) {
        return next(error);
    }
});

app.post('/api/contratos/:id/documentos', authenticateRequest, requireRole('Administrador'), handleUpload, async (req, res, next) => {
    try {
        const contractId = Number(req.params.id);
        const contract = await getContractForCompany(contractId, req.user.company_id);
        if (!contract) throw apiError(404, 'Contrato no encontrado');
        const { ext, safeName, mimeType } = validateFile(req.file);
        await fs.mkdir(uploadDir, { recursive: true, mode: 0o700 });
        const storageKey = `${crypto.randomBytes(24).toString('hex')}${ext}`;
        await fs.writeFile(path.join(uploadDir, storageKey), req.file.buffer, { flag: 'wx', mode: 0o600 });
        try {
            await db.pool.query(
                `UPDATE contracts SET document_storage_key=$2, document_name=$3, document_mime=$4,
                                      document_size=$5, updated_at=now() WHERE id=$1`,
                [contractId, storageKey, safeName, mimeType, req.file.size]
            );
        } catch (error) {
            await fs.rm(path.join(uploadDir, storageKey), { force: true });
            throw error;
        }
        await audit(req, 'DOCUMENTO_SUBIDO', 'DOCUMENTOS', { contract_id: contractId, size_bytes: req.file.size });
        return res.status(201).json({ message: 'Documento asociado', documento_nombre: safeName });
    } catch (error) {
        return next(error);
    }
});

app.get('/api/contratos/:id/documento', authenticateRequest, async (req, res, next) => {
    try {
        const contract = await getContractForCompany(Number(req.params.id), req.user.company_id);
        if (!contract || !contract.document_storage_key) throw apiError(404, 'Documento no encontrado');
        await audit(req, 'DOCUMENTO_DESCARGADO', 'DOCUMENTOS', { contract_id: contract.id });
        return await sendDocument(res, contract.document_storage_key, contract.document_name, contract.document_mime);
    } catch (error) {
        return next(error);
    }
});

app.post('/api/contratos/:id/share', authenticateRequest, requireRole('Administrador'), async (req, res, next) => {
    try {
        const contract = await getContractForCompany(Number(req.params.id), req.user.company_id);
        if (!contract || !contract.document_storage_key) throw apiError(409, 'El contrato no tiene documento para compartir');
        const token = crypto.randomBytes(32).toString('base64url');
        const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
        const expiresAt = new Date(Date.now() + 24 * 3600000);
        await db.pool.query(
            `INSERT INTO contract_share_links (contract_id, token_hash, created_by, expires_at)
             VALUES ($1, $2, $3, $4)`,
            [contract.id, tokenHash, req.user.id, expiresAt]
        );
        await audit(req, 'ENLACE_COMPARTIDO_CREADO', 'DOCUMENTOS', { contract_id: contract.id, expires_at: expiresAt.toISOString() });
        return res.status(201).json({
            url: `${req.protocol}://${req.get('host')}/api/share/${token}/download`,
            expires_at: expiresAt.toISOString()
        });
    } catch (error) {
        return next(error);
    }
});

app.delete('/api/contratos/:id/share', authenticateRequest, requireRole('Administrador'), async (req, res, next) => {
    try {
        const contract = await getContractForCompany(Number(req.params.id), req.user.company_id);
        if (!contract) throw apiError(404, 'Contrato no encontrado');
        const revoked = await db.pool.query(
            `UPDATE contract_share_links SET revoked_at=now()
             WHERE contract_id=$1 AND revoked_at IS NULL RETURNING id`,
            [contract.id]
        );
        await audit(req, 'ENLACES_COMPARTIDOS_REVOCADOS', 'DOCUMENTOS', { contract_id: contract.id, count: revoked.rowCount });
        return res.json({ revoked: revoked.rowCount });
    } catch (error) {
        return next(error);
    }
});

app.get('/api/share/:token/download', async (req, res, next) => {
    try {
        const tokenHash = crypto.createHash('sha256').update(req.params.token).digest('hex');
        const result = await db.pool.query(
            `SELECT c.id, c.document_storage_key, c.document_name, c.document_mime, cl.company_id
             FROM contract_share_links sl JOIN contracts c ON c.id=sl.contract_id
             JOIN clients cl ON cl.id=c.client_id
             WHERE sl.token_hash=$1 AND sl.revoked_at IS NULL AND sl.expires_at > now() AND c.active=true`,
            [tokenHash]
        );
        if (!result.rowCount) throw apiError(404, 'Enlace inexistente, vencido o revocado');
        const contract = result.rows[0];
        await db.logAudit({
            company_id: contract.company_id, actor_username: 'ENLACE_COMPARTIDO', ip_address: req.ip,
            action: 'DOCUMENTO_DESCARGADO_POR_ENLACE', resource: 'DOCUMENTOS', details: { contract_id: contract.id }
        });
        return await sendDocument(res, contract.document_storage_key, contract.document_name, contract.document_mime);
    } catch (error) {
        return next(error);
    }
});

app.get('/api/auditoria', authenticateRequest, requireRole('Administrador'), async (req, res, next) => {
    try {
        const page = positiveInteger(req.query.page, 1, 'page');
        const limit = positiveInteger(req.query.limit, 100, 'limit', 200);
        const result = await db.pool.query(
            `SELECT id, occurred_at AS fecha, actor_username AS username, action AS accion, resource AS recurso,
                    ip_address AS ip, details AS detalles, previous_hash, event_hash
             FROM audit_events WHERE company_id=$1 ORDER BY id DESC LIMIT $2 OFFSET $3`,
            [req.user.company_id, limit, (page - 1) * limit]
        );
        return res.json(result.rows);
    } catch (error) {
        return next(error);
    }
});

app.use('/uploads', (req, res) => res.status(404).json({ error: 'Los documentos no son públicos' }));

const builtFrontend = path.join(__dirname, '..', 'frontend', 'dist');
app.use(express.static(builtFrontend, { index: false, maxAge: process.env.NODE_ENV === 'production' ? '1h' : 0 }));
app.get(/^(?!\/api\/).*/, async (req, res, next) => {
    try {
        return res.sendFile(path.join(builtFrontend, 'index.html'));
    } catch (error) {
        return next(error);
    }
});

app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = Number.isInteger(error.status) ? error.status : 500;
    if (status >= 500) console.error('[ATLAS API]', error);
    const message = status >= 500 ? 'Error interno del servidor' : error.message;
    return res.status(status).json({ error: message });
});

app.locals.ready = db.initialize();

if (require.main === module) {
    app.locals.ready.then(() => {
        app.listen(PORT, () => console.log(`[ATLAS] API y aplicación en http://localhost:${PORT}`));
    }).catch(error => {
        console.error('[ATLAS STARTUP]', error);
        process.exitCode = 1;
    });
}

module.exports = app;
