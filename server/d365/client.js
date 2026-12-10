// D365 Finance & Operations OData client.
// - Entra ID client-credentials token, cached and shared between concurrent requests
// - timeout on every call, retry with back-off on throttling (429) and gateway errors
// - follows @odata.nextLink for large result sets
// - always cross-company, so callers filter on dataAreaId themselves

import { AppError } from '../../shared/errors.js';

const RETRY_STATUS = new Set([429, 502, 503, 504]);
const MAX_RETRY_WAIT_MS = 10_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class D365Error extends AppError {
  constructor(status, message, details) {
    super(status >= 500 ? 502 : status, 'D365_ERROR', message, details);
    this.upstreamStatus = status;
  }
}

export function odataString(value) {
  return `'${String(value).replace(/'/g, "''")}'`;
}

export function buildQuery(params = {}) {
  const parts = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue;
    parts.push(`${k}=${encodeURIComponent(v)}`);
  }
  return parts.join('&');
}

export function createD365Client({ url, tenantId, clientId, clientSecret, timeoutMs = 30000, maxRetries = 3, fetchImpl = fetch, logger }) {
  let token = null;
  let tokenExpiresAt = 0;
  let tokenRequest = null;

  async function fetchToken() {
    let res;
    try {
      res = await fetchImpl(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: clientId,
        client_secret: clientSecret,
        scope: `${url}/.default`,
        }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      logger?.error('token request could not be sent: check the internet connection or proxy of the app server', { error: err.name });
      throw new AppError(502, 'AUTH_UNREACHABLE', 'Could not reach Microsoft sign-in. Please try again later or contact the app administrator.');
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      logger?.error('token request failed: check TENANT_ID, CLIENT_ID and CLIENT_SECRET, and that the client secret has not expired', { status: res.status, error: json.error });
      throw new AppError(502, 'AUTH_UPSTREAM', 'Could not sign in to D365. Please contact the app administrator.');
    }
    token = json.access_token;
    tokenExpiresAt = Date.now() + Number(json.expires_in || 3600) * 1000;
    return token;
  }

  async function getToken(force = false) {
    if (!force && token && Date.now() < tokenExpiresAt - 120_000) return token;
    if (!tokenRequest) tokenRequest = fetchToken().finally(() => (tokenRequest = null));
    return tokenRequest;
  }

  async function request(method, pathOrUrl, { query, body } = {}) {
    const isAbsolute = /^https:\/\//.test(pathOrUrl);
    let target = isAbsolute ? pathOrUrl : `${url}/data/${pathOrUrl}`;
    if (!isAbsolute) {
      const qs = buildQuery({ 'cross-company': 'true', ...query });
      target += `?${qs}`;
    }
    if (!target.startsWith(`${url}/`)) throw new AppError(500, 'BAD_UPSTREAM_URL', 'Unexpected D365 address');

    let refreshedToken = false;
    for (let attempt = 0; ; attempt++) {
      const started = Date.now();
      // Outside the try below: a sign-in failure must not be reported as "D365 not reachable".
      const bearer = await getToken();
      let res;
      try {
        res = await fetchImpl(target, {
          method,
          headers: {
            Authorization: `Bearer ${bearer}`,
            Accept: 'application/json',
            'OData-Version': '4.0',
            ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        // A timeout is not retried: D365 was too slow once already, and retrying would make
        // the user wait several minutes before seeing a clear error.
        const timedOut = err.name === 'TimeoutError';
        const retryable = method === 'GET' && !timedOut && attempt < maxRetries;
        logger?.warn('d365 network error', { method, path: pathOrUrl.split('?')[0], attempt, error: err.name });
        if (retryable) {
          await sleep(500 * 2 ** attempt);
          continue;
        }
        throw new AppError(504, 'D365_UNREACHABLE', timedOut ? 'D365 did not answer in time. The D365 environment may be starting up, stopped or busy.' : 'Could not reach D365. Check that the D365 environment is running and reachable from this computer.');
      }

      logger?.debug('d365 call', { method, path: pathOrUrl.split('?')[0], status: res.status, ms: Date.now() - started });

      if (res.status === 401 && !refreshedToken) {
        refreshedToken = true;
        await getToken(true);
        continue;
      }
      if (RETRY_STATUS.has(res.status)) {
        const retryAfter = Number(res.headers.get('retry-after'));
        const waitMs = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 500 * 2 ** attempt;
        // Only wait when the wait is short; otherwise the user would stare at a spinner.
        if (attempt < maxRetries && waitMs <= MAX_RETRY_WAIT_MS) {
          await sleep(waitMs);
          continue;
        }
        if (res.status === 429 || res.status === 503) {
          logger?.warn('d365 busy', { method, path: pathOrUrl.split('?')[0], status: res.status, retryAfter });
          throw new AppError(
            503,
            'D365_BUSY',
            'D365 is busy right now (resource throttling) and refused the request. Wait a minute and try again.',
          );
        }
      }
      if (!res.ok) {
        const json = await res.json().catch(() => null);
        const message = json?.error?.innererror?.message || json?.error?.message || `D365 returned ${res.status}`;
        throw new D365Error(res.status, message);
      }
      if (res.status === 204) return null;
      return res.json();
    }
  }

  return {
    /** One page: { value, count } */
    async getPage(entity, query) {
      const json = await request('GET', entity, { query });
      return { value: json?.value ?? [], count: json?.['@odata.count'] };
    },

    /** Every page, following @odata.nextLink (capped so a bad filter cannot pull millions of rows). */
    async getAll(entity, query, { maxRows = 20000 } = {}) {
      let json = await request('GET', entity, { query });
      const rows = [...(json?.value ?? [])];
      while (json?.['@odata.nextLink'] && rows.length < maxRows) {
        json = await request('GET', json['@odata.nextLink']);
        rows.push(...(json?.value ?? []));
      }
      return rows.slice(0, maxRows);
    },

    async post(entity, body) {
      return request('POST', entity, { body });
    },
  };
}
