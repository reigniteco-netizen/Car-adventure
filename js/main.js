// Homepage: vehicle cards, date search and the question form.
$('.cards').innerHTML = VEHICLES.map(v => `
  <article class="card">
    <header><h3>${v.make} <span>${v.model} ${v.note || ''}</span></h3><p class="price">From <b>US$${v.usd}</b> a day</p></header>
    ${carImage(v)}
    ${specList(v)}
    <a class="btn" href="reservation.html" data-book="${v.id}">Book<span class="vh"> the ${carName(v)}</span></a>
  </article>`).join('');

$('#from-rate').textContent = Math.min(...VEHICLES.map(v => v.usd));

const search = $('#search');
const { pickup, from, to } = search.elements;
LOCATIONS.forEach(l => pickup.add(new Option(l)));
from.min = to.min = today;
from.addEventListener('change', () => { to.min = from.value || today; });

function dateError() {
  if (!from.value || !to.value) return 'Choose a pick-up date and a return date.';
  if (from.value < today) return 'Choose a pick-up date from today onwards.';
  if (to.value <= from.value) return 'Choose a return date after your pick-up date.';
  return '';
}
const query = extra => new URLSearchParams({ pickup: pickup.value, ...(dateError() ? {} : { from: from.value, to: to.value }), ...extra });

search.addEventListener('submit', e => {
  e.preventDefault();
  const err = dateError();
  say($('#search-msg'), err, true);
  if (err) return (from.value >= today ? to : from).focus();
  location.href = `reservation.html?${query()}#vehicles`;
});
$('.cards').addEventListener('click', e => {
  const b = e.target.closest('[data-book]');
  if (b) b.href = `reservation.html?${query({ car: b.dataset.book })}#features`;
});

if (FORM.key) $('#ask .btn').textContent = 'Send question';
$('#ask').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target, v = Object.fromEntries(new FormData(f)), msg = $('.msg', f);
  const empty = $$('[required]', f).filter(i => {
    const bad = !i.value.trim();
    i.setAttribute('aria-invalid', bad);
    return bad;
  });
  if (empty.length) { empty[0].focus(); return say(msg, 'Fill in the highlighted fields.', true); }
  const subject = `Question from ${v.name}`;
  if (!FORM.key) {
    openEmail(subject, [v.question, '', `Name: ${v.name}`, `Contact: ${v.contact}`].join('\r\n'));
    return say(msg, `Press send in your email app to finish. If it didn't open, write to ${EMAIL} or call ${PHONE}.`);
  }
  const btn = $('.btn', f);
  btn.disabled = true;
  say(msg, 'Sending…');
  const ok = await sendForm({ subject, name: v.name, contact: v.contact, message: v.question, ...(isEmail(v.contact) ? { replyto: v.contact.trim() } : {}) });
  btn.disabled = false;
  if (ok) f.reset();
  say(msg, ok ? 'Question sent. We will get back to you soon.' : `Your question wasn't sent. Check your connection and try again, or call ${PHONE}.`, !ok);
});
