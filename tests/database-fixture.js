require('dotenv').config();

const crypto = require('node:crypto');
const { Pool } = require('pg');

async function createDatabaseFixture() {
    const testDatabaseUrl = process.env.TEST_DATABASE_URL || process.env.DATABASE_URL;
    if (!testDatabaseUrl) {
        throw new Error('Configura DATABASE_URL con un PostgreSQL de pruebas antes de ejecutar la suite');
    }

    const schema = `atlas_test_${process.pid}_${crypto.randomBytes(5).toString('hex')}`;
    const adminPool = new Pool({ connectionString: testDatabaseUrl });
    await adminPool.query(`CREATE SCHEMA "${schema}"`);
    process.env.DATABASE_URL = testDatabaseUrl;
    process.env.PGOPTIONS = `-c search_path=${schema}`;
    process.env.NODE_ENV = 'test';
    process.env.JWT_SECRET = crypto.randomBytes(48).toString('hex');
    const app = require('../src/server');
    const db = require('../src/db');
    try {
        await app.locals.ready;
        await db.seedDemo();
    } catch (error) {
        await db.close();
        await adminPool.query(`DROP SCHEMA "${schema}" CASCADE`);
        await adminPool.end();
        throw error;
    }

    return {
        app,
        db,
        async close() {
            await db.close();
            await adminPool.query(`DROP SCHEMA "${schema}" CASCADE`);
            await adminPool.end();
        }
    };
}

module.exports = { createDatabaseFixture };
