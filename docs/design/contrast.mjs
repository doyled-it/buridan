// Computes WCAG 2.x contrast ratios for the colour tokens in src/tokens/*.css.
// Usage: node docs/design/contrast.mjs [--md]   (exit 1 if any required pair fails)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { oklchToRgb } from './src/color.mjs';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'src/tokens');

const lum = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
const ratio = (a, b) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x + 0.05) / (y + 0.05);
};

function load(dirName, mode) {
  const t = {}, raw = {};
  for (const f of [`${dirName}.css`, `${dirName}-${mode}.css`]) {
    const css = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of css.matchAll(/--([\w-]+):\s*oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)/g)) {
      raw[m[1]] = [+m[2], +m[3], +m[4]];
      t[m[1]] = oklchToRgb(+m[2], +m[3], +m[4]);
    }
  }
  return t;
}

// [foreground, background, minimum, what]
const PAIRS = [
  ['ink', 'bg', 4.5, 'Body text on canvas'],
  ['ink', 'surface', 4.5, 'Body text on card'],
  ['ink', 'surface2', 4.5, 'Text on chip, unselected'],
  ['ink', 'chip-sel', 4.5, 'Text on chip, selected'],
  ['ink', 'cut-bg', 4.5, 'Text on a cut card'],
  ['ink2', 'cut-bg', 4.5, 'Struck name and chips on a cut card'],
  ['on-reveal', 'reveal-bg', 4.5, 'Reveal body text'],
  ['reveal-title', 'reveal-bg', 4.5, 'Reveal title'],
  ['on-reveal', 'reveal-chip', 4.5, 'Chip on the reveal'],
  ['ink', 'nav-pill', 4.5, 'Selected navigation label on its pill (neutral label approximated by ink)'],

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
  ['cut', 'cut-bg', 3, 'Straw strike on a cut card'],
  ['cut', 'accent', 2, 'Strike against the primary button (Stackyard only, where dark Hay is the button)', ['stackyard']],
  ['accent-text', 'surface', 3, 'Focused field outline against card'],
  ['ink', 'bg', 3, 'Selected tile outline against canvas'],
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
    for (const [f, b, min, what, only] of PAIRS) {
      if (!t[f] || !t[b] || (only && !only.includes(d))) continue;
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
