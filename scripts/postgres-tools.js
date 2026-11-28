const fs = require('node:fs');
const path = require('node:path');

const toolNames = new Set(['pg_dump', 'pg_restore']);

function isExecutableFile(file) {
    try {
        return fs.statSync(file).isFile();
    } catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false;
        throw error;
    }
}

function candidatePaths(tool, platform = process.platform, env = process.env) {
    const executable = platform === 'win32' ? `${tool}.exe` : tool;
    const configured = env[tool === 'pg_dump' ? 'PG_DUMP_PATH' : 'PG_RESTORE_PATH'];
    if (configured) {
        if (!path.isAbsolute(configured)) {
            throw new Error(`${tool === 'pg_dump' ? 'PG_DUMP_PATH' : 'PG_RESTORE_PATH'} debe ser una ruta absoluta`);
        }
        return [configured];
    }

    if (platform === 'win32') {
        const programFiles = env.ProgramFiles || 'C:\\Program Files';
        const root = path.join(programFiles, 'PostgreSQL');
        if (!fs.existsSync(root)) return [];
        return fs.readdirSync(root, { withFileTypes: true })
            .filter(entry => entry.isDirectory() && /^\d+(?:\.\d+)*$/.test(entry.name))
            .map(entry => path.join(root, entry.name, 'bin', executable));
    }

    const directories = platform === 'darwin'
        ? ['/usr/bin', '/bin', '/usr/local/bin', '/opt/homebrew/bin']
        : ['/usr/bin', '/bin', '/usr/local/bin'];
    return directories.map(directory => path.join(directory, executable));
}

function resolvePostgresTool(tool, options = {}) {
    if (!toolNames.has(tool)) throw new Error(`Herramienta PostgreSQL no permitida: ${tool}`);
    const candidates = candidatePaths(tool, options.platform, options.env);
    const resolved = candidates.find(isExecutableFile);
    if (resolved) return resolved;

    const setting = tool === 'pg_dump' ? 'PG_DUMP_PATH' : 'PG_RESTORE_PATH';
    throw new Error(`No se encontró ${tool}; instala PostgreSQL Client Tools o configura ${setting} con una ruta absoluta`);
}

function trustedChildPath(platform = process.platform, env = process.env) {
    if (platform === 'win32') {
        const windows = env.SystemRoot || 'C:\\Windows';
        return [path.join(windows, 'System32'), windows].join(path.delimiter);
    }
    return platform === 'darwin'
        ? '/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin'
        : '/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin';
}

module.exports = { resolvePostgresTool, trustedChildPath };
