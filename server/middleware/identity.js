// Works out who is calling. The browser never says who the user is.
//
// easyauth: Azure App Service built-in authentication signs the user in and adds
//           X-MS-CLIENT-PRINCIPAL(-NAME) headers. App Service strips these headers from
//           incoming requests, so they can only come from the platform. Only use this
//           mode when Easy Auth is ON and set to "require authentication".
// dev:      local development – everyone is DEV_USER. Refused in production.

import { unauthorized } from '../../shared/errors.js';

function decodePrincipal(header) {
  try {
    const json = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
    const claims = Array.isArray(json.claims) ? json.claims : [];
    const find = (...types) => claims.find((c) => types.includes(c.typ))?.val;
    return {
      name: find('name'),
      email: find('preferred_username', 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress', 'email'),
    };
  } catch {
    return {};
  }
}

const titleFromEmail = (email) =>
  email
    .split('@')[0]
    .split(/[._-]/)
    .filter(Boolean)
    .map((p) => p[0].toUpperCase() + p.slice(1))
    .join(' ');

export function identity({ authMode, devUser }) {
  return (req, _res, next) => {
    if (authMode === 'dev') {
      req.user = { email: devUser, name: titleFromEmail(devUser) };
      return next();
    }
    const principalName = req.get('x-ms-client-principal-name');
    if (!principalName) return next(unauthorized());
    const extra = req.get('x-ms-client-principal') ? decodePrincipal(req.get('x-ms-client-principal')) : {};
    const email = String(extra.email || principalName).toLowerCase();
    req.user = { email, name: extra.name || email };
    return next();
  };
}
