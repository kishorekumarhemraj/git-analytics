/**
 * Loopback API client with CSRF protection, AbortController cancellation,
 * and live SSE indexing progress listener.
 */

let csrfToken = '';
let sseSource = null;

export function setCsrfToken(token) {
  csrfToken = token || '';
}

async function request(method, path, { body = null, signal = null } = {}) {
  const headers = { 'Accept': 'application/json' };
  if (method !== 'GET' && method !== 'HEAD') {
    headers['X-Git-Analytics-CSRF'] = csrfToken;
  }
  if (body !== null) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(path, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined,
    signal
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = { error: text }; }
  if (!res.ok) {
    const err = new Error(data?.error || `Request failed (${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export const api = {
  get: (url, opts) => request('GET', url, opts),
  post: (url, body = {}, opts) => request('POST', url, { ...opts, body }),
  put: (url, body = {}, opts) => request('PUT', url, { ...opts, body }),
  patch: (url, body = {}, opts) => request('PATCH', url, { ...opts, body }),
  del: (url, body = {}, opts) => request('DELETE', url, { ...opts, body }),

  async bootstrap() {
    const session = await request('GET', '/api/session');
    setCsrfToken(session.csrfToken);
    return session;
  },

  subscribeEvents(onProgress) {
    if (sseSource) sseSource.close();
    sseSource = new EventSource('/api/events');
    sseSource.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data);
        if (data?.repoId && onProgress) onProgress(data);
      } catch { /* ignore */ }
    };
    return () => {
      sseSource?.close();
      sseSource = null;
    };
  },

  exportUrl(repoId, kind, params = {}) {
    const qs = new URLSearchParams(params).toString();
    return `/api/repos/${repoId}/export/${kind}${qs ? '?' + qs : ''}`;
  }
};
