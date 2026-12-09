// The "cut" mark, drawn per text run. Each direction has its own hand: A a straw stroke (tapered, with a
// thinner second pass), B a thin pen line with a looping tail, C a thick marker slash with square ends.
// Shapes are filled outlines (so horizontal stretching to the text width never changes thickness) and are
// applied as a background on an inline span, so they follow the words and repeat on every wrapped line.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { oklchToRgb, toHex } from './color.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

function rng(seed) { let s = seed >>> 0 || 1; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; }
export function hash(str) { let h = 2166136261; for (const c of str) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }

// polygon around a centre line [[x, y, thickness], ...]
function ribbon(pts) {
  const top = pts.map(([x, y, t]) => `${x.toFixed(2)} ${(y - t / 2).toFixed(2)}`);
  const bot = pts.slice().reverse().map(([x, y, t]) => `${x.toFixed(2)} ${(y + t / 2).toFixed(2)}`);
  return `M${top.join(' L')} L${bot.join(' L')} Z`;
}

function shape(style, k) {
  const r = rng(1000 + k * 7919 + style.length * 31);
  const N = 28;
  const slope = (r() - 0.5) * 2.2, amp = 0.5 + r() * 0.7, ph = r() * 6.28, freq = 1.4 + r() * 1.4;
  const line = (from, to, y0, tmax, wob, taper) => Array.from({ length: N + 1 }, (_, i) => {
    const u = i / N, x = from + (to - from) * u;
    const t = taper ? tmax * (0.25 + 0.75 * Math.sin(Math.PI * Math.min(1, Math.max(0.02, u))) ** 0.6) : tmax;
    return [x, y0 + slope * (u - 0.5) + wob * Math.sin(ph + u * freq * Math.PI * 2), t];
  });
  if (style === 'straw') {
    return ribbon(line(1, 99, 5.6, 4.4, amp, true)) + ribbon(line(8 + r() * 6, 88 - r() * 8, 9.6, 1.8, amp * 0.6, true));
  }
  if (style === 'pen') {
    const body = line(1, 92, 6.2, 1.5, amp * 1.4, false);
    const loop = [];
    for (let i = 0; i <= 14; i++) { const a = (i / 14) * Math.PI * 2; loop.push([95 + 3.2 * Math.sin(a), 6.2 - 2.4 + 2.4 * (1 - Math.cos(a)) * 0.9 - 2.4, 1.5]); }
    return ribbon(body) + ribbon(loop);
  }
  // marker: thick slab with slanted square ends, second pass overlapping
  const a = ribbon([[0, 5.2 - slope - 1.9, 4.4], [100, 5.2 + slope - 1.9 - 1.1, 4.4]]);
  const b = ribbon([[3, 7.6 - slope, 3.2], [96, 7.6 + slope - 0.8, 3.2]]);
  return a + b;
}

const STYLE_OF = { stackyard: 'straw', meadow: 'pen', barndoor: 'marker' };
export const VARIANTS = 4;

// CSS for every direction and mode; colours are read from the token files so they match exactly.
export function strikeCss(dirs, modes) {
  let css = '.cw { padding: 0 0.25em; margin: 0 -0.25em; -webkit-box-decoration-break: clone; box-decoration-break: clone; background-repeat: no-repeat; background-size: 100% 0.72em; background-position: 0 55%; }\n[data-dir="barndoor"] .cw { background-position: 0 84%; }\n';
  for (const dir of dirs) for (const mode of modes) {
    const tok = fs.readFileSync(path.join(here, 'tokens', `${dir}-${mode}.css`), 'utf8');
    const m = tok.match(/--cut:\s*oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)\s*\)/);
    const hex = toHex(oklchToRgb(+m[1], +m[2], +m[3]));
    for (let k = 0; k < VARIANTS; k++) {
      const svg = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 12' preserveAspectRatio='none'><path fill='${hex}' d='${shape(STYLE_OF[dir], k)}'/></svg>`;
      css += `[data-dir="${dir}"][data-mode="${mode}"] .cw.k${k} { background-image: url("data:image/svg+xml,${encodeURIComponent(svg)}"); }\n`;
    }
  }
  return css;
}
