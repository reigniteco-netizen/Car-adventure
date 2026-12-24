// Starts the real server in a temporary folder, stops it abruptly, starts it again, and checks nothing was lost.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { now } from './store.js';

const SERVER = fileURLToPath(new URL('server.js', import.meta.url));
async function freePort() {
  const s = net.createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const { port } = s.address();
  s.close(); await once(s, 'close');
  return port;
}
async function start(dir, port) {
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', SERVER], {
    env: { ...process.env, DATA_DIR: dir, PORT: String(port), HOST: '127.0.0.1', TRUST_PROXY: '1', CLIENT_IP_HEADER: 'cf-connecting-ip', RENDER_EXTERNAL_URL: 'https://example.test' } });
  let out = '';
  child.stderr.on('data', d => { out += d; });
  await new Promise((ok, fail) => {
    child.stdout.on('data', d => { out += d; if (/Dashboard: .*\n/.test(out)) ok(); });
    child.once('exit', () => fail(new Error(`The server stopped early:\n${out}`)));
  });
  return { out, stop: async () => { if (child.exitCode === null && child.signalCode === null) { child.kill('SIGKILL'); await once(child, 'exit'); } } };
}

test('bookings, licence photos and the staff sign-in survive a restart', { timeout: 60000 }, async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'restart-')), port = await freePort(), base = `http://127.0.0.1:${port}/api/`;
  const post = (url, body, headers) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const D = 864e5, bytes = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(5000, 7)]);
  const booking = { key: 'r1', model_id: 'subaru-xv', from_at: now(2 * D), to_at: now(5 * D), pickup: 'Airport', dropoff: 'Airport', first: 'Test', last: 'Guest', email: 't@example.com', phone: '767 555 0100', licence_no: 'T-1', photo: `data:image/jpeg;base64,${bytes.toString('base64')}` };
  let app;
  try {
    app = await start(dir, port);
    assert.match(app.out, /https:\/\/example\.test\/admin\/#setup=/); // the link in the host's log can be opened as it is
    const code = /#setup=([a-f0-9]+)/.exec(app.out)[1];
    const made = await post('setup', { name: 'Owner', email: 'o@example.com', password: 'fixture-pass-1', code }, { 'X-Forwarded-Proto': 'https' });
    assert.match(made.headers.get('set-cookie'), /; Secure/);
    const cookie = made.headers.get('set-cookie').split(';')[0];
    const { ref } = await (await post('bookings', booking, { 'CF-Connecting-IP': '203.0.113.1' })).json();
    // Limits count each visitor, not the host's shared proxy
    for (let i = 0; i < 12; i++) await post('bookings', {}, { 'CF-Connecting-IP': '203.0.113.1' });
    assert.equal((await post('bookings', {}, { 'CF-Connecting-IP': '203.0.113.1' })).status, 429);
    assert.equal((await post('bookings', {}, { 'CF-Connecting-IP': '203.0.113.2' })).status, 400);

    await app.stop();
    app = await start(dir, port);
    assert.doesNotMatch(app.out, /#setup=/);
    const state = await (await fetch(`${base}state`, { headers: { cookie } })).json();
    assert.deepEqual(state.reservations.map(r => [r.ref, r.licence_no, r.photo]), [[ref, 'T-1', true]]);
    const photo = await fetch(`${base}licence/${state.reservations[0].id}`, { headers: { cookie } });
    assert.deepEqual(Buffer.from(await photo.arrayBuffer()), bytes);
  } finally {
    await app?.stop();
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});
