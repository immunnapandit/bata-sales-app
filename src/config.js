// Browser settings (Vite env). Secrets never go here: everything in VITE_* ends up in the bundle.
const env = import.meta.env;

export const config = {
  apiBase: env.VITE_API_BASE || '/api',
  /** easyauth: sign-in handled by Azure App Service; dev: the local server signs everyone in as DEV_USER. */
  authMode: env.VITE_AUTH_MODE || 'easyauth',
  company: env.VITE_COMPANY || '500',
  workspace: env.VITE_WORKSPACE || 'BATA',
  environmentLabel: env.VITE_ENV_LABEL || '',
  requestTimeoutMs: 60_000,
  planAssortmentPageSize: 100,
  features: {
    // Off until the Cancel Line Group action exists in D365 (the server answers 501 until then).
    cancelLineGroup: env.VITE_FEATURE_CANCEL_LINE_GROUP === 'true',
    // Off until the discount details entity is ready in D365.
    discounts: env.VITE_FEATURE_DISCOUNTS === 'true',
  },
  version: typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev',
};
