// Minimal HTTP plumbing on node:http: router with :params, JSON bodies with a size
// limit, JSON error responses {error, code}, CORS, token-bucket rate limiting.

export class HttpError extends Error {
  /** @param {number} status @param {string} code machine-readable @param {string} message human-readable */
  constructor(status, code, message, extra) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra; // merged into the JSON body (e.g. {current} on 409)
  }
}

export const MAX_BODY_BYTES = 256 * 1024;

export function sendJson(res, status, body, headers = {}) {
  const json = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(json),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(json);
}

export function sendError(res, err) {
  const status = err instanceof HttpError ? err.status : 500;
  const code = err instanceof HttpError ? err.code : 'internal_error';
  const message = err instanceof HttpError ? err.message : 'Internal server error';
  const headers = {};
  if (status === 401) headers['WWW-Authenticate'] = 'Bearer';
  if (err?.extra?.retryAfter) headers['Retry-After'] = String(err.extra.retryAfter);
  if (err instanceof HttpError && err.extra?.allow) headers.Allow = err.extra.allow;
  const { allow, ...extra } = err?.extra || {};
  sendJson(res, status, { error: message, code, ...extra }, headers);
}

/**
 * Reads and parses a JSON request body. Empty body -> {}.
 * Oversized bodies are drained (so the client can read the 413) up to 8x the limit,
 * beyond which the connection is dropped.
 */
export function readJson(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const tooLarge = () => new HttpError(413, 'payload_too_large', `Body exceeds ${limit} bytes`);
    const chunks = [];
    let size = 0;
    let over = Number(req.headers['content-length']) > limit;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) over = true;
      if (over) {
        chunks.length = 0;
        if (size > limit * 8) { req.destroy(); reject(tooLarge()); }
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (over) return reject(tooLarge());
      const text = Buffer.concat(chunks).toString('utf8').trim();
      if (!text) return resolve({});
      try { resolve(JSON.parse(text)); } catch { reject(new HttpError(400, 'invalid_json', 'Body is not valid JSON')); }
    });
    req.on('error', reject);
  });
}

/** Tiny router: add(method, '/api/x/:id', handler); match(method, path). */
export class Router {
  constructor() { this.routes = []; }
  add(method, pattern, handler) {
    const names = [];
    const re = new RegExp('^' + pattern.replace(/\/:([a-zA-Z_]+)/g, (_, n) => { names.push(n); return '/([^/]+)'; }) + '/?$');
    this.routes.push({ method, re, names, handler });
    return this;
  }
  /** @returns {{handler, params} | {allow: string[]} | null} */
  match(method, pathname) {
    const allow = [];
    for (const r of this.routes) {
      const m = r.re.exec(pathname);
      if (!m) continue;
      if (r.method !== method && !(method === 'HEAD' && r.method === 'GET')) { allow.push(r.method); continue; }
      const params = {};
      r.names.forEach((n, i) => {
        try { params[n] = decodeURIComponent(m[i + 1]); } catch { params[n] = m[i + 1]; }
      });
      return { handler: r.handler, params };
    }
    return allow.length ? { allow } : null;
  }
}

const LOCAL_ORIGIN_RE = /^https?:\/\/(localhost|127\.\d{1,3}\.\d{1,3}\.\d{1,3}|\[::1\])(:\d{1,5})?$/i;

/** @param {string[]} extra additional allowed origins; '*' allows any origin. */
export function createCorsPolicy(extra = []) {
  const list = new Set(extra.map((o) => o.trim().replace(/\/$/, '')).filter(Boolean));
  const any = list.has('*');
  return {
    allowed(origin) { return any || LOCAL_ORIGIN_RE.test(origin) || list.has(origin); },
    headers(origin) {
      return {
        'Access-Control-Allow-Origin': origin,
        'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, Authorization',
        'Access-Control-Expose-Headers': 'Retry-After',
        'Access-Control-Max-Age': '600',
        Vary: 'Origin',
      };
    },
  };
}

/** Token bucket keyed by string. take(key, cost) -> {ok, retryAfter (s)}. */
export class RateLimiter {
  constructor({ capacity, refillPerSec, now = () => Date.now() }) {
    this.capacity = capacity;
    this.refillPerSec = refillPerSec;
    this.now = now;
    this.buckets = new Map();
  }
  take(key, cost = 1) {
    const t = this.now();
    let b = this.buckets.get(key);
    if (!b) { b = { tokens: this.capacity, t }; this.buckets.set(key, b); }
    b.tokens = Math.min(this.capacity, b.tokens + ((t - b.t) / 1000) * this.refillPerSec);
    b.t = t;
    if (cost > this.capacity) return { ok: false, retryAfter: Math.ceil((cost - b.tokens) / this.refillPerSec) };
    if (b.tokens >= cost) { b.tokens -= cost; return { ok: true, retryAfter: 0 }; }
    return { ok: false, retryAfter: Math.max(1, Math.ceil((cost - b.tokens) / this.refillPerSec)) };
  }
  /** Drops full buckets so the map does not grow forever. */
  sweep() {
    const t = this.now();
    for (const [k, b] of this.buckets) {
      if (b.tokens + ((t - b.t) / 1000) * this.refillPerSec >= this.capacity) this.buckets.delete(k);
    }
  }
}
