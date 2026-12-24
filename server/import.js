// Brings cars, customers and bookings over from another system's spreadsheet export.
// Every row is tried for real inside one transaction, so a check finds the same problems as the import itself.
// Rows already brought over are left alone, so the same file can be imported again safely.
import { now, Problem, catalogue } from './store.js';

const squash = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const clean = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const isEmail = s => /^\S+@\S+\.\S+$/.test(s);
const stop = message => { throw new Problem(message); };
const pad = n => String(n).padStart(2, '0');
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// Reads "12/24/2026", "24-12-2026 14:30", "2026-12-24T10:00:00", "24 Dec 2026, 1:00 PM". Returns { day, time }.
export function readDate(value, order) {
  const s = clean(value, 60);
  if (!s) return null;
  let y, m, d, x;
  if ((x = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s))) [y, m, d] = [x[1], x[2], x[3]];
  else if ((x = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?!\d)/.exec(s))) [d, m, y] = order === 'mdy' ? [x[2], x[1], x[3]] : [x[1], x[2], x[3]];
  else if ((x = /^(?:[a-z]{3,9},? )?(\d{1,2})(?:st|nd|rd|th)?[ -]([a-z]{3})[a-z]*,?[ -](\d{4})/i.exec(s))) [d, m, y] = [x[1], MONTHS.indexOf(x[2].toLowerCase()) + 1, x[3]];
  else if ((x = /^(?:[a-z]{3,9},? )?([a-z]{3})[a-z]* (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})/i.exec(s))) [m, d, y] = [MONTHS.indexOf(x[1].toLowerCase()) + 1, x[2], x[3]];
  else return null;
  const day = `${String(y).length === 2 ? `20${y}` : y}-${pad(m)}-${pad(d)}`;
  const t = Date.parse(`${day}T00:00Z`);
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== day) return null;
  return { day, time: readTime(s.slice(x[0].length)) };
}
export function readTime(value) {
  const x = /(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap])?\.?m?/i.exec(String(value ?? ''));
  if (!x) return null;
  let h = Number(x[1]);
  if (x[3]) h = (h % 12) + (x[3].toLowerCase() === 'p' ? 12 : 0);
  return h < 24 && Number(x[2]) < 60 ? `${pad(h)}:${x[2]}` : null;
}
// "EC$1,234.56" becomes { cents: 123456, currency: 'XCD' }
export function readMoney(value) {
  const s = clean(value, 40);
  if (!s) return null;
  const x = /-?\d[\d,]*(?:\.\d+)?/.exec(s);
  if (!x || /\d/.test(s.replace(x[0], ''))) stop(`"${s}" isn't an amount this can read.`);
  const negative = x[0].startsWith('-') || /-\s*\D*\d|^\(/.test(s);
  return { cents: Math.round(Number(x[0].replace(/[-,]/g, '')) * 100) * (negative ? -1 : 1), currency: /EC|XCD/i.test(s) ? 'XCD' : /US/i.test(s) ? 'USD' : null };
}
const splitName = r => {
  const full = clean(r.name, 160);
  if (!full) return [clean(r.first, 120), clean(r.last, 120)];
  if (/^[^,]+, *[^,]+$/.test(full)) { const [last, first] = full.split(/, */); return [first, last]; }
  const i = full.indexOf(' ');
  return i < 0 ? [full, ''] : [full.slice(0, i), full.slice(i + 1)];
};
const STATUS = [['cancelled', /cancel|no.?show|declin|void|reject|expired/], ['returned', /complet|return|closed|finish/], ['out', /rental|on.?rent|rented|picked|check(ed)?.?out|active|out$/], ['request', /pending|request|quote|unconfirmed|hold/], ['confirmed', /open|confirm|reserv|booked|upcoming/]];

export function makeImport({ db, all, get, insert, log, checkFree, ref }) {
  const plateKey = squash;
  // Finds the model named in the text, or the one already in the fleet for that plate
  const matchModel = text => {
    const t = squash(text), models = all('SELECT * FROM models');
    return t && (models.filter(m => t.includes(squash(m.make + m.model))).sort((a, b) => b.model.length - a.model.length)[0] ?? models.find(m => t === squash(m.model)));
  };
  const matchCar = text => {
    const words = String(text ?? '').split(/[\s\-–,()/|#]+/).map(plateKey).filter(Boolean), whole = plateKey(text);
    // Longest plate first, so "AB12" never wins over "AB123"
    return all('SELECT * FROM vehicles').sort((a, b) => b.plate.length - a.plate.length).find(v => { const p = plateKey(v.plate); return p && (words.includes(p) || words.some((w, i) => w + (words[i + 1] ?? '') === p) || whole === p); });
  };

  const KINDS = {
    cars(r, o, who, notes) {
      const plate = clean(r.plate, 20).toUpperCase();
      if (!plate) stop('No plate number.');
      if (all('SELECT plate FROM vehicles').some(v => plateKey(v.plate) === plateKey(plate))) return 'Already in the fleet.';
      // The model column may repeat the make or the year
      const tidy = s => clean(s, 80).replace(/\b(19|20)\d\d\b/g, '').replace(/[<>&"]/g, '').replace(/\s+/g, ' ').trim();
      const brand = tidy(r.make), kindOf = tidy(r.model), text = brand && !kindOf.toLowerCase().startsWith(`${brand.toLowerCase()} `) ? `${brand} ${kindOf}`.trim() : kindOf;
      if (!text) stop('No make or model.');
      // Exact names only: an SX4 S-Cross is not an SX4
      let model = all('SELECT * FROM models').find(m => [m.make + m.model, m.model].some(n => squash(n) === squash(text)));
      if (!model) {
        const make = brand || text.split(' ')[0], name = text.slice(make.length).trim().slice(0, 40), id = `${make} ${name}`.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
        if (!name || !id) stop(`"${text}" needs both a make and a model.`);
        insert('models', { id, make: make.slice(0, 40), model: name, usd: 0, seats: 5, bags: 2, doors: 4 });
        model = get('SELECT * FROM models WHERE id = ?', id);
        notes.push(`New model ${text}: set its daily rate under Prices.`);
      }
      const year = /\b(19|20)\d\d\b/.exec(r.year || r.model || '')?.[0], odometer = String(r.odometer ?? '').replace(/[^\d.]/g, '').split('.')[0], s = String(r.status ?? '').toLowerCase();
      const state = /sold|inactive|dispos|retire|written|deleted/.test(s) ? 'retired' : /repair|maint|service|damage|off.?road|unavailable|out of order/.test(s) ? 'repair' : /dirty|need.*clean/.test(s) ? 'cleaning' : 'ready';
      const due = (v, label) => { if (!clean(v, 40)) return null; const d = readDate(v, o.order); if (!d) notes.push(`Couldn't read the ${label} date "${clean(v, 40)}".`); return d?.day ?? null; };
      if (state === 'retired') notes.push('Added under removed cars.');
      const id = insert('vehicles', { model_id: model.id, plate, colour: clean(r.colour, 40), year: year ? Number(year) : null, gear: /man/i.test(r.gear ?? '') ? 'Manual' : 'Automatic', state, odometer: odometer ? Number(odometer) : null,
        service_due: due(r.service_due, 'service'), insurance_due: due(r.insurance_due, 'insurance'), notes: clean(r.notes, 2000) });
      log(who, null, id, 'Brought over from the old system');
    },

    customers(r) {
      const [first, last] = splitName(r), email = clean(r.email, 120), phone = clean(r.phone, 40);
      if (!first && !last) stop('No name.');
      if (email && !isEmail(email)) stop(`"${email}" isn't an email address.`);
      if (!email && !/\d/.test(phone)) stop('No email or phone number.');
      const key = email ? email.toLowerCase() : phone.replace(/\D/g, '');
      if (get('SELECT 1 FROM contacts WHERE key = ?', key)) return 'Already in your customers.';
      insert('contacts', { key, first, last, email, phone, notes: clean(r.notes, 2000) });
    },

    bookings(r, o, who, notes) {
      const number = clean(r.number, 40);
      if (!number) stop('No reservation number.');
      if (get('SELECT 1 FROM reservations WHERE old_ref = ?', number)) return 'Already brought over.';
      const [first, last] = splitName(r);
      if (!first && !last) stop('No customer name.');
      const when = (d, t, label) => { const x = readDate(d, o.order); if (!x) stop(clean(d, 40) ? `Couldn't read the ${label} date "${clean(d, 40)}".` : `No ${label} date.`); const at = readTime(t) ?? x.time; if (!at) notes.push(`No ${label} time, so 10:00 am was used.`); return `${x.day}T${at ?? '10:00'}`; };
      const from_at = when(r.from, r.from_time, 'pick-up'), to_at = when(r.to, r.to_time, 'return');
      if (to_at <= from_at) stop('The return is before the pick-up. Check the date order above.');
      const said = String(r.status ?? '').toLowerCase().trim();
      let status = STATUS.find(([, test]) => test.test(said))?.[0];
      if (!status) stop(said ? `Unknown status "${clean(r.status, 40)}".` : 'No status.');

      let car = matchCar(r.vehicle);
      const model = car ? get('SELECT * FROM models WHERE id = ?', car.model_id) : matchModel(r.vehicle);
      if (!model) stop(clean(r.vehicle, 80) ? `"${clean(r.vehicle, 80)}" isn't in the fleet. Import the cars first, or add this one.` : 'No car or model.');
      if (status === 'out' && !car) stop('This car is out, but its plate isn\'t in the fleet. Add the car first.');
      if (status === 'confirmed' && !car) { status = 'request'; notes.push('No car was assigned, so it comes in as a request to confirm.'); }
      if (status === 'confirmed' && to_at < now()) { status = 'request'; notes.push('The dates have passed but it was still open. It comes in as a request so you can decline it or correct the dates.'); }
      if (car?.state === 'retired' && status === 'confirmed') { notes.push(`${car.plate} is no longer in the fleet, so it comes in as a request. Choose another car.`); status = 'request'; car = null; }
      if (car && ['confirmed', 'out'].includes(status)) {
        try { checkFree(car.id, from_at, to_at); } catch (e) {
          if (status === 'out') throw e;
          notes.push(`${car.plate} has another booking at that time, so it comes in as a request. Choose another car.`);
          status = 'request'; car = null;
        }
      }

      const total = readMoney(r.total), due = readMoney(r.due), paid = readMoney(r.paid), refunded = readMoney(r.refunded);
      const sum = total ?? (due && { cents: due.cents + (paid?.cents ?? 0), currency: due.currency });
      if (!sum || sum.cents < 0) stop('No total or amount due.');
      // The balance already allows for refunds, so it decides. A cancelled booking has no balance to go by.
      const net = paid && paid.cents - Math.abs(refunded?.cents ?? 0);
      const received = status === 'cancelled' ? net ?? 0 : total && due ? total.cents - due.cents : net ?? 0;
      if (received < 0) stop('The amount due is more than the total, or more was refunded than paid.');
      if (total && paid && due && status !== 'cancelled' && ![paid.cents, net].includes(received)) notes.push('Total, paid and due don\'t add up in the file. The total and the amount due were used.');
      if (status === 'cancelled' && received) notes.push('Cancelled, but some money was not refunded. It will show under Refunds to make.');
      if (!total && !paid) notes.push('Only the amount still due was given, so that is used as the total.');
      if (total && !paid && !due) notes.push('No amount paid or due was given, so nothing is marked as paid.');
      const place = v => { const s = clean(v, 160); return catalogue.LOCATIONS.find(l => squash(l) === squash(s)) ?? (s || 'Not given'); };
      let email = clean(r.email, 120), extra = clean(r.notes, 1800);
      if (email && !isEmail(email)) { extra = `${extra} Email given as: ${email}`.trim(); notes.push('The email address looks wrong, so it was moved to the notes.'); email = ''; }
      let phone = clean(r.phone, 40);
      if (!phone && !email) {
        // Booking lists often leave these out, so use the customer list when only one person has this name
        const same = all('SELECT * FROM contacts').filter(c => squash(c.first + c.last) === squash(first + last));
        if (same.length === 1) ({ phone, email } = same[0]);
        else notes.push(same.length ? 'No phone or email, and several customers have this name.' : 'No phone or email, and no customer with this name was found.');
      }
      const days = Math.max(1, Math.ceil((Date.parse(`${to_at}Z`) - Date.parse(`${from_at}Z`)) / 864e5));
      const id = insert('reservations', { old_ref: number, source: 'import', status, created: now(), model_id: model.id, vehicle_id: car?.id ?? null, from_at, to_at, pickup: place(r.pickup), dropoff: place(r.dropoff || r.pickup),
        first, last, email, phone, arrival: clean(r.arrival, 120), notes: extra, gear: 'No preference', baby: 0, booster: 0, pay: 'pickup', currency: sum.currency ?? o.currency,
        rate: Math.round(sum.cents / days / 100), days, fee: 0, agreed: sum.cents / 100, out_at: ['out', 'returned'].includes(status) ? from_at : null, in_at: status === 'returned' ? [to_at, now()].sort()[0] : null });
      if (received) insert('payments', { reservation_id: id, at: now(), who, cents: received, method: 'Old system' });
      log(who, id, car?.id ?? null, `${ref(id)} brought over from the old system (number ${number})`);
    },
  };

  // Cars that are out come first, so they hold their car when bookings overlap
  const rank = r => (STATUS.find(([, test]) => test.test(String(r.status ?? '').toLowerCase()))?.[0] === 'out' ? 0 : 1);
  return (kind, { rows, order, currency, commit }, who) => {
    if (!Object.hasOwn(KINDS, kind)) stop('Choose cars, customers or bookings.');
    if (!Array.isArray(rows) || !rows.length) stop('The file has no rows.');
    if (rows.length > 20000) stop('Split the file into parts of 20,000 rows or fewer.');
    const o = { order: order === 'dmy' ? 'dmy' : 'mdy', currency: currency === 'USD' ? 'USD' : 'XCD' }, out = [];
    const queue = rows.map((r, i) => [r && typeof r === 'object' ? r : {}, i]);
    if (kind === 'bookings') queue.sort((a, b) => rank(a[0]) - rank(b[0]) || a[1] - b[1]);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const [r, i] of queue) {
        const notes = [];
        db.exec('SAVEPOINT one');
        try {
          const skip = KINDS[kind](r, o, who, notes);
          out.push({ i, result: skip ? 'skip' : 'new', notes: skip ? [skip] : notes });
        } catch (e) {
          if (!(e instanceof Problem)) throw e;
          db.exec('ROLLBACK TO one');
          out.push({ i, result: 'problem', notes: [e.message] });
        }
        db.exec('RELEASE one');
      }
      db.exec(commit ? 'COMMIT' : 'ROLLBACK');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return out.sort((a, b) => a.i - b.i);
  };
}
