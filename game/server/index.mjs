#!/usr/bin/env node
// BLACK MERIDIAN backend — zero-dependency Node service (profiles, cloud saves,
// leaderboards, telemetry, mission stats). See server/README.md.
//
//   node server/index.mjs --port 8787 --data server/data [--host 127.0.0.1] [--cors https://a.example,https://b.example] [--quiet]
//
// Programmatic: const s = createServer({dataDir}); const port = await s.listen(0); ... await s.close();
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { JsonStore } from './lib/store.mjs';
import { Router, HttpError, readJson, sendJson, sendError, createCorsPolicy, MAX_BODY_BYTES } from './lib/http.mjs';
import { registerApi } from './lib/api.mjs';

export const VERSION = '1.0.0';
const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * @param {object} [opts]
 * @param {string} [opts.dataDir] JSON storage directory (default server/data)
 * @param {string[]|string} [opts.cors] extra allowed origins ('*' = any); localhost origins are always allowed
 * @param {false|((line: string) => void)} [opts.log] request log sink; false = silent (default console.log)
 * @param {number} [opts.debounceMs] write debounce for the JSON store (default 250)
 * @param {{capacity:number, refillPerSec:number}} [opts.telemetryRate] per-token telemetry bucket (events)
 * @param {{capacity:number, refillPerSec:number}} [opts.profileRate] per-IP new-profile bucket
 * @param {number} [opts.deathBucket] death heat-map bucket size in metres (default 5; fixed once data exists)
 * @param {boolean} [opts.rawTelemetry] also append raw events to data/telemetry/YYYY-MM-DD.ndjson (default true)
 * @param {() => number} [opts.now] clock (ms) for tests
 * @returns {{server: http.Server, store: JsonStore, listen(port?: number, host?: string): Promise<number>, close(): Promise<void>}}
 */
export function createServer(opts = {}) {
  const dataDir = path.resolve(opts.dataDir ?? path.join(HERE, 'data'));
  const log = opts.log === false ? () => {} : (opts.log ?? ((l) => console.log(l)));
  const now = opts.now ?? (() => Date.now());
  const store = new JsonStore(dataDir, { debounceMs: opts.debounceMs ?? 250, warn: (m) => log(m) });
  const cors = createCorsPolicy(typeof opts.cors === 'string' ? opts.cors.split(',') : (opts.cors ?? []));
  const router = new Router();
  const api = registerApi(router, { ...opts, store, version: VERSION, startedAt: now(), now });

  async function handle(req, res) {
    const started = process.hrtime.bigint();
    let pathname = '/';
    res.on('finish', () => {
      const ms = Number(process.hrtime.bigint() - started) / 1e6;
      log(`${new Date().toISOString()} ${req.method} ${pathname} ${res.statusCode} ${ms.toFixed(1)}ms`);
    });
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      pathname = url.pathname;
      const origin = req.headers.origin;
      if (origin) {
        if (!cors.allowed(origin)) throw new HttpError(403, 'cors_forbidden', `Origin ${origin} is not allowed`);
        for (const [k, val] of Object.entries(cors.headers(origin))) res.setHeader(k, val);
      }
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }
      if (!pathname.startsWith('/api/')) throw new HttpError(404, 'not_found', `No route for ${pathname}`);
      const match = router.match(req.method, pathname);
      if (!match) throw new HttpError(404, 'not_found', `No route for ${req.method} ${pathname}`);
      if (match.allow) throw new HttpError(405, 'method_not_allowed', `${req.method} not allowed on ${pathname}`, { allow: match.allow.join(', ') });
      const ctx = {
        req, url, params: match.params, query: url.searchParams,
        ip: req.socket.remoteAddress ?? 'unknown',
        json: () => readJson(req, MAX_BODY_BYTES),
      };
      const out = await match.handler(ctx);
      const [status, body] = Array.isArray(out) ? out : [200, out];
      sendJson(res, status, body);
    } catch (err) {
      if (!(err instanceof HttpError)) log(`[error] ${req.method} ${pathname}: ${err?.stack ?? err}`);
      if (res.headersSent) { res.destroy(); return; }
      sendError(res, err);
    }
  }

  const server = http.createServer(handle);
  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;

  let closing = null;
  return {
    server,
    store,
    listen(port = 8787, host = '127.0.0.1') {
      return new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => { server.off('error', reject); resolve(server.address().port); });
      });
    },
    close() {
      closing ??= (async () => {
        api.dispose();
        await new Promise((resolve) => {
          if (!server.listening) return resolve();
          server.close(() => resolve());
          server.closeIdleConnections();
          setTimeout(() => server.closeAllConnections(), 2000).unref();
        });
        await store.close();
      })();
      return closing;
    },
  };
}

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const [k, inline] = a.slice(2).split('=', 2);
    if (inline !== undefined) out[k] = inline;
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) out[k] = argv[++i];
    else out[k] = true;
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('Usage: node server/index.mjs [--port 8787] [--host 127.0.0.1] [--data server/data] [--cors origin1,origin2|*] [--quiet]');
    return;
  }
  const port = Number(args.port ?? process.env.PORT ?? 8787);
  const host = String(args.host ?? process.env.HOST ?? '127.0.0.1');
  const dataDir = path.resolve(String(args.data ?? process.env.BM_DATA ?? path.join(HERE, 'data')));
  const cors = args.cors ?? process.env.BM_CORS ?? '';
  const app = createServer({ dataDir, cors: String(cors), log: args.quiet ? false : undefined });
  const bound = await app.listen(port, host);
  console.log(`[black-meridian] backend v${VERSION} on http://${host}:${bound}/api  data=${dataDir}`);
  let stopping = false;
  const stop = async (sig) => {
    if (stopping) return;
    stopping = true;
    console.log(`[black-meridian] ${sig}: flushing data and shutting down`);
    try { await app.close(); process.exit(0); } catch (err) { console.error(err); process.exit(1); }
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));
}

const isMain = (() => {
  try { return process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url; } catch { return false; }
})();
if (isMain) main().catch((err) => { console.error(err); process.exit(1); });
