const test = require('node:test');
const assert = require('node:assert/strict');
const { PassThrough, Readable } = require('node:stream');
const { encryptToFile, decryptToStream, parseKey } = require('../scripts/backup-crypto');

async function collect(stream) {
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    return Buffer.concat(chunks);
}

test('encrypts and authenticates a PostgreSQL archive stream', async () => {
    const key = Buffer.alloc(32, 7);
    const plaintext = Buffer.from('database backup data');
    const encryptedOutput = new PassThrough();
    const encryptedResult = collect(encryptedOutput);
    await encryptToFile(Readable.from([plaintext]), encryptedOutput, key);
    const ciphertext = await encryptedResult;
    assert.notEqual(ciphertext.toString(), plaintext.toString());

    const decryptedOutput = new PassThrough();
    const decryptedResult = collect(decryptedOutput);
    await decryptToStream(Readable.from([ciphertext]), decryptedOutput, key);
    assert.deepEqual(await decryptedResult, plaintext);
});

test('rejects invalid keys and modified backup data', async () => {
    assert.throws(() => parseKey('not-a-key'), /32 bytes/);
    const key = Buffer.alloc(32, 5);
    const encryptedOutput = new PassThrough();
    const encryptedResult = collect(encryptedOutput);
    await encryptToFile(Readable.from([Buffer.from('integrity')]), encryptedOutput, key);
    const ciphertext = await encryptedResult;
    ciphertext[ciphertext.length - 1] ^= 0xff;
    await assert.rejects(
        decryptToStream(Readable.from([ciphertext]), new PassThrough(), key)
    );
});
