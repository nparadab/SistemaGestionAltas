require('dotenv').config();

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createReadStream, createWriteStream } = require('node:fs');
const { Pool } = require('pg');
const { databaseSettings } = require('./postgres-connection');
const { decryptToStream, encryptToFile, parseKey } = require('./backup-crypto');
const { resolvePostgresTool, trustedChildPath } = require('./postgres-tools');

const projectRoot = path.join(__dirname, '..');
const reportDir = path.join(projectRoot, 'tests', 'recovery-results');

function assertRecoveryDatabase(databaseName) {
    if (!/(test|recovery)/i.test(databaseName) || /(prod|production)/i.test(databaseName)) {
        throw new Error('RECOVERY_TEST_DATABASE_URL debe apuntar a una base dedicada de pruebas (nombre con test/recovery y sin prod).');
    }
}

function calculateRecoveryMetrics(snapshotAt, incidentAt, recoveredAt) {
    const snapshot = new Date(snapshotAt).getTime();
    const incident = new Date(incidentAt).getTime();
    const recovered = new Date(recoveredAt).getTime();
    if (![snapshot, incident, recovered].every(Number.isFinite) || snapshot > incident || incident > recovered) {
        throw new Error('Las marcas de tiempo de recuperación no son válidas o están desordenadas.');
    }
    return {
        rpo_ms: incident - snapshot,
        rto_ms: recovered - incident
    };
}

function childEnvironment(password) {
    return {
        SystemRoot: process.env.SystemRoot,
        PATH: trustedChildPath(),
        PGPASSWORD: password
    };
}

function postgresToolInvocation(tool, localPath, args, settings) {
    const service = process.env.RECOVERY_POSTGRES_SERVICE;
    if (!service) return { command: localPath, args };

    const dockerPath = process.env.RECOVERY_DOCKER_PATH || '';
    if (!path.isAbsolute(dockerPath)) {
        throw new Error('RECOVERY_DOCKER_PATH debe ser la ruta absoluta de docker.exe cuando se usa RECOVERY_POSTGRES_SERVICE.');
    }
    return {
        command: dockerPath,
        args: [
            'compose', 'exec', '-T', '-e', 'PGPASSWORD',
            service, tool,
            ...args.map(argument => argument === settings.host ? '127.0.0.1' : argument)
        ]
    };
}

function runTool(command, args, options = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            env: childEnvironment(options.password),
            cwd: projectRoot,
            stdio: options.input ? ['pipe', options.output || 'ignore', 'inherit'] : ['ignore', options.output || 'ignore', 'inherit'],
            windowsHide: true
        });
        const result = new Promise((resolveExit, rejectExit) => {
            child.once('error', rejectExit);
            child.once('exit', (code, signal) => {
                if (signal) rejectExit(new Error(`${path.basename(command)} terminó por señal ${signal}`));
                else if (code !== 0) rejectExit(new Error(`${path.basename(command)} terminó con código ${code}`));
                else resolveExit();
            });
        });
        result.catch(() => {});
        if (options.input) {
            options.input(child.stdin).catch(error => {
                child.kill();
                reject(error);
            });
        }
        result.then(resolve, reject);
    });
}

function waitForExit(child) {
    return new Promise(resolve => {
        if (child.exitCode !== null || child.signalCode !== null) return resolve();
        child.once('exit', resolve);
    });
}

async function waitForHealth(baseUrl, child, timeoutMs = 60000) {
    const deadline = Date.now() + timeoutMs;
    let lastError;
    while (Date.now() < deadline) {
        if (child.exitCode !== null) throw new Error(`La API de recuperación terminó con código ${child.exitCode}`);
        try {
            const response = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(2000) });
            if (response.ok) {
                const body = await response.json();
                if (body.status === 'UP' && body.database === 'PostgreSQL') return;
                throw new Error('La API respondió, pero no confirmó PostgreSQL disponible.');
            }
            lastError = new Error(`Health respondió HTTP ${response.status}`);
        } catch (error) {
            lastError = error;
        }
        await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw new Error(`La API no se recuperó dentro de ${timeoutMs} ms: ${lastError?.message || 'sin respuesta'}`);
}

async function main() {
    if (process.env.RECOVERY_TEST_CONFIRM !== 'YES') {
        throw new Error('Define RECOVERY_TEST_CONFIRM=YES para autorizar la prueba aislada de recuperación.');
    }
    const adminConnectionString = process.env.RECOVERY_TEST_ADMIN_URL || process.env.MIGRATION_DATABASE_URL || '';
    if (!adminConnectionString) throw new Error('Define RECOVERY_TEST_ADMIN_URL o MIGRATION_DATABASE_URL con permisos para crear y eliminar una base temporal.');
    databaseSettings(adminConnectionString);
    let key;
    let keyMode = 'configured';
    try {
        key = parseKey(process.env.BACKUP_ENCRYPTION_KEY);
    } catch (error) {
        if (process.env.RECOVERY_TEST_EPHEMERAL_KEY !== 'YES') throw error;
        key = crypto.randomBytes(32);
        keyMode = 'ephemeral';
    }
    const dockerMode = Boolean(process.env.RECOVERY_POSTGRES_SERVICE);
    const pgDump = dockerMode ? null : resolvePostgresTool('pg_dump');
    const pgRestore = dockerMode ? null : resolvePostgresTool('pg_restore');
    if (dockerMode && !path.isAbsolute(process.env.RECOVERY_DOCKER_PATH || '')) {
        throw new Error('RECOVERY_DOCKER_PATH debe ser la ruta absoluta de docker.exe cuando se usa RECOVERY_POSTGRES_SERVICE.');
    }
    const adminPool = new Pool({ connectionString: adminConnectionString });
    const database = `atlas_recovery_test_${process.pid}_${crypto.randomBytes(5).toString('hex')}`;
    assertRecoveryDatabase(database);
    const temporaryUrl = new URL(adminConnectionString);
    temporaryUrl.pathname = `/${database}`;
    const connectionString = temporaryUrl.toString();
    const settings = databaseSettings(connectionString);
    const schema = `atlas_recovery_test_${process.pid}_${crypto.randomBytes(5).toString('hex')}`;
    const schemaOptions = `-c search_path=${schema}`;
    const runId = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const workDir = path.join(reportDir, `.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`);
    const backupFile = path.join(workDir, `atlas-${runId}.dump.enc`);
    const reportFile = path.join(reportDir, `recovery-${runId}.json`);
    const report = {
        fecha_inicio: new Date().toISOString(),
        base_datos_temporal: database,
        esquema_temporal: schema,
        estado: 'FALLIDA',
        objetivos: { rpo_maximo_horas: 24, rto_maximo_horas: 4 },
        cifrado: keyMode === 'configured'
            ? 'BACKUP_ENCRYPTION_KEY configurada'
            : 'clave aleatoria efímera; no valida la clave operativa',
        resultado: null,
        limitacion: 'Prueba local de recuperación de PostgreSQL y health de la API; no incluye archivos privados, no demuestra respaldos diarios y no valida objetivos en producción.'
    };
    let applicationDb;
    let application;
    let apiChild;
    let verificationPool;
    let recoveryPool;
    let databaseCreated = false;
    let schemaCreated = false;
    let applicationPoolClosed = false;

    try {
        await fs.mkdir(reportDir, { recursive: true });
        await fs.mkdir(workDir, { recursive: true });
        const privilege = await adminPool.query(`
            SELECT r.rolcreatedb OR r.rolsuper AS can_create_database
            FROM pg_roles r
            WHERE r.rolname = current_user
        `);
        if (!privilege.rows[0]?.can_create_database) {
            throw new Error('El usuario de RECOVERY_TEST_ADMIN_URL necesita CREATEDB para crear una base temporal.');
        }
        await adminPool.query(`CREATE DATABASE "${database}"`);
        databaseCreated = true;
        recoveryPool = new Pool({ connectionString });
        await recoveryPool.query(`CREATE SCHEMA "${schema}"`);
        schemaCreated = true;

        process.env.DATABASE_URL = connectionString;
        process.env.PGOPTIONS = schemaOptions;
        process.env.NODE_ENV = 'test';
        process.env.JWT_SECRET = crypto.randomBytes(48).toString('hex');
        application = require('../src/server');
        applicationDb = require('../src/db');
        await application.locals.ready;
        await applicationDb.seedDemo();
        await applicationDb.pool.query(`
            CREATE TABLE recovery_probe (
                id TEXT PRIMARY KEY,
                committed_at TIMESTAMPTZ NOT NULL
            )
        `);
        const snapshotAt = new Date();
        const probeId = crypto.randomUUID();
        await applicationDb.pool.query(
            'INSERT INTO recovery_probe (id, committed_at) VALUES ($1, $2)',
            [probeId, snapshotAt.toISOString()]
        );
        const expected = await applicationDb.pool.query(`
            SELECT
                (SELECT count(*)::int FROM users WHERE lower(username) = 'admin_test') AS demo_admins,
                (SELECT count(*)::int FROM clients) AS clients,
                (SELECT count(*)::int FROM companies) AS companies
        `);
        if (expected.rows[0].demo_admins !== 1 || expected.rows[0].clients < 1 || expected.rows[0].companies < 1) {
            throw new Error('El fixture Atlas no contiene los registros necesarios para comprobar la restauración.');
        }

        const dumpArgs = [
            '--format=custom', '--no-owner', '--schema', schema,
            '--host', settings.host, '--port', settings.port,
            '--username', settings.user, '--dbname', settings.database
        ];
        const dumpInvocation = postgresToolInvocation('pg_dump', pgDump, dumpArgs, settings);
        const dump = spawn(dumpInvocation.command, dumpInvocation.args, {
            env: childEnvironment(settings.password),
            cwd: projectRoot,
            stdio: ['ignore', 'pipe', 'inherit'],
            windowsHide: true
        });
        const dumpResult = new Promise((resolve, reject) => {
            dump.once('error', reject);
            dump.once('exit', code => code === 0 ? resolve() : reject(new Error(`pg_dump terminó con código ${code}`)));
        });
        dumpResult.catch(() => {});
        await encryptToFile(dump.stdout, createWriteStream(backupFile, { flags: 'wx', mode: 0o600 }), key);
        await dumpResult;

        const incidentAt = new Date();
        report.punto_recuperacion = snapshotAt.toISOString();
        report.inicio_incidente_simulado = incidentAt.toISOString();
        await applicationDb.close();
        applicationPoolClosed = true;
        await recoveryPool.query(`DROP SCHEMA "${schema}" CASCADE`);
        schemaCreated = false;
        await recoveryPool.query(`CREATE SCHEMA "${schema}"`);
        schemaCreated = true;

        const restoreArgs = [
            '--exit-on-error', '--no-owner', '--schema', schema,
            '--host', settings.host, '--port', settings.port,
            '--username', settings.user, '--dbname', settings.database
        ];
        const restoreInvocation = postgresToolInvocation('pg_restore', pgRestore, restoreArgs, settings);
        await runTool(restoreInvocation.command, restoreInvocation.args, {
            password: settings.password,
            input: output => decryptToStream(createReadStream(backupFile), output, key)
        });

        const portServer = require('node:net').createServer();
        const port = await new Promise((resolve, reject) => {
            portServer.once('error', reject);
            portServer.listen(0, '127.0.0.1', () => resolve(portServer.address().port));
        });
        await new Promise((resolve, reject) => portServer.close(error => error ? reject(error) : resolve()));
        apiChild = spawn(process.execPath, [path.join(projectRoot, 'src', 'server.js')], {
            cwd: projectRoot,
            env: {
                ...process.env,
                DATABASE_URL: connectionString,
                PGOPTIONS: schemaOptions,
                NODE_ENV: 'test',
                PORT: String(port)
            },
            stdio: 'ignore',
            windowsHide: true
        });
        await waitForHealth(`http://127.0.0.1:${port}`, apiChild);
        verificationPool = new Pool({ connectionString, options: schemaOptions });
        const restored = await verificationPool.query(`
            SELECT
                (SELECT committed_at::text FROM recovery_probe WHERE id = $1) AS committed_at,
                (SELECT count(*)::int FROM users WHERE lower(username) = 'admin_test') AS demo_admins,
                (SELECT count(*)::int FROM clients) AS clients,
                (SELECT count(*)::int FROM companies) AS companies
        `, [probeId]);
        const row = restored.rows[0];
        if (!row.committed_at || row.demo_admins !== expected.rows[0].demo_admins ||
            row.clients !== expected.rows[0].clients || row.companies !== expected.rows[0].companies) {
            throw new Error('La restauración terminó, pero la verificación de integridad de datos no coincide.');
        }

        const recoveredAt = new Date();
        const metrics = calculateRecoveryMetrics(snapshotAt, incidentAt, recoveredAt);
        report.resultado = {
            rpo_ms: metrics.rpo_ms,
            rpo_segundos: Number((metrics.rpo_ms / 1000).toFixed(3)),
            rto_ms: metrics.rto_ms,
            rto_segundos: Number((metrics.rto_ms / 1000).toFixed(3)),
            rpo_objetivo_cumplido_en_esta_prueba: metrics.rpo_ms <= 24 * 60 * 60 * 1000,
            rto_objetivo_cumplido_en_esta_prueba: metrics.rto_ms <= 4 * 60 * 60 * 1000,
            verificacion: 'API /api/health UP; registro de recuperación, Administrador, empresas y clientes restaurados.',
            datos_antes: expected.rows[0],
            datos_restaurados: {
                demo_admins: row.demo_admins,
                clients: row.clients,
                companies: row.companies
            }
        };
        report.fin_recuperacion = recoveredAt.toISOString();
        report.estado = report.resultado.rpo_objetivo_cumplido_en_esta_prueba &&
            report.resultado.rto_objetivo_cumplido_en_esta_prueba ? 'APROBADA' : 'REPROBADA';
        console.log(`Prueba de recuperación ${report.estado}: RPO ${report.resultado.rpo_segundos}s / objetivo 24h; RTO ${report.resultado.rto_segundos}s / objetivo 4h.`);
    } catch (error) {
        report.error = error.message;
        throw error;
    } finally {
        if (apiChild && apiChild.exitCode === null) {
            apiChild.kill();
            await waitForExit(apiChild);
        }
        if (verificationPool) await verificationPool.end();
        if (applicationDb && !applicationPoolClosed) await applicationDb.close();
        if (schemaCreated && recoveryPool) await recoveryPool.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
        if (recoveryPool) await recoveryPool.end();
        if (databaseCreated) await adminPool.query(`DROP DATABASE IF EXISTS "${database}"`);
        await adminPool.end();
        await fs.rm(workDir, { recursive: true, force: true });
        report.fecha_fin = new Date().toISOString();
        await fs.mkdir(reportDir, { recursive: true });
        await fs.writeFile(reportFile, `${JSON.stringify(report, null, 2)}\n`);
        console.log(`Reporte RTO/RPO: ${reportFile}`);
    }

    if (report.estado !== 'APROBADA') throw new Error(`La prueba de recuperación terminó en estado ${report.estado}`);
}

if (require.main === module) {
    main().catch(error => {
        console.error('Prueba RTO/RPO fallida:', error.message);
        process.exitCode = 1;
    });
}

module.exports = { assertRecoveryDatabase, calculateRecoveryMetrics, main };
