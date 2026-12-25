// D365 Finance & Operations OData client.
// - Entra ID client-credentials token, cached and shared between concurrent requests
// - timeout on every call, retry with back-off on throttling (429) and gateway errors
// - follows @odata.nextLink for large result sets
// - always cross-company, so callers filter on dataAreaId themselves
// - OData $batch for bulk inserts: many records in one HTTP request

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

/**
 * Shortens a D365 validation message to the part a user can act on:
 * "Write failed for table row of type 'X'. Infolog: Warning: Item 9 does not exist.; Warning: validateWrite failed on data source 'Y'."
 * -> "Item 9 does not exist."
 */
export function tidyD365Message(message) {
  const s = String(message ?? '');
  const parts = s
    .replace(/^Write failed for table row of type '[^']*'\.\s*(Infolog:\s*)?/i, '')
    .split(/;\s*/)
    .map((p) => p.replace(/^(Warning|Error|Info):\s*/i, '').trim())
    .filter((p) => p && !/^(validateWrite|validateField) failed/i.test(p));
  return parts.length ? parts.join(' ').replace(/\.\s*\./g, '.') : s;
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

let batchSeq = 0;
const newBoundary = (kind) => `${kind}_${Date.now().toString(36)}_${(batchSeq++).toString(36)}`;

/**
 * Builds an OData $batch body that POSTs records to `targetUrl`.
 * `groups` is a list of record lists: each group is one changeset, which D365 saves all
 * together or not at all. (One group = one sales order, so a bad line fails its whole order.)
 */
export function buildBatchBody(targetUrl, groups) {
  const batch = newBoundary('batch');
  const lines = [];
  let contentId = 0;
  for (const group of groups) {
    const changeset = newBoundary('changeset');
    lines.push(`--${batch}`, `Content-Type: multipart/mixed; boundary=${changeset}`, '');
    for (const record of group) {
      lines.push(
        `--${changeset}`,
        'Content-Type: application/http',
        'Content-Transfer-Encoding: binary',
        `Content-ID: ${++contentId}`,
        '',
        `POST ${targetUrl} HTTP/1.1`,
        'Content-Type: application/json; type=entry',
        'Accept: application/json',
        '',
        JSON.stringify(record),
      );
    }
    lines.push(`--${changeset}--`);
  }
  lines.push(`--${batch}--`, '');
  return { body: lines.join('\r\n'), contentType: `multipart/mixed; boundary=${batch}` };
}

function readHttpParts(text) {
  // Every response for one request holds one "HTTP/1.1 <status>" line, its headers, then the body.
  const out = [];
  for (const part of String(text).split(/\r?\n--[^\r\n]*/)) {
    const statusMatch = part.match(/HTTP\/1\.1 (\d{3})[^\r\n]*/);
    if (!statusMatch) continue;
    const idMatch = part.slice(0, statusMatch.index).match(/Content-ID:\s*(\d+)/i);
    const after = part.slice(statusMatch.index + statusMatch[0].length);
    const blank = after.search(/\r?\n\r?\n/);
    const raw = blank >= 0 ? after.slice(blank).trim() : '';
    let body = null;
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        body = { error: { message: raw.slice(0, 500) } };
      }
    }
    out.push({ status: Number(statusMatch[1]), body, contentId: idMatch ? Number(idMatch[1]) : null });
  }
  return out;
}

/**
 * Reads a $batch response into one result list per group, in request order:
 * [[{ status, body }, ...], ...]. A failed changeset comes back as a single error,
 * which is given to every record of that group.
 */
export function parseBatchResponse(text, groupSizes) {
  const str = String(text);
  const firstLine = str.trimStart().split(/\r?\n/)[0] ?? '';
  const top = firstLine.startsWith('--') ? firstLine.replace(/--$/, '') : null;
  // One top-level part per changeset, in the order the changesets were sent.
  const topParts = top ? str.split(new RegExp(`(?:^|\\r?\\n)${top.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:--)?`)).filter((p) => /HTTP\/1\.1 \d{3}/.test(p)) : [str];
  const results = [];
  let firstId = 1;
  groupSizes.forEach((size, g) => {
    const parts = readHttpParts(topParts[g] ?? '');
    let group;
    if (parts.length === 1 && size > 1 && parts[0].status >= 300) {
      group = Array.from({ length: size }, () => parts[0]);
    } else {
      group = new Array(size).fill(null);
      const loose = [];
      for (const p of parts) {
        const i = p.contentId !== null ? p.contentId - firstId : -1;
        if (i >= 0 && i < size && !group[i]) group[i] = p;
        else loose.push(p);
      }
      for (let i = 0; i < size && loose.length; i++) if (!group[i]) group[i] = loose.shift();
    }
    results.push(group.map((p) => (p ? { status: p.status, body: p.body } : null)));
    firstId += size;
  });
  return results;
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

  async function request(method, pathOrUrl, { query, body, rawBody, contentType, rawResponse = false, timeout = timeoutMs } = {}) {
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
            ...(rawBody !== undefined ? { 'Content-Type': contentType, Prefer: 'odata.continue-on-error' } : {}),
          },
          body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
          signal: AbortSignal.timeout(timeout),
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
        const message = tidyD365Message(json?.error?.innererror?.message || json?.error?.message || `D365 returned ${res.status}`);
        throw new D365Error(res.status, message);
      }
      if (rawResponse) return res.text();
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

    /**
     * Inserts many records in one OData $batch request. `groups` is a list of record lists;
     * each group is saved all together or not at all.
     * Returns, per group, one { ok, record } or { ok: false, error } per record.
     */
    async batchPost(entity, groups) {
      const sizes = groups.map((g) => g.length);
      const total = sizes.reduce((a, b) => a + b, 0);
      if (!total) return groups.map(() => []);
      const { body, contentType } = buildBatchBody(`${url}/data/${entity}?cross-company=true`, groups);
      // More records per call need more time; a timeout is not retried (rows may already be in).
      const text = await request('POST', `${url}/data/$batch`, { rawBody: body, contentType, rawResponse: true, timeout: Math.max(timeoutMs, total * 1500) });
      return parseBatchResponse(text, sizes).map((group) =>
        group.map((r) => {
          if (!r) return { ok: false, error: 'D365 sent no answer for this row' };
          if (r.status >= 200 && r.status < 300) return { ok: true, record: r.body };
          return { ok: false, error: tidyD365Message(r.body?.error?.innererror?.message || r.body?.error?.message || `D365 returned ${r.status}`) };
        }),
      );
    },
  };
}
