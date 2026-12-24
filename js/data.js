// Business details and helpers for the whole site. Vehicles, prices and locations are in catalogue.js.
const EMAIL = 'caradventure1@gmail.com';
const PHONE = '767 613 6285';
// Automatic sending through Web3Forms: paste the client's access key between the quotes.
// This key is made to be public. While it is empty, forms open the customer's email app instead.
const FORM = { key: '', url: 'https://api.web3forms.com/submit' };

// Shared helpers
const $ = (q, el = document) => el.querySelector(q);
const $$ = (q, el = document) => [...el.querySelectorAll(q)];
const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const icon = id => `<svg aria-hidden="true"><use href="#i-${id}"/></svg>`;
const carName = v => `${v.make} ${v.model}`;
const carImage = v => `<img src="assets/img/${v.id}.webp" width="900" height="600" alt="${v.alt}">`;
const specList = v => `<ul class="specs">${[['seat', `${v.seats} seats`], ['bag', `${v.bags} bags`], ['door', `${v.doors} doors`], ['ac', 'A/C']]
  .map(([i, t]) => `<li>${icon(i)}${t}</li>`).join('')}</ul>`;

// Dominica is UTC-4 all year. Dates are compared as Dominica local time.
const dominicaNow = () => new Date(Date.now() - 4 * 36e5).toISOString().slice(0, 16);
const today = dominicaNow().slice(0, 10);
const rentalDays = (from, to) => Math.max(1, Math.ceil((Date.parse(`${to}Z`) - Date.parse(`${from}Z`)) / 864e5));

function say(el, text, bad) { el.textContent = text; el.classList.toggle('bad', !!bad); }

const isEmail = s => /^\S+@\S+\.\S+$/.test(s.trim());
const openEmail = (subject, body) => { location.href = `mailto:${EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`; };
// Sends a message to the client's inbox. True only when the service confirms it.
async function sendForm(fields) {
  try {
    const res = await fetch(FORM.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ access_key: FORM.key, from_name: 'CarAdventure website', ...fields }),
      signal: AbortSignal.timeout(20000),
    });
    return res.ok && (await res.json()).success === true;
  } catch { return false; }
}

const menu = $('.menu-btn'), nav = $('#nav');
const setMenu = open => { nav.classList.toggle('open', open); menu.setAttribute('aria-expanded', open); };
menu.onclick = () => setMenu(!nav.classList.contains('open'));
nav.onclick = e => { if (e.target.matches('a')) setMenu(false); };
$('#year').textContent = today.slice(0, 4);
