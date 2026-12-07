import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { readFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

// Browser defaults per build mode. A value already set in the environment (e.g. by CI) wins.
const MODE_DEFAULTS = {
  production: { VITE_AUTH_MODE: 'easyauth', VITE_ENV_LABEL: 'SIT' },
};

// npm run build -> dist/ (served by server/index.js together with /api)
export default defineConfig(({ mode }) => {
  for (const [key, value] of Object.entries(MODE_DEFAULTS[mode] ?? {})) process.env[key] ??= value;
  return {
    plugins: [react()],
    define: { __APP_VERSION__: JSON.stringify(version) },
    build: {
      outDir: 'dist',
      sourcemap: 'hidden',
      chunkSizeWarningLimit: 600,
    },
    server: {
      port: 5173,
      proxy: { '/api': 'http://localhost:3001' },
    },
    test: {
      environment: 'node',
      include: ['tests/**/*.test.js'],
    },
  };
});
