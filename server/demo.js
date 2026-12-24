// Made-up cars and customers for "npm run demo". Never touches the real data.
import { now } from './store.js';

export function fillDemo(store) {
  const H = 36e5, D = 864e5, who = 'Demo';
  const at = (days, hour = 10) => `${now(days * D).slice(0, 10)}T${String(hour).padStart(2, '0')}:00`;
  const car = (model_id, plate, colour, more = {}) => store.saveVehicle(null, { model_id, plate, colour, year: 2017, gear: 'Automatic', state: 'ready', odometer: 60000, ...more }, who);
  const vitz1 = car('toyota-vitz', 'DEMO 01', 'Silver', { odometer: 48210, service_due: at(9).slice(0, 10) });
  const vitz2 = car('toyota-vitz', 'DEMO 02', 'Blue', { odometer: 71904 });
  const dualis1 = car('nissan-dualis', 'DEMO 03', 'Black', { odometer: 65330 });
  const dualis2 = car('nissan-dualis', 'DEMO 04', 'White', { state: 'repair', notes: 'Waiting for front brake pads.', odometer: 83120 });
  const crv = car('honda-crv', 'DEMO 05', 'Grey', { odometer: 54008, insurance_due: at(-2).slice(0, 10) });
  const xv = car('subaru-xv', 'DEMO 06', 'Yellow', { odometer: 39750 });
  const xv2 = car('subaru-xv', 'DEMO 07', 'Red', { odometer: 42115 });

  let n = 0;
  const book = (first, last, model_id, vehicle_id, from_at, to_at, more = {}) => {
    n += 1;
    return store.addReservation({ first, last, model_id, vehicle_id, from_at, to_at, pickup: 'Airport', dropoff: 'Airport', email: `guest${n}@example.com`, phone: `767 555 01${String(n).padStart(2, '0')}`, ...more }, who);
  };
  const out = (id, outAt) => { store.act(id, 'handover', {}, who); store.run('UPDATE reservations SET out_at = ? WHERE id = ?', outAt, id); };
  const late = book('Marcus', 'Example', 'toyota-vitz', vitz2, now(-4 * D), now(2 * H), { pickup: 'Ferry terminal', dropoff: 'Ferry terminal' });
  out(late, now(-4 * D));
  store.run('UPDATE reservations SET to_at = ? WHERE id = ?', now(-3 * H), late);
  const rental = book('Priya', 'Sample', 'nissan-dualis', dualis1, now(-2 * D), at(3, 16));
  out(rental, now(-2 * D));
  store.act(rental, 'payment', { amount: 429, method: 'Card' }, who);
  store.act(late, 'payment', { amount: 100, method: 'Cash' }, who);
  store.saveJob(null, { vehicle_id: dualis2, title: 'Replace front brake pads', due: at(2).slice(0, 10), cost: 420 }, who);
  store.saveJob(null, { vehicle_id: crv, title: 'Renew insurance', due: at(-2).slice(0, 10) }, who);
  store.saveJob(null, { vehicle_id: vitz1, title: 'Oil change', due: at(9).slice(0, 10), cost: 180 }, who);
  out(book('Owen', 'Placeholder', 'honda-crv', crv, now(-5 * D), now(3 * H), { dropoff: 'Example Hotel, Roseau' }), now(-5 * D));
  book('Helen', 'Testcase', 'subaru-xv', xv, now(2 * H), at(4, 12), { arrival: 'Flight DM 123', baby: 1 });
  book('Tomas', 'Demoson', 'toyota-vitz', vitz1, at(2), at(6), { currency: 'XCD' });
  book('Grace', 'Sample', 'nissan-dualis', dualis2, at(5, 9), at(9, 9));
  book('Leah', 'Example', 'honda-crv', crv, at(6, 14), at(10, 11), { pay: 'link' });
  const web = (key, first, last, model_id, from_at, to_at, more = {}) => store.addFromWebsite({ key, first, last, model_id, from_at, to_at, pickup: 'Airport', dropoff: 'Airport', email: `${key}@example.com`, phone: '767 555 0177', ...more });
  web('demo-a', 'Daniel', 'Webguest', 'subaru-xv', at(5, 11), at(8, 11), { notes: 'Arriving late evening if the flight is delayed.' });
  web('demo-b', 'Amara', 'Webguest', 'toyota-vitz', at(7), at(12), { pickup: 'Ferry terminal', booster: 1, currency: 'XCD' });
  const done = book('Sam', 'Example', 'subaru-xv', xv2, now(-6 * D), now(H));
  out(done, now(-6 * D));
  store.act(done, 'return', { state: 'cleaning' }, who);
  store.run('UPDATE reservations SET to_at = ?, in_at = ? WHERE id = ?', now(-D), now(-D), done);
}
