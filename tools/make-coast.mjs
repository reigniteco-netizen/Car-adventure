// Draws the hero coastline (aerial view: sea, reef, black sand, rainforest, road).
// Run from the project root: node tools/make-coast.mjs
import { writeFileSync } from 'node:fs';
let s = 41;
const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
const W = 1440, H = 680;
const coast = y => 668 + 58 * Math.sin(y / 118 + 0.6) + 26 * Math.sin(y / 47) + 9 * Math.sin(y / 17 + 1) + y * 0.12;
const edge = (off, wob, ph) => {
  let d = `M${W} -10`;
  for (let y = -10; y <= H + 10; y += 10)
    d += `L${(coast(y) - off + wob * Math.sin(y / 31 + ph) + wob * 0.5 * Math.sin(y / 13 + ph * 2)).toFixed(1)} ${y}`;
  return d + `L${W} ${H + 10}Z`;
};
const greens = ['#0f5a3c', '#15704a', '#1d8453', '#0b4a33', '#2f9a5b'];
let trees = '';
for (let i = 0; i < 1500; i++) {
  const y = rnd() * (H + 20) - 10, x = coast(y) + 34 + rnd() * 420;
  const road = coast(y) + 118 + 30 * Math.sin(y / 60);
  if (Math.abs(x - road) < 25) continue;
  const r = 7 + rnd() * 11, g = greens[(rnd() * 5) | 0];
  trees += `<circle cx="${x.toFixed(0)}" cy="${(y + 3).toFixed(0)}" r="${r.toFixed(1)}" fill="#083826"/><circle cx="${x.toFixed(0)}" cy="${y.toFixed(0)}" r="${r.toFixed(1)}" fill="${g}"/><circle cx="${(x - r * .3).toFixed(1)}" cy="${(y - r * .35).toFixed(1)}" r="${(r * .42).toFixed(1)}" fill="#7cc46a" opacity=".28"/>`;
}
let road = '';
for (let y = -20; y <= H + 20; y += 8) road += `${road ? 'L' : 'M'}${(coast(y) + 118 + 30 * Math.sin(y / 60)).toFixed(1)} ${y}`;
let waves = '';
for (let i = 0; i < 110; i++) {
  const x = rnd() * 540, y = rnd() * H, l = 12 + rnd() * 34;
  waves += `<path d="M${x.toFixed(0)} ${y.toFixed(0)}q${(l / 2).toFixed(0)} -5 ${l.toFixed(0)} 0"/>`;
}
writeFileSync('assets/coast.svg', `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice">
<defs><linearGradient id="d" x1="0" x2="1"><stop offset="0" stop-color="#06564f"/><stop offset=".3" stop-color="#0a7468"/><stop offset=".5" stop-color="#12968a"/></linearGradient></defs>
<rect width="${W}" height="${H}" fill="url(#d)"/>
<g fill="none" stroke="#fff" stroke-width="1.6" stroke-linecap="round" opacity=".13">${waves}</g>
<path d="${edge(150, 22, 1)}" fill="#17a596"/><path d="${edge(92, 17, 2.4)}" fill="#35bdaa"/><path d="${edge(46, 12, .4)}" fill="#6fd6c2"/>
<path d="${edge(17, 7, 3)}" fill="#fff" opacity=".6"/><path d="${edge(6, 5, 1.2)}" fill="#fff"/>
<path d="${edge(-4, 2, 0)}" fill="#4a4f4b"/><path d="${edge(-30, 5, 2)}" fill="#0b4a33"/>
${trees}
<path d="${road}" fill="none" stroke="#083826" stroke-width="27"/><path d="${road}" fill="none" stroke="#59666a" stroke-width="21"/><path d="${road}" fill="none" stroke="#fff" stroke-width="1.8" stroke-dasharray="13 11"/>
</svg>`);
