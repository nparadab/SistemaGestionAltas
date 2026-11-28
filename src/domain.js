function normalizeRut(value) {
    const normalized = String(value || '').replace(/[.\s-]/g, '').toUpperCase();
    if (!/^\d{7,8}[0-9K]$/.test(normalized)) return null;
    const body = normalized.slice(0, -1);
    let factor = 2;
    let sum = 0;
    for (let index = body.length - 1; index >= 0; index--) {
        sum += Number(body[index]) * factor;
        factor = factor === 7 ? 2 : factor + 1;
    }
    const digit = 11 - (sum % 11);
    const expected = digit === 11 ? '0' : digit === 10 ? 'K' : String(digit);
    return normalized.endsWith(expected) ? `${body}-${expected}` : null;
}

function validRut(value) {
    return normalizeRut(value) !== null;
}

function validDate(value) {
    return typeof value === 'string' &&
        /^\d{4}-\d{2}-\d{2}$/.test(value) &&
        !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
        new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

function contractStatus(startDate, endDate, today = new Date()) {
    const todayDate = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
    const start = new Date(`${startDate}T00:00:00Z`);
    const end = new Date(`${endDate}T00:00:00Z`);
    if (todayDate < start) return 'programado';
    const daysLeft = Math.floor((end - todayDate) / 86400000);
    if (daysLeft < 0) return 'expirado';
    if (daysLeft <= 30) return 'por_vencer';
    return 'activo';
}

module.exports = { validRut, normalizeRut, validDate, contractStatus };
