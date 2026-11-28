require('dotenv').config();

const fs = require('node:fs/promises');
const path = require('node:path');
const { Pool } = require('pg');

async function main() {
    const connectionString = process.env.MIGRATION_DATABASE_URL || process.env.DATABASE_URL;
    if (!connectionString) throw new Error('Configura MIGRATION_DATABASE_URL para ejecutar migraciones');
    const migrationPool = new Pool({ connectionString });
    try {
        const schema = await fs.readFile(path.join(__dirname, '..', 'database', 'schema.sql'), 'utf8');
        await migrationPool.query(schema);
        console.log('Esquema PostgreSQL de Atlas actualizado.');
    } finally {
        await migrationPool.end();
    }
}

main().catch(error => {
    console.error('No se pudo aplicar el esquema PostgreSQL:', error);
    process.exitCode = 1;
});
