// Runs the dashboard on Vercel, whose servers can't keep files. The database is a small SQLite file kept in
// Upstash Redis: each request uses the latest copy, and a change is saved before the customer or staff see "done".
// A lock shared by every server means two people can't book the same car at the same moment.
import { randomBytes } from 'node:crypto';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { createApp } from './server.js';
import { now, openStore, Problem } from './store.js';

const DAY = 86400;
const BUSY = "We couldn't save or load this just now. Please try again, or call us.";
export const SCRIPTS = {
  save: "if redis.call('get', KEYS[1]) ~= ARGV[1] then return 0 end redis.call('set', KEYS[2], ARGV[2]) redis.call('set', KEYS[3], ARGV[3]) return 1",
  unlock: "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) end return 0",
  count: "local n = redis.call('incr', KEYS[1]) if n == 1 then redis.call('pexpire', KEYS[1], ARGV[1]) end return n",
};

// Vercel names these differently depending on how the database was connected
export function redisSettings(env) {
  for (const [u, t] of [['UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN'], ['KV_REST_API_URL', 'KV_REST_API_TOKEN']]) {
    const key = Object.keys(env).find(k => (k === u || k.endsWith(`_${u}`)) && env[k] && env[k.slice(0, -u.length) + t]);
    if (key) return { url: env[key].replace(/\/$/, ''), token: env[key.slice(0, -u.length) + t] };
  }
  return null;
}

export function openCloud({ url, token }, prefix = 'car:') {
  const key = name => prefix + name;
  async function cmd(...args) {
    const res = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(args.map(String)), signal: AbortSignal.timeout(8000) });
    const reply = await res.json().catch(() => ({}));
    if (!res.ok || reply.error) throw new Error(`Redis ${args[0]} failed (${res.status}): ${reply.error || 'no details'}`);
    return reply.result;
  }

  let store = null, file = '', version = null, bytes = null; // this server's copy
  let added = new Map(), removed = [], copy = '';
  // Photos are saved one by one, apart from the database, so its daily copies never contain them
  const photos = {
    save: (name, data) => { added.set(name, data); },
    remove: name => { removed.push(name); },
    read: async name => { const t = await cmd('GET', key(`photo:${name}`)); return t ? Buffer.from(t, 'base64') : undefined; },
  };
  function open(data) {
    if (store) { store.db.close(); try { unlinkSync(file); } catch { /* the host clears it */ } }
    file = path.join(tmpdir(), `fleet-${randomBytes(8).toString('hex')}.db`);
    if (data) writeFileSync(file, gunzipSync(data), { mode: 0o600 });
    bytes = data;
    store = openStore(file, { photos });
  }
  async function useLatest() {
    if (store && version !== null && (await cmd('GET', key('version')) ?? '') === version) return;
    const [v, data] = await cmd('MGET', key('version'), key('db'));
    if (v && !data) throw new Error('The saved database is missing.'); // never start again from empty over a fault
    open(data ? Buffer.from(data, 'base64') : null);
    version = v ?? '';
  }
  async function takeLock() {
    const id = randomBytes(12).toString('hex'), until = Date.now() + 10000;
    while (await cmd('SET', key('lock'), id, 'NX', 'PX', 30000) !== 'OK') {
      if (Date.now() > until) throw new Error('Timed out waiting for the lock.');
      await new Promise(r => setTimeout(r, 50 + Math.random() * 80));
    }
    return id;
  }
  async function save(lock) {
    const data = gzipSync(readFileSync(file)), next = randomBytes(8).toString('hex');
    if (data.length > 6e6) throw new Error('The database is too big for this kind of storage.');
    // The state before today's first change, kept 14 days; before an import, 30 days
    if (bytes) await cmd('SET', key(`backup:${now().slice(0, 10)}`), bytes.toString('base64'), 'NX', 'EX', 14 * DAY);
    if (bytes && copy) await cmd('SET', key(`backup:${copy}`), bytes.toString('base64'), 'EX', 30 * DAY);
    for (const [name, photo] of added) await cmd('SET', key(`photo:${name}`), photo.toString('base64'));
    if (await cmd('EVAL', SCRIPTS.save, 3, key('lock'), key('db'), key('version'), lock, data.toString('base64'), next) !== 1) throw new Error('The lock ran out before saving.');
    version = next; bytes = data;
    for (const name of removed) await cmd('DEL', key(`photo:${name}`)).catch(e => console.error('A deleted photo is still stored:', name, e.message));
  }
  async function once(write, work) {
    const lock = write ? await takeLock() : null;
    try {
      await useLatest();
      const changes = () => store.get('SELECT total_changes() n').n, before = changes();
      added = new Map(); removed = []; copy = '';
      try {
        const result = await work(store);
        if (write && changes() !== before) await save(lock);
        return result;
      } catch (e) {
        if (changes() !== before) version = null; // not saved, so load the last saved copy next time
        throw e;
      }
    } finally {
      if (lock) await cmd('EVAL', SCRIPTS.unlock, 1, key('lock'), lock).catch(e => console.error('Could not release the lock (it ends by itself):', e.message));
    }
  }

  let queue = Promise.resolve();
  return {
    // One request at a time on each server, so they never share a half-finished change
    run(write, work) {
      const job = queue.then(() => once(write, work)).catch(e => {
        if (e instanceof Problem) throw e;
        console.error('Storage:', e);
        throw new Problem(BUSY, 503);
      });
      queue = job.catch(() => {});
      return job;
    },
    counter: {
      hit: (name, minutes) => cmd('EVAL', SCRIPTS.count, 1, key(`tries:${name}`), minutes * 6e4),
      clear: name => cmd('DEL', key(`tries:${name}`)),
    },
    beforeImport: () => { copy = `before-import-${now().replace(/\D/g, '')}`; },
  };
}

// What Vercel runs. Until the database and password are both there, the website keeps working and sends bookings by email.
export function cloudHandler(env) {
  const redis = redisSettings(env), adminPassword = env.ADMIN_PASSWORD || '';
  const missing = !redis ? "The dashboard isn't connected to its database yet. In Vercel, open Storage, add Upstash Redis to this project, then redeploy."
    : adminPassword.length < 10 ? 'Set ADMIN_PASSWORD (at least 10 characters) in Vercel under Settings, Environment Variables, then redeploy.' : '';
  const plain = readFileSync(new URL('../js/catalogue.js', import.meta.url));
  const cloud = missing ? null : openCloud(redis);
  const app = cloud && createApp({ storage: cloud, adminPassword, trustProxy: true, ipHeader: 'x-real-ip', beforeImport: cloud.beforeImport, plainCatalogue: plain });
  return (req, res) => {
    if (app) return app.handler(req, res);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (new URL(req.url, 'http://local').pathname === '/js/catalogue.js') {
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8', 'Cache-Control': 'no-cache' });
      return res.end(plain);
    }
    res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: missing }));
  };
}
