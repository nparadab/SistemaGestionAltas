const assert = require('node:assert/strict');
const test = require('node:test');
const { assertRecoveryDatabase, calculateRecoveryMetrics } = require('../scripts/recovery-test');

test('recovery drill accepts only a dedicated non-production test database', () => {
    assert.doesNotThrow(() => assertRecoveryDatabase('atlas_test'));
    assert.doesNotThrow(() => assertRecoveryDatabase('atlas_recovery'));
    assert.throws(() => assertRecoveryDatabase('atlas'), /base dedicada de pruebas/);
    assert.throws(() => assertRecoveryDatabase('atlas_production_test'), /base dedicada de pruebas/);
});

test('calculates RPO and RTO from ordered timestamps', () => {
    const result = calculateRecoveryMetrics(
        '2026-11-28T10:00:00.000Z',
        '2026-11-28T10:05:00.000Z',
        '2026-11-28T10:25:00.000Z'
    );
    assert.deepEqual(result, { rpo_ms: 300000, rto_ms: 1200000 });
});

test('rejects invalid or out-of-order recovery timestamps', () => {
    assert.throws(() => calculateRecoveryMetrics('invalid', '2026-11-28T10:05:00Z', '2026-11-28T10:25:00Z'), /marcas de tiempo/);
    assert.throws(() => calculateRecoveryMetrics('2026-11-28T10:05:00Z', '2026-11-28T10:00:00Z', '2026-11-28T10:25:00Z'), /marcas de tiempo/);
    assert.throws(() => calculateRecoveryMetrics('2026-11-28T10:00:00Z', '2026-11-28T10:25:00Z', '2026-11-28T10:05:00Z'), /marcas de tiempo/);
});
