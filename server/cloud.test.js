// The Vercel version: two servers sharing one stand-in database.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { gunzipSync } from 'node:zlib';
import { cloudHandler, redisSettings } from './cloud.js';
import { fakeRedis } from './fake-redis.js';
import { now } from './store.js';

const D = 864e5, JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(3000, 9)]);
const guest = (more = {}) => ({ model_id: 'subaru-xv', from_at: now(2 * D), to_at: now(5 * D), pickup: 'Airport', dropoff: 'Airport', first: 'Test', last: 'Guest', email: 't@example.com', phone: '767 555 0100', ...more });
const listen = async (t, server) => { await new Promise(r => server.listen(0, '127.0.0.1', r)); t.after(() => { server.closeAllConnections(); server.close(); }); return `http://127.0.0.1:${server.address().port}`; };

async function setup(t) {
  const redis = fakeRedis('t'), url = await listen(t, redis.server);
  const env = { car_KV_REST_API_URL: url, car_KV_REST_API_TOKEN: 't', ADMIN_PASSWORD: 'fixture-pass-1' };
  const start = async more => {
    const base = await listen(t, http.createServer(cloudHandler({ ...env, ...more })));
    return async (method, path, body, cookie = '') => {
      const res = await fetch(base + path, { method, headers: { cookie, 'x-real-ip': '203.0.113.9', 'x-forwarded-proto': 'https', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) });
      const type = res.headers.get('content-type');
      return { status: res.status, cookie: res.headers.get('set-cookie'), body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
    };
  };
  return { redis, start };
}

test('vercel: two servers share bookings, photos and the sign-in', async t => {
  const { redis, start } = await setup(t), a = await start(), b = await start();
  assert.match((await a('GET', '/js/catalogue.js')).body.toString(), /BACKEND = true/);
  assert.equal(redis.data.size, 0); // looking doesn't save anything
  assert.deepEqual((await a('GET', '/api/session')).body, { user: null, setup: false, demo: false, passwordOnly: true });
  assert.equal((await a('GET', '/api/state')).status, 401);
  const { ref } = (await a('POST', '/api/bookings', { ...guest(), key: 'k', photo: `data:image/jpeg;base64,${JPG.toString('base64')}` })).body;
  assert.equal((await b('POST', '/api/bookings', { ...guest(), key: 'k' })).body.ref, ref); // a retry on the other server isn't booked twice
  assert.equal((await b('POST', '/api/login', { password: 'wrong' })).status, 401);
  const login = await b('POST', '/api/login', { password: 'fixture-pass-1' });
  assert.match(login.cookie, /HttpOnly; SameSite=Strict;.*; Secure/);
  const cookie = login.cookie.split(';')[0], state = (await a('GET', '/api/state', null, cookie)).body;
  assert.deepEqual(state.reservations.map(r => [r.ref, r.photo]), [[ref, true]]);
  const { id } = state.reservations[0];
  assert.equal((await b('GET', `/api/licence/${id}`)).status, 401);
  assert.deepEqual((await b('GET', `/api/licence/${id}`, null, cookie)).body, JPG);
  assert.equal(gunzipSync(Buffer.from(redis.data.get('car:db'), 'base64')).includes(JPG), false);
  assert.equal((await b('POST', `/api/reservations/${id}/unphoto`, {}, cookie)).status, 200);
  assert.equal([...redis.data.keys()].some(k => k.startsWith('car:photo:')), false);
  assert.equal((await a('GET', `/api/licence/${id}`, null, cookie)).status, 404);
  const c = await start({ ADMIN_PASSWORD: 'another-pass-2' }); // a new password signs everyone out
  assert.equal((await c('GET', '/api/state', null, cookie)).status, 401);
});
test('vercel: two people cannot take the same car at the same moment', async t => {
  const { start } = await setup(t), a = await start(), b = await start();
  const cookie = (await a('POST', '/api/login', { password: 'fixture-pass-1' })).cookie.split(';')[0];
  const { id } = (await a('POST', '/api/vehicles', { model_id: 'subaru-xv', plate: 'AAA', gear: 'Automatic', state: 'ready' }, cookie)).body;
  const out = await Promise.all([a, b, a, b].map(s => s('POST', '/api/reservations', guest({ vehicle_id: id }), cookie)));
  assert.deepEqual(out.map(r => r.status).sort(), [200, 409, 409, 409]);
  await Promise.all(Array.from({ length: 8 }, (_, i) => (i % 2 ? a : b)('POST', '/api/bookings', { ...guest(), key: `k${i}` })));
  assert.equal((await a('GET', '/api/state', null, cookie)).body.reservations.length, 9);
});
test('vercel: a failed save is reported, not kept, and the website falls back to email', async t => {
  const { redis, start } = await setup(t), a = await start();
  await a('POST', '/api/bookings', { ...guest(), key: 'one' });
  redis.down = true;
  const lost = await a('POST', '/api/bookings', { ...guest(), key: 'two' });
  assert.deepEqual([lost.status, 'ref' in lost.body], [503, false]);
  assert.match((await a('GET', '/js/catalogue.js')).body.toString(), /BACKEND = false/);
  redis.down = false;
  const cookie = (await a('POST', '/api/login', { password: 'fixture-pass-1' })).cookie.split(';')[0];
  assert.equal((await a('GET', '/api/state', null, cookie)).body.reservations.length, 1);
  redis.data.delete('car:db'); redis.data.set('car:version', 'x'); // damaged storage must never look like an empty dashboard
  assert.equal((await a('GET', '/api/state', null, cookie)).status, 503);
});
test('vercel: password tries are limited across servers', async t => {
  const { start } = await setup(t), a = await start(), b = await start();
  for (let i = 0; i < 8; i++) assert.equal((await (i % 2 ? a : b)('POST', '/api/login', { password: 'no' })).status, 401);
  assert.equal((await a('POST', '/api/login', { password: 'fixture-pass-1' })).status, 429);
});
test('vercel: until it is set up, bookings go by email and the dashboard says what is missing', async t => {
  const { start } = await setup(t), a = await start({ ADMIN_PASSWORD: '' }), b = await start({ car_KV_REST_API_URL: '' });
  assert.match((await a('GET', '/js/catalogue.js')).body.toString(), /BACKEND = false/);
  assert.match((await a('GET', '/api/session')).body.error, /ADMIN_PASSWORD/);
  assert.match((await b('GET', '/api/session')).body.error, /Upstash Redis/);
  assert.equal(redisSettings({ UPSTASH_REDIS_REST_URL: 'https://x/', UPSTASH_REDIS_REST_TOKEN: 't' }).url, 'https://x');
});
