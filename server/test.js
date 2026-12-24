// npm test: runs against a temporary in-memory database, never the real one.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openStore, now } from './store.js';
import { readDate, readMoney } from './import.js';
import { createApp } from './server.js';
import { fillDemo } from './demo.js';

const D = 864e5, H = 36e5;
const guest = (more = {}) => ({ model_id: 'subaru-xv', from_at: now(2 * D), to_at: now(5 * D), pickup: 'Airport', dropoff: 'Airport', first: 'Test', last: 'Guest', email: 't@example.com', phone: '767 555 0100', ...more });
const car = (plate, more = {}) => ({ model_id: 'subaru-xv', plate, gear: 'Automatic', state: 'ready', odometer: 1000, ...more });
const setup = () => { const s = openStore(':memory:'); return { s, a: s.saveVehicle(null, car('AAA'), 'T'), one: id => s.snapshot().reservations.find(r => r.id === id), status: id => s.snapshot().vehicles.find(v => v.id === id).status }; };

test('website price matches the rates, in both currencies', () => {
  const { s } = setup();
  assert.equal(s.addFromWebsite({ ...guest(), key: 'k1' }).total, 63 * 3 + 45);
  assert.equal(s.addFromWebsite({ ...guest({ currency: 'XCD' }), key: 'k2' }).total, 170 * 3 + 122);
});
test('sending the same website booking twice saves it once', () => {
  const { s } = setup();
  assert.equal(s.addFromWebsite({ ...guest(), key: 'k' }).ref, s.addFromWebsite({ ...guest(), key: 'k' }).ref);
  assert.equal(s.snapshot().reservations.length, 1);
});
test('website cannot book the past, set a price or confirm itself', () => {
  const { s, a, one } = setup();
  assert.throws(() => s.addFromWebsite({ ...guest({ from_at: now(-D) }), key: 'k' }), /still to come/);
  s.addFromWebsite({ ...guest({ agreed: 1, status: 'confirmed', vehicle_id: a }), key: 'k' });
  const r = s.snapshot().reservations[0];
  assert.deepEqual([r.status, r.vehicle_id, r.agreed], ['request', null, null]);
});
test('a car cannot be booked twice at once, but can go back to back', () => {
  const { s, a } = setup();
  s.addReservation(guest({ vehicle_id: a }), 'T');
  assert.throws(() => s.addReservation(guest({ vehicle_id: a, from_at: now(4 * D), to_at: now(6 * D) }), 'T'), /already booked/);
  assert.throws(() => s.addReservation(guest({ vehicle_id: a, from_at: now(D), to_at: now(9 * D) }), 'T'), /already booked/);
  s.addReservation(guest({ vehicle_id: a, from_at: guest().to_at, to_at: now(7 * D) }), 'T');
  s.addFromWebsite({ ...guest(), key: 'k' });
  assert.throws(() => s.act(3, 'confirm', { vehicle_id: a }, 'T'), /already booked/);
});
test('full rental: confirm, hand over, return', () => {
  const { s, a, one, status } = setup();
  const id = s.addReservation(guest({ from_at: now(H) }), 'T');
  assert.throws(() => s.act(id, 'handover', {}, 'T'), /confirmed/);
  s.act(id, 'confirm', { vehicle_id: a }, 'T');
  assert.equal(status(a), 'reserved');
  assert.throws(() => s.act(id, 'handover', { km: 5 }, 'T'), /lower/);
  s.act(id, 'handover', { km: 1100 }, 'T');
  assert.equal(status(a), 'out');
  assert.throws(() => s.act(id, 'cancel', {}, 'T'));
  s.act(id, 'return', { km: 1500, state: 'cleaning' }, 'T');
  assert.equal(status(a), 'cleaning');
  assert.equal(one(id).status, 'returned');
  assert.equal(s.snapshot().vehicles[0].odometer, 1500);
  s.setState(a, 'ready', 'T');
  assert.equal(status(a), 'available');
});
test('a late car shows as late and still blocks bookings that start now', () => {
  const { s, a, status } = setup();
  const id = s.addReservation(guest({ vehicle_id: a, from_at: now(-D), to_at: now(H) }), 'T');
  s.act(id, 'handover', {}, 'T');
  s.run('UPDATE reservations SET to_at = ? WHERE id = ?', now(-H), id);
  assert.equal(status(a), 'late');
  assert.throws(() => s.addReservation(guest({ vehicle_id: a, from_at: now(-H / 2), to_at: now(D) }), 'T'), /already booked/);
});
test('cars off the road cannot be handed over; booked cars cannot be removed', () => {
  const { s, a } = setup();
  const id = s.addReservation(guest({ vehicle_id: a, from_at: now(H) }), 'T');
  s.setState(a, 'repair', 'T');
  assert.throws(() => s.act(id, 'handover', {}, 'T'), /isn't ready/);
  assert.throws(() => s.saveVehicle(a, car('AAA', { state: 'retired' }), 'T'), /still has reservation/);
});
test('a price change applies to new bookings only', () => {
  const { s, a, one } = setup();
  const id = s.addReservation(guest({ vehicle_id: a }), 'T');
  s.saveModel('subaru-xv', { make: 'Subaru', model: 'XV', usd: 99, xcd: '', seats: 5, bags: 2, doors: 4 });
  s.editReservation(id, guest({ vehicle_id: a, to_at: now(6 * D), version: 1 }), 'T');
  assert.equal(one(id).total, 63 * 4 + 45);
  assert.match(s.websiteCatalogue(), /"usd":99/);
  assert.throws(() => s.editReservation(id, guest({ vehicle_id: a, version: 1 }), 'T'), /Someone else/);
});
test('a failed change leaves nothing half-saved', () => {
  const { s } = setup();
  assert.throws(() => s.addReservation(guest({ agreed: 'abc' }), 'T'));
  assert.equal(s.snapshot().reservations.length, 0);
});
test('payments: part paid, refunds, mistakes and cents', () => {
  const { s, a, one } = setup();
  const id = s.addReservation(guest({ vehicle_id: a }), 'T'); // US$234
  s.act(id, 'payment', { amount: '100.10', method: 'Card' }, 'T');
  assert.equal(one(id).due, 133.9);
  assert.throws(() => s.act(id, 'payment', { amount: '200', kind: 'refund', method: 'Cash' }, 'T'), /Only US\$100.10/);
  s.act(id, 'payment', { amount: '133.90', method: 'Cash' }, 'T');
  assert.equal(one(id).due, 0);
  s.act(id, 'unpay', { payment_id: s.snapshot().payments[0].id }, 'T');
  assert.equal(one(id).due, 133.9);
  for (const amount of ['', '-5', '1.234', 'abc', '0']) assert.throws(() => s.act(id, 'payment', { amount, method: 'Cash' }, 'T'), /Enter the amount/);
  s.act(id, 'cancel', {}, 'T');
  assert.throws(() => s.act(id, 'payment', { amount: 5, method: 'Cash' }, 'T'), /cancelled/);
  s.act(id, 'payment', { amount: '100.10', kind: 'refund', method: 'Card' }, 'T');
  assert.equal(one(id).received, 0);
});
test('maintenance jobs can take a car off the road and be finished', () => {
  const { s, a, status } = setup();
  const id = s.saveJob(null, { vehicle_id: a, title: 'Brakes', due: now(D).slice(0, 10), off_road: 'on' }, 'T');
  assert.equal(status(a), 'repair');
  s.saveJob(id, { vehicle_id: a, title: 'Brakes', cost: 300, done: 'on' }, 'T');
  assert.ok(s.snapshot().jobs[0].done_at);
});
test('staff can type any address; the website cannot', () => {
  const { s, one } = setup();
  assert.equal(one(s.addReservation(guest({ pickup: 'Some Hotel' }), 'T')).pickup, 'Some Hotel');
  assert.throws(() => s.addFromWebsite({ ...guest({ pickup: 'Some Hotel' }), key: 'k' }), /pick-up location/);
});
test('demo data loads', () => { const s = openStore(':memory:'); fillDemo(s); assert.equal(s.snapshot().vehicles.length, 7); });

test('server: sign-in, privacy and files', async t => {
  const store = openStore(':memory:');
  const app = createApp({ store, setupCode: 'code' });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  t.after(() => app.server.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const post = (url, body, headers = {}) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

  for (const p of ['/api/state', '/api/history/vehicles/1']) assert.equal((await fetch(base + p)).status, 401);
  assert.equal((await post('/api/reservations', guest())).status, 401);
  for (const p of ['/data/fleet.db', '/server/server.js', '/package.json', '/js/%2e%2e/package.json', '/js/..%2fpackage.json', '/source-images/']) assert.equal((await fetch(base + p)).status, 404, p);
  for (const p of ['/', '/reservation.html', '/admin/', '/css/styles.css']) assert.equal((await fetch(base + p)).status, 200, p);

  const user = { name: 'Owner', email: 'o@example.com', password: 'fixture-pass-1' };
  assert.equal((await post('/api/setup', { ...user, code: 'wrong' })).status, 403);
  assert.equal((await post('/api/setup', { ...user, password: 'short', code: 'code' })).status, 400);
  assert.equal((await post('/api/setup', { ...user, code: 'code' })).status, 200);
  assert.equal((await post('/api/setup', { ...user, code: 'code' })).status, 409);
  assert.equal((await post('/api/login', { ...user, password: 'nope' })).status, 401);
  const login = await post('/api/login', user);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.match(login.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  assert.equal((await fetch(`${base}/api/state`, { headers: { cookie } })).status, 200);
  assert.equal((await post('/api/vehicles', car('B'), { cookie, origin: 'https://evil.example' })).status, 403);
  assert.equal((await post('/api/vehicles', car('B'), { cookie })).status, 200);
  const staff = { 'Content-Type': 'application/json', cookie }, made = await (await post('/api/reservations', guest(), { cookie })).json();
  const edited = await (await fetch(`${base}/api/reservations/${made.id}`, { method: 'PUT', headers: staff, body: JSON.stringify(guest({ first: 'New', version: made.state.reservations[0].version })) })).json();
  assert.equal(edited.id, made.id);
  assert.match(store.history('reservations', made.id)[0].text, new RegExp(`CA-${1000 + made.id} details changed`));
  assert.equal((await post('/api/logout', {}, { cookie })).status, 200);
  assert.equal((await fetch(`${base}/api/state`, { headers: { cookie } })).status, 401);
  for (let i = 0; i < 8; i++) await post('/api/login', { ...user, password: 'nope' });
  assert.equal((await post('/api/login', user)).status, 429);
  assert.equal((await post('/api/bookings', { ...guest(), key: 'k' })).status, 200);
  for (let i = 0; i < 12; i++) await post('/api/bookings', { ...guest(), key: `k${i}` });
  assert.equal((await post('/api/bookings', { ...guest(), key: 'z' })).status, 429);
});

const PHOTO = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200)]).toString('base64')}`;
const driver = { dob: '1990-02-03', address: '1 Test Street', licence_no: 'T-1', licence_country: 'Testland', licence_expiry: '2099-01-01' };
test('driver details are optional, checked, and kept when staff edit something else', () => {
  const { s, one } = setup(), web = more => s.addFromWebsite({ ...guest(more), key: Object.keys(more).join() || 'none' });
  web({});
  assert.throws(() => web({ dob: '2024-01-01' }), /year of birth/);
  assert.throws(() => web({ licence_expiry: now(3 * D).slice(0, 10) }), /valid until/);
  assert.throws(() => web({ photo: 'data:image/jpeg;base64,PHN2Zz4=' }), /JPG or PNG/);
  assert.throws(() => web({ photo: PHOTO.replace('jpeg', 'svg+xml') }), /JPG or PNG/);
  const id = s.addReservation(guest(driver), 'T');
  s.editReservation(id, guest({ first: 'New', version: 1 }), 'T');
  assert.deepEqual(Object.fromEntries(Object.keys(driver).map(k => [k, one(id)[k]])), driver);
  s.editReservation(id, guest({ ...driver, dob: '', version: 2 }), 'T');
  assert.equal(one(id).dob, null);
});
test('licence photos are saved as private files, and deleting one removes the file', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'licences-')), files = () => readdirSync(dir).length;
  try {
    const s = openStore(':memory:', { photoDir: dir });
    s.addFromWebsite({ ...guest(driver), photo: PHOTO, key: 'k' });
    s.addFromWebsite({ ...guest(driver), photo: PHOTO, key: 'k' });
    const r = s.snapshot().reservations[0];
    assert.deepEqual([files(), r.photo, 'licence_photo' in r, s.licencePhoto(r.id)[0]], [1, true, false, 0xff]);
    s.act(r.id, 'photo', { photo: PHOTO }, 'T');
    assert.equal(files(), 1);
    s.act(r.id, 'unphoto', {}, 'T');
    assert.equal(files(), 0);
    assert.throws(() => s.licencePhoto(r.id), /no licence photo/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test('server: only signed-in staff can open a licence photo', async t => {
  const store = openStore(':memory:'), app = createApp({ store, setupCode: 'code' });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  t.after(() => app.server.close());
  const base = `http://127.0.0.1:${app.server.address().port}/api/`;
  const post = (url, body, headers) => fetch(base + url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const big = `data:image/jpeg;base64,${Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(1e6)]).toString('base64')}`;
  assert.equal((await post('bookings', { ...guest(), key: 'k', photo: big })).status, 200);
  const { id } = store.snapshot().reservations[0];
  assert.equal((await fetch(`${base}licence/${id}`)).status, 401);
  assert.equal((await post(`reservations/${id}/unphoto`, {})).status, 401);
  const cookie = (await post('setup', { name: 'Owner', email: 'o@example.com', password: 'fixture-pass-1', code: 'code' })).headers.get('set-cookie').split(';')[0];
  const res = await fetch(`${base}licence/${id}`, { headers: { cookie } });
  assert.deepEqual([res.status, res.headers.get('content-type'), res.headers.get('cache-control'), (await res.arrayBuffer()).byteLength], [200, 'image/jpeg', 'no-store', 1e6 + 4]);
  assert.equal((await fetch(`${base}licence/999`, { headers: { cookie } })).status, 404);
});

const bring = (s, kind, rows, more) => s.importRows(kind, { rows, order: 'mdy', currency: 'XCD', commit: true, ...more }, 'T');
const us = t => `${t.slice(5, 7)}/${t.slice(8, 10)}/${t.slice(0, 4)} ${t.slice(11)}`;
const old = (more = {}) => ({ number: '900', name: 'Test Person', phone: '767 555 0111', from: us(now(2 * D)), to: us(now(5 * D)), vehicle: 'BB 12 - Toyota Rush', status: 'confirmed', total: 'EC$1,234.56', due: 'EC$234.56', pickup: 'A Hotel', ...more });

test('import: checking saves nothing, and importing twice makes no copies', () => {
  const { s } = setup(), rows = [{ plate: 'BB12', make: 'Toyota', model: 'Rush', year: '2019' }];
  assert.equal(bring(s, 'cars', rows, { commit: false })[0].result, 'new');
  assert.equal(s.snapshot().vehicles.length, 1);
  bring(s, 'cars', rows); bring(s, 'bookings', [old()]); bring(s, 'customers', [{ name: 'Person, Test', email: 'p@example.com' }]);
  assert.deepEqual([bring(s, 'cars', rows)[0].result, bring(s, 'bookings', [old()])[0].result, bring(s, 'customers', [{ name: 'X Y', email: 'P@example.com' }])[0].result], ['skip', 'skip', 'skip']);
  const x = s.snapshot(), r = x.reservations[0];
  assert.deepEqual([x.vehicles.length, x.reservations.length, x.contacts.length, x.contacts[0].first], [2, 1, 1, 'Test']);
  assert.deepEqual([r.total, r.received, r.due, r.currency, r.status, r.pickup], [1234.56, 1000, 234.56, 'XCD', 'confirmed', 'A Hotel']);
  assert.doesNotMatch(s.websiteCatalogue(), /Rush/);
});
test('import: a clash becomes a request, the car that is out keeps its car, and one bad row does not stop the rest', () => {
  const { s } = setup();
  bring(s, 'cars', [{ plate: 'BB12', model: 'Toyota Rush' }]);
  const out = bring(s, 'bookings', [old(), old({ number: '901', status: 'out', from: us(now(-D)) }), old({ number: '902', from: '13/45/2026' }), old({ number: '903', vehicle: 'Unknown' })]);
  assert.deepEqual(out.map(x => x.result), ['new', 'new', 'problem', 'problem']);
  const by = Object.fromEntries(s.snapshot().reservations.map(r => [r.old_ref, r]));
  assert.deepEqual([by[900].status, by[900].vehicle_id, by[901].status], ['request', null, 'out']);
});
test('import: dates and amounts are read the way the file writes them', () => {
  assert.deepEqual(readDate('03/04/2026 1:05 PM', 'dmy'), { day: '2026-04-03', time: '13:05' });
  assert.deepEqual(readDate('03/04/2026', 'mdy'), { day: '2026-03-04', time: null });
  assert.equal(readDate('Dec 24, 2026 12:00 AM').time, '00:00');
  assert.equal(readDate('02/30/2026', 'mdy'), null);
  assert.deepEqual(readMoney('US$1,234.50'), { cents: 123450, currency: 'USD' });
  assert.throws(() => readMoney('1.234,50'));
});
test('import: refunds and cancelled bookings keep the right balance', () => {
  const { s } = setup();
  bring(s, 'cars', [{ plate: 'BB12', model: 'Toyota Rush' }]);
  const m = { total: 'EC$500.00', paid: 'EC$600.00', refunded: 'EC$100.00', due: 'EC$0.00' };
  bring(s, 'bookings', [old({ number: '1', ...m }), old({ number: '2', ...m, paid: 'EC$500.00', refunded: '', status: 'returned', from: us(now(-5 * D)), to: us(now(-3 * D)) }), old({ number: '3', status: 'cancelled', total: 'EC$500.00', paid: 'EC$0.00', refunded: 'EC$0.00', due: 'EC$0.00' })]);
  const by = Object.fromEntries(s.snapshot().reservations.map(r => [r.old_ref, r]));
  assert.deepEqual([by[1].received, by[1].due, by[2].received, by[2].due, by[3].received], [500, 0, 500, 0, 0]);
});
test('import: a booking without contact details takes them from the one customer with that name', () => {
  const { s } = setup();
  bring(s, 'cars', [{ plate: 'BB12', model: 'Toyota Rush' }]);
  bring(s, 'customers', [{ name: 'Test Person', phone: '767 555 0111' }, { name: 'Two Same', phone: '767 555 0112' }, { name: 'Two Same', phone: '767 555 0113' }]);
  const out = bring(s, 'bookings', [old({ phone: '' }), old({ number: '901', phone: '', name: 'Two Same', status: 'cancelled' })]);
  const by = Object.fromEntries(s.snapshot().reservations.map(r => [r.old_ref, r.phone]));
  assert.deepEqual([by[900], by[901]], ['767 555 0111', '']);
  assert.match(out[1].notes.join(), /several customers/);
});
test('import: similar model names stay separate', () => {
  const { s } = setup();
  bring(s, 'cars', [{ plate: 'C1', make: 'Suzuki', model: 'SX4' }, { plate: 'C2', make: 'Suzuki', model: 'SX4 S-Cross' }, { plate: 'C3', model: '2018 Honda CR-V' }]);
  assert.deepEqual(s.snapshot().vehicles.filter(v => v.plate[0] === 'C').map(v => v.model_id).sort(), ['honda-crv', 'suzuki-sx4', 'suzuki-sx4-s-cross']);
});
