// Renders the Buridan design mockups and direction boards to PNG.
// Usage: node docs/design/render.mjs [--only <direction>] [--skip-boards] [--skip-large]
//        node docs/design/render.mjs --screens f-first-launch,g-starter   (just those screens, stackyard only)
// Extra screens: every src/screens/*.manifest.json is an array of { id, variants, xl? } and is added to SCREENS.
// Needs Playwright resolvable from here (for example NODE_PATH=/opt/homebrew/lib/node_modules/@playwright/mcp/node_modules). No network: fonts are committed under src/fonts.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { fill } from './src/chrome.mjs';
import { mascot, headOnly } from './src/mascot.mjs';
import { strikeCss } from './src/strikes.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const root = path.dirname(fileURLToPath(import.meta.url));
const src = path.join(root, 'src');
const build = path.join(src, '_build');
const png = path.join(root, 'png');
fs.mkdirSync(build, { recursive: true });

const args = process.argv.slice(2);
const only = args.includes('--only') ? args[args.indexOf('--only') + 1] : null;
const META = JSON.parse(fs.readFileSync(path.join(src, 'directions.json'), 'utf8'));
const RECOMMENDED = 'stackyard';
const MODES = ['light', 'dark'];
// variants: [name, platforms, modes]; the unnamed variant renders everywhere.
const ALL = [['ios', 'android'], MODES];
const IOS = [['ios'], MODES];
const screensFlag = args.includes('--screens') ? args[args.indexOf('--screens') + 1].split(',') : null;
const SCREENS = [
  { id: 'a-start', variants: [['', ...ALL], ['partner', ...IOS]] },
  { id: 'b-cut', variants: [['', ...ALL], ['after', ...ALL], ['waiting', ...ALL]] },
  { id: 'b-handoff', variants: [['', ...ALL]] },
  { id: 'c-result', variants: [['', ...ALL]] },
  { id: 'd-add', variants: [['', ...ALL], ['form', ...IOS]] },
  { id: 'e-ideas', variants: [['', ...ALL], ['picker', ...IOS]] },
];
const extraXl = [];
for (const f of fs.readdirSync(path.join(src, 'screens')).filter((n) => n.endsWith('.manifest.json')).sort()) {
  for (const m of JSON.parse(fs.readFileSync(path.join(src, 'screens', f), 'utf8'))) {
    SCREENS.push({ id: m.id, variants: m.variants.map(([v, p, md]) => [v, p ?? ALL[0], md ?? MODES]) });
    for (const x of m.xl || []) extraXl.push([m.id, ...x]);
  }
}
// 200 percent text renders on the screens most likely to break: [screen, platform, mode]
const XL_BASE = [['a-start', 'ios', 'light', ''], ['a-start', 'android', 'dark', ''], ['b-cut', 'ios', 'light', ''], ['b-cut', 'android', 'dark', ''], ['b-cut', 'ios', 'light', 'after'], ['b-cut', 'android', 'dark', 'after'], ['c-result', 'ios', 'light', ''], ['c-result', 'android', 'dark', ''], ['d-add', 'ios', 'light', '']];
const XL = [...XL_BASE, ...extraXl];

const head = (dir, mode, extra = '', scale = 1) => `<!doctype html><html lang="en" data-dir="${dir}" data-mode="${mode}" class="${scale >= 1.5 ? "xl" : ""}" style="--fs:${scale}"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="../fonts.css"><link rel="stylesheet" href="../tokens/base.css">
<link rel="stylesheet" href="../tokens/${dir}.css"><link rel="stylesheet" href="../tokens/${dir}-${mode}.css">
<link rel="stylesheet" href="../chrome.css"><link rel="stylesheet" href="../app.css">${extra}</head>`;

function screenHtml({ dir, mode, platform, screen, variant, fs: scale }) {
  const special = path.join(src, 'screens', `${screen}-${dir}.html`);
  const tpl = fs.readFileSync(fs.existsSync(special) ? special : path.join(src, 'screens', `${screen}.html`), 'utf8');
  const body = fill(tpl, { platform, variant });
  const under = `<style>${strikeCss(Object.keys(META), MODES)}${screen === 'e-ideas' ? '.ios .page{padding-bottom:0}' : ''}</style>`;
  return `${head(dir, mode, under, scale)}<body><div class="device ${platform}" lang="en">${body}</div></body></html>`;
}

async function shot(page, html, name, outFile, selector = '.device') {
  const file = path.join(build, `${name}.html`);
  fs.writeFileSync(file, html);
  await page.goto(pathToFileURL(file).href);
  await page.evaluate(() => document.fonts.ready);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  await page.locator(selector).screenshot({ path: outFile });
  // Size reduction when ImageMagick is installed (skipped silently otherwise): 256-colour palette with dithering off. Dithering showed visible grain on glass buttons and chips; without it the flat fills are exact and shadows step slightly.
  spawnSync('convert', [outFile, '-dither', 'None', '-colors', '256', '-define', 'png:compression-level=9', outFile], { stdio: 'ignore' });
  console.log('wrote', path.relative(root, outFile));
}

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 520, height: 960 }, deviceScaleFactor: 2 });
const page = await ctx.newPage();

for (const dir of Object.keys(META)) {
  if (only && only !== dir) continue;
  const isRec = dir === RECOMMENDED;
  for (const sc of SCREENS) {
    if (screensFlag && !screensFlag.includes(sc.id)) continue;
    for (const [variant, platforms, modes] of sc.variants) {
      for (const platform of platforms) for (const mode of modes) {
        if (!isRec && !(sc.id === 'c-result' && platform === 'ios')) continue;
        const suffix = variant ? `-${variant}` : '';
        const out = path.join(png, dir, `${sc.id}${suffix}-${platform}-${mode}.png`);
        await shot(page, screenHtml({ dir, mode, platform, screen: sc.id, variant, fs: 1 }), `${dir}-${sc.id}${suffix}-${platform}-${mode}`, out);
      }
    }
  }
}

if (!only || only === RECOMMENDED) {
  for (const [sc, platform, mode, variant] of XL) {
    if (screensFlag && !screensFlag.includes(sc)) continue;
    const suf = variant ? `-${variant}` : '';
    await shot(page, screenHtml({ dir: RECOMMENDED, mode, platform, screen: sc, variant, fs: 2 }),
      `xl-${sc}${suf}-${platform}-${mode}`, path.join(png, RECOMMENDED, `${sc}${suf}-${platform}-${mode}-xl.png`));
  }
}

if (!screensFlag && !args.includes('--skip-large') && (!only || only === RECOMMENDED)) {
  for (const s of ['a-start', 'e-ideas']) {
    await shot(page, screenHtml({ dir: RECOMMENDED, mode: 'light', platform: 'ios', screen: s, variant: '', fs: 1.5 }),
      `large-${s}`, path.join(png, RECOMMENDED, `${s}-ios-light-large.png`));
  }
}

if (!screensFlag && !args.includes('--skip-boards')) {
  const bpage = await (await browser.newContext({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1.5 })).newPage();
  for (const dir of Object.keys(META)) {
    if (only && only !== dir) continue;
    const tpl = fs.readFileSync(path.join(src, 'board.html'), 'utf8');
    const panel = (mode) => fill(tpl.replace(/\{\{mode\}\}/g, mode[0].toUpperCase() + mode.slice(1)).replace(/\{\{dir\}\}/g, dir), { platform: 'ios' });
    const m = META[dir];
    const swatches = () => m.palette.map((p) => `<div class="sw"><div class="chipc" style="background:var(--${p.var})"></div><div><b>${p.name}</b><div class="v" data-var="${p.var}"></div><div class="r">${p.role}</div></div></div>`).join('');
    const html = `${head(dir, 'light', '<link rel="stylesheet" href="../board.css">')}<body style="background:#fff">
<div id="board" style="width:1600px">
<header class="bh"><h1>${m.label}</h1><p>${m.tagline}</p><dl><dt>Type</dt><dd>${m.fonts.display} and ${m.fonts.body}</dd><dt>Mascot</dt><dd>${m.mascotStyle}</dd><dt>Cards</dt><dd>${m.cardStyle}</dd></dl></header>
<div class="panels">${MODES.map((mode) => `<section class="pn" data-dir="${dir}" data-mode="${mode}">${panel(mode).replace('{{swatches}}', swatches())}</section>`).join('')}</div></div>
<script>document.querySelectorAll('[data-var]').forEach(e=>{const s=e.closest('.pn');e.textContent=getComputedStyle(s).getPropertyValue('--'+e.dataset.var).trim();});</script>
</body></html>`;
    // Board panels need both mode token sheets; load them explicitly.
    const withTokens = html.replace('<link rel="stylesheet" href="../board.css">',
      `<link rel="stylesheet" href="../tokens/${dir}-dark.css"><link rel="stylesheet" href="../board.css">`).replace('data-mode="light"><head>', 'data-mode="light"><head>');
    await shot(bpage, withTokens, `board-${dir}`, path.join(png, 'boards', `${dir}.png`), '#board');
  }
}

if (!only && !screensFlag) {
  // Mascot sheet: the three poses and the mark, light and dark, in the recommended direction.
  const cell = (k, label) => `<figure><div class="m">${mascot(k)}</div><figcaption>${label}</figcaption></figure>`;
  const sheet = MODES.map((mode) => `<section class="ms" data-dir="${RECOMMENDED}" data-mode="${mode}">
    ${cell('deciding', 'Deciding')}${cell('result', 'Result')}${cell('empty', 'Empty state')}
    <figure><div class="m marks"><div style="width:120px">${mascot('mark')}</div><div style="width:64px">${mascot('mark')}</div><div style="width:32px">${mascot('mark')}</div><div style="width:20px">${mascot('mark')}</div></div><figcaption>Mark, at 120, 64, 32 and 20 px</figcaption></figure></section>`).join('');
  const msHtml = `${head(RECOMMENDED, 'light', '<style>body{margin:0}#ms{display:grid;grid-template-columns:1fr 1fr;width:1400px}.ms{padding:28px;display:grid;grid-template-columns:1fr 1fr;gap:20px;background:var(--bg);color:var(--ink);font:15px var(--font-body)}.ms figure{margin:0}.ms figcaption{margin-top:6px;font-weight:600}.ms svg{width:100%;height:auto;display:block}.marks{display:flex;gap:12px;align-items:flex-end}.marks div{flex:none}</style><link rel="stylesheet" href="../tokens/stackyard-dark.css">')}<body><div id="ms">${sheet}</div></body></html>`;
  const mpage = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, deviceScaleFactor: 1.5 })).newPage();
  await shot(mpage, msHtml, 'mascot-sheet', path.join(png, 'mascot-sheet.png'), '#ms');
  const out = path.join(root, 'mascot');
  fs.mkdirSync(out, { recursive: true });
  const std = (svg) => `<?xml version="1.0" encoding="UTF-8"?>\n${svg}\n`;
  fs.writeFileSync(path.join(out, 'buridan-mark.svg'), std(mascot('mark')));
  for (const k of ['deciding', 'result', 'empty']) fs.writeFileSync(path.join(out, `buridan-${k}.svg`), std(mascot(k)));
  fs.writeFileSync(path.join(out, 'buridan-head.svg'), std(headOnly({ eye: 'open', px: -2, tilt: -4 })));
}
await browser.close();
