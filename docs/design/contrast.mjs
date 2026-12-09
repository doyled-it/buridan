// Computes WCAG 2.x contrast ratios for the colour tokens in src/tokens/*.css.
// Usage: node docs/design/contrast.mjs [--md]   (exit 1 if any required pair fails)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'src/tokens');

function oklchToRgb(L, C, hDeg) {
  const h = (hDeg * Math.PI) / 180;
  const a = C * Math.cos(h), b = C * Math.sin(h);
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.291485548 * b;
  const l = l_ ** 3, m = m_ ** 3, s = s_ ** 3;
  const lin = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
  return lin.map((x) => Math.min(1, Math.max(0, x))); // clip to sRGB gamut, linear light
}
const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

function mixOklch(a, b, pctA) {
  // CSS color-mix(in oklch, a pctA%, b): linear L and C, hue on the shorter arc.
  const w = pctA / 100;
  let dh = b[2] - a[2];
  if (dh > 180) dh -= 360; if (dh < -180) dh += 360;
  return [a[0] * w + b[0] * (1 - w), a[1] * w + b[1] * (1 - w), a[2] + dh * (1 - w)];
}

function load(dirName, mode) {
  const t = {}, raw = {};
  for (const f of [`${dirName}.css`, `${dirName}-${mode}.css`]) {
    const css = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of css.matchAll(/--([\w-]+):\s*oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)/g)) {
      raw[m[1]] = [+m[2], +m[3], +m[4]];
      t[m[1]] = oklchToRgb(+m[2], +m[3], +m[4]);
    }
  }
  // Selected chip fill is color-mix(in oklch, accent 16%, surface) in app.css.
  const sel = mixOklch(raw.accent, raw.surface, 16);
  t['chip-sel'] = oklchToRgb(...sel);
  return t;
}

// [foreground, background, minimum, what]
const PAIRS = [
  ['ink', 'bg', 4.5, 'Body text on canvas'],
  ['ink', 'surface', 4.5, 'Body text on card'],
  ['ink', 'surface2', 4.5, 'Text on chip, unselected'],
  ['ink', 'chip-sel', 4.5, 'Text on chip, selected'],
  ['ink2', 'bg', 4.5, 'Muted text on canvas'],
  ['ink2', 'surface', 4.5, 'Muted text on card'],
  ['ink2', 'surface2', 4.5, 'Muted text on chip'],
  ['accent-text', 'bg', 4.5, 'Link and accent text on canvas'],
  ['accent-text', 'surface', 4.5, 'Accent text on card'],
  ['on-accent', 'accent', 4.5, 'Primary button label'],
  ['on-hay', 'hay', 4.5, 'Badge and highlight text'],
  ['on-moss', 'moss', 4.5, 'Done label'],
  ['p1-fg', 'p1-bg', 4.5, 'Avatar initial, you'],
  ['p2-fg', 'p2-bg', 4.5, 'Avatar initial, partner'],
  ['accent', 'bg', 3, 'Primary button against canvas'],
  ['edge', 'surface', 3, 'Control outline against card'],
  ['edge', 'bg', 3, 'Control outline against canvas'],
  ['cut', 'surface', 3, 'Straw strike against card'],
  ['p1-bg', 'bg', 3, 'Avatar, you, against canvas'],
  ['p2-bg', 'bg', 3, 'Avatar, partner, against canvas'],
];

const md = process.argv.includes('--md');
let fail = 0;
const out = [];
for (const d of ['stackyard', 'meadow', 'barndoor']) {
  for (const mode of ['light', 'dark']) {
    const t = load(d, mode);
    out.push(`\n### ${d}, ${mode}\n`, '| Pair | Ratio | Needs | Result |', '| --- | --- | --- | --- |');
    for (const [f, b, min, what] of PAIRS) {
      if (!t[f] || !t[b]) continue;
      const r = ratio(t[f], t[b]);
      const ok = r >= min;
      if (!ok) fail++;
      out.push(`| ${what} (${f} on ${b}) | ${r.toFixed(2)}:1 | ${min}:1 | ${ok ? 'pass' : 'FAIL'} |`);
    }
  }
}
console.log(out.join('\n'));
console.error(`\n${fail} failing pair(s)`);
process.exit(fail ? 1 : 0);
