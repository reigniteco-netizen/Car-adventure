// npm run vercel-demo: tries the Vercel version on this computer with a stand-in database that is forgotten at the end.
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fakeRedis } from '../server/fake-redis.js';
import { cloudHandler } from '../server/cloud.js';

execFileSync(process.execPath, ['tools/vercel-build.mjs']);
const redis = fakeRedis('demo'), port = Number(process.env.PORT) || 5182, password = process.env.ADMIN_PASSWORD || 'demo-password';
await new Promise(r => redis.server.listen(0, '127.0.0.1', r));
const api = cloudHandler({ KV_REST_API_URL: `http://127.0.0.1:${redis.server.address().port}`, KV_REST_API_TOKEN: 'demo', ADMIN_PASSWORD: password });
const TYPES = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png' };
const headers = Object.fromEntries(JSON.parse(readFileSync('vercel.json', 'utf8')).headers[0].headers.map(h => [h.key, h.value]));
http.createServer((req, res) => {
  const p = new URL(req.url, 'http://local').pathname;
  if (p.startsWith('/api/') || p === '/js/catalogue.js') return api(req, res);
  const file = path.join('public', p === '/' || p === '/admin' || p === '/admin/' ? `${p}/index.html` : p);
  try {
    const data = readFileSync(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', ...(p.startsWith('/admin') ? headers : {}) });
    res.end(data);
  } catch { res.writeHead(404); res.end('Not found'); }
}).listen(port, '127.0.0.1', () => console.log(`Vercel version: http://localhost:${port}/ and http://localhost:${port}/admin (password: ${password})`));
