const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { resolvePostgresTool, trustedChildPath } = require('../scripts/postgres-tools');

test('requires absolute configured PostgreSQL client tool paths', () => {
    assert.throws(
        () => resolvePostgresTool('pg_dump', { env: { PG_DUMP_PATH: 'pg_dump' } }),
        /PG_DUMP_PATH debe ser una ruta absoluta/
    );
});

test('resolves only existing configured client tool files', () => {
    assert.equal(
        resolvePostgresTool('pg_dump', { env: { PG_DUMP_PATH: process.execPath } }),
        process.execPath
    );
    assert.throws(
        () => resolvePostgresTool('pg_restore', { env: { PG_RESTORE_PATH: path.join(os.tmpdir(), 'missing-pg-restore') } }),
        /No se encontró pg_restore/
    );
});

test('restricts child process PATH to trusted system directories', () => {
    const childPath = trustedChildPath('linux', { PATH: '/attacker/writable/bin' });
    assert.equal(childPath.includes('/attacker/writable/bin'), false);
    assert.match(childPath, /^\/usr\/bin:/);
});

test('accepts only supported PostgreSQL client tools', () => {
    assert.throws(() => resolvePostgresTool('psql'), /Herramienta PostgreSQL no permitida/);
});
