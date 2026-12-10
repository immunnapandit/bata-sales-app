import { config } from '../config';

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'NETWORK', requestId, details } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
    this.details = details;
  }
}

function onUnauthorized() {
  if (config.authMode === 'easyauth') {
    const back = encodeURIComponent(window.location.pathname + window.location.hash);
    window.location.assign(`/.auth/login/aad?post_login_redirect_uri=${back}`);
  }
}

/**
 * JSON request to the app's own server. Throws ApiError with a message that is safe to show.
 * @param {string} path  e.g. '/buffer'
 * @param {{method?:string, body?:any, signal?:AbortSignal, query?:object, onHeaders?:(h:Headers)=>void}} [opts]
 */
export async function request(path, { method = 'GET', body, signal, query, onHeaders } = {}) {
  const qs = query
    ? `?${new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== null && v !== '')).toString()}`
    : '';

  const timeout = AbortSignal.timeout(config.requestTimeoutMs);
  const combined = signal && AbortSignal.any ? AbortSignal.any([signal, timeout]) : signal || timeout;

  let res;
  try {
    res = await fetch(`${config.apiBase}${path}${qs}`, {
      method,
      credentials: 'same-origin',
      headers: { Accept: 'application/json', ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: combined,
    });
  } catch (err) {
    if (signal?.aborted) throw err; // caller cancelled – not an error to show
    if (err?.name === 'TimeoutError' || timeout.aborted) {
      throw new ApiError('The server took too long to answer. Try again.', { code: 'TIMEOUT' });
    }
    throw new ApiError('Could not reach the server. Check your connection and try again.');
  }

  if (res.ok) onHeaders?.(res.headers);
  const isJson = res.headers.get('content-type')?.includes('application/json');
  const data = isJson ? await res.json().catch(() => null) : null;

  if (!res.ok) {
    if (res.status === 401) onUnauthorized();
    const e = data?.error;
    // No JSON error from our server: the request never reached it (server stopped or crashed at start-up).
    if (!e && res.status >= 500) {
      throw new ApiError('The app server is not reachable. Check that it is running and look at its terminal for a start-up error (for example missing D365 settings in .env).', {
        status: res.status,
        code: 'SERVER_UNREACHABLE',
      });
    }
    throw new ApiError(e?.message || `Request failed (${res.status})`, {
      status: res.status,
      code: e?.code,
      requestId: e?.requestId || res.headers.get('x-request-id'),
      details: e?.details,
    });
  }
  return data;
}
