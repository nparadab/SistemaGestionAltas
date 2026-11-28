async function runSonarQubeScan() {
    const serverUrl = process.env.SONAR_HOST_URL;
    const token = process.env.SONAR_TOKEN;

    if (!serverUrl || !token) {
        throw new Error('Configura SONAR_HOST_URL y SONAR_TOKEN para ejecutar un análisis real.');
    }

    const { scan } = await import('sonarqube-scanner');
    await scan({
        serverUrl,
        token,
        options: {
            'sonar.projectKey': 'sistema-atlas-crealab',
            'sonar.projectName': 'Sistema de Gestión Atlas',
            'sonar.sources': 'src,frontend/src,scripts',
            'sonar.tests': 'tests',
            'sonar.exclusions': 'node_modules/**,uploads/**,uploads-private/**,backups/**,frontend/dist/**,tests/selenium-results/**',
            'sonar.scm.disabled': 'true',
            'sonar.qualitygate.wait': 'true'
        }
    });
}

if (require.main === module) {
    runSonarQubeScan().catch(error => {
        console.error(`Análisis SonarQube no ejecutado: ${error.message}`);
        process.exitCode = 1;
    });
}

module.exports = { runSonarQubeScan };
