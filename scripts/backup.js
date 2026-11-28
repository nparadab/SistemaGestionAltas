require('dotenv').config();

const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createWriteStream, createReadStream } = require('node:fs');
const { databaseSettings } = require('./postgres-connection');
const { encryptToFile, parseKey } = require('./backup-crypto');
const { resolvePostgresTool, trustedChildPath } = require('./postgres-tools');

async function main() {
    const settings = databaseSettings(process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL || '');
    const key = parseKey(process.env.BACKUP_ENCRYPTION_KEY);
    const backupDir = path.resolve(process.env.BACKUP_DIR || path.join(__dirname, '..', 'backups'));
    await fs.mkdir(backupDir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
    const file = path.join(backupDir, `atlas-${stamp}.dump.enc`);
    const child = spawn(resolvePostgresTool('pg_dump'), [
        '--format=custom', '--no-owner', '--host', settings.host, '--port', settings.port,
        '--username', settings.user, '--dbname', settings.database
    ], {
        env: {
            SystemRoot: process.env.SystemRoot,
            PATH: trustedChildPath(),
            PGPASSWORD: settings.password
        },
        stdio: ['ignore', 'pipe', 'inherit'],
        windowsHide: true
    });
    const processResult = new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', resolve);
    });
    processResult.catch(() => {});
    try {
        await encryptToFile(child.stdout, createWriteStream(file, { flags: 'wx', mode: 0o600 }), key);
        const code = await processResult;
        if (code !== 0) throw new Error(`pg_dump terminó con código ${code}`);
    } catch (error) {
        child.kill();
        await processResult.catch(() => {});
        await fs.rm(file, { force: true });
        throw error;
    }

    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    for (const entry of await fs.readdir(backupDir, { withFileTypes: true })) {
        if (!entry.isFile() || !/^atlas-\d{8}T\d{6}Z\.dump\.enc$/.test(entry.name) || entry.name === path.basename(file)) continue;
        const candidate = path.join(backupDir, entry.name);
        const info = await fs.stat(candidate);
        if (info.mtimeMs < cutoff) await fs.unlink(candidate);
    }
    console.log(`Respaldo creado: ${file}`);
}

main().catch(error => {
    console.error('Respaldo PostgreSQL fallido:', error);
    process.exitCode = 1;
});
