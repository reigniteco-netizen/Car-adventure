// Serves the website, the staff dashboard (/admin/) and the API behind both.
//   npm start            real data, saved in data/fleet.db
//   npm run demo         made-up data, kept in memory, no sign-in
//   npm run reset-login  forget the staff sign-in, so it can be set up again
// Settings (environment): PORT, HOST, DATA_DIR, TRUST_PROXY=1 when behind a web server that adds HTTPS,
// and CLIENT_IP_HEADER when that server gives the visitor's address in its own header.
// PUBLIC_URL is the site's address, for the links printed at the start. On Vercel, cloud.js is used instead of this start-up.
import http from 'node:http';
import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readdirSync, existsSync, unlinkSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { openStore, now, Problem } from './store.js';
import { fillDemo } from './demo.js';

const scrypt = promisify(scryptCb);
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SESSION_DAYS = 14;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png' };
// Only these are public. Data, server code and source photos are never served.
const PUBLIC = /^\/(index\.html|reservation\.html|(css|js|assets|admin)\/[\w./-]+)$/;

const sha = s => createHash('sha256').update(s).digest('hex');
async function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  return `${salt}:${(await scrypt(password, salt, 64)).toString('hex')}`;
}
async function passwordMatches(password, saved) {
  const made = await hashPassword(password, saved.split(':')[0]);
  return made.length === saved.length && timingSafeEqual(Buffer.from(made), Buffer.from(saved));
}
const DUMMY = await hashPassword('no such user'); // so unknown emails take as long as wrong passwords

// Counts tries in this server's memory. On Vercel the counts are shared, see cloud.js.
function memoryCounter() {
  const attempts = new Map();
  return {
    hit(key, minutes) {
      const t = Date.now();
      if (attempts.size > 5000) for (const [k, a] of attempts) if (a.until < t) attempts.delete(k);
      let a = attempts.get(key);
      if (!a || a.until < t) attempts.set(key, a = { n: 0, until: t + minutes * 6e4 });
      return ++a.n;
    },
    clear: key => attempts.delete(key),
  };
}

// storage and adminPassword are for Vercel: data comes from the cloud, and staff share one password set there.
export function createApp({ store, storage = null, adminPassword = '', plainCatalogue = null, demo = false, trustProxy = false, ipHeader = '', setupCode = randomBytes(12).toString('hex'), beforeImport = () => {} }) {
  const counter = storage?.counter ?? memoryCounter();
  const limit = async (key, max, minutes, message) => { if (await counter.hit(sha(key), minutes) > max) throw new Problem(message, 429); };
  const withData = (write, work) => (storage ? storage.run(write, s => { store = s; return work(); }) : work());

  const needsSetup = () => !demo && !adminPassword && !store.get('SELECT 1 FROM users');
  const seal = token => sha(token + adminPassword); // changing the shared password signs everyone out
  function currentUser(req) {
    if (demo) return { name: 'Demo' };
    const token = /(?:^|; )session=([a-f0-9]{64})/.exec(req.headers.cookie || '')?.[1];
    return token && store.get('SELECT u.id, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires > ?', seal(token), Date.now());
  }
  function signIn(req, res, userId) {
    const token = randomBytes(32).toString('hex');
    store.run('DELETE FROM sessions WHERE expires < ?', Date.now());
    store.insert('sessions', { token: seal(token), user_id: userId, expires: Date.now() + SESSION_DAYS * 864e5 });
    setCookie(req, res, token, SESSION_DAYS * 86400);
  }
  const setCookie = (req, res, value, age) => res.setHeader('Set-Cookie',
    `session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${trustProxy && req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : ''}`);

  async function readBody(req, max) {
    if (!/^application\/json/.test(req.headers['content-type'] || '')) throw new Problem('Send JSON.', 415);
    if (req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) throw new Problem('Requests from other sites are not allowed.', 403);
    let size = 0; const parts = [];
    for await (const part of req.raw ? [req.raw] : req) { if ((size += part.length) > max) throw new Problem('That is too big to send.', 413); parts.push(part); }
    let body;
    try { body = JSON.parse(Buffer.concat(parts).toString()); } catch { /* handled below */ }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Problem('Send a JSON object.');
    return body;
  }

  async function api(req, res, url) {
    const [, , area, rawId, action] = url.pathname.split('/');
    const id = area !== 'models' && /^\d+$/.test(rawId ?? '') ? Number(rawId) : rawId; // so CA-1000 + id is a sum, not joined text
    const ip = (trustProxy && ipHeader && req.headers[ipHeader]) || (trustProxy && req.headers['x-forwarded-for']?.split(',').pop().trim()) || req.socket.remoteAddress;
    const route = `${req.method} ${area}`;
    if (route === 'POST bookings') await limit(`book ${ip}`, 12, 60, 'Too many requests from your connection. Please call us instead.'); // before reading, as a booking can carry a photo
    const photo = route === 'POST bookings' || (route === 'POST reservations' && action === 'photo' && currentUser(req));
    const body = req.method === 'GET' ? {} : await readBody(req, area === 'import' && currentUser(req) ? 16e6 : photo ? 42e5 : 32768); // only signed-in staff may send big files

    // Open to everyone
    if (route === 'POST bookings') return store.addFromWebsite(body);
    if (route === 'GET session') return { user: currentUser(req)?.name ?? null, setup: needsSetup(), demo, passwordOnly: !!adminPassword };
    if (route === 'POST setup') {
      await limit(`setup ${ip}`, 10, 15, 'Too many tries. Wait 15 minutes.');
      if (!needsSetup()) throw new Problem('The dashboard is already set up. Sign in instead.', 409);
      if (sha(String(body.code)) !== sha(setupCode)) throw new Problem('Open the set-up link shown where the server was started. It changes each time the server starts.', 403);
      const { name, email, password } = checkUser(body);
      const hash = await hashPassword(password);
      if (!needsSetup()) throw new Problem('The dashboard is already set up. Sign in instead.', 409);
      signIn(req, res, store.insert('users', { name, email, password: hash }));
      return { ok: true };
    }
    if (route === 'POST login' && adminPassword) {
      const key = `login ${ip}`;
      await limit(key, 8, 15, 'Too many tries. Wait 15 minutes, then try again.');
      if (!timingSafeEqual(Buffer.from(sha(String(body.password ?? ''))), Buffer.from(sha(adminPassword)))) throw new Problem("That password isn't right.", 401);
      await counter.clear(sha(key));
      signIn(req, res, store.get("SELECT id FROM users WHERE email = 'staff'")?.id ?? store.insert('users', { name: 'Staff', email: 'staff', password: '-' }));
      return { ok: true };
    }
    if (route === 'POST login') {
      const email = String(body.email ?? '').trim().toLowerCase();
      const key = `login ${ip} ${email}`;
      await limit(key, 8, 15, 'Too many tries. Wait 15 minutes, then try again.');
      const user = store.get('SELECT * FROM users WHERE email = ?', email);
      const ok = await passwordMatches(String(body.password ?? '').slice(0, 200), user?.password ?? DUMMY);
      if (!user || !ok) throw new Problem('That email and password don\'t match.', 401);
      await counter.clear(sha(key));
      signIn(req, res, user.id);
      return { ok: true };
    }

    // Staff only from here on
    const user = currentUser(req);
    if (!user) throw new Problem('Sign in to continue.', 401);
    const who = user.name;
    const changed = newId => ({ id: newId ?? id, state: store.snapshot() });
    switch (`${route}${id ? '/id' : ''}${action ? '/action' : ''}`) {
      case 'POST logout': {
        const token = /session=([a-f0-9]{64})/.exec(req.headers.cookie || '')?.[1];
        if (token) store.run('DELETE FROM sessions WHERE token = ?', seal(token));
        setCookie(req, res, '', 0);
        return { ok: true };
      }
      case 'GET state': return store.snapshot();
      case 'GET licence/id': { // the picture itself, not JSON
        const picture = await store.licencePhoto(id);
        if (!picture) throw new Problem('There is no licence photo for this reservation.', 404);
        return picture;
      }
      case 'GET history/id/action': return store.history(id, action);
      case 'POST reservations': return changed(store.addReservation(body, who));
      case 'PUT reservations/id': return changed(store.editReservation(id, body, who));
      case 'POST reservations/id/action': return changed(store.act(id, action, body, who));
      case 'POST vehicles': return changed(store.saveVehicle(null, body, who));
      case 'PUT vehicles/id': return changed(store.saveVehicle(id, body, who));
      case 'POST vehicles/id/action': if (action === 'state') return changed(store.setState(id, body.state, who)); break;
      case 'POST jobs': return changed(store.saveJob(null, body, who));
      case 'PUT jobs/id': return changed(store.saveJob(id, body, who));
      case 'POST import/id': {
        if (body.commit === true) beforeImport();
        const results = store.importRows(id, { ...body, commit: body.commit === true }, who);
        return { results, state: store.snapshot() };
      }
      case 'POST models': return changed(store.saveModel(null, body));
      case 'PUT models/id': return changed(store.saveModel(id, body));
    }
    throw new Problem('Not found.', 404);
  }

  function checkUser(b) {
    const name = String(b.name ?? '').trim().slice(0, 80), email = String(b.email ?? '').trim().toLowerCase(), password = String(b.password ?? '');
    if (!name) throw new Problem('Enter your name.');
    if (!/^\S+@\S+\.\S+$/.test(email) || email.length > 200) throw new Problem('Enter an email address like name@example.com.');
    if (password.length < 10 || password.length > 200) throw new Problem('Use a password of at least 10 characters.');
    return { name, email, password };
  }

  async function file(req, res, url) {
    if (!['GET', 'HEAD'].includes(req.method)) return send(res, 405, 'Not allowed');
    let p = url.pathname;
    if (p === '/admin') { res.writeHead(302, { Location: '/admin/' }); return res.end(); }
    if (p === '/' || p === '/admin/') p += 'index.html';
    if (!PUBLIC.test(p) || p.includes('..')) return send(res, 404, 'Not found');
    let data;
    if (p === '/js/catalogue.js') {
      // If the data can't be reached, the plain list still works: bookings then go by email
      try { data = await withData(false, () => store.websiteCatalogue()); } catch (e) { if (!plainCatalogue) throw e; data = plainCatalogue; }
    }
    else try { data = await readFile(path.join(ROOT, p)); } catch { return send(res, 404, 'Not found'); }
    if (p.startsWith('/admin/')) {
      res.setHeader('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      res.setHeader('X-Robots-Tag', 'noindex');
    }
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(p)] || 'application/octet-stream', 'Cache-Control': p.startsWith('/assets/') ? 'max-age=3600' : 'no-cache' });
    res.end(req.method === 'HEAD' ? undefined : data);
  }
  const send = (res, status, message) => { res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(message); };

  async function handler(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    let url;
    try { url = new URL(req.url, 'http://local'); } catch { return send(res, 400, 'Bad address'); }
    if (!url.pathname.startsWith('/api/')) return file(req, res, url);
    let status = 200, reply;
    try {
      if (storage && req.method !== 'GET') { // read it all first, so a slow upload doesn't keep others waiting
        const parts = []; let size = 0;
        for await (const part of req) { if ((size += part.length) > 45e5) throw new Problem('That is too big to send.', 413); parts.push(part); }
        req.raw = Buffer.concat(parts);
      }
      reply = await withData(req.method !== 'GET', () => api(req, res, url));
    } catch (e) {
      status = e instanceof Problem ? e.status : 500;
      reply = { error: status === 500 ? 'Something went wrong on the server. Try again.' : e.message };
      if (status === 500) console.error(now(), req.method, url.pathname, e);
    }
    if (Buffer.isBuffer(reply)) { res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' }); return res.end(reply); }
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(reply));
  }
  return { handler, server: http.createServer(handler), setupCode, needsSetup };
}

// One copy a day, keeping the last 14
function backUp(store, dir) {
  try {
    mkdirSync(dir, { recursive: true });
    const target = path.join(dir, `fleet-${now().slice(0, 10)}.db`);
    if (!existsSync(target)) store.run('VACUUM INTO ?', target);
    readdirSync(dir).filter(f => /^fleet-\d{4}-\d\d-\d\d\.db$/.test(f)).sort().slice(0, -14).forEach(f => unlinkSync(path.join(dir, f)));
  } catch (e) { console.error('Backup failed:', e.message); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const demo = process.argv.includes('--demo');
  const dir = process.env.DATA_DIR || path.join(ROOT, 'data');
  if (!demo) mkdirSync(dir, { recursive: true });
  const store = openStore(demo ? ':memory:' : path.join(dir, 'fleet.db'), { photoDir: demo ? null : path.join(dir, 'licences') });
  if (demo) fillDemo(store);
  if (process.argv.includes('--reset-login')) {
    store.run('DELETE FROM sessions'); store.run('DELETE FROM users');
    console.log('Staff sign-in removed. Run "npm start" and open the set-up link. Reservations and vehicles are unchanged.');
    process.exit();
  }
  if (!demo) { backUp(store, path.join(dir, 'backups')); setInterval(() => backUp(store, path.join(dir, 'backups')), 36e5).unref(); }
  const port = Number(process.argv.find(a => a.startsWith('--port='))?.slice(7)) || Number(process.env.PORT) || (demo ? 5181 : 5180), host = demo ? '127.0.0.1' : process.env.HOST || '127.0.0.1';
  // A copy from just before each import, so an import can be undone (see README)
  const beforeImport = () => {
    if (demo) return;
    mkdirSync(path.join(dir, 'backups'), { recursive: true });
    store.run('VACUUM INTO ?', path.join(dir, 'backups', `before-import-${now().replace(/\D/g, '')}-${randomBytes(2).toString('hex')}.db`));
  };
  const app = createApp({ store, demo, beforeImport, trustProxy: process.env.TRUST_PROXY === '1', ipHeader: (process.env.CLIENT_IP_HEADER || '').toLowerCase() });
  // Hosts ask the server to stop before each update: finish what is in progress, then close the database
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
    app.server.close(() => { store.db.close(); process.exit(); });
    app.server.closeIdleConnections();
    setTimeout(() => process.exit(), 10000).unref();
  });
  app.server.listen(port, host, () => {
    const home = process.env.PUBLIC_URL || `http://localhost:${port}`;
    console.log(`Website:   ${home}/`);
    console.log(`Dashboard: ${home}/admin/${app.needsSetup() ? `#setup=${app.setupCode}   (first visit: choose your sign-in here)` : ''}`);
  });
}
