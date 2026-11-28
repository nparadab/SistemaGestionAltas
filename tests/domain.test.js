const test = require('node:test');
const assert = require('node:assert/strict');
const { contractStatus, normalizeRut, validDate, validRut } = require('../src/domain');

test('validates Chilean RUT check digits and accepted formatting', () => {
    assert.equal(validRut('12.345.678-5'), true);
    assert.equal(validRut('12345678-5'), true);
    assert.equal(validRut('12.345.678-4'), false);
    assert.equal(validRut('abc'), false);
    assert.equal(normalizeRut('12.345.678-5'), '12345678-5');
    assert.equal(normalizeRut('12.345.678-4'), null);
});

test('rejects impossible dates rather than normalizing them', () => {
    assert.equal(validDate('2024-02-29'), true);
    assert.equal(validDate('2025-02-29'), false);
    assert.equal(validDate('2026-13-01'), false);
    assert.equal(validDate('01-02-2026'), false);
});

test('contract status observes start, 30-day expiry boundary, and end date', () => {
    const today = new Date('2026-06-15T12:00:00Z');
    assert.equal(contractStatus('2026-06-16', '2026-12-31', today), 'programado');
    assert.equal(contractStatus('2026-06-15', '2026-07-15', today), 'por_vencer');
    assert.equal(contractStatus('2026-06-15', '2026-07-16', today), 'activo');
    assert.equal(contractStatus('2026-01-01', '2026-06-14', today), 'expirado');
});
