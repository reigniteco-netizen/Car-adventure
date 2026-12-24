// Copies only the public pages into public/ for Vercel. The vehicle list is left out because the server makes it.
import { cpSync, rmSync } from 'node:fs';

rmSync('public', { recursive: true, force: true });
for (const f of ['index.html', 'reservation.html', 'css', 'js', 'assets', 'admin']) cpSync(f, `public/${f}`, { recursive: true });
rmSync('public/js/catalogue.js');
