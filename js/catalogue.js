// Starting vehicles, prices and locations, shared by the website and the dashboard.
// When the dashboard server runs, it replaces this file with the models and prices saved in the dashboard.
// This copy fills a new dashboard the first time, and is used if the site is hosted without the server.
const BACKEND = false;
const XCD_PER_USD = 2.7;
const LOCATIONS = ['Ferry terminal', 'Airport', 'Rose Hill office'];
const RETURN_FEES = { Airport: 45 }; // US$, charged when the car is returned there
// usd = daily rate in US dollars. xcd is optional; without it the EC$ rate is worked out from usd.
const VEHICLES = [
  { id: 'toyota-vitz', make: 'Toyota', model: 'Vitz', usd: 53, seats: 4, bags: 2, doors: 4, alt: 'Silver Toyota Vitz hatchback' },
  { id: 'nissan-dualis', make: 'Nissan', model: 'Dualis', usd: 64, seats: 4, bags: 2, doors: 4, alt: 'Black Nissan Dualis crossover' },
  { id: 'honda-crv', make: 'Honda', model: 'CRV', usd: 75, seats: 4, bags: 2, doors: 4, alt: 'Grey Honda CRV SUV' },
  { id: 'subaru-xv', make: 'Subaru', model: 'XV', note: 'all-wheel drive', usd: 63, xcd: 170, seats: 5, bags: 2, doors: 4, alt: 'Yellow Subaru XV crossover' },
];
