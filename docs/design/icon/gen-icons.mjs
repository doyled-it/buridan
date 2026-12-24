// Round 5. Generates the chosen B crop, no straw, with a forelock tuft rooted in the head (iOS light/dark/tinted, Android adaptive layers, themed monochrome)
// and one self-contained preview page (every image a data URI).
// Usage: node docs/design/icon/gen-icons.mjs        Writes svg/ and app-icon-options.html next to this file.
// No dependencies beyond node. The donkey comes from ../src/mascot.mjs (headOnly), so the artwork stays the mascot.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { headOnly } from '../src/mascot.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, 'svg');
fs.mkdirSync(out, { recursive: true });

// oklch to hex, so the SVGs carry plain sRGB and render the same everywhere.
function ok(l, c, h) {
  const a = c * Math.cos((h * Math.PI) / 180), b = c * Math.sin((h * Math.PI) / 180);
  const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3, m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3, s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const lin = [4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_, -1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_, -0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_];
  return '#' + lin.map((x) => { x = Math.min(1, Math.max(0, x)); x = x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055; return Math.round(x * 255).toString(16).padStart(2, '0'); }).join('');
}
// Stackyard tokens (docs/design/src/tokens/stackyard*.css).
const T = {
  hay: ok(0.86, 0.155, 90), hayDark: ok(0.84, 0.15, 90), ink: ok(0.3, 0.09, 262), deep: ok(0.185, 0.02, 262), mist: ok(0.968, 0.006, 265),
  body: ok(0.6, 0.03, 60), bodyDk: ok(0.7, 0.03, 60), muzzle: ok(0.9, 0.03, 80), inner: ok(0.82, 0.06, 30), nose: ok(0.32, 0.03, 50),
  mane: ok(0.27, 0.03, 50), eye: ok(0.22, 0.03, 50), eyew: ok(0.99, 0.005, 90),
};
const vars = (o) => Object.entries(o).map(([k, v]) => `--m-${k}:${v}`).join(';');
const NATURAL = { body: T.body, muzzle: T.muzzle, inner: T.inner, nose: T.nose, mane: T.mane, ink: T.eye, eyew: T.eyew, hay: T.hay };
const NATURAL_DK = { ...NATURAL, body: T.bodyDk, hay: T.hayDark };
// Greyscale for the iOS tinted variant (the system tints luminance) and the Android monochrome mask.
const GREY = { body: '#d6d6d6', muzzle: '#f4f4f4', inner: '#9a9a9a', nose: '#3a3a3a', mane: '#6a6a6a', ink: '#1c1c1c', eyew: '#ffffff', hay: '#ffffff' };
const MONO = { body: '#fff', muzzle: '#fff', inner: '#000', nose: '#000', mane: '#fff', ink: '#000', eyew: '#000', hay: '#fff' };

const inner = (svg) => svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
// Round 2: the donkey is large and cropped by the icon edge. headOnly() ends in a flat neck bottom, so
// NECK extends the neck and mane well past the canvas; the crop is then the icon's own edge.
// Source coordinates: eye (128,100), nose tip (86,131), near ear top (y=8). Neck bottom was y=182.
// The body edge on the mane side is one cubic; the mane is a toothed strip laid along it.
const EDGE = [[197, 132], [198, 200], [236, 300], [290, 440]];
const cub = (t) => { const u = 1 - t; return EDGE[0].map((_, i) => u ** 3 * EDGE[0][i] + 3 * u * u * t * EDGE[1][i] + 3 * u * t * t * EDGE[2][i] + t ** 3 * EDGE[3][i]); };
const maneStrip = () => {
  const out = [], inn = [];
  for (let i = 0; i <= 12; i++) {
    const t = i / 12, [x, y] = cub(t), [x2, y2] = cub(Math.min(1, t + 0.01)), [x1, y1] = cub(Math.max(0, t - 0.01));
    let nx = y2 - y1, ny = -(x2 - x1); const l = Math.hypot(nx, ny); nx /= l; ny /= l; // outward normal (right side)
    const tooth = i === 0 ? 2 : i % 2 ? 12 : 1;
    out.push(`${(x + nx * tooth).toFixed(1)} ${(y + ny * tooth).toFixed(1)}`);
    inn.unshift(`${(x - nx * 14).toFixed(1)} ${(y - ny * 14).toFixed(1)}`);
  }
  return `M178 112 L190 126 L${out.join(' L')} L${inn.join(' L')} Z`;
};
const NECK = () => ({
  body: `<path d="M130 170 C131 206 124 250 100 300 L88 440 L290 440 C${EDGE[2].join(' ')} ${EDGE[1].join(' ')} ${EDGE[0].join(' ')} L190 150 Z" style="fill:var(--m-body)"/>`,
  mane: `<path d="${maneStrip()}" style="fill:var(--m-mane)"/>`,
});
// Round 4 and 5 (owner): the forelock tuft emerges between the ears. Layering as the viewer sees it: in front of the
// left (near) ear and behind the right (far) ear. headOnly() draws far ear, head, near ear, tuft, so the tuft is
// cut out and redrawn after the near ear, then the far ear is drawn again over it, clipped to the crown so the
// face is untouched. The tuft is scaled up about its base and kept fully inside the icon. mascot.mjs is untouched.
const TUFT_RE = /<path d="M152 82 L146 68 L156 74 L158 62 L164 78 Z"[^>]*\/>/;
const FAR_RE = /<g transform="rotate\(20 156 88\)" style="opacity:\.9">.*?<\/g>/;
const HEAD_RAW = (mouth) => {
  let h = inner(headOnly({ rot: 0, eye: 'open', look: -1.5, earN: -8, earF: 20, mouth }));
  const tuft = h.match(TUFT_RE), far = h.match(FAR_RE);
  if (!tuft) throw new Error('tuft path not found in headOnly output');
  if (!far) throw new Error('far ear not found');
  h = h.replace(tuft[0], '').replace(far[0], far[0].replace(' style="opacity:.9"', ''));
  const farEar = far[0].replace(' style="opacity:.9"', '');
  // The tuft is clipped to the sky side of the crown line (2 units inside the skull), so its base is hidden in the head:
  // no flat dark band on the face, and no gap, since the clip edge lies inside the head outline.
  const cut = 'M' + [[100, -60], ...Array.from({ length: 41 }, (_, i) => bez(SKULL, i / 40)).filter((q) => q[0] <= 158).map(([x, y]) => [x, y + 2]).reverse(), [158, 90], [200, 90], [200, -60]].map((q) => q.map((v) => v.toFixed(1)).join(' ')).join(' L') + ' Z';
  const big = `<clipPath id="tuftclip"><path d="${cut}"/></clipPath><path d="${TUFT_D}" clip-path="url(#tuftclip)" style="fill:var(--m-mane)"/>`;
  const clip = '<clipPath id="crown"><rect x="120" y="-40" width="90" height="124"/></clipPath>';
  // h still holds the far ear (first) and the near ear (last); put the tuft after the last </g> of the near ear.
  const end = h.lastIndexOf('</g>');
  return `${clip}${h.slice(0, end)}${big}<g clip-path="url(#crown)">${farEar}</g>${h.slice(end)}`;
};
// A pose is given in the iOS frame (108 units, all visible). On Android only the central 72 units show,
// so the same drawing is mapped into the 18..90 window: positions x 2/3 + 18, size x 2/3.
const pose = (p, mode) => {
  const k = mode === 'and' ? 2 / 3 : 1, off = mode === 'and' ? 18 : 0;
  const ex = off + p.eye[0] * k, ey = off + p.eye[1] * k, s = p.s * k;
  const n = NECK(p.mouth);
  return `<g transform="translate(${ex.toFixed(2)} ${ey.toFixed(2)}) rotate(${p.rot}) scale(${p.flip ? -s : s} ${s}) translate(-128 -100)">${n.body}${HEAD_RAW(p.mouth)}${n.mane}</g>`;
};
// Where a source point lands in the iOS frame, to check the safe zone (circle r 33/72 of the window = 49.5 here).
const land = (p, [x, y]) => { const a = (p.rot * Math.PI) / 180, dx = (x - 128) * p.s * (p.flip ? -1 : 1), dy = (y - 100) * p.s; return [p.eye[0] + dx * Math.cos(a) - dy * Math.sin(a), p.eye[1] + dx * Math.sin(a) + dy * Math.cos(a)]; };
// Round 5 (owner): the tuft must grow out of the head. Its base (y 88) sits 5 to 6 units inside the skull's top edge
// (about y 82 to 84 between the ears), so no background can show between tuft and head. Source coordinates.
const TUFT = [[140, 88], [136, 68], [145, 76], [147, 55], [154, 74], [162, 62], [157, 88]];
const TUFT_D = 'M' + TUFT.map((q) => q.join(' ')).join(' L') + ' Z';
const SKULL = [[158, 84], [144, 78], [128, 86], [114, 102]]; // first cubic of the skull path in mascot.mjs: the crown
const SKULL_RIGHT = [[162, 92], [158, 84]]; // the poll's right side, a straight run to the first point
const bez = (P, t) => { const u = 1 - t; return [0, 1].map((i) => u ** 3 * P[0][i] + 3 * u * u * t * P[1][i] + 3 * u * t * t * P[2][i] + t ** 3 * P[3][i]); };
// Skull outline near the poll as a polygon: crown curve, then down the right side and back along the face (coarse, closed far below).
const SKULL_POLY = [...Array.from({ length: 41 }, (_, i) => bez(SKULL, i / 40)), [114, 150], [162, 150], ...SKULL_RIGHT];
const inside = (pt, poly) => { let c = false; for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) { const [xi, yi] = poly[i], [xj, yj] = poly[j]; if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) c = !c; } return c; };
// Fails if the tuft's base is not rooted in the head: every base vertex, and points along the base, must lie inside the skull,
// with the base at least 3 units below the crown line at that x.
const crownY = (x) => { let best = 1e9; for (let i = 0; i <= 200; i++) { const [cx, cy] = bez(SKULL, i / 200); if (Math.abs(cx - x) < 0.4) best = Math.min(best, cy); } return best; };
const baseL = TUFT[0], baseR = TUFT[TUFT.length - 1];
for (let k = 0; k <= 20; k++) {
  const x = baseL[0] + ((baseR[0] - baseL[0]) * k) / 20, y = baseL[1] + ((baseR[1] - baseL[1]) * k) / 20;
  if (!inside([x, y], SKULL_POLY)) throw new Error(`tuft base point (${x.toFixed(1)},${y.toFixed(1)}) is outside the head`);
  const cy = x <= 158 ? crownY(x) : 84;
  if (y < cy + 3) throw new Error(`tuft base at x ${x.toFixed(1)} is only ${(y - cy).toFixed(1)} units below the crown (need 3)`);
}
const svg = (vb, body, pal = {}, extra = '') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" style="${vars(pal)}">${extra}${body}</svg>\n`;

const B = { eye: [56, 62], s: 0.82, rot: 0, flip: false, mouth: 'closed' };
const OPTIONS = [
  { id: 'b', name: 'B. Close up, looking left, no straw', note: 'The forelock tuft is rooted in the head between the ears, in front of the left ear and behind the right ear, fully inside the icon.', p: { ...B } },
];
for (const o of OPTIONS) {
  const c = (pt) => land(o.p, pt).map((v) => v.toFixed(0)).join(',');
  const dist = (pt) => Math.hypot(land(o.p, pt)[0] - 54, land(o.p, pt)[1] - 54);
  const bad = [['eye', [128, 100]], ['nose', [86, 131]]].filter(([, pt]) => dist(pt) > 49.5);
  if (bad.length) throw new Error(`${o.id}: ${bad.map((b) => b[0]).join(',')} outside the safe zone`);
  // The tuft tip (source 158,62 scaled about 158,84) must land inside the icon, and inside the Android 66 dp zone vertically.
  const tipSrc = TUFT.reduce((a, b) => (b[1] < a[1] ? b : a)), [tx, ty] = land(o.p, tipSrc), andY = 18 + ty * (2 / 3);
  console.log(o.id, 'eye', c([128, 100]), 'nose', c([86, 131]), 'tuft tip ios', tx.toFixed(1), ty.toFixed(1), 'android y', andY.toFixed(1), '(safe top 21, mask top 18)');
  if (ty < 4 || andY < 21 || Math.hypot(tx - 54, ty - 54) > 49.5) throw new Error(`${o.id}: tuft tip too high`);
}
const BG = { light: T.hay, dark: T.deep, tinted: '#000' };

const U = 1024 / 108;
function ios(o, mode) {
  const pal = mode === 'tinted' ? GREY : mode === 'dark' ? NATURAL_DK : NATURAL;
  return svg('0 0 108 108', `<rect width="108" height="108" style="fill:${BG[mode]}"/>${pose(o.p, 'ios')}`, pal).replace('<svg ', `<svg width="1024" height="1024" `);
}
// Android: the background layer is one colour, so each option ships both (yellow, ink).
function androidLayers(o, bgKey = 'light') {
  const bg = svg('0 0 108 108', `<rect width="108" height="108" style="fill:${BG[bgKey]}"/>`);
  const fg = svg('0 0 108 108', pose(o.p, 'and'), bgKey === 'dark' ? NATURAL_DK : NATURAL);
  const mono = svg('0 0 108 108', `<mask id="m" maskUnits="userSpaceOnUse" x="0" y="0" width="108" height="108"><rect width="108" height="108" fill="#000"/>${pose(o.p, 'and')}</mask><rect width="108" height="108" mask="url(#m)" style="fill:#000"/>`, MONO);
  return { bg, fg, mono };
}

const uri = (s) => 'data:image/svg+xml;base64,' + Buffer.from(s).toString('base64');
const ids = { n: 0 };
// Mask shapes in the 108 canvas, visible window is the central 72 units.
const squircle = (cx, cy, r) => { const p = []; for (let i = 0; i < 64; i++) { const t = (i / 64) * 2 * Math.PI, c = Math.cos(t), s = Math.sin(t); p.push([cx + r * Math.sign(c) * Math.abs(c) ** 0.5, cy + r * Math.sign(s) * Math.abs(s) ** 0.5]); } return 'M' + p.map(([x, y]) => `${x.toFixed(2)} ${y.toFixed(2)}`).join('L') + 'Z'; };
function androidPreview(layers, shape, pad = 0) {
  const id = 'k' + ids.n++;
  const clip = shape === 'circle' ? `<circle cx="54" cy="54" r="36"/>` : `<path d="${squircle(54, 54, 36)}"/>`;
  const vb = `${18 - pad} ${18 - pad} ${72 + 2 * pad} ${72 + 2 * pad}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}"><defs><clipPath id="${id}">${clip}</clipPath></defs><g clip-path="url(#${id})"><image href="${uri(layers.bg)}" width="108" height="108"/><image href="${uri(layers.fg)}" width="108" height="108"/></g></svg>`;
}
function androidThemed(layers, theme) {
  const id = 'k' + ids.n++;
  const [bgc, fgc] = theme === 'light' ? ['#d6e3ff', '#001b3e'] : ['#2b4678', '#d6e3ff'];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="18 18 72 72"><defs><clipPath id="${id}"><circle cx="54" cy="54" r="36"/></clipPath></defs><g clip-path="url(#${id})"><rect width="108" height="108" fill="${bgc}"/><g style="color:${fgc}">${layers.mono.replace('<svg ', '<svg ').replace(/style="fill:#000"/, `style="fill:${fgc}"`).replace(/^<svg[^>]*>/, '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108" width="108" height="108">')}</g></g></svg>`;
}
function guides(layers) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108"><image href="${uri(layers.bg)}" width="108" height="108"/><image href="${uri(layers.fg)}" width="108" height="108"/><rect x="18" y="18" width="72" height="72" fill="none" stroke="#e5484d" stroke-width=".8" stroke-dasharray="2 1.5"/><circle cx="54" cy="54" r="33" fill="none" stroke="#2f80ed" stroke-width=".8" stroke-dasharray="2 1.5"/></svg>`;
}

// Generic neighbours: plain shapes, no real brand marks.
const NEIGH = [
  ['#3b82f6', '<circle cx="54" cy="54" r="22" fill="#fff"/>'], ['#ef4444', '<rect x="32" y="32" width="44" height="44" rx="8" fill="#fff"/>'],
  ['#10b981', '<path d="M54 28 L80 76 L28 76 Z" fill="#fff"/>'], ['#8b5cf6', '<path d="M30 54 H78 M54 30 V78" stroke="#fff" stroke-width="10" stroke-linecap="round"/>'],
  ['#f97316', '<circle cx="54" cy="54" r="26" fill="none" stroke="#fff" stroke-width="9"/>'], ['#64748b', '<rect x="30" y="36" width="48" height="8" rx="4" fill="#fff"/><rect x="30" y="50" width="48" height="8" rx="4" fill="#fff"/><rect x="30" y="64" width="30" height="8" rx="4" fill="#fff"/>'],
];
const neighSvg = (i, shape) => { const [c, g] = NEIGH[i % NEIGH.length]; const clip = shape === 'circle' ? '<circle cx="54" cy="54" r="36"/>' : shape === 'ios' ? '<rect x="0" y="0" width="108" height="108" rx="24"/>' : `<path d="${squircle(54, 54, 36)}"/>`; const vb = shape === 'ios' ? '0 0 108 108' : '18 18 72 72'; const id = 'n' + ids.n++; return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}"><defs><clipPath id="${id}">${clip}</clipPath></defs><g clip-path="url(#${id})"><rect width="108" height="108" fill="${c}"/>${g}</g></svg>`; };
const iosPreview = (s) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108"><defs><clipPath id="r"><rect width="108" height="108" rx="24"/></clipPath></defs><g clip-path="url(#r)"><image href="${uri(s)}" width="108" height="108"/></g></svg>`;
const img = (s, px, alt, cls = '') => `<img class="${cls}" src="${uri(s)}" width="${px}" height="${px}" alt="${alt}">`;

let cards = '';
const compareItems = [];
for (const o of OPTIONS) {
  const files = {};
  for (const m of ['light', 'dark', 'tinted']) { files[m] = ios(o, m); fs.writeFileSync(path.join(out, `${o.id}-ios-${m}.svg`), files[m]); }
  const LY = androidLayers(o, 'light'), LI = androidLayers(o, 'dark');
  for (const [n, L] of [['yellow', LY], ['ink', LI]]) { fs.writeFileSync(path.join(out, `${o.id}-android-background-${n}.svg`), L.bg); fs.writeFileSync(path.join(out, `${o.id}-android-foreground-${n}.svg`), L.fg); }
  fs.writeFileSync(path.join(out, `${o.id}-android-monochrome.svg`), LY.mono);
  const tinted = (s) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 108 108"><defs><clipPath id="r"><rect width="108" height="108" rx="24"/></clipPath><filter id="t"><feColorMatrix type="matrix" values="0.2 0 0 0 0.1  0.45 0.45 0 0 0.25  0.1 0.2 0.9 0 0.5  0 0 0 1 0"/></filter></defs><g clip-path="url(#r)"><image href="${uri(s)}" width="108" height="108" filter="url(#t)"/></g></svg>`;
  const iosRow = `<div class="row">${img(iosPreview(files.light), 132, 'iOS light')}${img(iosPreview(files.dark), 132, 'iOS dark')}${img(tinted(files.tinted), 132, 'iOS tinted')}</div><div class="lab"><span>light (yellow)</span><span>dark (ink)</span><span>tinted (system tint approximated)</span></div>`;
  const andRow = `<div class="row">${img(androidPreview(LY, 'circle'), 120, 'Android circle yellow')}${img(androidPreview(LY, 'squircle'), 120, 'Android squircle yellow')}${img(androidPreview(LI, 'circle'), 120, 'Android circle ink')}${img(androidPreview(LI, 'squircle'), 120, 'Android squircle ink')}</div><div class="lab"><span>circle, yellow</span><span>squircle, yellow</span><span>circle, ink</span><span>squircle, ink</span></div>
  <div class="row" style="margin-top:12px">${img(androidThemed(LY, 'light'), 120, 'Android themed light')}${img(androidThemed(LY, 'dark'), 120, 'Android themed dark')}${img(guides(LY), 120, 'Layers with safe zone, yellow')}${img(guides(LI), 120, 'Layers with safe zone, ink')}</div><div class="lab"><span>themed (light)</span><span>themed (dark)</span><span>layers, yellow</span><span>layers, ink</span></div><p class="cap sm">Layer guide: the red dashed square is the 72 dp window the mask crops to, the blue dashed circle is the 66 dp safe zone. The eye and muzzle sit inside the blue circle; the neck, mane and ears run past the red square.</p>`;
  const homeI = (bgc, variant, label) => `<div class="home" style="background:${bgc}"><div class="grid">${[0, 1].map((i) => img(neighSvg(i, 'ios'), 60, 'neighbour')).join('')}${img(iosPreview(variant), 60, 'candidate', 'me')}${[2, 3].map((i) => img(neighSvg(i, 'ios'), 60, 'neighbour')).join('')}</div><p>${label}</p></div>`;
  const homeA = (bgc, L, label) => `<div class="home" style="background:${bgc}"><div class="grid">${[0, 1].map((i) => img(neighSvg(i, 'circle'), 60, 'neighbour')).join('')}${img(androidPreview(L, 'circle'), 60, 'candidate', 'me')}${[2, 3].map((i) => img(neighSvg(i, 'circle'), 60, 'neighbour')).join('')}</div><p>${label}</p></div>`;
  const small = `<div class="homes">${homeI('linear-gradient(160deg,#e8eefc,#f7efe6)', files.light, 'iOS, light, 60 px')}${homeI('linear-gradient(160deg,#10131c,#1d2230)', files.dark, 'iOS, dark, 60 px')}${homeA('linear-gradient(160deg,#dfe7f5,#eef2e6)', LY, 'Android, light, yellow, 60 px')}${homeA('linear-gradient(160deg,#0e1118,#1a2030)', LI, 'Android, dark, ink, 60 px')}</div>`;
  compareItems.push(`<figure>${img(iosPreview(files.light), 150, o.id + ' iOS light')}${img(iosPreview(files.dark), 150, o.id + ' iOS dark')}${img(androidPreview(LY, 'circle'), 150, o.id + ' Android circle')}<figcaption>${o.name.split(':')[0]}</figcaption></figure>`);
  cards += `<section><h2>${o.name}</h2><p class="cap">${o.note}</p><h3>iOS</h3>${iosRow}<h3>Android</h3>${andRow}<h3>Small size beside neighbours</h3>${small}</section>`;
}
const o0 = OPTIONS[0], f0 = ios(o0, 'light');
const closeUp = `<h2>Close-up of the head (512 px)</h2><p class="cap">Same artwork as the iOS light icon, cropped to the ears and face. The tuft emerges between the ears, tucked behind the right one and overlapping the left one.</p><img src="${uri(f0.replace('viewBox="0 0 108 108"', 'viewBox="8 0 92 92"').replace('width="1024" height="1024"', 'width="920" height="920"'))}" width="512" height="512" alt="Head close-up">`;
const compare = `<div class="cmp">${compareItems.join('')}</div>${closeUp}`;
const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Buridan app icon options, round 5</title><style>
body{font:16px/1.45 system-ui,sans-serif;margin:0;padding:16px;background:#f6f7fb;color:#1c2540;max-width:760px;margin-inline:auto}
h1{font-size:22px;margin:0 0 4px}h2{font-size:19px;margin:28px 0 4px}h3{font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:#5b6585;margin:18px 0 6px}
.cap{margin:0;color:#3a4566}section{border-top:2px solid #d9deee;padding-top:4px}.row{display:flex;gap:12px;flex-wrap:wrap}.lab{display:flex;gap:12px;flex-wrap:wrap;font-size:11px;color:#5b6585;margin-top:3px}.lab span{width:120px}
.homes{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:10px}.home{border-radius:16px;padding:14px}.grid{display:flex;gap:12px}.home p{margin:10px 0 0;font-size:12px;color:#7d86a6}
.me{outline:0}.intro{color:#3a4566;margin:0 0 8px}.sm{font-size:12px;margin-top:8px}.cmp{display:flex;flex-direction:column;gap:10px;margin:8px 0}.cmp figure{margin:0;display:flex;gap:10px;align-items:center;flex-wrap:wrap}.cmp figcaption{font-size:13px;color:#3a4566;width:100%}</style></head><body><h1>Buridan app icon, round 5</h1><p class="intro">B without a straw. The forelock tuft now grows out of the head (its base is drawn inside the skull, no gap): in front of the left ear, behind the right ear. On brand yellow and deep ink: iOS (light, dark, tinted), Android (two masks, themed, layer guides) and 60 px home screen tests. The candidate is the middle icon in each home screen row.</p>${compare}${cards}</body></html>`;
fs.writeFileSync(path.join(here, 'app-icon-options.html'), html);
console.log('wrote', fs.readdirSync(out).length, 'svgs and app-icon-options.html', (html.length / 1024).toFixed(0) + ' KB');
