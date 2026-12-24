// Six-step reservation. Answers stay in this browser tab (sessionStorage) until the customer sends them.
const STEPS = [['dates', 'Dates'], ['vehicles', 'Vehicles'], ['features', 'Features'], ['customer', 'Customer'], ['confirm', 'Confirm'], ['payments', 'Payments']];
const KEY = 'reservation';
const PAY = { pickup: 'Pay when I collect the car', link: 'Send me a payment link' };
const state = Object.assign({
  pickup: LOCATIONS[0], dropoff: LOCATIONS[0], from: '', to: '', fromTime: '10:00', toTime: '10:00', car: '',
  gear: 'No preference', baby: '0', booster: '0', first: '', last: '', email: '', phone: '', arrival: '', notes: '',
  dob: '', address: '', licenceNo: '', licenceCountry: '', licenceExpiry: '', photoName: '',
  confirmed: false, pay: 'pickup', currency: 'USD',
}, JSON.parse(sessionStorage.getItem(KEY) || '{}'));
let photo = ''; // the licence picture stays in memory only, so reloading the page drops it
const save = () => sessionStorage.setItem(KEY, JSON.stringify(state));

// Choices handed over from the homepage
const params = new URLSearchParams(location.search);
['pickup', 'from', 'to', 'car'].forEach(k => { if (params.has(k)) state[k] = params.get(k); });
if (params.size) { state.confirmed = false; history.replaceState(null, '', location.pathname + location.hash); }
if (!LOCATIONS.includes(state.pickup)) state.pickup = LOCATIONS[0];
save();

const car = () => VEHICLES.find(v => v.id === state.car);
const stamp = w => `${state[w]}T${state[`${w}Time`]}`;
const prettyDate = w => `${new Date(`${state[w]}T00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })}, ${prettyTime(state[`${w}Time`])}`;
const prettyTime = t => { const [h, m] = t.split(':'); return `${h % 12 || 12}:${m} ${h < 12 ? 'am' : 'pm'}`; };

// Money
const toCurrency = usd => (state.currency === 'XCD' ? Math.round(usd * XCD_PER_USD) : usd);
const rate = v => (state.currency === 'XCD' && v.xcd ? v.xcd : toCurrency(v.usd));
const money = n => `${state.currency === 'XCD' ? 'EC' : 'US'}$${n.toLocaleString('en-US')}`;
const fee = () => toCurrency(RETURN_FEES[state.dropoff] || 0);
const days = () => rentalDays(stamp('from'), stamp('to'));
const total = v => rate(v) * days() + fee();

// What still needs fixing in each step ('' when complete)
function datesError() {
  if (!state.from || !state.to) return 'Choose a pick-up date and a return date.';
  if (stamp('from') < dominicaNow()) return 'Choose a pick-up time that is still to come.';
  if (stamp('to') <= stamp('from')) return 'Choose a return time after your pick-up time.';
  return '';
}
const phoneOk = s => s.replace(/\D/g, '').length >= 7;
const customerErrors = () => ({
  first: !state.first.trim() && 'Enter your first name.',
  last: !state.last.trim() && 'Enter your last name.',
  email: !isEmail(state.email) && 'Enter an email address like name@example.com.',
  phone: !phoneOk(state.phone) && 'Enter a phone number with area code.',
  dob: state.dob && !(state.dob > '1900' && today.slice(0, 4) - state.dob.slice(0, 4) >= 16) && 'Check the year of birth.',
  licenceExpiry: state.licenceExpiry && state.licenceExpiry < state.to && 'Your licence must be valid until you return the car. Check the date.',
});
const complete = {
  dates: () => !datesError(), vehicles: () => !!car(), features: () => true,
  customer: () => !Object.values(customerErrors()).some(Boolean), confirm: () => state.confirmed, payments: () => false,
};
const firstOpen = () => STEPS.findIndex(([id]) => !complete[id]());

// Form pieces
const options = (list, value) => list.map(o => { const [v, t] = Array.isArray(o) ? o : [o, o]; return `<option value="${v}"${v === value ? ' selected' : ''}>${t}</option>`; }).join('');
const select = (name, label, list) => `<label>${label}<select name="${name}">${options(list, state[name])}</select></label>`;
const input = (name, label, attrs = '') => `<label>${label}<input name="${name}" value="${esc(state[name])}" aria-describedby="err-${name}" ${attrs}><span class="err" id="err-${name}"></span></label>`;
const TIMES = Array.from({ length: 48 }, (_, i) => { const t = `${String(i >> 1).padStart(2, '0')}:${i % 2 ? '30' : '00'}`; return [t, prettyTime(t)]; });
const COUNTS = [['0', 'None'], ['1', '1'], ['2', '2'], ['3', '3']];
const next = text => `<p class="msg" role="alert"></p><div class="actions">${step ? '<button type="button" class="back" data-back>Back</button>' : ''}<button class="btn">${text}</button></div>`;
const row = (dt, dd) => `<div><dt>${dt}</dt><dd>${dd}</dd></div>`;
const editable = (title, id, rows) => `<section class="review"><header><h3>${title}</h3><a href="#${id}">Edit<span class="vh"> ${title.toLowerCase()}</span></a></header><dl>${rows}</dl></section>`;

const seats = () => [+state.baby && plural(+state.baby, 'baby chair'), +state.booster && plural(+state.booster, 'booster seat')].filter(Boolean).join(', ') || 'None';

const VIEWS = {
  dates: () => `
    <h2 tabindex="-1">When do you need the car?</h2>
    <fieldset><legend>Pick-up</legend><div class="trio">
      ${select('pickup', 'Location', LOCATIONS)}
      ${input('from', 'Date', `type="date" min="${today}"`)}
      ${select('fromTime', 'Time', TIMES)}</div></fieldset>
    <fieldset><legend>Return</legend><div class="trio">
      ${select('dropoff', 'Location', LOCATIONS.map(l => [l, RETURN_FEES[l] ? `${l} (+${money(toCurrency(RETURN_FEES[l]))})` : l]))}
      ${input('to', 'Date', `type="date" min="${state.from || today}"`)}
      ${select('toTime', 'Time', TIMES)}</div></fieldset>
    <p class="hint">Each rental day is 24 hours from your pick-up time.</p>
    ${next('See vehicles')}`,

  vehicles: () => `
    <h2 tabindex="-1">Choose your vehicle</h2>
    <div class="options">${VEHICLES.map(v => `
      <article class="option${v.id === state.car ? ' chosen' : ''}">
        ${carImage(v)}
        <div><h3>${carName(v)}</h3>${v.note ? `<p class="note">With ${v.note}</p>` : ''}${specList(v)}</div>
        <div class="cost"><p><b>${money(rate(v))}</b> a day</p><p>${money(rate(v) * days())} for ${plural(days(), 'day')}</p>
          <button type="button" class="btn" data-car="${v.id}">Choose<span class="vh"> the ${carName(v)}</span></button></div>
      </article>`).join('')}</div>
    <p class="hint">Photos are illustrative; your car may look slightly different. We confirm availability when we reply.</p>
    <div class="actions"><button type="button" class="back" data-back>Back</button></div>`,

  features: () => `
    <h2 tabindex="-1">Add what you need</h2>
    <div class="extras">
      <div class="extra"><div><h3>Baby chair</h3><p>Free with every rental.</p></div>${select('baby', '<span class="vh">Number of baby chairs</span>', COUNTS)}</div>
      <div class="extra"><div><h3>Booster seat</h3><p>Free with every rental.</p></div>${select('booster', '<span class="vh">Number of booster seats</span>', COUNTS)}</div>
      <div class="extra"><div><h3>Transmission</h3><p>We'll match your preference where we can.</p></div>${select('gear', '<span class="vh">Transmission</span>', ['No preference', 'Automatic', 'Manual'])}</div>
      <div class="extra"><div><h3>GPS navigation</h3><p>Fitted in every vehicle.</p></div><strong>Included</strong></div>
    </div>
    ${next('Continue to your details')}`,

  customer: () => `
    <h2 tabindex="-1">Who is the booking for?</h2>
    <div class="pair">
      ${input('first', 'First name', 'autocomplete="given-name"')}
      ${input('last', 'Last name', 'autocomplete="family-name"')}
      ${input('email', 'Email', 'type="email" autocomplete="email"')}
      ${input('phone', 'Phone', 'type="tel" autocomplete="tel"')}
    </div>
    <fieldset class="driver"><legend>Driver details (optional)</legend>
      <p class="hint">${BACKEND ? 'Adding these now saves time at pick-up. Only our staff can see them.' : 'Adding these now saves time at pick-up.'}</p>
      <div class="pair">
        ${input('dob', 'Date of birth', `type="date" min="1900-01-01" max="${today}" autocomplete="bday"`)}
        ${input('licenceNo', "Driver's licence number", 'maxlength="40" autocomplete="off" spellcheck="false"')}
        ${input('licenceCountry', 'Country that issued it', 'maxlength="60" autocomplete="country-name"')}
        ${input('licenceExpiry', 'Licence expiry date', 'type="date"')}
      </div>
      <label>Home address<textarea name="address" rows="2" maxlength="300" autocomplete="street-address">${esc(state.address)}</textarea></label>
      <div id="photo"></div>
    </fieldset>
    ${input('arrival', 'Flight or ferry number (optional)')}
    <label>Anything else we should know? (optional)<textarea name="notes" rows="3">${esc(state.notes)}</textarea></label>
    ${next('Review booking')}`,

  confirm: () => `
    <h2 tabindex="-1">Check your booking</h2>
    ${editable('Dates', 'dates', row('Pick-up', `${prettyDate('from')}<br>${state.pickup}`) + row('Return', `${prettyDate('to')}<br>${state.dropoff}`))}
    ${editable('Vehicle', 'vehicles', row('Car', carName(car())) + row('Daily rate', money(rate(car()))))}
    ${editable('Features', 'features', row('Child seats', seats()) + row('Transmission', state.gear) + row('GPS', 'Included'))}
    ${editable('Customer', 'customer', row('Name', esc(`${state.first} ${state.last}`)) + row('Email', esc(state.email)) + row('Phone', esc(state.phone))
      + (state.dob ? row('Date of birth', longDate(state.dob)) : '') + (state.address.trim() ? row('Address', esc(state.address)) : '')
      + (licence() ? row("Driver's licence", esc(licence())) : '') + row('Licence photo', photo ? (BACKEND ? 'Added' : 'Ready to attach to your booking email') : state.photoName ? 'Lost when the page reloaded. Choose Edit to add it again.' : 'Not added')
      + (state.arrival.trim() ? row('Flight or ferry', esc(state.arrival)) : '') + (state.notes.trim() ? row('Notes', esc(state.notes)) : ''))}
    ${next('Confirm details')}`,

  payments: () => `
    <h2 tabindex="-1">How would you like to pay?</h2>
    <div class="pay">
      <label><input type="radio" name="pay" value="pickup"${state.pay === 'pickup' ? ' checked' : ''}><span><b>${PAY.pickup}</b>Settle the total in person at pick-up.</span></label>
      <label><input type="radio" name="pay" value="link"${state.pay === 'link' ? ' checked' : ''}><span><b>${PAY.link}</b>We email you a link once we confirm the car.</span></label>
    </div>
    <p class="hint">You won't be charged now. We reply to confirm the car and the final price of your booking.${FORM.key ? ' Web3Forms delivers your details to us.' : ''}</p>
    ${next(BACKEND || FORM.key ? 'Send reservation request' : 'Email my reservation')}
    <div class="sent" role="status" hidden>
      <h3></h3>
      <p class="why"></p>
      ${photo && !BACKEND ? savePhoto() : ''}
      <p>You can also copy the details and email them to ${EMAIL}, or call <a href="tel:+17676136285">${PHONE}</a>.</p>
      <button type="button" class="back" data-copy>Copy details</button>
    </div>`,
};

const longDate = d => new Date(`${d}T00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const licence = () => [state.licenceNo.trim(), state.licenceCountry.trim(), state.licenceExpiry && `expires ${longDate(state.licenceExpiry)}`].filter(Boolean).join(', ');
function drawPhoto(error = '') {
  const box = $('#photo', form);
  if (!box) return;
  box.innerHTML = `<p class="label" id="photo-label">Photo of your licence</p>
    ${photo ? `<img src="${photo}" alt="The licence photo you chose">` : ''}
    <div class="row"><label class="back"><input type="file" class="vh" accept="image/jpeg,image/png,image/webp" aria-describedby="photo-label err-photo">${photo ? 'Change photo' : 'Choose or take a photo'}</label>${photo ? '<button type="button" class="back" data-unphoto>Remove photo</button>' : ''}</div>
    ${BACKEND ? '' : `<p class="hint">${photo ? "At the last step you'll attach this photo to your booking email." : 'You can also bring your licence when you collect the car.'}</p>`}
    <span class="err" id="err-photo" role="alert">${esc(error)}</span>`;
}
function setPhoto(data, name, error) {
  photo = data; state.photoName = name; state.confirmed = false; delete state.key;
  save(); drawStepper(); drawPhoto(error);
}

// Without our server the photo can't be sent for the customer, so they attach it to their own email
const savePhoto = () => `<p><b>Your licence photo isn't attached yet.</b> Attach it to the email before you press send. If you just took it, save it to your device first.</p>
  <a class="back save" href="${photo}" download="licence.jpg">Save photo</a>`;

let step = -1, sent = false, reading = 0;
const form = $('#step-form');

function drawStepper() {
  const open = sent ? STEPS.length : firstOpen();
  $('#stepper').innerHTML = STEPS.map(([id, name], i) => {
    const cls = i === step && !sent ? 'now' : i < open ? 'done' : '';
    const inner = `<i>${i + 1}</i><span>${name}</span>`;
    return `<li class="${cls}">${i <= open && i !== step && !sent ? `<a href="#${id}">${inner}</a>` : `<span${i === step ? ' aria-current="step"' : ''}>${inner}</span>`}</li>`;
  }).join('');
}
function drawSummary() {
  const ok = !datesError(), v = car();
  $('#summary-body').innerHTML = `<dl>
    ${row('Pick-up', `${ok ? `${prettyDate('from').replace(/, (?=[^,]*$)/, '<br>')}, ` : ''}${state.pickup}`)}
    ${row('Return', `${ok ? `${prettyDate('to').replace(/, (?=[^,]*$)/, '<br>')}, ` : ''}${state.dropoff}`)}
    ${v ? row('Vehicle', carName(v)) : ''}
    ${v && ok ? row(`${plural(days(), 'day')} at ${money(rate(v))}`, money(rate(v) * days())) : ''}
    ${fee() ? row('Airport drop-off', money(fee())) : ''}</dl>
    <p class="sum">${v && ok ? `<span>Estimated total</span><b>${money(total(v))}</b>` : ok ? 'Choose a vehicle to see the total.' : 'Choose your dates to see prices.'}</p>`;
}
function show(focus) {
  const open = firstOpen(), wanted = STEPS.findIndex(([id]) => `#${id}` === location.hash);
  const target = wanted < 0 || wanted > open ? open : wanted;
  if (target !== wanted) history.replaceState(null, '', `#${STEPS[target][0]}`);
  step = target;
  form.innerHTML = VIEWS[STEPS[step][0]]();
  drawPhoto(); drawStepper(); drawSummary();
  document.title = `${STEPS[step][1]} | Reserve a car | CarAdventure Inc.`;
  if (focus) { $('h2', form).focus({ preventScroll: true }); $('#stepper').scrollIntoView({ block: 'start' }); }
}
const go = i => { location.hash = STEPS[i][0]; };
// After sending, going back starts a fresh booking so the same request isn't sent twice
addEventListener('hashchange', () => (sent ? location.reload() : show(true)));

$('#currency').value = state.currency;
$('#currency').addEventListener('change', e => { state.currency = e.target.value; save(); show(); });

form.addEventListener('input', e => {
  const { name, value } = e.target;
  if (!name) return;
  state[name] = value;
  delete state.key; // changed details make a new request
  if (name !== 'pay') state.confirmed = false;
  if (name === 'from') form.elements.to.min = value || today;
  const err = $(`#err-${name}`);
  if (err) { err.textContent = ''; e.target.removeAttribute('aria-invalid'); }
  if ($('.msg', form)) say($('.msg', form), '');
  if ($('.sent', form)) $('.sent', form).hidden = true;
  save(); drawStepper(); drawSummary();
});

form.addEventListener('change', async e => {
  if (e.target.type !== 'file' || !e.target.files[0]) return;
  const file = e.target.files[0], mine = ++reading;
  $('#err-photo').textContent = '';
  try { const small = await shrinkPhoto(file); if (mine === reading) setPhoto(small, file.name); }
  catch (err) { if (mine === reading) drawPhoto(err.message); }
  $('#photo input', form)?.focus();
});

// The email alert leaves out the driver details, which stay in the dashboard
function details(driver = true) {
  const v = car();
  return [
    `Vehicle: ${carName(v)}`, `Pick-up: ${prettyDate('from')}, ${state.pickup}`, `Return: ${prettyDate('to')}, ${state.dropoff}`,
    `Child seats: ${seats()}`, `Transmission: ${state.gear}`, '',
    `${plural(days(), 'day')} at ${money(rate(v))}: ${money(rate(v) * days())}`, ...(fee() ? [`Airport drop-off: ${money(fee())}`] : []),
    `Estimated total: ${money(total(v))}`, `Payment: ${PAY[state.pay]}`, '',
    `Name: ${state.first} ${state.last}`, `Email: ${state.email}`, `Phone: ${state.phone}`,
    ...(!driver ? [] : [state.dob && `Date of birth: ${longDate(state.dob)}`, state.address.trim() && `Address: ${state.address.trim()}`, licence() && `Driver's licence: ${licence()}`].filter(Boolean)),
    ...(state.arrival.trim() ? [`Flight or ferry: ${state.arrival}`] : []), ...(state.notes.trim() ? [`Notes: ${state.notes}`] : []),
  ].join('\r\n');
}

function note(title, why) {
  const box = $('.sent', form);
  $('h3', box).textContent = title;
  $('.why', box).textContent = why;
  box.hidden = false;
  box.scrollIntoView({ block: 'nearest' });
}
// Saves the request in the staff dashboard. Returns { ref } or { error }.
async function saveBooking() {
  state.key ||= Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join(''); // so a retry isn't booked twice
  save();
  const { pickup, dropoff, first, last, email, phone, arrival, notes, gear, baby, booster, pay, currency, key, dob, address, licenceNo, licenceCountry, licenceExpiry } = state;
  try {
    const res = await fetch('api/bookings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(photo ? 90000 : 20000),
      body: JSON.stringify({ model_id: state.car, from_at: stamp('from'), to_at: stamp('to'), pickup, dropoff, first, last, email, phone, arrival, notes, gear, baby, booster, pay, currency, key,
        dob, address, licence_no: licenceNo, licence_country: licenceCountry, licence_expiry: licenceExpiry, ...(photo ? { photo } : {}) }),
    });
    const reply = await res.json();
    return res.ok || res.status < 500 ? reply : {};
  } catch { return {}; }
}
async function sendReservation() {
  const subject = `Reservation request: ${carName(car())}, ${prettyDate('from')}`;
  if (!BACKEND && !FORM.key) {
    openEmail(subject, `${details()}${photo ? '\r\n\r\nLicence photo: please attach it to this email before you press send.' : ''}`);
    return note(photo ? 'Two last steps: attach your photo and press send' : 'One last step: press send', 'Your email app should now show the reservation. It reaches us once you press send.');
  }
  const btn = $('.actions .btn', form);
  const controls = [...$$('button, input', form), $('#currency')];
  const lock = on => controls.forEach(c => { c.disabled = on; });
  lock(true);
  btn.textContent = 'Sending…';
  const email = state.email.trim();
  const message = () => sendForm({ subject, name: `${state.first} ${state.last}`, email, replyto: email, phone: state.phone, message: `${booking.ref ? `Reference: ${booking.ref}\r\n` : ''}${details(!BACKEND)}` });
  const booking = BACKEND ? await saveBooking() : {};
  if (BACKEND) {
    sent = !!booking.ref;
    if (sent && FORM.key) message(); // email alert only; the booking is already saved
  } else sent = await message();
  if (!sent) {
    lock(false);
    btn.textContent = 'Send reservation request';
    say($('.msg', form), "Your request wasn't sent.", true);
    return note('Try sending it again', booking.error || 'Check your internet connection first. Everything you entered is still here.');
  }
  sessionStorage.removeItem(KEY);
  form.innerHTML = `
    <h2 tabindex="-1">Request sent</h2>
    <p>Thank you, ${esc(state.first)}. We'll reply to <strong>${esc(email)}</strong> to confirm the ${carName(car())} and the final price. Your booking isn't confirmed until you hear from us.</p>
    <p>${booking.ref ? `Your reference is <strong>${esc(booking.ref)}</strong>. ` : ''}Need to change something? Call <a href="tel:+17676136285">${PHONE}</a>.</p>
    ${photo && !BACKEND ? `<p><b>Your licence photo wasn't included.</b> Email it to <a href="mailto:${EMAIL}?subject=${encodeURIComponent(`Licence photo for ${state.first} ${state.last}`)}">${EMAIL}</a>, or bring your licence when you collect the car.</p>` : ''}
    <div class="actions"><button type="button" class="back" data-copy>Copy details</button><a class="btn" href="index.html">Back to homepage</a></div>`;
  drawStepper();
  $('h2', form).focus({ preventScroll: true });
  $('#stepper').scrollIntoView({ block: 'start' });
}

form.addEventListener('submit', e => {
  e.preventDefault();
  const id = STEPS[step][0], msg = $('.msg', form);
  if (id === 'dates') {
    const err = datesError();
    say(msg, err, true);
    if (err) return form.elements[state.from && stamp('from') >= dominicaNow() ? 'to' : 'from'].focus();
  }
  if (id === 'customer') {
    const errs = customerErrors();
    ['dob', 'licenceExpiry'].forEach(k => { if (form.elements[k].validity.badInput) errs[k] = 'Enter the full date.'; }); // half-typed dates read as empty
    Object.entries(errs).forEach(([k, t]) => { $(`#err-${k}`).textContent = t || ''; form.elements[k].setAttribute('aria-invalid', !!t); });
    const bad = Object.keys(errs).find(k => errs[k]);
    if (bad) return form.elements[bad].focus();
  }
  if (id === 'confirm') { state.confirmed = true; save(); }
  if (id === 'payments') {
    if (datesError()) return go(0); // the pick-up time passed while the page was open
    return sendReservation();
  }
  go(step + 1);
});
form.addEventListener('click', async e => {
  const pick = e.target.closest('[data-car]'), copy = e.target.closest('[data-copy]');
  if (pick) { if (state.car !== pick.dataset.car) state.confirmed = false; state.car = pick.dataset.car; delete state.key; save(); go(step + 1); }
  if (e.target.closest('[data-back]')) go(step - 1);
  if (e.target.closest('[data-unphoto]')) { reading += 1; setPhoto('', ''); $('#photo input', form).focus(); }
  if (copy) {
    try { await navigator.clipboard.writeText(details()); copy.textContent = 'Copied'; }
    catch { copy.textContent = `Couldn't copy. Call ${PHONE}`; }
  }
});
show();
