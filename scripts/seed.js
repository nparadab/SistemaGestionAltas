require('dotenv').config();

const db = require('../src/db');

async function main() {
    if (process.env.NODE_ENV === 'production') {
        throw new Error('No se permiten cuentas de demostración en producción');
    }
    try {
        await db.initialize();
        await db.seedDemo();
        console.log('Datos de demostración locales creados.');
        console.log('Credenciales solo para entorno local: admin_test / Pass1234!#2026');
    } finally {
        await db.close();
    }
}

main().catch(error => {
    console.error('No se pudieron crear datos de demostración:', error);
    process.exitCode = 1;
});
