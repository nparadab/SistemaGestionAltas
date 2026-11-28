const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');

const root = path.join(__dirname, '..');
process.env.NODE_ENV = 'test';

const sideRunnerRoot = path.join(root, 'node_modules', 'selenium-side-runner');
const jestEntry = path.join(root, 'node_modules', 'jest', 'bin', 'jest.js');
const sideFile = path.join(__dirname, 'atlas-ui.side');
const outputDir = path.join(__dirname, 'selenium-results');
const failureScreenshots = path.join(outputDir, 'failures');
const { createDatabaseFixture } = require('./database-fixture');
const headless = !['0', 'false', 'no'].includes((process.env.SELENIUM_HEADLESS || 'true').toLowerCase());
let currentStage = 'preparación del entorno';

async function reservePort() {
    const probe = net.createServer();
    await new Promise((resolve, reject) => {
        probe.once('error', reject);
        probe.listen(0, '127.0.0.1', resolve);
    });
    const { port } = probe.address();
    await new Promise((resolve, reject) => {
        probe.close(error => error ? reject(error) : resolve());
    });
    return port;
}

async function run() {
    let server;
    let fixture;
    let runtimeSideFile;
    try {
        if (!fs.existsSync(jestEntry) || !fs.existsSync(path.join(sideRunnerRoot, 'dist', 'main.test.js'))) {
            throw new Error('No se encontró Selenium IDE Runner. Ejecuta npm install.');
        }

        fs.mkdirSync(failureScreenshots, { recursive: true });
        const port = await reservePort();
        process.env.PORT = String(port);
        process.env.CORS_ORIGIN = `http://127.0.0.1:${port}`;
        fixture = await createDatabaseFixture();
        server = await new Promise((resolve, reject) => {
            const instance = fixture.app.listen(port, '127.0.0.1', () => resolve(instance));
            instance.once('error', reject);
        });

        currentStage = 'ejecución Selenium IDE';
        const baseUrl = `http://127.0.0.1:${port}`;
        const runTimestamp = new Date().toISOString().replace(/:/g, '-');
        const outputFile = path.join(outputDir, `results-${runTimestamp}.json`);
        const evidenceDir = path.join(outputDir, `evidence-${runTimestamp}`);
        fs.mkdirSync(evidenceDir, { recursive: true });
        const runtimeProject = JSON.parse(fs.readFileSync(sideFile, 'utf8'));
        runtimeProject.plugins = [path.join(__dirname, 'selenium-evidence-plugin.js')];
        runtimeSideFile = path.join(outputDir, `.atlas-ui-runtime-${process.pid}.side`);
        fs.writeFileSync(runtimeSideFile, JSON.stringify(runtimeProject));
        const chromeArgs = ['--no-sandbox', '--disable-dev-shm-usage'];
        if (headless) chromeArgs.unshift('headless');
        const configuration = {
            baseUrl,
            capabilities: {
                browserName: 'chrome',
                'goog:chromeOptions': {
                    args: chromeArgs
                }
            },
            debug: false,
            debugConnectionMode: false,
            filter: '.*',
            jestTimeout: 60000,
            maxWorkers: 1,
            path: path.join(sideRunnerRoot, '..'),
            projects: [runtimeSideFile],
            retries: 0,
            runId: crypto.randomBytes(16).toString('hex'),
            screenshotFailureDirectory: failureScreenshots,
            server: '',
            timeout: 5000
        };
        const args = [
            jestEntry,
            `--config=${path.join(sideRunnerRoot, 'runner.jest.config.js')}`,
            '--maxConcurrency=1',
            '--json',
            `--outputFile=${outputFile}`,
            '--forceExit',
            '--runTestsByPath',
            path.join(sideRunnerRoot, 'dist', 'main.test.js')
        ];

        console.log(`Selenium IDE UI suite: ${sideFile}`);
        console.log(`Atlas de prueba: ${baseUrl}`);
        console.log(`Chrome: ${headless ? 'headless' : 'visible'}`);
        const exitCode = await new Promise((resolve, reject) => {
            const runner = spawn(process.execPath, args, {
                cwd: root,
                env: {
                    ...process.env,
                    SELENIUM_EVIDENCE_DIR: evidenceDir,
                    SE_CONFIGURATION: JSON.stringify(configuration)
                },
                stdio: 'inherit',
                windowsHide: true
            });
            runner.once('error', reject);
            runner.once('exit', (code, signal) => {
                if (signal) reject(new Error(`Selenium IDE Runner terminó por señal ${signal}`));
                else resolve(code);
            });
        });

        if (exitCode !== 0) {
            throw new Error(`Selenium IDE Runner terminó con código ${exitCode}`);
        }
        fs.writeFileSync(path.join(outputDir, 'latest-status.json'), `${JSON.stringify({
            fecha: new Date().toISOString(),
            estado: 'COMPLETADA',
            reporte: path.basename(outputFile),
            navegador: headless ? 'Chrome headless' : 'Chrome visible',
            evidencias: path.relative(outputDir, evidenceDir)
        }, null, 2)}\n`);
        console.log(`Resultados y capturas de fallos: ${outputDir}`);
    } finally {
        if (runtimeSideFile && fs.existsSync(runtimeSideFile)) fs.unlinkSync(runtimeSideFile);
        if (server) {
            await new Promise((resolve, reject) => {
                server.close(error => error ? reject(error) : resolve());
            });
        }
        if (fixture) await fixture.close();
    }
}

run().catch(error => {
    console.error(`No se pudo completar la suite Selenium IDE: ${error.message}`);
    fs.mkdirSync(outputDir, { recursive: true });
    fs.writeFileSync(path.join(outputDir, 'latest-status.json'), `${JSON.stringify({
        fecha: new Date().toISOString(),
        estado: currentStage === 'preparación del entorno' ? 'BLOQUEADA' : 'FALLIDA',
        etapa: currentStage,
        motivo: error.message
    }, null, 2)}\n`);
    process.exitCode = 1;
});
