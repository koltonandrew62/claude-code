// Dev server: serves the game folder and rewrites the import map to the local
// three.js copy in node_modules, so it works offline (and in this sandbox).
// Usage: node tools/serve.mjs [port]
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.wasm': 'application/wasm' };

export function startServer(port = 0) {
  const server = http.createServer((req, res) => {
    let url = decodeURIComponent(req.url.split('?')[0]);
    if (url === '/') url = '/index.html';
    const file = path.join(root, url);
    if (!file.startsWith(root)) { res.writeHead(403); return res.end(); }
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      if (url === '/index.html') {
        data = data.toString()
          .replace('https://cdn.jsdelivr.net/npm/three@0.187.0/build/three.module.js', '/node_modules/three/build/three.module.js')
          .replace('https://cdn.jsdelivr.net/npm/three@0.187.0/examples/jsm/', '/node_modules/three/examples/jsm/');
      }
      res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
      res.end(data);
    });
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  const server = await startServer(Number(process.argv[2]) || 5173);
  console.log(`Black Meridian dev server: http://127.0.0.1:${server.address().port}/`);
}
