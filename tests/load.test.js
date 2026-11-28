require('dotenv').config();

const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const test = require('node:test');
const jwt = require('jsonwebtoken');
const { validRut } = require('../src/domain');
const { createDatabaseFixture } = require('./database-fixture');

const vus = Number.parseInt(process.env.LOAD_VUS || '200', 10);
const durationSeconds = Number.parseInt(process.env.LOAD_DURATION_SECONDS || '300', 10);
const thresholdMs = Number.parseInt(process.env.LOAD_P95_MS || '300', 10);

function validateProfile(profile) {
    if (profile.vus !== 200 || profile.durationSeconds !== 300 || profile.thresholdMs !== 300) {
        throw new Error('El perfil aceptado es 200 VU, 300 segundos y P95 <300 ms; no cambies estos valores en la evidencia oficial.');
    }
}

function rutFor(value) {
    const body = String(10000000 + value);
    let factor = 2;
    let sum = 0;
    for (let index = body.length - 1; index >= 0; index--) {
        sum += Number(body[index]) * factor;
        factor = factor === 7 ? 2 : factor + 1;
    }
    const digit = 11 - (sum % 11);
    const check = digit === 11 ? '0' : digit === 10 ? 'K' : String(digit);
    const rut = `${body}-${check}`;
    if (!validRut(rut)) throw new Error('No se pudo generar RUT válido para perfil de carga');
    return rut;
}

test('load profile enforces the approved user, duration, and latency thresholds', () => {
    assert.doesNotThrow(() => validateProfile({ vus: 200, durationSeconds: 300, thresholdMs: 300 }));
    assert.throws(() => validateProfile({ vus: 199, durationSeconds: 300, thresholdMs: 300 }), /El perfil aceptado/);
});

test('load profile generates valid Chilean RUTs for synthetic clients', () => {
    assert.equal(validRut(rutFor(1)), true);
    assert.equal(validRut(rutFor(200)), true);
});

async function main() {
    validateProfile({ vus, durationSeconds, thresholdMs });
    process.env.API_RATE_LIMIT_MAX = '1000000';
    const fixture = await createDatabaseFixture();
    const server = await new Promise((resolve, reject) => {
        const instance = fixture.app.listen(0, '127.0.0.1', () => resolve(instance));
        instance.once('error', reject);
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
        const admin = await fixture.db.pool.query(
            `SELECT u.id, u.username, u.email, cu.company_id
             FROM users u JOIN company_users cu ON cu.user_id=u.id
             WHERE lower(u.username)='admin_test' AND cu.role='Administrador'`
        );
        const loadUsers = await fixture.db.pool.query(
            `INSERT INTO users (username, email, password_hash)
             SELECT 'load_user_' || i, 'load_user_' || i || '@example.test', 'not-used-by-token-test'
             FROM generate_series(1, $1) AS i
             RETURNING id, username, email`,
            [vus]
        );
        const companyId = admin.rows[0].company_id;
        await fixture.db.pool.query(
            `INSERT INTO company_users (company_id, user_id, role)
             SELECT $1, id, 'Administrador' FROM users
             WHERE username LIKE 'load_user_%'`,
            [companyId]
        );
        const clientValues = [];
        for (let index = 0; index < vus; index++) {
            clientValues.push([
                companyId,
                rutFor(index + 1),
                `Load profile client ${index + 1}`,
                'NFR-PERF-3 load fixture',
                'Santiago',
                '',
                ''
            ]);
        }
        const clientRows = [];
        for (const values of clientValues) {
            const result = await fixture.db.pool.query(
                `INSERT INTO clients (company_id, rut, name, description, address, phone, email)
                 VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
                values
            );
            clientRows.push(result.rows[0].id);
        }

        const tokens = loadUsers.rows.map(user => jwt.sign({
            jti: crypto.randomUUID(), id: user.id, username: user.username, email: user.email,
            company_id: companyId, role: 'Administrador'
        }, process.env.JWT_SECRET, {
            expiresIn: '10m', issuer: 'atlas-crealab', audience: 'atlas-api', algorithm: 'HS256'
        }));

        const samples = [];
        const failures = [];
        const endsAt = Date.now() + durationSeconds * 1000;
        console.log(`Perfil de carga aprobado: ${vus} usuarios virtuales durante ${durationSeconds}s.`);
        const workers = tokens.map(async (token, index) => {
            let iteration = 0;
            while (Date.now() < endsAt) {
                const selector = iteration % 10;
                let route = `/api/empresas/${companyId}/clients?page_size=10`;
                let method = 'GET';
                let body;
                if (selector >= 7 && selector <= 8) route = '/api/contratos';
                if (selector === 9) {
                    route = `/api/empresas/${companyId}/clients/${clientRows[index]}`;
                    method = 'PUT';
                    body = { nombre: `Load profile client ${index + 1} iteration ${iteration}` };
                }
                const started = performance.now();
                try {
                    const response = await fetch(`${baseUrl}${route}`, {
                        method,
                        headers: {
                            Authorization: `Bearer ${token}`,
                            ...(body ? { 'Content-Type': 'application/json' } : {})
                        },
                        body: body ? JSON.stringify(body) : undefined
                    });
                    samples.push({ duration_ms: performance.now() - started, status: response.status });
                    if (!response.ok) {
                        failures.push({ status: response.status, route });
                        await response.arrayBuffer();
                    } else {
                        await response.arrayBuffer();
                    }
                } catch (error) {
                    failures.push({ error: error.message, route });
                }
                iteration++;
                await new Promise(resolve => setTimeout(resolve, 1000));
            }
        });
        await Promise.all(workers);

        const durations = samples.map(sample => sample.duration_ms).sort((a, b) => a - b);
        const p95 = durations[Math.ceil(durations.length * 0.95) - 1] || 0;
        const report = {
            fecha: new Date().toISOString(),
            estado: failures.length || p95 >= thresholdMs ? 'FALLIDA' : 'COMPLETADA',
            perfil: { usuarios_virtuales: vus, duracion_segundos: durationSeconds, objetivo_p95_ms: thresholdMs },
            total_solicitudes: samples.length,
            fallidas: failures.length,
            tasa_error: samples.length ? failures.length / samples.length : 1,
            p95_ms: Number(p95.toFixed(2)),
            max_ms: Number((durations[durations.length - 1] || 0).toFixed(2)),
            estados_http: samples.reduce((counts, sample) => {
                counts[sample.status] = (counts[sample.status] || 0) + 1;
                return counts;
            }, {}),
            errores: failures.slice(0, 100)
        };
        const reportPath = path.join(__dirname, 'load_results.json');
        fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
        console.log(JSON.stringify(report, null, 2));
        if (failures.length || p95 >= thresholdMs) process.exitCode = 1;
    } finally {
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        await fixture.close();
    }
}

main().catch(error => {
    console.error('Prueba de carga no ejecutada:', error);
    fs.writeFileSync(path.join(__dirname, 'load_results.json'), `${JSON.stringify({
        fecha: new Date().toISOString(),
        estado: 'BLOQUEADA_O_INTERRUMPIDA',
        motivo: error.message
    }, null, 2)}\n`);
    process.exitCode = 1;
});
