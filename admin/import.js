// The Import page: reads a CSV export, matches its columns, and asks the server to check it before anything is saved.
const squash = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
// Some systems head the reservation number column with just "#"
const heading = h => (h.trim() === '#' ? 'number' : squash(h));

// Each field: label, whether it is needed, and the headings it is usually found under
const FIELDS = {
  cars: {
    plate: ['Plate number', 1, 'plate platenumber licenseplate licenceplate registration registrationnumber vehiclekey'],
    make: ['Make', 0, 'make brand vehiclemake manufacturer'],
    model: ['Model', 1, 'model vehiclemodel vehicle vehiclename vehicletype'],
    year: ['Year', 0, 'year vehicleyear modelyear'], colour: ['Colour', 0, 'color colour exteriorcolor vehiclecolor'],
    gear: ['Transmission', 0, 'transmission gearbox transmissiontype'], odometer: ['Odometer in km', 0, 'odometer mileage currentodometer kilometers km'],
    status: ['Status', 0, 'status vehiclestatus currentstatus'], service_due: ['Service due', 0, 'servicedue nextservice nextservicedate'],
    insurance_due: ['Insurance due', 0, 'insurancedue insuranceexpiry insuranceexpiration insuranceexpirationdate'], notes: ['Notes', 0, 'notes remarks comments'],
  },
  customers: {
    name: ['Full name', 0, 'name fullname customer customername label contactname'], first: ['First name', 0, 'firstname first'], last: ['Last name', 0, 'lastname last surname'],
    phone: ['Phone', 0, 'phone phonenumber mobile telephone cellphone customerphone'], email: ['Email', 0, 'email emailaddress customeremail'], notes: ['Notes', 0, 'notes remarks comments'],
  },
  bookings: {
    number: ['Reservation number', 1, 'reservationnumber reservation number prefixedid bookingnumber reservationid id contract'],
    name: ['Customer name', 0, 'customer customername name fullname client renter'], first: ['First name', 0, 'firstname first'], last: ['Last name', 0, 'lastname last surname'],
    phone: ['Phone', 0, 'phone phonenumber customerphone mobile telephone'], email: ['Email', 0, 'email emailaddress customeremail'],
    from: ['Pick-up date', 1, 'pickupdate pickup pickupdatetime startdate from'], from_time: ['Pick-up time, if separate', 0, 'pickuptime starttime'],
    to: ['Return date', 1, 'returndate return returndatetime enddate dropoffdate to'], to_time: ['Return time, if separate', 0, 'returntime endtime dropofftime'],
    pickup: ['Pick-up place', 0, 'pickuplocation pickupplace location pickupaddress'], dropoff: ['Return place', 0, 'returnlocation dropofflocation returnplace returnaddress'],
    vehicle: ['Car or plate', 1, 'vehicle plate vehicleplate licenseplate car vehiclename vehicleclass vehiclekey model'], status: ['Status', 0, 'status reservationstatus'],
    total: ['Total price', 0, 'total totalprice totalamount grandtotal price amount'], paid: ['Amount paid', 0, 'paid totalpaid amountpaid payments'], refunded: ['Amount refunded', 0, 'totalrefunded refunded amountrefunded refunds'], due: ['Amount due', 0, 'amountdue outstandingbalance balance due balancedue outstanding'],
    arrival: ['Flight or ferry', 0, 'flight flightnumber arrival ferry'], notes: ['Notes', 0, 'notes remarks comments'],
  },
};
const KINDS = { cars: ['Cars', 'car'], customers: ['Customers', 'customer'], bookings: ['Bookings', 'booking'] };
const MEANS = [['request', 'New request'], ['confirmed', 'Confirmed'], ['out', 'On rent now'], ['returned', 'Returned'], ['cancelled', 'Cancelled'], ['skip', "Don't bring over"]];
const guessStatus = s => [['cancelled', /cancel|no.?show|declin|void|reject|expired/], ['request', /pending|request|quote|unconfirmed|hold/], ['returned', /complet|returned|closed|finish/], ['out', /^rental$|on.?rent|rented|picked|checked.?out|^out$/], ['confirmed', /open|confirm|reserv|booked|upcoming/]].find(([, t]) => t.test(s.toLowerCase()))?.[0] ?? '';

export function parseCsv(text) {
  text = text.replace(/^\ufeff/, '');
  const top = text.slice(0, 5000).replace(/"[^"]*"/g, ''), count = c => top.split(c).length;
  const sep = [',', ';', '\t'].sort((a, b) => count(b) - count(a))[0], rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) { if (c !== '"') cell += c; else if (text[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
    else if (c === '"' && !cell) quoted = true;
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += c;
  }
  if (quoted) throw new Error('The file ends in the middle of a value. Export it again.');
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.map(r => r.map(c => c.trim()));
}

export function makeImportPage({ api, esc, plural, pick, table, rerender, setState, toast }) {
  let kind = 'cars', file = null, checked = null, done = null, busy = false, problem = '';
  const reset = () => { file = checked = done = null; problem = ''; };

  function load(name, bytes) {
    if (bytes[0] === 0x50 && bytes[1] === 0x4b) throw new Error('This is an Excel file. Open it in Excel, choose Save As, pick "CSV UTF-8", then choose that file here.');
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { text = new TextDecoder('windows-1252').decode(bytes); }
    const all = parseCsv(text), fields = FIELDS[kind], names = new Set(Object.values(fields).flatMap(f => f[2].split(' ')));
    // Reports often start with a title, so the headings are the early row with the most familiar names
    const score = r => r.filter(c => names.has(heading(c))).length;
    const at = all.slice(0, 15).reduce((best, r, i) => (score(r) > score(all[best]) ? i : best), 0);
    const heads = all[at] ?? [], rows = all.slice(at + 1).map((cells, i) => ({ cells, line: at + 2 + i })).filter(r => r.cells.some(Boolean));
    if (heads.length < 2 || !rows.length) throw new Error('No rows were found. Check that this is the CSV export.');
    const map = {}, used = new Set();
    for (const [key, [, , aliases]] of Object.entries(fields)) {
      const i = aliases.split(' ').map(a => heads.findIndex((h, n) => !used.has(n) && heading(h) === a)).find(n => n >= 0) ?? -1;
      map[key] = i;
      if (i >= 0) used.add(i);
    }
    file = { name, heads, rows, map, statuses: {}, order: 'mdy', sure: false, currency: '', whole: '' };
    readColumns();
  }
  const dateCols = () => ['from', 'to', 'service_due', 'insurance_due'].map(k => file.map[k]).filter(i => i >= 0);
  function readColumns() {
    // A day above 12 settles which way round the dates are
    const parts = file.rows.flatMap(r => dateCols().map(i => /^(\d{1,2})[-/.](\d{1,2})[-/.]\d/.exec(r.cells[i] ?? ''))).filter(Boolean);
    const dmy = parts.some(p => p[1] > 12), mdy = parts.some(p => p[2] > 12);
    Object.assign(file, { ambiguous: parts.length > 0 && dmy === mdy, slashes: parts.length > 0 });
    if (dmy !== mdy) file.order = dmy ? 'dmy' : 'mdy';
    if (kind === 'bookings' && file.map.status >= 0) for (const s of new Set(file.rows.map(r => r.cells[file.map.status] ?? ''))) if (s) file.statuses[s] ??= guessStatus(s);
  }
  const shownStatuses = () => (kind === 'bookings' && file.map.status >= 0 ? [...new Set(file.rows.map(r => r.cells[file.map.status] ?? ''))].filter(Boolean) : []);

  // What still has to be answered before the file can be checked
  function missing() {
    const f = FIELDS[kind], has = k => file.map[k] >= 0, out = Object.entries(f).filter(([k, v]) => v[1] && !has(k)).map(([, v]) => v[0].toLowerCase());
    if ('name' in f && !has('name') && !has('first') && !has('last')) out.push('customer name');
    if (kind === 'customers' && !has('phone') && !has('email')) out.push('phone or email');
    if (kind === 'bookings' && !has('total') && !has('due')) out.push('total price or amount due');
    if (out.length) return `Choose the column for: ${out.join(', ')}.`;
    if (kind === 'bookings' && !has('status') && !file.whole) return 'Choose the status column, or say what every booking in this file is.';
    if (shownStatuses().some(s => !file.statuses[s])) return 'Choose what each status means.';
    if (kind === 'bookings' && !file.currency) return 'Choose the currency of the prices.';
    if (file.ambiguous && !file.sure) return 'Choose how dates are written.';
    return '';
  }
  const rowsToSend = () => file.rows.map(({ cells, line }) => {
    const row = Object.fromEntries(Object.entries(file.map).filter(([, i]) => i >= 0).map(([k, i]) => [k, cells[i] ?? '']));
    if (kind === 'bookings') row.status = file.map.status >= 0 ? file.statuses[row.status] ?? '' : file.whole;
    return { row, line };
  }).filter(x => x.row.status !== 'skip');

  async function send(commit) {
    busy = true; problem = ''; rerender();
    try {
      const sent = rowsToSend();
      if (!sent.length) throw new Error('Every row is set to "Don\'t bring over".');
      const reply = await api(`import/${kind}`, { rows: sent.map(x => x.row), order: file.order, currency: file.currency, commit });
      const who = r => [r.plate, r.number, r.name || [r.first, r.last].filter(Boolean).join(' ')].filter(Boolean).join(', ');
      const results = reply.results.map(r => ({ ...r, line: sent[r.i].line, who: who(sent[r.i].row) }));
      setState(reply.state);
      if (commit) { done = { kind, results }; file = checked = null; toast('Import finished'); } else checked = results;
    } catch (e) { problem = e.message; }
    busy = false; rerender();
    document.querySelector(commit || checked ? '#result' : '#main')?.scrollIntoView({ block: 'nearest' });
  }

  const count = (list, r) => list.filter(x => x.result === r).length;
  function report(list, k, finished) {
    const add = count(list, 'new'), skip = count(list, 'skip'), bad = count(list, 'problem'), word = KINDS[k][1];
    const cols = [{ h: 'Row', label: 'Row', html: x => x.line, csv: x => x.line }, { h: 'Entry', html: x => esc(x.who || 'Blank'), csv: x => x.who }, { h: 'What to know', html: x => x.notes.map(esc).join('<br>'), csv: x => x.notes.join(' ') }];
    return `<section id="result" class="next"><h2>${finished ? `${plural(add, word)} brought over` : `${plural(add, word)} ready to bring over`}</h2>
        <p>${[skip && `${skip} already here, so left alone.`, bad && `${plural(bad, 'row')} can't be brought over${finished ? '. Fix the file and import it again: only the missing rows are added.' : ' yet. See why below.'}`].filter(Boolean).join(' ') || 'No problems found.'}</p>
        ${finished ? `<div class="row">${k === 'bookings' ? '<a class="btn" href="#calendar">Check the calendar</a>' : `<button class="btn" data-kind="${k === 'cars' ? 'customers' : 'bookings'}">Next: ${k === 'cars' ? 'customers' : 'bookings'}</button>`}</div>` : `<div class="row">${add ? `<button class="btn" data-import="commit"${busy ? ' disabled' : ''}>Bring over ${plural(add, word)}</button>` : ''}</div>`}</section>
      ${table('import-problems', "Can't be brought over", list.filter(x => x.result === 'problem'), cols, { cls: 'alert' })}
      ${table('import-notes', 'Worth checking', list.filter(x => x.result === 'new' && x.notes.length), cols)}`;
  }

  function view() {
    const f = FIELDS[kind], wait = file && missing();
    const example = file && file.rows.flatMap(r => dateCols().map(i => r.cells[i])).find(s => /^\d{1,2}[-/.]\d{1,2}[-/.]\d/.test(s ?? ''));
    const cols = file && [['-1', 'Not in the file'], ...file.heads.map((h, i) => [i, h || `Column ${i + 1}`])];
    const sample = k => file.rows.map(r => r.cells[file.map[k]]).find(Boolean);
    return `<div class="head"><h1>Import from another system</h1></div>
      <p class="intro">Save each list from the old system or spreadsheet as a CSV file. Bring over cars first, then customers, then bookings. Nothing is saved until you have seen the check, and importing the same file twice never makes copies.</p>
      <div class="filters">${Object.entries(KINDS).map(([k, [t]]) => `<button data-kind="${k}" aria-pressed="${k === kind}">${t}</button>`).join('')}</div>
      ${done ? report(done.results, done.kind, true) : ''}
      <label class="file"><span>${file ? `Using <b>${esc(file.name)}</b>, ${plural(file.rows.length, 'row')}` : `The ${KINDS[kind][1]} list, as a CSV file`}</span><span class="quiet">${file ? 'Choose another file' : 'Choose file'}</span><input class="vh" type="file" id="import-file" accept=".csv,.txt,text/csv"${busy ? ' disabled' : ''}></label>
      ${file ? `<section class="match"><h2>Match the columns</h2><p class="muted">Each box shows which column of the file is used, with an example from it.</p>
        <div class="columns">${Object.entries(f).map(([k, [label, must]]) => `<div>${pick(`col-${k}`, `${label}${must ? '' : ' (optional)'}`, cols, file.map[k])}<small>${file.map[k] >= 0 ? esc(sample(k) ?? 'Empty in every row') : ''}</small></div>`).join('')}
        ${file.slashes ? `<div>${pick('order', 'Dates are written', [...(file.ambiguous && !file.sure ? [['', 'Choose']] : []), ['mdy', 'Month first (12/24/2026)'], ['dmy', 'Day first (24/12/2026)']], file.ambiguous && !file.sure ? '' : file.order)}<small>${esc(example)}</small></div>` : ''}
        ${kind === 'bookings' && file.map.status < 0 ? `<div>${pick('whole', 'Every booking in this file is', [...(file.whole ? [] : [['', 'Choose']]), ...MEANS.slice(0, -1)], file.whole)}<small>Needed because no status column is chosen</small></div>` : ''}
        ${kind === 'bookings' ? `<div>${pick('currency', 'Prices are in', [...(file.currency ? [] : [['', 'Choose']]), ['XCD', 'EC dollars'], ['USD', 'US dollars']], file.currency)}<small>Used where the price itself doesn't say</small></div>` : ''}</div>
        ${shownStatuses().length ? `<h2>What each status means</h2><div class="columns">${shownStatuses().map((s, i) => `<div>${pick(`status-${i}`, `${s} (${file.rows.filter(r => r.cells[file.map.status] === s).length})`, [...(file.statuses[s] ? [] : [['', 'Choose']]), ...MEANS], file.statuses[s])}</div>`).join('')}</div>` : ''}
        <div class="row"><button class="btn" data-import="check"${wait || busy ? ' disabled' : ''}>${busy ? 'Working' : checked ? 'Check again' : 'Check the file'}</button><span class="muted">${wait}</span></div></section>` : ''}
      <p class="err" role="alert">${esc(problem)}</p>
      ${checked ? report(checked, kind, false) : ''}`;
  }
  function click(b) {
    if (b.dataset.kind) { const next = b.dataset.kind; reset(); kind = next; rerender(); document.querySelector(`.filters [data-kind="${kind}"]`)?.focus(); return true; }
    if (b.dataset.import) { send(b.dataset.import === 'commit'); return true; }
    return false;
  }
  async function change(el) {
    if (el.id === 'import-file') {
      const f = el.files[0];
      if (!f) return;
      reset();
      try { load(f.name, new Uint8Array(await f.arrayBuffer())); } catch (e) { file = null; problem = e.message; }
      return rerender();
    }
    if (!file || !el.name) return;
    const [type, key] = [el.name.split('-')[0], el.name.slice(el.name.indexOf('-') + 1)];
    if (type === 'col') { file.map[key] = Number(el.value); if (key === 'status') file.statuses = {}; if (['status', 'from', 'to', 'service_due', 'insurance_due'].includes(key)) readColumns(); }
    else if (type === 'status') file.statuses[shownStatuses()[key]] = el.value;
    else if (type === 'order') { file.order = el.value; file.sure = true; }
    else if (type === 'whole') file.whole = el.value;
    else if (type === 'currency') file.currency = el.value;
    else return;
    checked = null; problem = '';
    rerender();
    document.getElementsByName(el.name)[0]?.focus();
  }
  return { view, click, change };
}
