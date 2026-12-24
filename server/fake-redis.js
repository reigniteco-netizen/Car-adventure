// A stand-in for Upstash Redis, for tests and for trying the Vercel version on this computer. Kept in memory only.
import http from 'node:http';
import { SCRIPTS } from './cloud.js';

export function fakeRedis(token) {
  const data = new Map(), ends = new Map(), state = { data, down: false, calls: 0 };
  const get = k => { if (ends.get(k) < Date.now()) { data.delete(k); ends.delete(k); } return data.get(k) ?? null; };
  const run = ([name, ...a]) => {
    if (name === 'GET') return get(a[0]);
    if (name === 'MGET') return a.map(get);
    if (name === 'DEL') return Number(data.delete(a[0]));
    if (name === 'SET') {
      const [k, v, ...o] = a;
      if (o.includes('NX') && get(k) !== null) return null;
      data.set(k, v); ends.delete(k);
      if (o.includes('PX')) ends.set(k, Date.now() + Number(o[o.indexOf('PX') + 1]));
      if (o.includes('EX')) ends.set(k, Date.now() + Number(o[o.indexOf('EX') + 1]) * 1000);
      return 'OK';
    }
    if (name === 'EVAL') {
      const [script, n, ...rest] = a, k = rest.slice(0, n), v = rest.slice(n);
      if (script === SCRIPTS.save) { if (get(k[0]) !== v[0]) return 0; data.set(k[1], v[1]); data.set(k[2], v[2]); return 1; }
      if (script === SCRIPTS.unlock) return get(k[0]) === v[0] ? Number(data.delete(k[0])) : 0;
      if (script === SCRIPTS.count) { const c = Number(get(k[0]) ?? 0) + 1; data.set(k[0], String(c)); if (c === 1) ends.set(k[0], Date.now() + Number(v[0])); return c; }
    }
    throw new Error(`The stand-in doesn't know ${name}`);
  };
  state.server = http.createServer(async (req, res) => {
    const parts = []; for await (const p of req) parts.push(p);
    state.calls += 1;
    const reply = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (state.down) return reply(500, { error: 'down' });
    if (req.headers.authorization !== `Bearer ${token}`) return reply(401, { error: 'unauthorized' });
    try { reply(200, { result: run(JSON.parse(Buffer.concat(parts))) }); } catch (e) { reply(400, { error: e.message }); }
  });
  return state;
}
