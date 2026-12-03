import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { readFileSync } from 'node:fs';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

// Browser defaults per build mode. A value already set in the environment (e.g. by CI) wins.
const MODE_DEFAULTS = {
  production: { VITE_AUTH_MODE: 'easyauth', VITE_ENV_LABEL: 'SIT' },
  preview: { VITE_DEMO_MODE: 'true', VITE_AUTH_MODE: 'demo', VITE_ENV_LABEL: '' },
};

// npm run build          -> dist/ (served by server/index.js together with /api)
// npm run build:preview  -> dist-preview/index.html: one self-contained file in demo mode
export default defineConfig(({ mode }) => {
  const preview = mode === 'preview';
  for (const [key, value] of Object.entries(MODE_DEFAULTS[mode] ?? {})) process.env[key] ??= value;
  return {
    plugins: preview ? [react(), viteSingleFile()] : [react()],
    define: { __APP_VERSION__: JSON.stringify(version) },
    build: {
      outDir: preview ? 'dist-preview' : 'dist',
      sourcemap: preview ? false : 'hidden',
      chunkSizeWarningLimit: 600,
      ...(preview ? { assetsInlineLimit: 100_000_000 } : {}),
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
