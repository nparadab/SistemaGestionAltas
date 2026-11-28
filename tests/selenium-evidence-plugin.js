const fs = require('node:fs/promises');
const path = require('node:path');

module.exports = {
    commands: {
        captureEvidence: {
            name: 'captureEvidence',
            description: 'Saves a screenshot of the current Selenium browser state.',
            target: {
                name: 'filename',
                description: 'PNG filename to save in the current run evidence directory.'
            },
            async execute(command, executor) {
                const evidenceDir = process.env.SELENIUM_EVIDENCE_DIR;
                const filename = path.basename(command.target || '');
                if (!evidenceDir || !filename || !filename.toLowerCase().endsWith('.png')) {
                    throw new Error('Selenium evidence directory and a .png filename are required.');
                }

                const screenshot = await executor.driver.takeScreenshot();
                await fs.writeFile(path.join(evidenceDir, filename), screenshot, 'base64');
            }
        }
    }
};
