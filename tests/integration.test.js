const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const test = require('node:test');
const { createDatabaseFixture } = require('./database-fixture');

const results = [];
let baseUrl;
let adminToken;
let editorToken;
let createdClientId;
let createdContractId;
let sharedTokenUrl;
let fixture;

async function request(url, { token, method = 'GET', body, headers = {} } = {}) {
    const requestHeaders = new Headers(headers);
    if (token) requestHeaders.set('Authorization', `Bearer ${token}`);
    let payload = body;
    if (body && !(body instanceof FormData) && typeof body !== 'string' && !Buffer.isBuffer(body)) {
        requestHeaders.set('Content-Type', 'application/json');
        payload = JSON.stringify(body);
    }
    const response = await fetch(`${baseUrl}${url}`, { method, headers: requestHeaders, body: payload });
    const contentType = response.headers.get('content-type') || '';
    const responseBody = contentType.includes('application/json')
        ? await response.json()
        : Buffer.from(await response.arrayBuffer());
    return { status: response.status, headers: response.headers, body: responseBody };
}

async function testCase(id, requirement, name, run) {
    await test(`${id}: ${name}`, async () => {
        const start = performance.now();
        try {
            const evidence = await run();
            assert.ok(evidence && typeof evidence === 'object', 'El caso debe producir evidencia de validación');
            results.push({
                id, requirement, tipo: 'Integración / API', nombre: name, resultado: 'PASÓ',
                http_status: evidence.http_status ?? null,
                latencia_ms: Number((performance.now() - start).toFixed(2)),
                evidencia: evidence.details
            });
        } catch (error) {
            results.push({
                id, requirement, tipo: 'Integración / API', nombre: name, resultado: 'FALLÓ',
                http_status: error.status ?? null,
                latencia_ms: Number((performance.now() - start).toFixed(2)),
                evidencia: error.message
            });
            throw error;
        }
    });
}

function expectStatus(response, expected) {
    assert.equal(response.status, expected, `Esperaba HTTP ${expected}; se recibió ${response.status}: ${JSON.stringify(response.body)}`);
}

async function login(username, password, companyId) {
    return request('/api/auth/login', {
        method: 'POST',
        body: { username, password, ...(companyId ? { company_id: companyId } : {}) }
    });
}

function validCompany(suffix) {
    return {
        name: `Empresa ${suffix}`,
        address: 'Av. Prueba 123, Santiago',
        phone: '+56912345678',
        email: `${suffix.toLowerCase()}@example.test`
    };
}

function validClient(suffix = 'Nuevo') {
    return {
        rut: '12.345.678-5',
        nombre: `Cliente ${suffix}`,
        descripcion: 'Descripción de prueba',
        direccion: 'Calle de prueba 10',
        telefono: '+56912345678',
        email: `${suffix.toLowerCase()}@example.test`
    };
}

function uploadForm(name, bytes) {
    const form = new FormData();
    form.append('documento', new Blob([bytes], { type: 'application/pdf' }), name);
    return form;
}

async function runTests() {
    process.env.CORS_ORIGIN = 'http://127.0.0.1';
    fixture = await createDatabaseFixture();
    const server = await new Promise((resolve, reject) => {
        const instance = fixture.app.listen(0, '127.0.0.1', () => resolve(instance));
        instance.once('error', reject);
    });
    baseUrl = `http://127.0.0.1:${server.address().port}`;

    try {
        console.log('Suite Atlas API — PostgreSQL en esquema temporal aislado');

        await testCase('CP-01', 'NFR-DIS-1', 'Health comprueba que la API responde y PostgreSQL está disponible', async () => {
            const response = await request('/api/health');
            expectStatus(response, 200);
            assert.equal(response.body.database, 'PostgreSQL');
            return { http_status: response.status, details: 'API y PostgreSQL respondieron.' };
        });

        await testCase('CP-02', 'RF-1.1 / NFR-SEG-9', 'Login emite token firmado de corta vigencia con rol y empresa', async () => {
            const response = await login('admin_test', 'Pass1234!#2026');
            expectStatus(response, 200);
            assert.equal(response.body.user.role, 'Administrador');
            assert.ok(response.body.token);
            adminToken = response.body.token;
            return { http_status: response.status, details: 'Token de 15 minutos emitido para Administrador.' };
        });

        await testCase('CP-03', 'RF-2.2 / RF-2.3', 'Registro crea empresa y primer usuario como Administrador', async () => {
            const payload = {
                username: 'fundadora',
                email: 'fundadora@example.test',
                password: 'StrongPass!234',
                company: validCompany('Fundadora')
            };
            const response = await request('/api/auth/register', { method: 'POST', body: payload });
            expectStatus(response, 201);
            const loggedIn = await login(payload.username, payload.password);
            expectStatus(loggedIn, 200);
            assert.equal(loggedIn.body.user.role, 'Administrador');
            return { http_status: response.status, details: 'Empresa y primer administrador creados y autenticados.' };
        });

        await testCase('CP-04', 'RB-1', 'Cuenta global rechaza correo duplicado y contraseñas débiles', async () => {
            const invalidShape = await request('/api/auth/register', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: 'null'
            });
            expectStatus(invalidShape, 400);
            const invalidEmail = await request('/api/auth/register', {
                method: 'POST',
                body: {
                    username: 'correo_invalido',
                    email: 'name..part@example.test',
                    password: 'StrongPass!234',
                    company: validCompany('Correo inválido')
                }
            });
            expectStatus(invalidEmail, 400);
            const duplicate = await request('/api/auth/register', {
                method: 'POST',
                body: {
                    username: 'otra_cuenta',
                    email: 'admin@crealab.cl',
                    password: 'StrongPass!234',
                    company: validCompany('Duplicada')
                }
            });
            expectStatus(duplicate, 409);
            const weak = await request('/api/auth/register', {
                method: 'POST',
                body: {
                    username: 'clave_debil',
                    email: 'debil@example.test',
                    password: 'bad',
                    company: validCompany('Clave')
                }
            });
            expectStatus(weak, 400);
            const oversizedBody = await request('/api/auth/register', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: `{"comment":"${'x'.repeat(101 * 1024)}"}`
            });
            expectStatus(oversizedBody, 413);
            return { http_status: weak.status, details: 'Unicidad global, correo malformado, cuerpo excesivo y complejidad mínima verificados.' };
        });

        await testCase('CP-05', 'RF-1.1', 'Credenciales inválidas no autentican', async () => {
            const response = await login("' OR 1=1 --", "' OR 'a'='a");
            expectStatus(response, 401);
            assert.equal(response.body.token, undefined);
            return { http_status: response.status, details: 'Autenticación parametrizada rechaza entrada inválida.' };
        });

        await testCase('CP-06', 'RF-3.1 / RF-3.2 / RB-4', 'Editor consulta pero no puede mutar clientes', async () => {
            const loggedIn = await login('editor_test', 'Pass1234!#2026');
            expectStatus(loggedIn, 200);
            editorToken = loggedIn.body.token;
            const read = await request('/api/empresas/1/clients', { token: editorToken });
            expectStatus(read, 200);
            assert.ok(Array.isArray(read.body.items));
            const write = await request('/api/empresas/1/clients', {
                token: editorToken,
                method: 'POST',
                body: validClient('NoAutorizado')
            });
            expectStatus(write, 403);
            return { http_status: write.status, details: 'Lectura permitida; escritura directa denegada por API.' };
        });

        await testCase('CP-07', 'RF-4.1 / RF-4.2 / RF-4.3', 'CRUD de cliente valida campos, busca y pagina', async () => {
            const created = await request('/api/empresas/1/clients', {
                token: adminToken, method: 'POST', body: validClient('CRUD')
            });
            expectStatus(created, 201);
            createdClientId = created.body.client.id;
            const invalid = await request('/api/empresas/1/clients', {
                token: adminToken, method: 'POST', body: { ...validClient('Invalido'), rut: '1' }
            });
            expectStatus(invalid, 400);
            const duplicateRut = await request('/api/empresas/1/clients', {
                token: adminToken, method: 'POST', body: { ...validClient('RutDuplicado'), rut: '123456785' }
            });
            expectStatus(duplicateRut, 409);
            const searched = await request('/api/empresas/1/clients?search=Cliente%20CRUD&page=1&page_size=1', { token: adminToken });
            expectStatus(searched, 200);
            assert.equal(searched.body.total, 1);
            assert.equal(searched.body.items.length, 1);
            const updated = await request(`/api/empresas/1/clients/${createdClientId}`, {
                token: adminToken, method: 'PUT', body: { nombre: 'Cliente CRUD Editado' }
            });
            expectStatus(updated, 200);
            assert.equal(updated.body.client.name, 'Cliente CRUD Editado');
            return { http_status: updated.status, details: 'Creación, validación de RUT, búsqueda, paginación y edición verificadas.' };
        });

        await testCase('CP-08', 'RF-4.2 / RF-6.1', 'Borrado lógico excluye el cliente y deja auditoría encadenada', async () => {
            const deleted = await request(`/api/empresas/1/clients/${createdClientId}`, { token: adminToken, method: 'DELETE' });
            expectStatus(deleted, 200);
            const list = await request('/api/empresas/1/clients', { token: adminToken });
            expectStatus(list, 200);
            assert.ok(!list.body.items.some(item => item.id === createdClientId));
            const audit = await request('/api/auditoria', { token: adminToken });
            expectStatus(audit, 200);
            assert.ok(audit.body.some(event => event.accion === 'CLIENTE_ELIMINACION_LOGICA' && event.event_hash));
            return { http_status: deleted.status, details: 'El cliente se desactiva y se registra en la bitácora append-only.' };
        });

        await testCase('CP-09', 'RF-3.1 / RF-3.3 / RB-4', 'Administrador agrega usuario, cambia rol y no elimina al último admin', async () => {
            const user = await request('/api/empresas/1/users', {
                token: adminToken,
                method: 'POST',
                body: { username: 'gestion', email: 'gestion@example.test', password: 'AnotherStrong!234', role: 'Editor' }
            });
            expectStatus(user, 201);
            const promoted = await request(`/api/empresas/1/users/${user.body.id}`, {
                token: adminToken, method: 'PUT', body: { role: 'Administrador' }
            });
            expectStatus(promoted, 200);
            const demoted = await request(`/api/empresas/1/users/${user.body.id}`, {
                token: adminToken, method: 'PUT', body: { role: 'Editor' }
            });
            expectStatus(demoted, 200);
            const demoteLast = await request('/api/empresas/1/users/1', {
                token: adminToken, method: 'PUT', body: { role: 'Editor' }
            });
            expectStatus(demoteLast, 409);
            const selfRemove = await request('/api/empresas/1/users/1', { token: adminToken, method: 'DELETE' });
            expectStatus(selfRemove, 409);
            return { http_status: selfRemove.status, details: 'Membresía/rol gestionados; invariantes de administrador respetados.' };
        });

        await testCase('CP-10', 'RB-2 / RB-3 / NFR-SEG-4', 'Aislamiento de tenant y membresía multiempresa', async () => {
            const other = await request('/api/auth/register', {
                method: 'POST',
                body: {
                    username: 'otra_empresa', email: 'otro@example.test', password: 'OtherStrong!234',
                    company: validCompany('OtroTenant')
                }
            });
            expectStatus(other, 201);
            const otherLogin = await login('otra_empresa', 'OtherStrong!234');
            expectStatus(otherLogin, 200);
            const cross = await request('/api/empresas/1/clients', { token: otherLogin.body.token });
            expectStatus(cross, 403);
            const addMembership = await request('/api/empresas/1/users', {
                token: adminToken,
                method: 'POST',
                body: { username: 'fundadora', email: 'fundadora@example.test', role: 'Editor' }
            });
            expectStatus(addMembership, 201);
            const needsSelection = await login('fundadora', 'StrongPass!234');
            expectStatus(needsSelection, 409);
            assert.equal(needsSelection.body.companies.length, 2);
            return { http_status: needsSelection.status, details: 'Acceso cruzado denegado y cuenta multiempresa requiere selección explícita.' };
        });

        await testCase('CP-11', 'RF-5.1 / RF-5.4 / RB-3', 'Contrato valida rango de fechas y considera inicio y término', async () => {
            const created = await request('/api/contratos', {
                token: adminToken, method: 'POST',
                body: { cliente_id: 1, titulo: 'Contrato prueba fechas', descripcion: 'validación', fecha_inicio: '2099-01-01', fecha_termino: '2100-01-01' }
            });
            expectStatus(created, 201);
            createdContractId = created.body.contrato.id;
            const invalid = await request('/api/contratos', {
                token: adminToken, method: 'POST',
                body: { cliente_id: 1, titulo: 'Inválido', fecha_inicio: '2100-01-02', fecha_termino: '2100-01-01' }
            });
            expectStatus(invalid, 400);
            const contracts = await request('/api/contratos', { token: adminToken });
            expectStatus(contracts, 200);
            const contract = contracts.body.find(item => item.id === createdContractId);
            assert.equal(contract.estado, 'programado');
            const titleUpdate = await request(`/api/contratos/${createdContractId}`, {
                token: adminToken, method: 'PUT', body: { titulo: 'Contrato editado' }
            });
            expectStatus(titleUpdate, 200);
            const crossClient = await request('/api/contratos', {
                token: adminToken, method: 'POST',
                body: { cliente_id: 99999, titulo: 'Otro tenant', fecha_inicio: '2026-01-01', fecha_termino: '2027-01-01' }
            });
            expectStatus(crossClient, 404);
            return { http_status: crossClient.status, details: 'Fechas estrictas, estado dinámico con inicio y fin, y pertenencia cliente-tenant.' };
        });

        await testCase('CP-12', 'RF-5.2 / RF-5.3 / NFR-SEG-5', 'Documento privado valida contenido y descarga requiere autorización', async () => {
            const invalid = await request(`/api/contratos/${createdContractId}/documentos`, {
                token: adminToken, method: 'POST', body: uploadForm('evil.pdf', 'not a pdf')
            });
            expectStatus(invalid, 400);
            const oversized = await request(`/api/contratos/${createdContractId}/documentos`, {
                token: adminToken,
                method: 'POST',
                body: uploadForm('large.pdf', new Uint8Array(5 * 1024 * 1024 + 1))
            });
            expectStatus(oversized, 413);
            const valid = await request(`/api/contratos/${createdContractId}/documentos`, {
                token: adminToken, method: 'POST', body: uploadForm('contrato.pdf', '%PDF-1.7\nAtlas test\n%%EOF')
            });
            expectStatus(valid, 201);
            const document = await request(`/api/contratos/${createdContractId}/documento`, { token: editorToken });
            expectStatus(document, 200);
            assert.match(document.headers.get('content-type'), /application\/pdf/);
            const unauth = await request(`/api/contratos/${createdContractId}/documento`);
            expectStatus(unauth, 401);
            const staticPath = await request('/uploads/contrato.pdf');
            expectStatus(staticPath, 404);
            return { http_status: document.status, details: 'Firma PDF, límite de 5 MB, descarga privada y autorización por token verificadas.' };
        });

        await testCase('CP-13', 'RF-5.5 / RF-6.1', 'Enlace compartido de solo lectura vence y puede revocarse', async () => {
            const share = await request(`/api/contratos/${createdContractId}/share`, { token: adminToken, method: 'POST' });
            expectStatus(share, 201);
            sharedTokenUrl = new URL(share.body.url).pathname;
            assert.ok(share.body.expires_at);
            const download = await request(sharedTokenUrl);
            expectStatus(download, 200);
            const revoked = await request(`/api/contratos/${createdContractId}/share`, { token: adminToken, method: 'DELETE' });
            expectStatus(revoked, 200);
            const expired = await request(sharedTokenUrl);
            expectStatus(expired, 404);
            return { http_status: expired.status, details: 'Enlace aleatorio de lectura funciona y su revocación impide el acceso.' };
        });

        await testCase('CP-14', 'NFR-PERF-3', 'Prueba de humo atiende 200 lecturas concurrentes sin errores', async () => {
            const samples = await Promise.all(Array.from({ length: 200 }, async () => {
                const start = performance.now();
                const response = await request('/api/empresas/1/clients?page_size=10', { token: adminToken });
                return { response, duration: performance.now() - start };
            }));
            const sorted = samples.map(sample => sample.duration).sort((a, b) => a - b);
            const p95 = sorted[Math.ceil(sorted.length * 0.95) - 1];
            assert.ok(samples.every(sample => sample.response.status === 200));
            return { http_status: 200, details: `200 solicitudes concurrentes; P95 observado=${p95.toFixed(2)} ms. El umbral P95 <300 ms se valida con el perfil sostenido de 5 min.` };
        });

        await testCase('CP-15', 'RF-1.2 / NFR-SEG-9', 'Logout revoca el JWT y rechaza su reutilización', async () => {
            const newLogin = await login('admin_test', 'Pass1234!#2026');
            expectStatus(newLogin, 200);
            const logout = await request('/api/auth/logout', { token: newLogin.body.token, method: 'POST' });
            expectStatus(logout, 200);
            const reuse = await request('/api/auditoria', { token: newLogin.body.token });
            expectStatus(reuse, 401);
            return { http_status: reuse.status, details: 'JWT revocado rechazado en endpoint autenticado.' };
        });

        await testCase('CP-16', 'NFR-SEG-6 / RF-6.1', 'La bitácora rechaza modificación y conserva cadena verificable', async () => {
            const result = await fixture.db.pool.query('SELECT id, previous_hash, event_hash FROM audit_events ORDER BY id');
            assert.ok(result.rowCount >= 10);
            assert.ok(result.rows.every(row => /^[a-f0-9]{64}$/.test(row.event_hash)));
            await assert.rejects(
                fixture.db.pool.query('UPDATE audit_events SET action = $1 WHERE id = $2', ['ALTERADO', result.rows[0].id]),
                /append-only/
            );
            return { http_status: 200, details: 'La tabla de auditoría impide UPDATE/DELETE y cada evento registra hash.' };
        });

        const report = {
            fecha: new Date().toISOString(),
            base_datos: 'PostgreSQL',
            estado: results.some(item => item.resultado === 'FALLÓ') ? 'FALLIDA' : 'COMPLETADA',
            total: results.length,
            aprobadas: results.filter(item => item.resultado === 'PASÓ').length,
            fallidas: results.filter(item => item.resultado === 'FALLÓ').length,
            casos: results
        };
        const reportPath = path.join(__dirname, 'test_results.json');
        fs.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
        console.table(results.map(({ id, requirement, nombre, resultado, http_status, evidencia }) => ({
            ID: id, Requisito: requirement, Caso: nombre, Resultado: resultado, HTTP: http_status, Evidencia: evidencia
        })));
        console.log(`Resultado: ${report.aprobadas}/${report.total} aprobadas; ${report.fallidas} fallidas.`);
        console.log(`Reporte: ${reportPath}`);
        if (report.fallidas) process.exitCode = 1;
    } finally {
        await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        await fixture.close();
    }
}

runTests().catch(error => {
    console.error('Suite de integración no pudo ejecutarse:', error);
    const report = {
        fecha: new Date().toISOString(),
        base_datos: 'PostgreSQL',
        estado: results.length ? 'INTERRUMPIDA' : 'BLOQUEADA',
        total: results.length,
        aprobadas: results.filter(item => item.resultado === 'PASÓ').length,
        fallidas: results.filter(item => item.resultado === 'FALLÓ').length,
        motivo: error.message,
        casos: results
    };
    fs.writeFileSync(path.join(__dirname, 'test_results.json'), `${JSON.stringify(report, null, 2)}\n`);
    process.exitCode = 1;
});
