// Staff dashboard. The server decides what is allowed; this file shows it and sends changes.
import { makeImportPage } from './import.js';

const $ = (q, el = document) => el.querySelector(q);
const $$ = (q, el = document) => [...el.querySelectorAll(q)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const main = $('#main'), sheet = $('#sheet'), body = $('#sheet-body');
const DAY = 864e5, SPAN = 14;
let S = null, filter = 'open', query = '', calStart = null, demo = false;

const STATUS = {
  available: 'Available', reserved: 'Going out soon', out: 'On rent', late: 'Overdue', cleaning: 'Needs cleaning', repair: 'Off the road', retired: 'Removed',
  request: 'New request', confirmed: 'Confirmed', returned: 'Returned', cancelled: 'Cancelled',
};
const PAY = { pickup: 'Pay at pick-up', link: 'Wants a payment link' };

// Dates are Dominica local time; treating them as UTC keeps the arithmetic simple
const ms = t => Date.parse(`${t.length === 10 ? `${t}T00:00` : t}Z`);
const iso = n => new Date(n).toISOString().slice(0, 16);
const fmt = (t, o) => new Date(ms(t)).toLocaleDateString('en-GB', { timeZone: 'UTC', ...o });
const day = t => fmt(t, { weekday: 'short', day: 'numeric', month: 'short', ...(t.slice(0, 4) === S.now.slice(0, 4) ? {} : { year: 'numeric' }) });
const clock = t => { const [h, m] = t.slice(11).split(':'); return `${h % 12 || 12}:${m} ${h < 12 ? 'am' : 'pm'}`; };
const when = t => `${day(t)}, ${clock(t)}`;
const ago = t => { const h = Math.floor((ms(S.now) - ms(t)) / 36e5); return h < 1 ? 'under an hour' : h < 48 ? plural(h, 'hour') : plural(Math.floor(h / 24), 'day'); };

const model = id => S.models.find(m => m.id === id);
const modelName = id => { const m = model(id); return `${m.make} ${m.model}`; };
const vehicle = id => S.vehicles.find(v => v.id === id);
const booking = id => S.reservations.find(r => r.id === id);
const carLabel = v => `${v.plate}, ${v.colour ? `${v.colour} ` : ''}${modelName(v.model_id)}`;
const guest = r => `${r.first} ${r.last}`;
const money = (n, c) => `${c === 'XCD' ? 'EC' : 'US'}$${n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0 })}`;
const status = s => `<span class="status ${s}">${STATUS[s]}</span>`;
const rStatus = r => (r.late ? 'late' : r.status);

async function api(url, data, method = data ? 'POST' : 'GET') {
  let res;
  try {
    res = await fetch(`/api/${url}`, { method, signal: AbortSignal.timeout(data?.photo ? 90000 : 20000), ...(data ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : {}) });
  } catch { throw new Error("Can't reach the server. Check your connection and try again."); }
  const reply = await res.json().catch(() => ({ error: 'The server sent an unexpected reply. Try again.' }));
  if (res.status === 401 && !$('#app').hidden) { sheet.close(); gate(false, 'You were signed out. Sign in again.'); }
  if (!res.ok) throw new Error(reply.error);
  return reply;
}
let toastTimer;
// A popover, so it stays visible above the open side sheet
function toast(t) {
  const el = $('#toast');
  el.textContent = t;
  el.hidePopover(); el.showPopover();
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.hidePopover(), 4000);
}

/* ---------- Views ---------- */
const VIEWS = { today: viewDaily, calendar: viewCalendar, reservations: viewReservations, payments: viewPayments, customers: viewCustomers, fleet: viewFleet, maintenance: viewMaintenance, prices: viewPrices, import: () => importPage.view() };
const viewName = () => (Object.hasOwn(VIEWS, location.hash.slice(1)) ? location.hash.slice(1) : 'today');

function render() {
  const name = viewName(), n = S.reservations.filter(r => r.status === 'request').length;
  main.innerHTML = VIEWS[name]();
  if (name === 'reservations') listReservations();
  $$('#nav a').forEach(a => (a.hash === `#${name}` ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  $('#requests').hidden = !n;
  $('#requests').innerHTML = `${n}<span class="vh"> new requests</span>`;
  document.title = `${n ? `(${n}) ` : ''}CarAdventure dashboard`;
}

const noCars = () => `<div class="empty"><h2>Add your first car</h2><p>Add each car you own with its plate number. You can then assign cars to reservations and see where each one is.</p><button class="btn" data-open="vehicle">Add car</button></div>`;
const active = () => S.vehicles.filter(v => v.status !== 'retired');
const by = k => (a, b) => a[k].localeCompare(b[k]);
const phoneLink = p => `<a class="nowrap" href="tel:${esc(p.replace(/[^\d+]/g, ''))}">${esc(p)}</a>`;
// The time a booking really takes up: actual hand-over and return once known, and up to now while overdue
const span = r => [ms(r.out_at ?? r.from_at), Math.max(ms(r.in_at ?? r.to_at), r.late ? ms(S.now) : 0)];

/* Tables. Each column gives its cell and, for the spreadsheet download, its plain value. */
const TABLES = {};
function list(id, title, rows, cols, { none = '', cls = '' } = {}) {
  if (!rows.length && !none) return '';
  TABLES[id] = { title, rows, cols: cols.filter(c => c.csv) };
  return `<section class="list ${cls}" id="t-${id}"><div class="title"><h2>${title}${rows.length ? `<span>${rows.length}</span>` : ''}</h2>${rows.length ? `<button class="plain" data-csv="${id}">Download<span class="vh"> ${title.toLowerCase()} as a spreadsheet</span></button>` : ''}</div>
    ${rows.length ? `<div class="scroll"><table class="stack"><thead><tr>${cols.map(c => `<th class="${c.cls ?? ''}">${c.h || '<span class="vh">Action</span>'}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${cols.map(c => `<td class="${c.cls ?? ''}"${c.label ? ` data-l="${c.label}"` : ''}>${c.html(r)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : `<p class="none">${none}</p>`}</section>`;
}
function download(id) {
  const { title, rows, cols } = TABLES[id];
  // A leading ' stops spreadsheets from running customer text as a formula
  const cell = v => { const s = String(v ?? ''); return `"${(typeof v === 'string' && /^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`; };
  const text = [cols.map(c => cell(c.h)), ...rows.map(r => cols.map(c => cell(c.csv(r))))].map(l => l.join(',')).join('\r\n');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([`\ufeff${text}`], { type: 'text/csv' }));
  a.download = `${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${S.now.slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
const COL = {
  customer: { h: 'Customer', html: r => `<button class="link" data-res="${r.id}">${esc(guest(r))}</button><small>${r.ref}</small>`, csv: guest },
  ref: { h: 'Reference', csv: r => r.ref },
  phone: { h: 'Phone', html: r => phoneLink(r.phone), csv: r => r.phone },
  days: { h: 'Days', cls: 'num', label: 'Days', html: r => r.days, csv: r => r.days },
  due: { h: 'Amount due', cls: 'num', label: 'Due', html: r => (r.due > 0 ? money(r.due, r.currency) : r.due < 0 ? `<span class="warn">${money(-r.due, r.currency)} overpaid</span>` : '<span class="muted">Paid</span>'), csv: r => r.due },
  currency: { h: 'Currency', csv: r => (r.currency === 'XCD' ? 'EC$' : 'US$') },
  car: { h: 'Car', html: r => (r.vehicle_id ? `<button class="link" data-car="${r.vehicle_id}">${esc(vehicle(r.vehicle_id).plate)}</button><small>${esc(modelName(vehicle(r.vehicle_id).model_id))}</small>` : `${esc(modelName(r.model_id))}<small>No car assigned</small>`), csv: r => (r.vehicle_id ? carLabel(vehicle(r.vehicle_id)) : modelName(r.model_id)) },
  status: { h: 'Status', html: r => status(rStatus(r)), csv: r => STATUS[rStatus(r)] },
  place: (k, h) => ({ h, html: r => `${esc(r[k])}${k === 'pickup' && r.arrival ? `<small>${esc(r.arrival)}</small>` : ''}`, csv: r => r[k] }),
  time: (k, h) => ({ h, html: r => `<b class="nowrap">${clock(r[k])}</b>`, csv: r => r[k].replace('T', ' ') }),
  date: (k, h) => ({ h, label: h, html: r => `<span class="nowrap">${day(r[k])}</span><small>${clock(r[k])}</small>`, csv: r => r[k].replace('T', ' ') }),
  act: label => ({ h: '', cls: 'end', html: r => (label(r) ? `<button class="quiet" data-res="${r.id}">${label(r)}<span class="vh">: ${esc(guest(r))}</span></button>` : '') }),
};
// Columns that only appear in the download have no html
const table = (id, title, rows, cols, opts) => {
  const out = list(id, title, rows, cols.filter(c => c.html), opts);
  if (TABLES[id]) TABLES[id].cols = cols.filter(c => c.csv);
  return out;
};

/* Daily list: one day at a time, today by default */
let chosenDay = null, useDays = 7;
const theDay = () => chosenDay ?? S.now.slice(0, 10);
function viewDaily() {
  const d = theDay(), today = S.now.slice(0, 10), isToday = d === today, tomorrow = iso(ms(today) + DAY).slice(0, 10), R = S.reservations;
  const next = r => ({ request: 'Review', confirmed: 'Hand over', out: 'Record return' }[r.status]);
  const late = R.filter(r => r.late).sort(by('to_at')), requests = R.filter(r => r.status === 'request').sort(by('from_at'));
  const blocked = R.filter(r => r.status === 'confirmed' && vehicle(r.vehicle_id).state === 'repair').sort(by('from_at'));
  // Today also keeps earlier pick-ups that were never handed over
  const going = R.filter(r => r.status !== 'cancelled' && !(isToday && r.status === 'request') && (r.from_at.slice(0, 10) === d || (isToday && r.status === 'confirmed' && r.from_at < d))).sort(by('from_at'));
  const back = R.filter(r => !['cancelled', 'request'].includes(r.status) && !r.late && r.to_at.slice(0, 10) === d).sort(by('to_at'));
  const word = isToday ? 'today' : d === tomorrow ? 'tomorrow' : `on ${fmt(d, { day: 'numeric', month: 'long' })}`;
  const urgent = [[late.length, plural(late.length, 'overdue car'), 'late', 'late'], [blocked.length, `${plural(blocked.length, 'booked car')} off the road`, 'blocked', 'repair'], [requests.length, plural(requests.length, 'new request'), 'requests', 'request']].filter(([n]) => n);
  const order = ['late', 'repair', 'cleaning', 'reserved', 'out', 'available'], cars = active();
  const pickupTime = { ...COL.time('from_at', 'Time'), html: r => `<b class="nowrap">${clock(r.from_at)}</b>${r.from_at.slice(0, 10) < d ? `<small class="warn">${day(r.from_at)}</small>` : ''}` };
  return `<div class="head"><h1>${isToday ? 'Today, ' : ''}${fmt(d, { weekday: 'long', day: 'numeric', month: 'long' })}</h1>
      <div class="row">${isToday ? `<button class="quiet" data-day="${tomorrow}">Tomorrow</button>` : `<button class="quiet" data-day="${today}">Today</button>`}
        <button class="quiet" data-day="${iso(ms(d) - DAY).slice(0, 10)}" aria-label="Day before">Back</button><input type="date" id="day" value="${d}" aria-label="Choose a day"><button class="quiet" data-day="${iso(ms(d) + DAY).slice(0, 10)}" aria-label="Day after">Next</button>
        <button class="quiet" data-print>Print</button></div></div>
    ${cars.length ? `<div class="overview">${utilisation(d)}
      <section class="now">${isToday && urgent.length ? `<div class="title"><h2>Needs attention</h2></div><ul>${urgent.map(([, t, id, s]) => `<li><button data-jump="t-${id}"><span class="status ${s}">${t}</span></button></li>`).join('')}</ul>` : ''}
      <div class="title"><h2>Cars right now</h2></div><ul>${order.filter(s => cars.some(v => v.status === s)).map(s => `<li><button data-cars="${s}">${status(s)}<b>${cars.filter(v => v.status === s).length}</b></button></li>`).join('')}</ul></section></div>` : noCars()}
    ${isToday ? table('late', 'Overdue', late, [{ h: 'Late by', html: r => `<b class="warn nowrap">${ago(r.to_at)}</b>`, csv: r => ago(r.to_at) }, COL.customer, COL.ref, COL.phone, COL.date('to_at', 'Was due'), COL.place('dropoff', 'Return to'), COL.due, COL.currency, COL.car, COL.act(next)], { cls: 'alert' }) : ''}
    ${isToday ? table('blocked', 'Booked cars that are off the road', blocked, [COL.customer, COL.ref, COL.phone, COL.date('from_at', 'Pick-up'), COL.car, COL.act(() => 'Change car')], { cls: 'alert' }) : ''}
    ${isToday ? table('requests', 'New requests', requests, [COL.customer, COL.ref, COL.phone, COL.date('from_at', 'Pick-up'), COL.place('pickup', 'Location'), COL.days, COL.due, COL.currency, COL.car, COL.act(next)]) : ''}
    ${table('pickups', `Pick-ups ${word}`, going, [pickupTime, COL.customer, COL.ref, COL.place('pickup', 'Location'), COL.phone, COL.days, COL.due, COL.currency, COL.car, COL.status, COL.act(r => (r.status === 'confirmed' && !isToday ? '' : r.status === 'out' ? '' : next(r)))], { none: `No cars going out ${word}.` })}
    ${table('returns', `Returns ${word}`, back, [COL.time('to_at', 'Time'), COL.customer, COL.ref, COL.place('dropoff', 'Location'), COL.phone, COL.days, COL.due, COL.currency, COL.car, COL.status, COL.act(r => (r.status === 'out' ? next(r) : ''))], { none: `No cars due back ${word}.` })}`;
}
// Share of the fleet that is booked at any point in each day. Requests are counted separately until confirmed.
function utilisation(from) {
  const cars = active(), ids = new Set(cars.map(v => v.id)), live = S.reservations.filter(r => r.status !== 'cancelled').map(r => ({ r, s: span(r) }));
  const rows = Array.from({ length: useDays }, (_, i) => {
    const a = ms(from) + i * DAY, here = live.filter(({ s }) => s[0] < a + DAY && s[1] > a).map(x => x.r);
    const used = new Set(here.map(r => r.status !== 'request' && r.vehicle_id).filter(id => ids.has(id))).size, waiting = here.filter(r => r.status === 'request').length;
    const share = Math.round((used / cars.length) * 100), d = iso(a).slice(0, 10);
    return `<li><button data-day="${d}"><span>${fmt(d, { weekday: 'short', day: 'numeric', month: 'short' })}</span><span class="meter"><i style="width:${share}%"></i></span><b>${share}%</b><span>${used} of ${plural(cars.length, 'car')}${waiting ? `, ${plural(waiting, 'request')}` : ''}</span></button></li>`;
  });
  return `<section><div class="title"><h2>Cars booked each day</h2><select id="use-days" aria-label="Days to show">${[7, 14, 30].map(n => `<option value="${n}"${n === useDays ? ' selected' : ''}>${n} days</option>`).join('')}</select></div><ul class="use">${rows.join('')}</ul></section>`;
}

// Service and insurance dates: shown once they are within two weeks
const isDue = d => d && ms(d) - ms(S.now) < 14 * DAY;
const dueDate = d => (!d ? '<span class="muted">Not set</span>' : isDue(d) ? `<span class="warn">${day(d)}</span><small class="warn">${d < S.now.slice(0, 10) ? 'Past due' : 'Due soon'}</small>` : day(d));

function viewCalendar() {
  calStart ??= ms(S.now.slice(0, 10)) - 2 * DAY;
  const end = calStart + SPAN * DAY, now = ms(S.now), pct = n => ((n - calStart) / (end - calStart)) * 100;
  const shown = S.reservations.filter(r => r.status !== 'cancelled');
  const lane = (label, list) => {
    const rows = [], bars = list.map(r => ({ r, a: span(r)[0], b: span(r)[1] })).filter(x => x.b > calStart && x.a < end).sort((x, y) => x.a - y.a).map(({ r, a, b }) => {
      let i = rows.findIndex(t => t <= a);
      if (i < 0) i = rows.length;
      rows[i] = b;
      const left = Math.max(0, pct(a)), text = `${guest(r)}, ${STATUS[rStatus(r)].toLowerCase()}, ${when(r.from_at)} to ${when(r.to_at)}`;
      return `<button class="bar ${rStatus(r)}" data-res="${r.id}" title="${esc(text)}" aria-label="${esc(text)}" style="left:${left}%;width:calc(${Math.min(100, pct(b)) - left}% - 2px);top:${8 + i * 44}px">${esc(r.vehicle_id ? guest(r) : `${guest(r)}: ${modelName(r.model_id)}`)}</button>`;
    });
    return `<div class="lane">${label}<div class="track" style="min-height:${Math.max(1, rows.length) * 44 + 10}px">${bars.join('')}${now > calStart && now < end ? `<span class="nowline" style="left:${pct(now)}%"></span>` : ''}</div></div>`;
  };
  const cars = S.vehicles.filter(v => v.status !== 'retired'), loose = shown.filter(r => !r.vehicle_id);
  const days = Array.from({ length: SPAN }, (_, i) => iso(calStart + i * DAY));
  return `<div class="head"><h1>${fmt(days[0], { day: 'numeric', month: 'long' })} to ${fmt(days[SPAN - 1], { day: 'numeric', month: 'long', year: 'numeric' })}</h1>
      <div class="row"><button class="quiet" data-cal="-7">Earlier</button><button class="quiet" data-cal="0">Today</button><button class="quiet" data-cal="7">Later</button></div></div>
    ${cars.length ? '' : noCars()}
    <div class="board"${cars.length ? '' : ' hidden'} tabindex="0" role="region" aria-label="Booking calendar"><div>
      <div class="days"><span>Car</span><ol>${days.map(d => `<li${d.slice(0, 10) === S.now.slice(0, 10) ? ' class="is-today"' : ''}>${fmt(d, { weekday: 'short' })}<b>${fmt(d, { day: 'numeric' })}</b></li>`).join('')}</ol></div>
      ${loose.length ? lane('<div><b>No car yet</b><small>Requests to confirm</small></div>', loose) : ''}
      ${cars.map(v => lane(`<button data-car="${v.id}"><b>${esc(v.plate)}</b><small>${esc(modelName(v.model_id))}</small>${v.state === 'ready' ? '' : `<small>${status(v.state)}</small>`}</button>`, shown.filter(r => r.vehicle_id === v.id))).join('')}
    </div></div>
    <p class="key">${['request', 'confirmed', 'out', 'late', 'returned'].map(s => `<span><i class="bar ${s}"></i>${STATUS[s]}</span>`).join('')}</p>`;
}

const dayIs = (t, n) => t.slice(0, 10) === iso(ms(S.now.slice(0, 10)) + n * DAY).slice(0, 10), booked = r => !['request', 'cancelled'].includes(r.status);
const FILTERS = { open: ['Open', r => ['request', 'confirmed', 'out'].includes(r.status)], request: ['New requests', r => r.status === 'request'], confirmed: ['Confirmed', r => r.status === 'confirmed'], out: ['On rent', r => r.status === 'out'], returned: ['Returned', r => r.status === 'returned'], cancelled: ['Cancelled', r => r.status === 'cancelled'], all: ['All', () => true],
  goingToday: ['Pick-ups today', r => booked(r) && dayIs(r.from_at, 0)], goingTomorrow: ['Pick-ups tomorrow', r => booked(r) && dayIs(r.from_at, 1)], backToday: ['Returns today', r => booked(r) && dayIs(r.to_at, 0)], backTomorrow: ['Returns tomorrow', r => booked(r) && dayIs(r.to_at, 1)],
  owed: ['Still to pay', r => r.due > 0 && ['out', 'returned'].includes(r.status)] };
function viewReservations() {
  return `<div class="head"><h1>Reservations</h1></div>
    <div class="filters">${Object.entries(FILTERS).map(([k, [t, f]]) => `<button data-filter="${k}" aria-pressed="${k === filter}">${t} ${S.reservations.filter(f).length}</button>`).join('')}
      <input type="search" id="search" value="${esc(query)}" placeholder="Name, phone, plate or reference" aria-label="Search all reservations"></div>
    <div id="list" aria-live="polite"></div>`;
}
const matches = (r, q) => [guest(r), r.phone, r.email, r.ref, r.old_ref ?? '', r.vehicle_id ? vehicle(r.vehicle_id).plate : ''].join(' ').toLowerCase().includes(q);
function listReservations() {
  const q = query.trim().toLowerCase(), closed = ['returned', 'cancelled', 'all'].includes(filter) || q;
  const rows = S.reservations.filter(r => (q ? matches(r, q) : FILTERS[filter][1](r))).sort(by('from_at'));
  if (closed) rows.reverse();
  $('#list').innerHTML = table('reservations', q ? 'Search results' : FILTERS[filter][0], rows, [COL.customer, COL.ref, COL.status, COL.date('from_at', 'Pick-up'), COL.place('pickup', 'From'), COL.date('to_at', 'Return'), COL.place('dropoff', 'To'), COL.car,
    { h: 'Total', cls: 'num', label: 'Total', html: r => money(r.total, r.currency), csv: r => r.total }, { h: 'Paid', cls: 'num', label: 'Paid', html: r => money(r.received, r.currency), csv: r => r.received }, COL.due, COL.currency], { none: q ? `Nothing matches "${esc(query)}".` : 'Nothing here right now.' });
}

function viewPayments() {
  const owed = S.reservations.filter(r => r.due > 0 && ['out', 'returned'].includes(r.status)).sort(by('to_at'));
  const over = S.reservations.filter(r => r.due < 0 || (r.status === 'cancelled' && r.received > 0));
  const month = S.now.slice(0, 7), paid = S.payments.filter(p => booking(p.reservation_id));
  const sum = (rows, c, f) => money(Math.round(rows.filter(x => x.c === c).reduce((n, x) => n + f(x) * 100, 0)) / 100, c);
  const got = paid.filter(p => p.at.startsWith(month) && p.method !== 'Old system').map(p => ({ c: booking(p.reservation_id).currency, n: p.amount })), owe = owed.map(r => ({ c: r.currency, n: r.due }));
  const both = rows => `<strong>${sum(rows, 'USD', x => x.n)}</strong> and <strong>${sum(rows, 'XCD', x => x.n)}</strong>`;
  const r = p => booking(p.reservation_id);
  return `<div class="head"><h1>Payments</h1></div>
    <p>Received in ${fmt(S.now, { month: 'long' })}: ${both(got)}. Still owed on cars that have gone out: ${both(owe)}.</p>
    ${table('owed', 'Still to pay', owed, [COL.customer, COL.ref, COL.phone, COL.status, COL.date('to_at', 'Return'), { h: 'Total', cls: 'num', label: 'Total', html: x => money(x.total, x.currency), csv: x => x.total }, COL.due, COL.currency, COL.act(() => 'Record payment')], { none: 'Everyone has paid.' })}
    ${table('refunds', 'Refunds to make', over, [COL.customer, COL.ref, COL.phone, COL.status, { h: 'To refund', cls: 'num', label: 'Refund', html: x => money(x.status === 'cancelled' ? x.received : -x.due, x.currency), csv: x => (x.status === 'cancelled' ? x.received : -x.due) }, COL.currency, COL.act(() => 'Record refund')])}
    ${table('payments', 'Payments received', paid, [{ h: 'Date', html: p => `<span class="nowrap">${day(p.at)}</span><small>${clock(p.at)}</small>`, csv: p => p.at.replace('T', ' ') }, { h: 'Customer', html: p => COL.customer.html(r(p)), csv: p => guest(r(p)) }, { h: 'Reference', csv: p => r(p).ref }, { h: 'Method', html: p => p.method, csv: p => p.method }, { h: 'Entered by', label: 'By', html: p => esc(p.who), csv: p => p.who },
    { h: 'Amount', cls: 'num', html: p => (p.amount < 0 ? `${money(-p.amount, r(p).currency)}<small>Refund</small>` : money(p.amount, r(p).currency)), csv: p => p.amount }, { h: 'Currency', csv: p => (r(p).currency === 'XCD' ? 'EC$' : 'US$') }], { none: 'No payments yet. Open a reservation to record one.' })}`;
}

// Customers come from reservations and from the old system. The same email, or the same phone and name, is one person.
function customers() {
  const found = new Map(), people = [];
  const add = (x, r) => {
    const name = guest(x).trim(), digits = x.phone.replace(/\D/g, '');
    const ids = [x.email.toLowerCase(), digits && `${digits} ${name.toLowerCase()}`].filter(Boolean);
    if (!ids.length) ids.push(name.toLowerCase());
    let c = ids.map(i => found.get(i)).find(Boolean);
    if (!c) people.push(c = { key: ids[0], first: x.first, last: x.last, name, phone: x.phone, email: x.email, notes: '', list: [] });
    ids.forEach(i => found.has(i) || found.set(i, c));
    c.phone ||= x.phone; c.email ||= x.email;
    c.dob ||= x.dob; c.address ||= x.address;
    if (x.licence_no && !c.licence_no) Object.assign(c, { licence_no: x.licence_no, licence_country: x.licence_country, licence_expiry: x.licence_expiry });
    if (r) c.list.push(r); else c.notes ||= x.notes;
  };
  [...S.reservations].sort((x, y) => y.id - x.id).forEach(r => add(r, r));
  S.contacts.forEach(c => add(c));
  return people.sort(by('name'));
}
const kept = c => c.list.filter(r => r.status !== 'cancelled');
const lastDate = c => kept(c).map(r => r.from_at).sort().at(-1);
function viewCustomers() {
  return `<div class="head"><h1>Customers</h1></div>${table('customers', 'All customers', customers(), [
    { h: 'Name', html: c => `<button class="link" data-cust="${esc(c.key)}">${esc(c.name)}</button>`, csv: c => c.name }, { h: 'Phone', html: c => phoneLink(c.phone), csv: c => c.phone }, { h: 'Email', html: c => (c.email ? `<a href="mailto:${esc(encodeURIComponent(c.email))}">${esc(c.email)}</a>` : ''), csv: c => c.email },
    { h: 'Bookings', cls: 'num', label: 'Bookings', html: c => kept(c).length, csv: c => kept(c).length }, { h: 'Latest pick-up', label: 'Latest', html: c => (lastDate(c) ? day(lastDate(c)) : `<span class="muted">${c.list.length ? 'Cancelled' : 'None yet'}</span>`), csv: c => lastDate(c)?.replace('T', ' ') }], { none: 'Customers appear here after their first reservation.' })}`;
}

let carFilter = '';
function viewFleet() {
  const all = active(), present = ['available', 'reserved', 'out', 'late', 'cleaning', 'repair'].filter(s => all.some(v => v.status === s));
  if (!present.includes(carFilter)) carFilter = '';
  const where = v => { const c = booking(v.current), n = booking(v.next); return c ? [guest(c), `${c.late ? 'Was due' : 'Due back'} ${when(c.to_at)}`, c] : n ? [guest(n), `Goes out ${when(n.from_at)}`, n] : null; };
  const dueCol = (k, h) => ({ h, label: h.replace(' due', ''), html: v => dueDate(v[k]), csv: v => v[k] });
  const cols = [{ h: 'Plate', html: v => `<button class="link" data-car="${v.id}">${esc(v.plate)}</button><small>${esc([v.colour, v.year].filter(Boolean).join(', '))}</small>`, csv: v => v.plate }, { h: 'Model', html: v => `${esc(modelName(v.model_id))}<small>${v.gear}</small>`, csv: v => modelName(v.model_id) },
    { h: 'Status', html: v => status(v.status), csv: v => STATUS[v.status] }, { h: 'With, or next', html: v => { const w = where(v); return w ? `<button class="link" data-res="${w[2].id}">${esc(w[0])}</button><small>${w[1]}</small>` : '<span class="muted">No bookings ahead</span>'; }, csv: v => where(v)?.slice(0, 2).join(', ') },
    { h: 'Odometer', cls: 'num', label: 'Odometer', html: v => (v.odometer === null ? '<span class="muted">Not set</span>' : `${v.odometer.toLocaleString('en-US')} km`), csv: v => v.odometer }, dueCol('service_due', 'Service due'), dueCol('insurance_due', 'Insurance due'),
    { h: '', cls: 'end', html: v => (v.state === 'cleaning' && !v.current ? `<button class="quiet" data-ready="${v.id}">Mark ready<span class="vh">: ${esc(v.plate)}</span></button>` : '') }];
  return `<div class="head"><h1>Cars</h1><button class="quiet" data-open="vehicle">Add car</button></div>
    ${all.length ? `<div class="filters">${['', ...present].map(s => `<button data-cars="${s}" aria-pressed="${s === carFilter}">${s ? STATUS[s] : 'All'} ${s ? all.filter(v => v.status === s).length : all.length}</button>`).join('')}</div>${table('cars', carFilter ? STATUS[carFilter] : 'All cars', all.filter(v => !carFilter || v.status === carFilter), cols)}` : noCars()}
    ${table('retired', 'Removed cars', S.vehicles.filter(v => v.status === 'retired'), cols)}`;
}

function viewMaintenance() {
  const cost = { h: 'Cost', cls: 'num', label: 'Cost', html: j => (j.cost === null ? '' : `EC$${j.cost.toLocaleString('en-US')}`), csv: j => j.cost };
  const car = { h: 'Car', html: j => `<button class="link" data-car="${j.vehicle_id}">${esc(vehicle(j.vehicle_id).plate)}</button><small>${esc(modelName(vehicle(j.vehicle_id).model_id))}</small>`, csv: j => vehicle(j.vehicle_id).plate };
  const job = { h: 'Job', html: j => `<button class="link" data-job="${j.id}">${esc(j.title)}</button>${j.notes ? `<small>${esc(j.notes)}</small>` : ''}`, csv: j => j.title };
  const dates = active().flatMap(v => [['service_due', 'Service'], ['insurance_due', 'Insurance']].filter(([k]) => isDue(v[k])).map(([k, what]) => ({ vehicle_id: v.id, what, due: v[k] }))).sort(by('due'));
  return `<div class="head"><h1>Maintenance</h1><button class="quiet" data-open="job">Add job</button></div>
    ${table('dates', 'Service and insurance due within two weeks', dates, [car, { h: 'What', html: x => x.what, csv: x => x.what }, { h: 'Due', html: x => dueDate(x.due), csv: x => x.due }])}
    ${table('jobs', 'To do', S.jobs.filter(j => !j.done_at), [car, job, { h: 'Car status', html: j => status(vehicle(j.vehicle_id).status), csv: j => STATUS[vehicle(j.vehicle_id).status] }, { h: 'Due', label: 'Due', html: j => dueDate(j.due), csv: j => j.due }, cost, { h: '', cls: 'end', html: j => `<button class="quiet" data-done="${j.id}">Mark done<span class="vh">: ${esc(j.title)}</span></button>` }], { none: 'No jobs waiting. Add repairs, services or anything else a car needs.' })}
    ${table('done', 'Done', S.jobs.filter(j => j.done_at).sort((a, b) => b.done_at.localeCompare(a.done_at)), [car, job, { h: 'Finished', label: 'Finished', html: j => day(j.done_at), csv: j => j.done_at.slice(0, 10) }, cost])}`;
}

const importPage = makeImportPage({ api, esc, plural, pick: (...a) => pick(...a), table, toast, setState: s => { S = s; }, rerender: () => viewName() === 'import' && S && render() });

function viewPrices() {
  return `<div class="head"><h1>Prices</h1><button class="quiet" data-open="model">Add model</button></div>
    <p class="muted">New rates show on the website straight away. Existing reservations keep the rate they were quoted.</p>
    ${table('prices', 'Daily rates', S.models, [{ h: 'Model', html: m => `<button class="link" data-model="${esc(m.id)}">${esc(m.make)} ${esc(m.model)}</button>`, csv: m => `${m.make} ${m.model}` }, { h: 'US$ a day', cls: 'num', label: 'US$', html: m => m.usd || '<span class="warn">Set a rate</span>', csv: m => m.usd }, { h: 'EC$ a day', cls: 'num', label: 'EC$', html: m => m.xcd ?? (Math.round(m.usd * S.xcdPerUsd) || ''), csv: m => m.xcd ?? Math.round(m.usd * S.xcdPerUsd) },
    { h: 'Cars', cls: 'num', label: 'Cars', html: m => active().filter(v => v.model_id === m.id).length, csv: m => active().filter(v => v.model_id === m.id).length }, { h: 'Website', html: m => (m.on_site ? 'Shown' : 'Dashboard only'), csv: m => (m.on_site ? 'Shown' : 'Dashboard only') }])}`;
}

/* One search for everything */
function find(text) {
  const q = text.trim().toLowerCase(), box = $('#found');
  box.hidden = q.length < 2;
  if (box.hidden) return;
  const item = (attr, id, title, sub) => `<button data-${attr}="${esc(id)}">${esc(title)}<small>${esc(sub)}</small></button>`;
  const open = ['out', 'confirmed', 'request'], rank = r => (open.indexOf(r.status) + 4) % 4;
  const hits = [
    ...S.vehicles.filter(v => carLabel(v).toLowerCase().includes(q)).slice(0, 5).map(v => item('car', v.id, v.plate, `${modelName(v.model_id)}. ${STATUS[v.status]}`)),
    ...customers().filter(c => [c.name, c.phone, c.email].join(' ').toLowerCase().includes(q)).slice(0, 5).map(c => item('cust', c.key, c.name, `Customer. ${c.phone}`)),
    ...S.reservations.filter(r => matches(r, q)).sort((a, b) => rank(b) - rank(a) || b.id - a.id).slice(0, 8).map(r => item('res', r.id, `${r.ref} ${guest(r)}`, `${STATUS[rStatus(r)]}. ${when(r.from_at)}`)),
  ];
  box.innerHTML = hits.join('') || `<p>Nothing matches "${esc(text)}".</p>`;
}

/* ---------- Side sheet ---------- */
const field = (name, label, value = '', attrs = '', cls = '') => `<label class="${cls}">${label}<input name="${name}" value="${esc(value)}" ${attrs}></label>`;
const pick = (name, label, list, value, cls = '') => `<label class="${cls}">${label}<select name="${name}">${list.map(o => { const [v, t] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}"${String(v) === String(value ?? '') ? ' selected' : ''}>${esc(t)}</option>`; }).join('')}</select></label>`;
const area = (name, label, value = '', cls = 'wide') => `<label class="${cls}">${label}<textarea name="${name}" rows="3">${esc(value)}</textarea></label>`;
const error = '<p class="err" role="alert"></p>';

function open(title, sub, html) {
  body.innerHTML = `<div class="sheet-head"><div><h2 id="sheet-title" tabindex="-1">${esc(title)}</h2>${sub}</div><button class="quiet" data-close>Close</button></div>${html}`;
  if (!sheet.open) sheet.showModal();
  sheet.scrollTop = 0;
  $('#sheet-title').focus({ preventScroll: true });
}
async function showHistory(kind, id) {
  const box = $('.log', body);
  try {
    const list = await api(`history/${kind}/${id}`);
    box.innerHTML = `<h3>History</h3><ul>${list.map(e => `<li>${esc(e.text)}<small>${when(e.at)}, ${esc(e.who)}</small></li>`).join('') || '<li class="muted">Nothing yet.</li>'}</ul>`;
  } catch (e) { box.textContent = e.message; }
}
// Runs a change, then shows the fresh data. The server's message appears next to the button that was pressed.
async function change(scope, url, data, method, done, after) {
  const buttons = $$('button', scope), err = $('.err', scope);
  if (err) err.textContent = '';
  buttons.forEach(b => { b.disabled = true; });
  try {
    const reply = await api(url, data, method);
    S = reply.state;
    render();
    toast(done);
    after(reply.id);
  } catch (e) {
    if (err) { err.textContent = e.message; err.scrollIntoView({ block: 'nearest' }); } else toast(e.message);
  } finally { buttons.forEach(b => { b.disabled = false; }); }
}

// Same rule the server enforces, used to label cars in the menus
const isFree = (v, from, to, exceptId) => !S.reservations.some(r => r.vehicle_id === v.id && r.id !== exceptId && ['confirmed', 'out'].includes(r.status)
  && [r.out_at ?? r.from_at, r.from_at].sort()[0] < to && (r.late ? S.now : r.to_at) > from);
function carOptions(modelId, from, to, exceptId, current) {
  const cars = S.vehicles.filter(v => v.status !== 'retired').map(v => ({ v, free: isFree(v, from, to, exceptId) }))
    .sort((a, b) => (b.free - a.free) || ((a.v.state === 'repair') - (b.v.state === 'repair')) || ((b.v.model_id === modelId) - (a.v.model_id === modelId)));
  return [['', 'Choose a car'], ...cars.map(({ v, free }) => [v.id, `${carLabel(v)}${!free ? ' (booked)' : v.state === 'repair' ? ' (off the road)' : v.model_id === modelId ? '' : ' (different model)'}`])]
    .filter(([id]) => id !== '' || !current);
}

const longDate = d => fmt(d, { day: 'numeric', month: 'long', year: 'numeric' });
const licence = x => [x.licence_no, x.licence_country, x.licence_expiry && `expires ${longDate(x.licence_expiry)}`].filter(Boolean).join(', ');
function driver(r) {
  const live = ['request', 'confirmed', 'out'].includes(r.status), missing = [[r.dob, 'date of birth'], [r.address, 'address'], [r.licence_no, 'licence number'], [r.licence_expiry, 'licence expiry'], [r.photo, 'licence photo']].filter(([v]) => !v).map(([, t]) => t);
  const fact = (t, d) => (d ? `<div><dt>${t}</dt><dd>${d}</dd></div>` : '');
  return `<section class="pay" id="driver"><h3>Driver</h3>
    <dl class="facts">${fact('Date of birth', r.dob && longDate(r.dob))}${fact('Address', esc(r.address))}${fact('Licence', esc(licence(r)))}</dl>
    ${r.licence_expiry && r.licence_expiry < r.to_at.slice(0, 10) ? '<p class="warn">This licence runs out before the car is due back.</p>' : ''}
    ${live && missing.length ? `<p class="muted">Still missing: ${missing.join(', ')}.</p>` : ''}
    ${r.photo ? `<a class="licence" href="/api/licence/${r.id}" target="_blank" rel="noopener"><img src="/api/licence/${r.id}?v=${r.version}" alt="Driver's licence of ${esc(guest(r))}. Opens full size."></a>` : ''}
    ${error}<div class="row"><label class="quiet upload"><input type="file" class="vh" accept="image/jpeg,image/png,image/webp" data-photo>${r.photo ? 'Replace photo' : 'Add licence photo'}</label>${r.photo ? '<button class="quiet" data-unphoto>Delete photo</button>' : ''}</div></section>`;
}
function openReservation(id) {
  const r = booking(id);
  if (!r) return;
  const v = r.vehicle_id && vehicle(r.vehicle_id), live = ['request', 'confirmed', 'out'].includes(r.status);
  const firstFree = S.vehicles.find(c => c.model_id === r.model_id && c.state !== 'retired' && c.state !== 'repair' && isFree(c, r.from_at, r.to_at, r.id));
  const step = {
    request: () => `<form class="next" data-act="confirm"><h3>${firstFree || v ? 'Choose a car to confirm this request' : `No ${esc(modelName(r.model_id))} is free for these dates`}</h3>
      ${pick('vehicle_id', 'Car', carOptions(r.model_id, r.from_at, r.to_at, r.id), v ? v.id : firstFree?.id)}${error}
      <div class="row"><button class="btn">Confirm reservation</button><button type="button" class="quiet" data-do="cancel">Decline</button></div></form>`,
    confirmed: () => `<form class="next" data-act="handover"><h3>Hand ${esc(v.plate)} to the customer</h3>
      ${r.due > 0 ? `<p><strong>${money(r.due, r.currency)}</strong> still to pay. You can record it below.</p>` : ''}
      ${v.state === 'ready' ? '' : `<p>${status(v.state)} This car must be ready before you hand it over.</p>`}
      ${field('km', `Odometer in km (optional${v.odometer === null ? '' : `, last reading ${v.odometer.toLocaleString('en-US')}`})`, '', 'inputmode="numeric"')}${error}
      <div class="row"><button class="btn">Hand over car</button>${v.state === 'ready' ? '' : `<button type="button" class="quiet" data-ready="${v.id}">Mark ready</button>`}<button type="button" class="quiet" data-do="cancel">Cancel reservation</button></div></form>`,
    out: () => `<form class="next" data-act="return"><h3>Record the return of ${esc(v.plate)}</h3>
      ${field('km', `Odometer in km (optional${v.odometer === null ? '' : `, last reading ${v.odometer.toLocaleString('en-US')}`})`, '', 'inputmode="numeric"')}
      ${pick('state', 'The car', [['cleaning', 'Needs cleaning'], ['ready', 'Is ready to rent again'], ['repair', 'Needs repair']], 'cleaning')}
      ${field('note', 'Damage, fuel or other notes (optional)')}${error}
      <div class="row"><button class="btn">Record return</button></div></form>`,
    returned: () => '',
    cancelled: () => `<div class="next"><p>This reservation was cancelled.</p>${error}<div class="row"><button class="quiet" data-do="reopen">Reopen as a request</button></div></div>`,
  }[r.status]();
  const fact = (t, d) => (d ? `<div><dt>${t}</dt><dd>${d}</dd></div>` : '');
  const seats = [r.baby && plural(r.baby, 'baby chair'), r.booster && plural(r.booster, 'booster seat')].filter(Boolean).join(', ');
  open(guest(r), `<p>${r.ref} ${status(rStatus(r))}</p>`, `${step}
    <dl class="facts">
      ${fact('Pick-up', `${when(r.from_at)}\n${esc(r.pickup)}`)}${fact('Return', `${when(r.to_at)}\n${esc(r.dropoff)}`)}
      ${fact('Model booked', esc(modelName(r.model_id)))}${fact('Car', v ? esc(carLabel(v)) : '')}
      ${fact('Handed over', r.out_at && when(r.out_at) + (r.out_km === null ? '' : `, ${r.out_km.toLocaleString('en-US')} km`))}${fact('Returned', r.in_at && when(r.in_at) + (r.in_km === null ? '' : `, ${r.in_km.toLocaleString('en-US')} km`))}
      ${fact('Phone', r.phone && `<a href="tel:${esc(r.phone.replace(/[^\d+]/g, ''))}">${esc(r.phone)}</a>`)}${fact('Email', r.email && `<a href="${esc(mailto(r))}">${esc(r.email)}</a>`)}
      ${fact('Flight or ferry', esc(r.arrival))}${fact('Child seats', seats)}${fact('Transmission', r.gear === 'No preference' ? '' : r.gear)}${fact('Notes', esc(r.notes))}
      ${fact('Price', `${plural(r.days, 'day')}${r.source === 'import' ? '' : ` at ${money(r.rate, r.currency)}`}${r.fee ? `\nAirport drop-off ${money(r.fee, r.currency)}` : ''}${r.agreed === null ? '' : r.source === 'import' ? ', total from the old system' : '\nTotal agreed by staff'}`)}
      ${fact('Total', `<strong>${money(r.total, r.currency)}</strong>`)}${fact('Plan to pay', PAY[r.pay])}${fact('Came from', r.source === 'web' ? 'Website' : r.source === 'import' ? `Old system, number ${esc(r.old_ref)}` : 'Staff')}
    </dl>
    ${live ? '<div class="below"><button class="quiet" data-edit>Edit details</button></div>' : ''}
    ${driver(r)}
    ${payments(r)}
    <div class="log"></div>`);
  body.dataset.res = id;
  showHistory('reservations', id);
}
function payments(r) {
  const made = S.payments.filter(p => p.reservation_id === r.id), closed = r.status === 'cancelled', back = closed ? r.received : -r.due;
  if (closed && !made.length) return '';
  const state = back > 0 ? `${money(back, r.currency)} to refund` : closed ? 'Nothing to refund' : r.due ? `${money(r.due, r.currency)} still to pay` : 'Paid in full';
  const kinds = [...(closed ? [] : [['payment', 'Payment received']]), ...(r.received > 0 ? [['refund', 'Refund given']] : [])];
  return `<section class="pay"><h3>Payments: ${state}</h3>
    ${made.length ? `<ul>${made.map(p => `<li><span>${p.amount < 0 ? 'Refund ' : ''}<b>${money(Math.abs(p.amount), r.currency)}</b>, ${p.method.toLowerCase()}<small>${when(p.at)}, ${esc(p.who)}</small></span><button class="plain" data-unpay="${p.id}">Remove<span class="vh"> this entry</span></button></li>`).join('')}</ul>` : ''}
    ${kinds.length ? `<form class="next" data-act="payment"><fieldset>${field('amount', `Amount in ${r.currency === 'XCD' ? 'EC$' : 'US$'}`, back > 0 ? back : r.due || '', 'inputmode="decimal" required')}${pick('method', 'Method', S.methods)}
      ${pick('kind', 'Type', kinds, back > 0 ? 'refund' : 'payment', 'wide')}</fieldset>${error}<div class="row"><button class="btn">Record</button></div></form>` : ''}</section>`;
}
function openCustomer(key) {
  const c = customers().find(x => x.key === key);
  if (!c) return;
  const owes = cur => Math.round(c.list.filter(r => r.currency === cur && r.due > 0 && ['out', 'returned'].includes(r.status)).reduce((n, r) => n + r.due * 100, 0)) / 100;
  const owed = ['USD', 'XCD'].filter(owes).map(cur => money(owes(cur), cur)).join(' and ');
  open(c.name, `<p class="muted">${plural(kept(c).length, 'booking')}</p>`, `<dl class="facts">${c.phone ? `<div><dt>Phone</dt><dd>${phoneLink(c.phone)}</dd></div>` : ''}${c.notes ? `<div><dt>Notes</dt><dd>${esc(c.notes)}</dd></div>` : ''}${c.email ? `<div><dt>Email</dt><dd><a href="mailto:${esc(encodeURIComponent(c.email))}">${esc(c.email)}</a></dd></div>` : ''}${c.dob ? `<div><dt>Date of birth</dt><dd>${longDate(c.dob)}</dd></div>` : ''}${c.address ? `<div><dt>Address</dt><dd>${esc(c.address)}</dd></div>` : ''}${c.licence_no ? `<div><dt>Licence</dt><dd>${esc(licence(c))}</dd></div>` : ''}${owed ? `<div><dt>Still to pay</dt><dd class="warn">${owed}</dd></div>` : ''}
    ${c.list.map(r => `<div><dt>${day(r.from_at)}</dt><dd><button class="link" data-res="${r.id}">${r.ref}</button> ${esc(modelName(r.vehicle_id ? vehicle(r.vehicle_id).model_id : r.model_id))}\n${status(rStatus(r))}</dd></div>`).join('')}</dl>
    <div class="below"><button class="btn" data-again="${esc(key)}">New reservation for ${esc(c.first)}</button></div>`);
}
function editJob(id, start = {}) {
  const j = id ? S.jobs.find(x => x.id === id) : start;
  open(id ? j.title : 'Add maintenance job', '', `<form class="edit" data-form="job"><fieldset>
      ${pick('vehicle_id', 'Car', S.vehicles.filter(v => v.state !== 'retired' || v.id === j.vehicle_id).map(v => [v.id, carLabel(v)]), j.vehicle_id, 'wide')}${field('title', 'What needs doing', j.title, 'required', 'wide')}
      ${field('due', 'Due (optional)', j.due, 'type="date"')}${field('cost', 'Cost in EC$ (optional)', j.cost, 'inputmode="numeric"')}${area('notes', 'Notes (optional)', j.notes)}
      ${id ? `<label class="tick wide"><input type="checkbox" name="done"${j.done_at ? ' checked' : ''}>This job is done</label>` : '<label class="tick wide"><input type="checkbox" name="off_road">Take the car off the road until it is fixed</label>'}
    </fieldset>${error}<div class="row"><button class="btn">${id ? 'Save changes' : 'Add job'}</button></div></form>`);
  submit(id ? `jobs/${id}` : 'jobs', id, id ? 'Changes saved' : 'Job added', () => sheet.close());
}
// Opens a ready-written email. Staff press send themselves.
function mailto(r) {
  const intro = { request: 'Thank you for your reservation request.', confirmed: 'Your reservation is confirmed.', out: 'This is about your current rental.', returned: 'Thank you for renting with us.', cancelled: 'Your reservation has been cancelled.' }[r.status];
  const lines = [`Hello ${r.first},`, '', intro, '', `Reference: ${r.ref}`, `Vehicle: ${modelName(r.vehicle_id ? vehicle(r.vehicle_id).model_id : r.model_id)}`, `Pick-up: ${when(r.from_at)}, ${r.pickup}`, `Return: ${when(r.to_at)}, ${r.dropoff}`, `Total: ${money(r.total, r.currency)}`, ...(r.received && r.due > 0 ? [`Still to pay: ${money(r.due, r.currency)}`] : []), '', 'CarAdventure Inc.', '767 613 6285'];
  return `mailto:${encodeURIComponent(r.email)}?subject=${encodeURIComponent(`CarAdventure reservation ${r.ref}`)}&body=${encodeURIComponent(lines.join('\r\n'))}`;
}

const TIMES = Array.from({ length: 48 }, (_, i) => { const t = `${String(i >> 1).padStart(2, '0')}:${i % 2 ? '30' : '00'}`; return [t, clock(`2000-01-01T${t}`)]; });
const timesWith = t => (TIMES.some(([v]) => v === t) ? TIMES : [...TIMES, [t, clock(`2000-01-01T${t}`)]].sort());
// The usual locations, or any address staff type in
const place = (name, label, value) => pick(name, label, [...S.locations, ['', 'Other address']], S.locations.includes(value) ? value : '');
const other = (name, label, value) => field(`${name}_other`, label, S.locations.includes(value) ? '' : value, 'placeholder="Hotel, street or area"', 'wide');
function editReservation(id, start = {}) {
  const tomorrow = iso(ms(S.now) + DAY).slice(0, 10);
  const r = id ? booking(id) : { model_id: S.models[0].id, from_at: `${tomorrow}T10:00`, to_at: `${iso(ms(tomorrow) + 3 * DAY).slice(0, 10)}T10:00`, pickup: S.locations[0], dropoff: S.locations[0], gear: 'No preference', baby: 0, booster: 0, pay: 'pickup', currency: 'USD', agreed: null, vehicle_id: null, ...start };
  const isOut = r.status === 'out';
  open(id ? `Edit ${guest(r)}` : 'New reservation', id ? `<p>${r.ref}</p>` : '', `<form class="edit" data-form="reservation">
    <fieldset><legend>Dates</legend>
      <div class="trio">${place('pickup', 'Pick-up from', r.pickup)}${field('from', 'Date', r.from_at.slice(0, 10), 'type="date" required')}${pick('fromTime', 'Time', timesWith(r.from_at.slice(11)), r.from_at.slice(11))}</div>${other('pickup', 'Pick-up address', r.pickup)}
      <div class="trio">${place('dropoff', 'Return to', r.dropoff)}${field('to', 'Date', r.to_at.slice(0, 10), 'type="date" required')}${pick('toTime', 'Time', timesWith(r.to_at.slice(11)), r.to_at.slice(11))}</div>${other('dropoff', 'Return address', r.dropoff)}</fieldset>
    <fieldset><legend>Car</legend>
      ${pick('model_id', 'Model booked (sets the price)', S.models.map(m => [m.id, `${m.make} ${m.model}`]), r.model_id, 'wide')}
      <label class="wide">Car<select name="vehicle_id"></select></label>
      <p class="wide muted">${!id ? 'Choose a car to confirm the reservation now, or leave it and confirm later.' : isOut ? 'The car is with the customer, so it can\'t be changed here.' : ''}</p></fieldset>
    <fieldset><legend>Customer</legend>
      ${field('first', 'First name', r.first, 'required')}${field('last', 'Last name', r.last, 'required')}${field('phone', 'Phone', r.phone, 'type="tel" required')}${field('email', 'Email (optional)', r.email, 'type="email"')}
      ${field('arrival', 'Flight or ferry (optional)', r.arrival)}${pick('gear', 'Transmission', ['No preference', 'Automatic', 'Manual'], r.gear)}
      ${pick('baby', 'Baby chairs', ['0', '1', '2', '3'], r.baby)}${pick('booster', 'Booster seats', ['0', '1', '2', '3'], r.booster)}${area('notes', 'Notes (optional)', r.notes)}</fieldset>
    <fieldset><legend>Driver (optional)</legend>
      ${field('dob', 'Date of birth', r.dob, 'type="date"')}${field('licence_no', 'Licence number', r.licence_no, 'maxlength="40" autocomplete="off"')}
      ${field('licence_country', 'Country that issued it', r.licence_country, 'maxlength="60"')}${field('licence_expiry', 'Licence expiry', r.licence_expiry, 'type="date"')}
      ${area('address', 'Home address', r.address)}${id ? '' : '<p class="wide muted">You can add a photo of the licence after saving.</p>'}</fieldset>
    <fieldset><legend>Payment</legend>
      ${pick('currency', 'Currency', [['USD', 'US dollars'], ['XCD', 'EC dollars']], r.currency)}${pick('pay', 'How they will pay', Object.entries(PAY), r.pay)}
      ${field('agreed', 'Agreed total, if different from below (optional)', r.agreed ?? '', 'inputmode="decimal"', 'wide')}</fieldset>
    <p class="sum"><span></span><b></b></p>${error}
    <div class="row"><button class="btn">${id ? 'Save changes' : 'Add reservation'}</button>${id ? '<button type="button" class="quiet" data-back>Back</button>' : ''}</div></form>`);
  const form = $('form', body), f = form.elements;
  const range = () => [`${f.from.value}T${f.fromTime.value}`, `${f.to.value}T${f.toTime.value}`];
  const refresh = () => {
    ['pickup', 'dropoff'].forEach(k => { f[`${k}_other`].parentElement.hidden = !!f[k].value; });
    const [from, to] = range(), ok = f.from.value && f.to.value && to > from, chosen = f.vehicle_id.value || (f.vehicle_id.length ? '' : r.vehicle_id ?? '');
    f.vehicle_id.innerHTML = (ok ? carOptions(f.model_id.value, from, to, id) : [['', 'Choose the dates first']]).map(([v, t]) => `<option value="${v}">${esc(t)}</option>`).join('');
    if (ok) f.vehicle_id.value = chosen;
    f.vehicle_id.disabled = isOut;
    const m = model(f.model_id.value), xcd = f.currency.value === 'XCD', conv = n => (xcd ? Math.round(n * S.xcdPerUsd) : n);
    const rate = id && r.model_id === m.id && r.currency === f.currency.value ? r.rate : xcd ? m.xcd ?? conv(m.usd) : m.usd;
    const n = ok ? Math.max(1, Math.ceil((ms(to) - ms(from)) / DAY)) : 0, fee = conv(S.fees[f.dropoff.value] || 0);
    const agreed = f.agreed.value.trim();
    $('.sum span', form).textContent = ok ? `${plural(n, 'day')} at ${money(rate, f.currency.value)}${fee ? ` plus ${money(fee, f.currency.value)} drop-off` : ''}` : 'Choose a return time after the pick-up time.';
    $('.sum b', form).textContent = ok ? money(/^\d+(\.\d{1,2})?$/.test(agreed) ? +agreed : rate * n + fee, f.currency.value) : '';
  };
  refresh();
  form.addEventListener('input', e => { if (e.target !== f.vehicle_id) refresh(); });
  form.addEventListener('submit', e => {
    e.preventDefault();
    const [from_at, to_at] = range(), data = { ...Object.fromEntries(new FormData(form)), pickup: f.pickup.value || f.pickup_other.value, dropoff: f.dropoff.value || f.dropoff_other.value, vehicle_id: f.vehicle_id.value, from_at, to_at, version: r.version };
    change(form, id ? `reservations/${id}` : 'reservations', data, id ? 'PUT' : 'POST', id ? 'Changes saved' : 'Reservation added', openReservation);
  });
}

function openVehicle(id) {
  const v = vehicle(id), c = booking(v.current), jobs = S.jobs.filter(j => j.vehicle_id === id && !j.done_at);
  const upcoming = S.reservations.filter(r => r.vehicle_id === id && r.status === 'confirmed').sort((a, b) => a.from_at.localeCompare(b.from_at));
  const fact = (t, d) => (d ? `<div><dt>${t}</dt><dd>${d}</dd></div>` : '');
  open(v.plate, `<p>${esc([v.colour, v.year, modelName(v.model_id)].filter(Boolean).join(' '))}</p>`, `
    <div class="next"><p>${status(v.status)}${c ? ` with <button class="link" data-res="${c.id}">${esc(guest(c))}</button> until ${when(c.to_at)}` : ''}</p>${error}
      <div class="row">${c || v.state === 'retired' ? '' : [['ready', 'Mark ready'], ['cleaning', 'Needs cleaning'], ['repair', 'Take off the road']].filter(([s]) => s !== v.state).map(([s, t]) => `<button class="quiet" data-state="${s}">${t}</button>`).join('')}
      ${v.state === 'ready' && !c ? `<button class="btn" data-book="${id}">Book this car</button>` : ''}</div></div>
    <dl class="facts">${fact('Upcoming', upcoming.map(r => `<button class="link" data-res="${r.id}">${esc(guest(r))}</button> ${when(r.from_at)} to ${when(r.to_at)}`).join('\n'))}
      ${fact('Maintenance', jobs.map(j => `<button class="link" data-job="${j.id}">${esc(j.title)}</button>${j.due ? ` due ${day(j.due)}` : ''}`).join('\n'))}${fact('Transmission', v.gear)}${fact('Odometer', v.odometer === null ? '' : `${v.odometer.toLocaleString('en-US')} km`)}${fact('Service due', v.service_due && day(v.service_due))}${fact('Insurance due', v.insurance_due && day(v.insurance_due))}${fact('Notes', esc(v.notes))}</dl>
    <div class="below row"><button class="quiet" data-editcar>Edit car</button>${v.state === 'retired' ? '' : `<button class="quiet" data-jobfor="${id}">Add maintenance job</button>`}</div><div class="log"></div>`);
  body.dataset.car = id;
  showHistory('vehicles', id);
}
function editVehicle(id) {
  const v = id ? vehicle(id) : { gear: 'Automatic', state: 'ready' };
  open(id ? `Edit ${v.plate}` : 'Add car', '', `<form class="edit" data-form="vehicle"><fieldset>
      ${field('plate', 'Plate number', v.plate, 'required autocapitalize="characters"')}${pick('model_id', 'Model', S.models.map(m => [m.id, `${m.make} ${m.model}`]), v.model_id)}
      ${field('colour', 'Colour (optional)', v.colour)}${field('year', 'Year (optional)', v.year, 'inputmode="numeric"')}
      ${pick('gear', 'Transmission', ['Automatic', 'Manual'], v.gear)}${field('odometer', 'Odometer in km (optional)', v.odometer, 'inputmode="numeric"')}
      ${field('service_due', 'Service due (optional)', v.service_due, 'type="date"')}${field('insurance_due', 'Insurance due (optional)', v.insurance_due, 'type="date"')}
      ${pick('state', 'Condition', [['ready', 'Ready to rent'], ['cleaning', 'Needs cleaning'], ['repair', 'Off the road'], ...(id ? [['retired', 'Removed from the fleet']] : [])], v.state, 'wide')}${area('notes', 'Notes (optional)', v.notes)}
    </fieldset>${error}<div class="row"><button class="btn">${id ? 'Save changes' : 'Add car'}</button></div></form>`);
  submit(id ? `vehicles/${id}` : 'vehicles', id, id ? 'Changes saved' : 'Car added', openVehicle);
}
function editModel(id) {
  const m = id ? model(id) : { seats: 5, bags: 2, doors: 4 };
  open(id ? `${m.make} ${m.model}` : 'Add model', '', `<form class="edit" data-form="model"><fieldset>
      ${field('make', 'Make', m.make, 'required')}${field('model', 'Model', m.model, 'required')}${field('usd', 'US$ a day', m.usd || '', 'inputmode="numeric" required')}${field('xcd', 'EC$ a day (optional)', m.xcd, 'inputmode="numeric"')}
      <p class="wide muted">Without an EC$ rate, it is worked out at ${S.xcdPerUsd} to the US dollar.</p>
      ${field('seats', 'Seats', m.seats, 'inputmode="numeric" required')}${field('bags', 'Bags', m.bags, 'inputmode="numeric" required')}${field('doors', 'Doors', m.doors, 'inputmode="numeric" required')}
      ${id ? '' : '<p class="wide muted">New models can be used in the dashboard straight away. To show one on the website, a photo has to be added to the site first.</p>'}
    </fieldset>${error}<div class="row"><button class="btn">${id ? 'Save changes' : 'Add model'}</button></div></form>`);
  submit(id ? `models/${encodeURIComponent(id)}` : 'models', id, id ? 'Changes saved' : 'Model added', () => sheet.close());
}
function submit(url, id, done, after) {
  const form = $('form', body);
  form.addEventListener('submit', e => { e.preventDefault(); change(form, url, Object.fromEntries(new FormData(form)), id ? 'PUT' : 'POST', done, after); });
}

/* ---------- Events ---------- */
document.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || !S) return;
  const d = b.dataset, resId = Number(body.dataset.res), carId = Number(body.dataset.car), scope = b.closest('.next, .below') ?? b.parentElement;
  if (b.closest('#found')) { $('#find').value = ''; $('#found').hidden = true; }
  if (main.contains(b) && importPage.click(b)) return;
  if (b.id === 'menu') return setMenu(!$('#nav').classList.contains('open'));
  if (d.res) return openReservation(Number(d.res));
  if (d.cust) return openCustomer(d.cust);
  if (d.job) return editJob(Number(d.job));
  if (d.jobfor) return editJob(null, { vehicle_id: Number(d.jobfor) });
  if (d.open === 'job') return S.vehicles.length ? editJob() : editVehicle();
  if (d.again) { const { first, last, phone, email, dob, address, licence_no, licence_country, licence_expiry } = customers().find(c => c.key === d.again); return editReservation(null, { first, last, phone, email, dob, address, licence_no, licence_country, licence_expiry }); }
  if ('unphoto' in d) return confirm('Delete this licence photo? This cannot be undone.') && change($('#driver'), `reservations/${resId}/unphoto`, {}, 'POST', 'Photo deleted', () => openReservation(resId));
  if (d.csv) return download(d.csv);
  if ('print' in d) return print();
  if (d.jump) return $(`#${d.jump}`).scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'auto' : 'smooth' });
  if (d.day) return showDay(d.day);
  if ('cars' in d) { carFilter = d.cars; if (viewName() === 'fleet') { render(); return $(`[data-cars="${d.cars}"]`)?.focus(); } location.hash = 'fleet'; return; }
  if (d.unpay) return change(b.closest('.pay'), `reservations/${resId}/unpay`, { payment_id: d.unpay }, 'POST', 'Entry removed', () => openReservation(resId));
  if (d.done) { const j = S.jobs.find(x => x.id === Number(d.done)); return change(b.parentElement, `jobs/${j.id}`, { ...j, done: true }, 'PUT', 'Job done', () => vehicle(j.vehicle_id).state === 'repair' && openVehicle(j.vehicle_id)); }
  if (d.car) return openVehicle(Number(d.car));
  if (d.model) return editModel(d.model);
  if (d.open === 'new') return editReservation();
  if (d.open === 'vehicle') return editVehicle();
  if (d.open === 'model') return editModel();
  if ('close' in d) return sheet.close();
  if ('edit' in d) return editReservation(resId);
  if ('back' in d) return openReservation(resId);
  if ('editcar' in d) return editVehicle(carId);
  if (d.book) return editReservation(null, { vehicle_id: Number(d.book), model_id: vehicle(Number(d.book)).model_id });
  if (d.do) return change(scope, `reservations/${resId}/${d.do}`, {}, 'POST', d.do === 'cancel' ? 'Reservation cancelled' : 'Reservation reopened', () => openReservation(resId));
  if (d.state) return change(scope, `vehicles/${carId}/state`, { state: d.state }, 'POST', STATUS[d.state] ?? 'Marked ready', () => openVehicle(carId));
  if (d.ready) return change(scope, `vehicles/${d.ready}/state`, { state: 'ready' }, 'POST', 'Marked ready', () => sheet.open && openReservation(resId));
  if (d.cal) { calStart = d.cal === '0' ? null : calStart + d.cal * DAY; render(); return $(`[data-cal="${d.cal}"]`).focus(); }
  if (d.filter) { filter = d.filter; query = ''; render(); return $(`[data-filter="${d.filter}"]`).focus(); }
});
body.addEventListener('change', async e => {
  if (!('photo' in e.target.dataset) || !e.target.files[0]) return;
  const id = Number(body.dataset.res), box = $('#driver');
  try { await change(box, `reservations/${id}/photo`, { photo: await shrinkPhoto(e.target.files[0]) }, 'POST', 'Photo saved', () => openReservation(id)); }
  catch (err) { $('.err', box).textContent = err.message; }
});
body.addEventListener('submit', e => {
  const { act } = e.target.dataset;
  if (!act) return;
  e.preventDefault();
  const id = Number(body.dataset.res);
  change(e.target, `reservations/${id}/${act}`, Object.fromEntries(new FormData(e.target)), 'POST', { confirm: 'Reservation confirmed', handover: 'Car handed over', return: 'Return recorded', payment: 'Payment saved' }[act], () => openReservation(id));
});
main.addEventListener('input', e => { if (e.target.id === 'search') { query = e.target.value; listReservations(); } });
sheet.addEventListener('click', e => { if (e.target === sheet && !$('form.edit', body)) sheet.close(); });
function setMenu(open) { $('#nav').classList.toggle('open', open); $('#menu').setAttribute('aria-expanded', open); }
function showDay(d) { chosenDay = d === S.now.slice(0, 10) ? null : d; render(); main.focus({ preventScroll: true }); scrollTo(0, 0); }
main.addEventListener('change', e => {
  if (viewName() === 'import') return importPage.change(e.target);
  if (e.target.id === 'day' && e.target.value) showDay(e.target.value);
  if (e.target.id === 'use-days') { useDays = Number(e.target.value); render(); $('#use-days').focus(); }
});
$('#find').addEventListener('input', e => find(e.target.value));
$('.find').addEventListener('keydown', e => { if (e.key === 'Escape') $('#found').hidden = true; });
document.addEventListener('pointerdown', e => { if (!e.target.closest('.find')) $('#found').hidden = true; });
addEventListener('hashchange', () => { setMenu(false); if (S) { render(); main.focus({ preventScroll: true }); scrollTo(0, 0); } });
$('#logout').addEventListener('click', async () => { try { await api('logout', {}); location.reload(); } catch (e) { toast(e.message); } });

// New website requests appear without reloading
async function refresh() {
  if (!S || document.hidden) return;
  try {
    const fresh = await api('state');
    $('#banner').classList.remove('bad');
    showDemo();
    if (sheet.open || document.activeElement?.matches('#main input, #main select')) return;
    const known = new Set(S.reservations.map(r => r.id)), added = fresh.reservations.filter(r => r.source === 'web' && !known.has(r.id));
    S = fresh;
    const at = $('.board')?.scrollLeft;
    render();
    if (at) $('.board').scrollLeft = at;
    if (added.length) toast(`${plural(added.length, 'new request')} from the website`);
  } catch (e) {
    if ($('#app').hidden) return;
    Object.assign($('#banner'), { textContent: `${e.message} What you see may be out of date.`, hidden: false }).classList.add('bad');
  }
}
setInterval(refresh, 30000);
document.addEventListener('visibilitychange', refresh);
sheet.addEventListener('close', refresh);

/* ---------- Sign in ---------- */
function showDemo() { Object.assign($('#banner'), { hidden: !demo, textContent: 'Demo with made-up cars and customers. Changes disappear when the server restarts.' }); }
let passwordOnly = false;
function gate(setup, message = '') {
  S = null;
  $('#app').hidden = true;
  const code = /^#setup=(\w+)$/.exec(location.hash)?.[1];
  const g = $('#gate');
  g.hidden = false;
  const logo = '<div><img src="../assets/img/logo.png" alt="CarAdventure Inc." style="background:var(--deep);border-radius:12px;padding:10px 14px">';
  if (setup && !code) {
    g.innerHTML = `<form>${logo}<h1>Set up the dashboard</h1></div><p>Open the set-up link shown where the server was started. It ends in "#setup=" and a code.</p></form>`;
    return;
  }
  g.innerHTML = `<form>${logo}<h1>${setup ? 'Set up the dashboard' : 'Staff sign-in'}</h1></div>
    ${setup ? field('name', 'Your name', '', 'autocomplete="name" required') : ''}${passwordOnly ? '<input type="text" autocomplete="username" value="staff" hidden>' : field('email', 'Email', '', 'type="email" autocomplete="username" required')}
    ${field('password', setup ? 'Password (at least 10 characters)' : 'Password', '', `type="password" autocomplete="${setup ? 'new' : 'current'}-password" required${setup ? ' minlength="10"' : ''}`)}
    <p class="err" role="alert">${esc(message)}</p><button class="btn">${setup ? 'Create sign-in' : 'Sign in'}</button></form>`;
  $('form', g).addEventListener('submit', async e => {
    e.preventDefault();
    const btn = $('.btn', g);
    btn.disabled = true;
    try {
      await api(setup ? 'setup' : 'login', { ...Object.fromEntries(new FormData(e.target)), code });
      if (setup) history.replaceState(null, '', '#today');
      g.innerHTML = '';
      await start();
    } catch (err) { $('.err', g).textContent = err.message; btn.disabled = false; }
  });
}
async function start() {
  try {
    const s = await api('session');
    demo = s.demo;
    passwordOnly = s.passwordOnly;
    if (!s.user) return gate(s.setup);
    S = await api('state');
    $('#gate').hidden = true;
    $('#app').hidden = false;
    $('#logout').hidden = demo;
    showDemo();
    render();
  } catch (e) {
    $('#gate').hidden = false;
    $('#gate').innerHTML = `<form><h1>The dashboard didn't load</h1><p>${esc(e.message)}</p><button class="btn">Try again</button></form>`;
  }
}
start();
