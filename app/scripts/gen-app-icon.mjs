// Rasterises the chosen app icon (docs/design/icon/svg/b-*.svg) to the PNGs Expo needs in app/assets/icon/.
// Usage: node app/scripts/gen-app-icon.mjs [--check]
//   (default) writes the PNGs; --check exits 1 when a committed PNG's decoded pixels differ from a fresh render.
// The comparison is on decoded pixels, not file bytes, so a change of PNG encoder settings does not trip it.
// Sources come from docs/design/icon/gen-icons.mjs (run that first when the artwork changes).
//   icon.png                    iOS light, 1024 square, opaque (also the top-level `icon`)
//   icon-dark.png, icon-tinted.png   iOS appearance variants, 1024 square, opaque
//   android-foreground.png      adaptive foreground, 432 px (108 dp at xxxhdpi), transparent
//   android-monochrome.png      themed icon mask, 432 px, transparent
// The Android background is a flat colour, read from b-android-background-yellow.svg and pinned in app.json.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = path.dirname(fileURLToPath(import.meta.url));
const svgDir = path.join(here, '../../docs/design/icon/svg');
const outDir = path.join(here, '../assets/icon');

const TARGETS = [
  { file: 'icon.png', svg: 'b-ios-light.svg', size: 1024, opaque: true },
  { file: 'icon-dark.png', svg: 'b-ios-dark.svg', size: 1024, opaque: true },
  { file: 'icon-tinted.png', svg: 'b-ios-tinted.svg', size: 1024, opaque: true },
  {
    file: 'android-foreground.png',
    svg: 'b-android-foreground-yellow.svg',
    size: 432,
    opaque: false,
  },
  { file: 'android-monochrome.png', svg: 'b-android-monochrome.svg', size: 432, opaque: false },
];

// The source SVGs colour shapes through CSS variables declared on the root style (--m-body:#...; fill:var(--m-body)).
// librsvg does not resolve them reliably, so substitute them first.
function resolveVars(svg) {
  const vars = {};
  const root = svg.match(/<svg[^>]*\sstyle="([^"]*)"/);
  for (const m of (root ? root[1] : '').matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g))
    vars[m[1]] = m[2].trim();
  return svg.replace(/var\((--[\w-]+)(?:,\s*([^)]+))?\)/g, (_, name, fallback) => {
    const v = vars[name] ?? fallback;
    if (!v) throw new Error(`unresolved CSS variable ${name}`);
    return v.trim();
  });
}

async function render({ svg, size, opaque }) {
  let text = resolveVars(fs.readFileSync(path.join(svgDir, svg), 'utf8'));
  text = text.replace(
    /<svg\b([^>]*)>/,
    (_, attrs) =>
      `<svg${attrs.replace(/\s(width|height)="[^"]*"/g, '')} width="${size}" height="${size}">`,
  );
  let img = sharp(Buffer.from(text), { density: 72 }).resize(size, size);
  if (opaque) img = img.flatten({ background: '#ffffff' }).removeAlpha();
  const png = await img.png({ compressionLevel: 9 }).toBuffer();
  return png;
}

async function pixels(png) {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  return { hash: crypto.createHash('sha256').update(data).digest('hex'), info };
}

const check = process.argv.includes('--check');
let stale = 0;
fs.mkdirSync(outDir, { recursive: true });
for (const t of TARGETS) {
  const fresh = await render(t);
  const dest = path.join(outDir, t.file);
  if (check) {
    const same =
      fs.existsSync(dest) &&
      (await pixels(fresh)).hash === (await pixels(fs.readFileSync(dest))).hash;
    if (!same) {
      console.error(`stale: app/assets/icon/${t.file}`);
      stale++;
    }
  } else {
    fs.writeFileSync(dest, fresh);
    console.log(`wrote app/assets/icon/${t.file}`);
  }
}
if (check && stale) {
  console.error('Run: node app/scripts/gen-app-icon.mjs');
  process.exit(1);
}
