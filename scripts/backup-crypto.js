const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');

const MAGIC = Buffer.from('ATLASBK1');
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

function parseKey(value) {
    const key = Buffer.from(value || '', 'base64');
    if (key.length !== 32) throw new Error('BACKUP_ENCRYPTION_KEY debe ser una clave Base64 de 32 bytes');
    return key;
}

async function* encrypted(input, key) {
    const iv = crypto.randomBytes(IV_LENGTH);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    yield Buffer.concat([MAGIC, iv]);
    for await (const chunk of input) yield cipher.update(chunk);
    yield cipher.final();
    yield cipher.getAuthTag();
}

async function* decrypted(input, key) {
    let pending = Buffer.alloc(0);
    let decipher;
    for await (const chunk of input) {
        pending = Buffer.concat([pending, chunk]);
        if (!decipher && pending.length >= MAGIC.length + IV_LENGTH) {
            if (!pending.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('Formato de respaldo desconocido');
            const iv = pending.subarray(MAGIC.length, MAGIC.length + IV_LENGTH);
            decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
            pending = pending.subarray(MAGIC.length + IV_LENGTH);
        }
        if (decipher && pending.length > TAG_LENGTH) {
            const dataEnd = pending.length - TAG_LENGTH;
            yield decipher.update(pending.subarray(0, dataEnd));
            pending = pending.subarray(dataEnd);
        }
    }
    if (!decipher || pending.length !== TAG_LENGTH) throw new Error('Respaldo incompleto o corrupto');
    decipher.setAuthTag(pending);
    yield decipher.final();
}

async function encryptToFile(input, output, key) {
    await pipeline(Readable.from(encrypted(input, key)), output);
}

async function decryptToStream(input, output, key) {
    await pipeline(Readable.from(decrypted(input, key)), output);
}

module.exports = { parseKey, encryptToFile, decryptToStream };
