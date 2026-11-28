const { defineConfig } = require('vite');

module.exports = defineConfig({
    root: 'frontend',
    server: {
        proxy: {
            '/api': 'http://127.0.0.1:3000'
        }
    },
    build: {
        outDir: 'dist',
        emptyOutDir: true
    }
});
