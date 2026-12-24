// Database and business rules: models, vehicles, reservations and their history.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import vm from 'node:vm';
import { makeImport } from './import.js';

export class Problem extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const need = (ok, message, status) => { if (!ok) throw new Problem(message, status); };

// Dominica is UTC-4 all year. Every time is stored as Dominica local time, "2027-02-10T10:00".
export const now = (offsetMs = 0) => new Date(Date.now() - 4 * 36e5 + offsetMs).toISOString().slice(0, 16);

export const catalogue = vm.runInNewContext(
  `${readFileSync(new URL('../js/catalogue.js', import.meta.url), 'utf8')};({ XCD_PER_USD, LOCATIONS, RETURN_FEES, VEHICLES })`);
const { XCD_PER_USD, LOCATIONS, RETURN_FEES, VEHICLES } = catalogue;

const SCHEMA = `
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, password TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users ON DELETE CASCADE, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS models (id TEXT PRIMARY KEY, make TEXT NOT NULL, model TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', usd INTEGER NOT NULL, xcd INTEGER,
    seats INTEGER NOT NULL, bags INTEGER NOT NULL, doors INTEGER NOT NULL, alt TEXT NOT NULL DEFAULT '', on_site INTEGER NOT NULL DEFAULT 0);
  CREATE TABLE IF NOT EXISTS vehicles (id INTEGER PRIMARY KEY, model_id TEXT NOT NULL REFERENCES models, plate TEXT NOT NULL UNIQUE COLLATE NOCASE, colour TEXT NOT NULL DEFAULT '',
    year INTEGER, gear TEXT NOT NULL DEFAULT 'Automatic', state TEXT NOT NULL DEFAULT 'ready', odometer INTEGER, service_due TEXT, insurance_due TEXT, notes TEXT NOT NULL DEFAULT '');
  CREATE TABLE IF NOT EXISTS reservations (id INTEGER PRIMARY KEY, web_key TEXT UNIQUE, source TEXT NOT NULL, status TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1, created TEXT NOT NULL,
    model_id TEXT NOT NULL REFERENCES models, vehicle_id INTEGER REFERENCES vehicles, from_at TEXT NOT NULL, to_at TEXT NOT NULL, pickup TEXT NOT NULL, dropoff TEXT NOT NULL,
    first TEXT NOT NULL, last TEXT NOT NULL, email TEXT NOT NULL, phone TEXT NOT NULL, arrival TEXT NOT NULL, notes TEXT NOT NULL, gear TEXT NOT NULL, baby INTEGER NOT NULL, booster INTEGER NOT NULL,
    pay TEXT NOT NULL, currency TEXT NOT NULL, rate INTEGER NOT NULL, days INTEGER NOT NULL, fee INTEGER NOT NULL, agreed REAL, paid INTEGER NOT NULL DEFAULT 0,
    out_at TEXT, in_at TEXT, out_km INTEGER, in_km INTEGER);
  CREATE INDEX IF NOT EXISTS by_vehicle ON reservations (vehicle_id, status);
  CREATE TABLE IF NOT EXISTS payments (id INTEGER PRIMARY KEY, reservation_id INTEGER NOT NULL REFERENCES reservations, at TEXT NOT NULL, who TEXT NOT NULL, cents INTEGER NOT NULL, method TEXT NOT NULL, removed INTEGER NOT NULL DEFAULT 0);
  CREATE INDEX IF NOT EXISTS by_reservation ON payments (reservation_id);
  CREATE TABLE IF NOT EXISTS jobs (id INTEGER PRIMARY KEY, vehicle_id INTEGER NOT NULL REFERENCES vehicles, title TEXT NOT NULL, due TEXT, cost INTEGER, notes TEXT NOT NULL DEFAULT '', done_at TEXT);
  CREATE TABLE IF NOT EXISTS contacts (id INTEGER PRIMARY KEY, key TEXT NOT NULL UNIQUE, first TEXT NOT NULL, last TEXT NOT NULL, email TEXT NOT NULL, phone TEXT NOT NULL, notes TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, at TEXT NOT NULL, who TEXT NOT NULL, vehicle_id INTEGER, reservation_id INTEGER, text TEXT NOT NULL);
`;

// Input checks. Each returns a clean value or stops with a message staff or customers can act on.
const text = (v, label, { max = 120, required = false } = {}) => {
  const s = typeof v === 'string' ? v.trim() : '';
  need(s || !required, `Enter ${label}.`);
  need(s.length <= max, `Shorten ${label} to ${max} characters or fewer.`);
  return s;
};
const whole = (v, label, { min = 0, max = 9999999, required = false } = {}) => {
  if (v === '' || v === null || v === undefined) { need(!required, `Enter ${label}.`); return null; }
  const n = Number(v);
  need(Number.isInteger(n) && n >= min && n <= max, `Enter ${label} as a whole number from ${min} to ${max}.`);
  return n;
};
const choice = (v, list, label) => { need(list.includes(v), `Choose ${label}.`); return v; };
const isTime = s => typeof s === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(s) && !Number.isNaN(Date.parse(`${s}Z`)) && new Date(`${s}Z`).toISOString().slice(0, 16) === s;
const time = (v, label) => { need(isTime(v), `Choose ${label}.`); return v; };
const day = (v, label) => { if (!v) return null; need(isTime(`${v}T00:00`), `Choose a valid ${label}.`); return v; };
// Money received is kept in cents, so card amounts like 882.07 stay exact
const cents = (v, label) => {
  const s = String(v ?? '').replace(/,/g, '').trim();
  need(/^\d{1,7}(\.\d{1,2})?$/.test(s) && Number(s) > 0, `Enter ${label} as a number like 250 or 250.50.`);
  return Math.round(Number(s) * 100);
};
// Licence photos arrive as a data: address and are always JPEG, because the pages convert them before sending
const jpeg = v => {
  const m = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(typeof v === 'string' ? v : '');
  const bytes = Buffer.from(m?.[1] ?? '', 'base64');
  need(bytes.length > 100 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff, 'Choose a JPG or PNG picture of the licence.');
  need(bytes.length <= 3e6, 'That photo is too big. Choose one under 3 MB.', 413);
  return bytes;
};
// Photos are separate files, so they are never copied into the daily backups and deleting one really removes it
function photoStore(dir) {
  const memory = new Map();
  if (!dir) return { save: (name, bytes) => memory.set(name, bytes), read: name => memory.get(name), remove: name => memory.delete(name) };
  const at = name => path.join(dir, name);
  return {
    save(name, bytes) { mkdirSync(dir, { recursive: true }); writeFileSync(at(name), bytes, { mode: 0o600 }); },
    read(name) { try { return readFileSync(at(name)); } catch { return undefined; } },
    remove(name) { try { unlinkSync(at(name)); } catch (e) { if (e.code !== 'ENOENT') throw e; } },
  };
}
const isEmail = s => /^\S+@\S+\.\S+$/.test(s);

const STATES = ['ready', 'cleaning', 'repair', 'retired'];
const STATE_TEXT = { ready: 'Marked ready to rent', cleaning: 'Marked as needing cleaning', repair: 'Taken off the road for repair', retired: 'Removed from the fleet' };
const METHODS = ['Cash', 'Card', 'Bank transfer', 'Payment link'];
const cash = (n, currency) => `${currency === 'XCD' ? 'EC' : 'US'}$${(n / 100).toLocaleString('en-US', { minimumFractionDigits: n % 100 ? 2 : 0 })}`;
const GEARS =['Automatic', 'Manual'];
const km = n => (n === null ? '' : `, ${n.toLocaleString('en-US')} km`);

export function openStore(file, { photoDir } = {}) {
  const photos = photoStore(photoDir);
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  const all = (sql, ...a) => db.prepare(sql).all(...a);
  const get = (sql, ...a) => db.prepare(sql).get(...a);
  const run = (sql, ...a) => db.prepare(sql).run(...a);
  const insert = (table, row) => Number(run(`INSERT INTO ${table} (${Object.keys(row)}) VALUES (${Object.keys(row).map(() => '?')})`, ...Object.values(row)).lastInsertRowid);
  const update = (table, id, row) => run(`UPDATE ${table} SET ${Object.keys(row).map(k => `${k} = ?`)} WHERE id = ?`, ...Object.values(row), id);
  const log = (who, reservation_id, vehicle_id, message) => insert('events', { at: now(), who, reservation_id, vehicle_id, text: message });
  // Each change is saved completely or not at all
  const atomic = fn => (...args) => {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(...args); db.exec('COMMIT'); return result; } catch (e) { db.exec('ROLLBACK'); throw e; }
  };

  if (!get('SELECT 1 FROM models')) {
    for (const v of VEHICLES) insert('models', { id: v.id, make: v.make, model: v.model, note: v.note || '', usd: v.usd, xcd: v.xcd ?? null, seats: v.seats, bags: v.bags, doors: v.doors, alt: v.alt, on_site: 1 });
  }

  if (!all('PRAGMA table_info(reservations)').some(c => c.name === 'old_ref')) db.exec('ALTER TABLE reservations ADD COLUMN old_ref TEXT');
  for (const name of ['dob', 'address', 'licence_no', 'licence_country', 'licence_expiry', 'licence_photo']) {
    if (!all('PRAGMA table_info(reservations)').some(c => c.name === name)) db.exec(`ALTER TABLE reservations ADD COLUMN ${name} TEXT`);
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS by_old_ref ON reservations (old_ref)');
  // The first version only had a "paid" tick: turn each into a payment of the full total
  for (const r of all('SELECT * FROM reservations WHERE paid = 1')) {
    insert('payments', { reservation_id: r.id, at: r.in_at ?? r.out_at ?? r.created, who: 'Staff', cents: Math.round((r.agreed ?? r.rate * r.days + r.fee) * 100), method: 'Cash' });
    update('reservations', r.id, { paid: 0 });
  }

  const findModel = id => { const m = get('SELECT * FROM models WHERE id = ?', String(id ?? '')); need(m, 'Choose a model.'); return m; };
  const findVehicle = id => { const v = get('SELECT * FROM vehicles WHERE id = ?', Number(id) || 0); need(v, 'Choose a car.'); return v; };
  const findReservation = id => { const r = get('SELECT * FROM reservations WHERE id = ?', Number(id) || 0); need(r, 'That reservation no longer exists.', 404); return r; };

  // A car is taken by confirmed bookings and by rentals still out, including late ones
  function checkFree(vehicleId, from, to, exceptId = 0) {
    const clash = get(`SELECT * FROM reservations WHERE vehicle_id = ? AND id <> ? AND status IN ('confirmed','out')
      AND min(from_at, coalesce(out_at, from_at)) < ? AND CASE status WHEN 'out' THEN max(to_at, ?) ELSE to_at END > ?`, vehicleId, exceptId, to, now(), from);
    need(!clash, clash && `That car is already booked by ${clash.first} ${clash.last} (${ref(clash.id)}) at that time. Choose another car or change the dates.`, 409);
  }
  const ref = id => `CA-${1000 + id}`;
  const photoName = () => `${randomBytes(16).toString('hex')}.jpg`;

  function price(b, model, old) {
    const same = old && old.model_id === model.id && old.currency === b.currency; // keep the rate the customer was quoted
    const rate = same ? old.rate : b.currency === 'XCD' ? model.xcd ?? Math.round(model.usd * XCD_PER_USD) : model.usd;
    const usdFee = RETURN_FEES[b.dropoff] || 0;
    return { rate, days: Math.max(1, Math.ceil((Date.parse(`${b.to_at}Z`) - Date.parse(`${b.from_at}Z`)) / 864e5)), fee: b.currency === 'XCD' ? Math.round(usdFee * XCD_PER_USD) : usdFee };
  }

  function readBooking(b, { web = false, old } = {}) {
    // Customers pick from the list; staff can also type a hotel or other address
    const place = (v, label) => (web ? choice(v, LOCATIONS, label) : text(v, label, { required: true, max: 160 }));
    const model = findModel(b.model_id);
    const row = {
      model_id: model.id,
      from_at: time(b.from_at, 'a pick-up date and time'), to_at: time(b.to_at, 'a return date and time'),
      pickup: place(b.pickup, 'a pick-up location'), dropoff: place(b.dropoff, 'a return location'),
      first: text(b.first, 'a first name', { required: true }), last: text(b.last, 'a last name', { required: true }),
      email: text(b.email, 'an email address', { required: web }), phone: text(b.phone, 'a phone number', { required: true, max: 40 }),
      arrival: text(b.arrival, 'the flight or ferry number'), notes: text(b.notes, 'the notes', { max: 2000 }),
      dob: day(b.dob ?? old?.dob, 'date of birth'), address: text(b.address ?? old?.address, 'the address', { max: 300 }),
      licence_no: text(b.licence_no ?? old?.licence_no, 'the licence number', { max: 40 }), licence_country: text(b.licence_country ?? old?.licence_country, 'the country that issued the licence', { max: 60 }),
      licence_expiry: day(b.licence_expiry ?? old?.licence_expiry, 'licence expiry date'),
      gear: choice(b.gear || 'No preference', ['No preference', ...GEARS], 'a transmission'),
      baby: whole(b.baby, 'baby chairs', { max: 3 }) ?? 0, booster: whole(b.booster, 'booster seats', { max: 3 }) ?? 0,
      pay: choice(b.pay || 'pickup', ['pickup', 'link'], 'how the customer will pay'), currency: choice(b.currency || 'USD', ['USD', 'XCD'], 'a currency'),
    };
    need(!row.email || isEmail(row.email), 'Enter an email address like name@example.com.');
    need(row.phone.replace(/\D/g, '').length >= 7, 'Enter a phone number with area code.');
    need(row.to_at > row.from_at, 'Choose a return time after the pick-up time.');
    need(Date.parse(row.to_at) - Date.parse(row.from_at) <= 366 * 864e5, 'Choose a return date within a year of pick-up.');
    need(!row.dob || (row.dob > '1900' && Number(now().slice(0, 4)) - Number(row.dob.slice(0, 4)) >= 16), 'Check the year of birth.');
    if (web) {
      need(!row.licence_expiry || row.licence_expiry >= row.to_at.slice(0, 10), 'The licence must be valid until you return the car. Check the expiry date.');
      need(model.on_site, 'Choose a vehicle.');
      need(row.from_at >= now(-15 * 6e4), 'Choose a pick-up time that is still to come.');
    }
    return { ...row, ...price(row, model, old) };
  }

  // Staff may agree their own total. Models brought over from the old system have no rate until one is set.
  function agreedTotal(b, row) {
    const given = String(b.agreed ?? '').trim();
    if (given) return Number(given) === 0 ? 0 : cents(given, 'the agreed total') / 100;
    need(row.rate > 0, 'This model has no daily rate yet. Set one under Prices, or enter an agreed total.');
    return null;
  }

  const addFromWebsite = atomic(b => {
    const web_key = text(b.key, 'the booking key', { required: true, max: 80 });
    let r = get('SELECT * FROM reservations WHERE web_key = ?', web_key); // a retry must not book twice
    if (!r) {
      const row = readBooking(b, { web: true }), photo = b.photo ? jpeg(b.photo) : null, name = photo && photoName();
      const id = insert('reservations', { ...row, licence_photo: name, web_key, source: 'web', status: 'request', created: now() });
      log('Website', id, null, 'Request received from the website');
      if (photo) photos.save(name, photo);
      r = findReservation(id);
    }
    return { ref: ref(r.id), total: r.rate * r.days + r.fee, currency: r.currency };
  });

  const addReservation = atomic((b, who) => {
    const row = readBooking(b);
    const vehicle = b.vehicle_id ? findVehicle(b.vehicle_id) : null;
    if (vehicle) { need(vehicle.state !== 'retired', 'That car is no longer in the fleet.'); checkFree(vehicle.id, row.from_at, row.to_at); }
    const id = insert('reservations', { ...row, agreed: agreedTotal(b, row), vehicle_id: vehicle?.id ?? null, source: 'staff', status: vehicle ? 'confirmed' : 'request', created: now() });
    log(who, id, vehicle?.id ?? null, vehicle ? `Reservation ${ref(id)} added and confirmed with ${vehicle.plate}` : 'Reservation added, no car assigned yet');
    return id;
  });

  const editReservation = atomic((id, b, who) => {
    const old = findReservation(id);
    need(['request', 'confirmed', 'out'].includes(old.status), 'This reservation is closed, so it can no longer be changed.', 409);
    need(old.version === Number(b.version), 'Someone else changed this reservation while you had it open. Close it, open it again and redo your change.', 409);
    const row = readBooking(b, { old });
    const vehicle = b.vehicle_id ? findVehicle(b.vehicle_id) : null;
    if (old.status !== 'request') {
      need(vehicle, 'A confirmed reservation needs a car.');
      need(old.status !== 'out' || vehicle.id === old.vehicle_id, 'The car is with the customer. Record its return before changing the car.');
      need(vehicle.state !== 'retired', 'That car is no longer in the fleet.');
      checkFree(vehicle.id, old.out_at && old.out_at < row.from_at ? old.out_at : row.from_at, row.to_at, old.id);
    }
    update('reservations', id, { ...row, vehicle_id: vehicle?.id ?? null, agreed: agreedTotal(b, row), version: old.version + 1 });
    log(who, id, vehicle?.id ?? null, `Reservation ${ref(id)} details changed`);
  });

  const ACTIONS = {
    confirm(r, b, who) {
      need(r.status === 'request', 'This request was already handled.', 409);
      const v = findVehicle(b.vehicle_id || r.vehicle_id);
      need(v.state !== 'retired', 'That car is no longer in the fleet.');
      need(r.to_at > now(), 'The return time has passed. Change the dates first.');
      checkFree(v.id, r.from_at, r.to_at, r.id);
      log(who, r.id, v.id, `${ref(r.id)} confirmed with ${v.plate}`);
      return { status: 'confirmed', vehicle_id: v.id };
    },
    handover(r, b, who) {
      need(r.status === 'confirmed', 'Only a confirmed reservation can be handed over.', 409);
      const v = findVehicle(r.vehicle_id);
      need(!get("SELECT 1 FROM reservations WHERE vehicle_id = ? AND status = 'out'", v.id), `${v.plate} is still out. Record its return first, or choose another car.`, 409);
      need(v.state === 'ready', `${v.plate} isn't ready to rent. Mark it ready first, or choose another car.`, 409);
      need(r.to_at > now(), 'The return time has passed. Change the return time first.');
      checkFree(v.id, now(), r.to_at, r.id);
      const reading = whole(b.km, 'the odometer reading');
      need(reading === null || reading >= (v.odometer ?? 0), `The odometer can't be lower than the last reading (${v.odometer} km).`);
      if (reading !== null) update('vehicles', v.id, { odometer: reading });
      log(who, r.id, v.id, `${v.plate} handed over to ${r.first} ${r.last}${km(reading)}`);
      return { status: 'out', out_at: now(), out_km: reading };
    },
    return(r, b, who) {
      need(r.status === 'out', 'Only a car that is out can be returned.', 409);
      const v = findVehicle(r.vehicle_id);
      const state = choice(b.state, ['ready', 'cleaning', 'repair'], 'the condition of the car');
      const note = text(b.note, 'the note', { max: 500 });
      const reading = whole(b.km, 'the odometer reading');
      need(reading === null || reading >= (r.out_km ?? v.odometer ?? 0), `The odometer can't be lower than the last reading (${r.out_km ?? v.odometer} km).`);
      update('vehicles', v.id, { state, ...(reading === null ? {} : { odometer: reading }) });
      log(who, r.id, v.id, `${v.plate} returned by ${r.first} ${r.last}${km(reading)}. ${STATE_TEXT[state]}${note ? `. ${note}` : ''}`);
      return { status: 'returned', in_at: now(), in_km: reading };
    },
    cancel(r, b, who) {
      need(['request', 'confirmed'].includes(r.status), "This reservation can't be cancelled now.", 409);
      log(who, r.id, r.vehicle_id, `${ref(r.id)} ${r.status === 'request' ? 'declined' : 'cancelled'}`);
      return { status: 'cancelled' };
    },
    reopen(r, b, who) {
      need(r.status === 'cancelled', 'Only a cancelled reservation can be reopened.', 409);
      log(who, r.id, null, `${ref(r.id)} reopened as a request`);
      return { status: 'request', vehicle_id: null };
    },
    payment(r, b, who) {
      const refund = b.kind === 'refund', amount = cents(b.amount, 'the amount'), method = choice(b.method, METHODS, 'how it was paid');
      const received = get('SELECT coalesce(sum(cents), 0) n FROM payments WHERE removed = 0 AND reservation_id = ?', r.id).n;
      need(refund || r.status !== 'cancelled', 'This reservation is cancelled, so only a refund can be recorded.', 409);
      need(!refund || amount <= received, `Only ${cash(received, r.currency)} has been received, so you can't refund more than that.`);
      insert('payments', { reservation_id: r.id, at: now(), who, cents: refund ? -amount : amount, method });
      log(who, r.id, null, `${refund ? 'Refunded' : 'Received'} ${cash(amount, r.currency)}, ${method.toLowerCase()}`);
      return {};
    },
    photo(r, b, who) {
      const bytes = jpeg(b.photo), name = photoName();
      photos.save(name, bytes);
      log(who, r.id, null, r.licence_photo ? 'Licence photo replaced' : 'Licence photo added');
      return { licence_photo: name };
    },
    unphoto(r, b, who) {
      need(r.licence_photo, 'That photo was already deleted.', 404);
      log(who, r.id, null, 'Licence photo deleted');
      return { licence_photo: null };
    },
    // For entries made by mistake. The entry is hidden, not erased, and the history says who did it.
    unpay(r, b, who) {
      const p = get('SELECT * FROM payments WHERE removed = 0 AND id = ? AND reservation_id = ?', Number(b.payment_id) || 0, r.id);
      need(p, 'That payment was already removed.', 404);
      const left = get('SELECT coalesce(sum(cents), 0) n FROM payments WHERE removed = 0 AND reservation_id = ?', r.id).n - p.cents;
      need(left >= 0, 'Remove the refund first.', 409);
      update('payments', p.id, { removed: 1 });
      log(who, r.id, null, `Removed the ${p.cents < 0 ? 'refund' : 'payment'} of ${cash(Math.abs(p.cents), r.currency)} entered by ${p.who}`);
      return {};
    },
  };
  const actSaved = atomic((id, action, b, who) => {
    need(Object.hasOwn(ACTIONS, action), 'Unknown action.', 404);
    const r = findReservation(id), changes = ACTIONS[action](r, b, who);
    update('reservations', r.id, { ...changes, version: r.version + 1 });
    return 'licence_photo' in changes ? r.licence_photo : null;
  });
  const act = (id, action, b, who) => {
    const replaced = actSaved(id, action, b, who);
    if (replaced) photos.remove(replaced); // only once the change is saved
  };
  const licencePhoto = id => {
    const { licence_photo: name } = findReservation(id), bytes = name && photos.read(name);
    need(bytes, 'There is no licence photo for this reservation.', 404);
    return bytes;
  };

  const saveVehicle = atomic((id, b, who) => {
    const old = id ? findVehicle(id) : null;
    const row = {
      model_id: findModel(b.model_id).id, plate: text(b.plate, 'the plate number', { required: true, max: 20 }).toUpperCase(), colour: text(b.colour, 'the colour', { max: 40 }),
      year: whole(b.year, 'the year', { min: 1980, max: 2100 }), gear: choice(b.gear, GEARS, 'a transmission'), state: choice(b.state, STATES, 'a condition'),
      odometer: whole(b.odometer, 'the odometer reading'), service_due: day(b.service_due, 'service date'), insurance_due: day(b.insurance_due, 'insurance date'), notes: text(b.notes, 'the notes', { max: 2000 }),
    };
    need(!get('SELECT 1 FROM vehicles WHERE plate = ? AND id <> ?', row.plate, old?.id ?? 0), `${row.plate} is already in the fleet.`, 409);
    if (row.state === 'retired' && old) {
      const open = get("SELECT * FROM reservations WHERE vehicle_id = ? AND status IN ('confirmed','out')", old.id);
      need(!open, open && `This car still has reservation ${ref(open.id)}. Move or finish it first.`, 409);
    }
    if (old) update('vehicles', old.id, row);
    const vehicleId = old ? old.id : insert('vehicles', row);
    if (!old) log(who, null, vehicleId, 'Added to the fleet');
    else if (old.state !== row.state) log(who, null, vehicleId, STATE_TEXT[row.state]);
    else log(who, null, vehicleId, 'Vehicle details changed');
    return vehicleId;
  });
  const setState = atomic((id, state, who) => {
    const v = findVehicle(id);
    choice(state, ['ready', 'cleaning', 'repair'], 'a condition');
    if (v.state === state) return;
    update('vehicles', v.id, { state });
    log(who, null, v.id, STATE_TEXT[state]);
  });

  const saveJob = atomic((id, b, who) => {
    const old = id ? get('SELECT * FROM jobs WHERE id = ?', Number(id) || 0) : null;
    need(!id || old, 'That job no longer exists.', 404);
    const vehicle = findVehicle(b.vehicle_id);
    const row = { vehicle_id: vehicle.id, title: text(b.title, 'what needs doing', { required: true }), due: day(b.due, 'due date'), cost: whole(b.cost, 'the cost'), notes: text(b.notes, 'the notes', { max: 2000 }), done_at: b.done ? old?.done_at ?? now() : null };
    const jobId = old ? old.id : insert('jobs', row);
    if (old) update('jobs', old.id, row);
    log(who, null, vehicle.id, `Maintenance ${!old ? 'added' : !old.done_at && row.done_at ? 'done' : old.done_at && !row.done_at ? 'reopened' : 'changed'}: ${row.title}`);
    if (b.off_road && !row.done_at && vehicle.state === 'ready') { update('vehicles', vehicle.id, { state: 'repair' }); log(who, null, vehicle.id, STATE_TEXT.repair); }
    return jobId;
  });

  const saveModel = atomic((id, b) => {
    const old = id ? findModel(id) : null;
    const row = {
      make: text(b.make, 'the make', { required: true, max: 40 }), model: text(b.model, 'the model', { required: true, max: 40 }),
      usd: whole(b.usd, 'the US$ daily rate', { min: 1, max: 9999, required: true }), xcd: whole(b.xcd, 'the EC$ daily rate', { min: 1, max: 99999 }),
      seats: whole(b.seats, 'the seats', { min: 1, max: 20, required: true }), bags: whole(b.bags, 'the bags', { max: 20, required: true }), doors: whole(b.doors, 'the doors', { min: 1, max: 8, required: true }),
    };
    need(!/[<>&"]/.test(row.make + row.model), 'Use only letters, numbers and simple punctuation in the make and model.');
    if (old) { update('models', old.id, row); return old.id; }
    const newId = `${row.make} ${row.model}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    need(newId, 'Enter the make and model with letters or numbers.');
    need(!get('SELECT 1 FROM models WHERE id = ?', newId), 'That model is already on the list.', 409);
    insert('models', { id: newId, ...row });
    return newId;
  });

  // Everything the dashboard shows
  function snapshot() {
    const at = now(), soon = now(864e5), received = new Map();
    const payments = all('SELECT id, reservation_id, at, who, method, cents FROM payments WHERE removed = 0 ORDER BY at DESC, id DESC').map(({ cents: n, ...p }) => {
      received.set(p.reservation_id, (received.get(p.reservation_id) ?? 0) + n);
      return { ...p, amount: n / 100 };
    });
    const reservations = all(`SELECT * FROM reservations WHERE status IN ('request','confirmed','out')
      UNION ALL SELECT * FROM (SELECT * FROM reservations WHERE status IN ('returned','cancelled') ORDER BY to_at DESC LIMIT 1000)`)
      .map(({ web_key, paid, licence_photo, ...r }) => {
        const total = r.agreed ?? r.rate * r.days + r.fee, got = received.get(r.id) ?? 0;
        return { ...r, photo: !!licence_photo, ref: ref(r.id), total, received: got / 100, due: r.status === 'cancelled' ? 0 : Math.round(total * 100 - got) / 100, late: r.status === 'out' && r.to_at < at };
      });
    const vehicles = all('SELECT * FROM vehicles ORDER BY model_id, plate').map(v => {
      const mine = reservations.filter(r => r.vehicle_id === v.id);
      const current = mine.find(r => r.status === 'out');
      const next = mine.filter(r => r.status === 'confirmed').sort((a, b) => a.from_at.localeCompare(b.from_at))[0];
      const status = v.state === 'retired' ? 'retired' : current ? (current.late ? 'late' : 'out') : v.state !== 'ready' ? v.state : next && next.from_at <= soon ? 'reserved' : 'available';
      return { ...v, status, current: current?.id ?? null, next: next?.id ?? null };
    });
    return { now: at, payments, contacts: all('SELECT key, first, last, email, phone, notes FROM contacts'), jobs: all('SELECT * FROM jobs ORDER BY done_at IS NOT NULL, due IS NULL, due, id DESC'), methods: METHODS, locations: LOCATIONS, fees: RETURN_FEES, xcdPerUsd: XCD_PER_USD, models: all('SELECT * FROM models ORDER BY make, model'), vehicles, reservations };
  }
  const history = (kind, id) => all(`SELECT at, who, text FROM events WHERE ${kind === 'vehicles' ? 'vehicle_id' : 'reservation_id'} = ? ORDER BY id DESC LIMIT 100`, Number(id) || 0);

  // The website's copy of js/catalogue.js, with the prices saved in the dashboard
  const websiteCatalogue = () => `const BACKEND = true;\nconst XCD_PER_USD = ${XCD_PER_USD};\nconst LOCATIONS = ${JSON.stringify(LOCATIONS)};\nconst RETURN_FEES = ${JSON.stringify(RETURN_FEES)};\nconst VEHICLES = ${
    JSON.stringify(all('SELECT * FROM models WHERE on_site = 1 ORDER BY rowid').map(({ on_site, ...m }) => m))};\n`;

  return { db, get, run, insert, snapshot, history, websiteCatalogue, addFromWebsite, addReservation, editReservation, act, licencePhoto, saveVehicle, setState, saveJob, saveModel, importRows: makeImport({ db, all, get, insert, log, checkFree, ref }) };
}
