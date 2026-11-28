require('dotenv').config();

const fs = require('node:fs/promises');
const { createReadStream } = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { databaseSettings } = require('./postgres-connection');
const { decryptToStream, parseKey } = require('./backup-crypto');
const { resolvePostgresTool, trustedChildPath } = require('./postgres-tools');

async function main() {
    if (process.env.CONFIRM_DATABASE_RESTORE !== 'YES') {
        throw new Error('La restauración reemplaza objetos de la base destino. Define CONFIRM_DATABASE_RESTORE=YES tras verificar el destino.');
    }
    const backupDir = path.resolve(process.env.BACKUP_DIR || path.join(__dirname, '..', 'backups'));
    const file = path.resolve(process.env.RESTORE_FILE || '');
    if (path.dirname(file) !== backupDir || !/^atlas-\d{8}T\d{6}Z\.dump\.enc$/.test(path.basename(file))) {
        throw new Error('RESTORE_FILE debe ser un respaldo atlas-<timestamp>.dump dentro de BACKUP_DIR');
    }
    const fileInfo = await fs.lstat(file);
    if (!fileInfo.isFile() || fileInfo.isSymbolicLink()) throw new Error('El respaldo debe ser un archivo regular');
    const key = parseKey(process.env.BACKUP_ENCRYPTION_KEY);
    const settings = databaseSettings(process.env.MIGRATION_DATABASE_URL || '');
    const child = spawn(resolvePostgresTool('pg_restore'), [
        '--clean', '--if-exists', '--no-owner', '--host', settings.host, '--port', settings.port,
        '--username', settings.user, '--dbname', settings.database, '-'
    ], {
        env: {
            SystemRoot: process.env.SystemRoot,
            PATH: trustedChildPath(),
            PGPASSWORD: settings.password
        },
        stdio: ['pipe', 'inherit', 'inherit'],
        windowsHide: true
    });
    const processResult = new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', resolve);
    });
    processResult.catch(() => {});
    try {
        await decryptToStream(createReadStream(file), child.stdin, key);
        const code = await processResult;
        if (code !== 0) throw new Error(`pg_restore terminó con código ${code}`);
    } catch (error) {
        child.kill();
        await processResult.catch(() => {});
        throw error;
    }
    console.log(`Base de datos restaurada desde: ${file}`);
}

main().catch(error => {
    console.error('Restauración PostgreSQL fallida:', error);
    process.exitCode = 1;
});
