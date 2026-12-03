// Browser settings (Vite env). Secrets never go here: everything in VITE_* ends up in the bundle.
const env = import.meta.env;

export const config = {
  /** Demo mode: the whole app runs in the browser on sample data (used for the preview build). */
  demoMode: env.VITE_DEMO_MODE === 'true',
  apiBase: env.VITE_API_BASE || '/api',
  /** easyauth: sign-in handled by Azure App Service; dev: the local server signs everyone in as DEV_USER. */
  authMode: env.VITE_AUTH_MODE || 'easyauth',
  company: env.VITE_COMPANY || '500',
  workspace: env.VITE_WORKSPACE || 'BATA',
  environmentLabel: env.VITE_ENV_LABEL || '',
  requestTimeoutMs: 45_000,
  planAssortmentPageSize: 100,
  features: {
    // Manager mentioned the Cancel Line Group action – confirm before go-live.
    cancelLineGroup: env.VITE_FEATURE_CANCEL_LINE_GROUP !== 'false',
  },
  version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev',
};
