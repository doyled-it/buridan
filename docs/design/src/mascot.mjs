// Buridan mascot "Buri": an original donkey in profile, drawn from plain shapes (ellipses and a few
// paths). Colour and line style come from CSS custom properties (--m-*) with fallbacks, so one drawing
// serves every direction and mode. Poses change parameters only. Revised after review round 1: a
// side view with a long face, a dark nose on a pale muzzle, long ears and a mane along the neck, so it
// cannot be read as a rabbit; and a separate simplified mark for 20 to 32 px.

const D = {
  body: '#8c7f73', muzzle: '#e6ddcf', inner: '#e0b7ae', mane: '#3a312a', ink: '#2a231e', nose: '#3a312a',
  eyew: '#fdfbf6', hay: '#f1c94a', straw: '#b88a14', band: '#3a4f86', line: 'none', sw: '0',
  ground: '#00000014', tile: '#26325e',
};
const v = (k) => `var(--m-${k},${D[k]})`;
const fill = (k, extra = '') => `style="fill:${v(k)};stroke:var(--m-line,${D.line});stroke-width:var(--m-sw,${D.sw});stroke-linejoin:round;stroke-linecap:round;${extra}"`;
const stroke = (k, w) => `style="fill:none;stroke:${v(k)};stroke-width:${w};stroke-linecap:round;stroke-linejoin:round"`;

// Head facing left, joint (neck top) at (150,110). rot: degrees, negative lowers the nose.
function head(o = {}) {
  const { rot = 0, eye = 'open', look = 0, earN = -10, earF = 14, mouth = 'closed', simple = false } = o;
  const far = `<g transform="rotate(${earF} 156 88)" style="opacity:.9"><ellipse cx="160" cy="52" rx="11" ry="36" ${fill('body')}/>${simple ? '' : `<ellipse cx="160" cy="56" rx="5" ry="26" style="fill:${v('inner')};stroke:none"/>`}</g>`;
  const near = `<g transform="rotate(${earN} 150 88)"><ellipse cx="148" cy="48" rx="13" ry="40" ${fill('body')}/><ellipse cx="148" cy="52" rx="6.5" ry="29" style="fill:${v('inner')};stroke:none"/></g>`;
  const skull = `<path d="M158 84 C144 78 128 86 114 102 C102 110 90 116 86 126 C84 138 92 146 106 144 C120 142 132 138 142 128 C154 118 162 104 162 92 Z" ${fill('body')}/>`;
  const muz = `<ellipse cx="101" cy="134" rx="20" ry="13" transform="rotate(-12 101 134)" ${fill('muzzle')}/>
    <ellipse cx="91" cy="132" rx="${simple ? 10.5 : 9}" ry="${simple ? 9.5 : 8}" ${fill('nose')}/>
    ${simple ? '' : `<ellipse cx="88.5" cy="130.5" rx="1.8" ry="2.6" style="fill:${v('muzzle')};opacity:.55"/>`}`;
  const lip = mouth === 'straw'
    ? `<path d="M98 145 Q106 146 114 142" ${stroke('ink', 2.6)}/><path d="M92 146 L62 160" ${stroke('straw', 3.4)}/><path d="M66 158 L58 158" ${stroke('straw', 2.6)}/>`
    : `<path d="M98 144 Q106 146 114 142" ${stroke('ink', simple ? 3.4 : 2.6)}/>`;
  let eyeSvg;
  if (eye === 'happy') eyeSvg = `<path d="M121 103 Q129 94 137 103" ${stroke('ink', 3.2)}/>`;
  else if (eye === 'sleepy') eyeSvg = `<path d="M121 98 Q129 106 137 98" ${stroke('ink', 3.2)}/>`;
  else {
    eyeSvg = `${simple ? '' : `<ellipse cx="129" cy="100" rx="10" ry="9" style="fill:${v('muzzle')};stroke:none"/>`}
      <circle cx="${129 + look}" cy="100" r="${simple ? 6.2 : 4.6}" style="fill:${v('ink')}"/>
      ${simple ? '' : `<circle cx="${127.6 + look}" cy="98.4" r="1.5" style="fill:${v('eyew')}"/>`}`;
  }
  const tuft = `<path d="M152 82 L146 68 L156 74 L158 62 L164 78 Z" ${fill('mane')}/>`;
  return `<g transform="rotate(${rot} 150 110)">${far}${skull}${muz}${lip}${eyeSvg}${near}${tuft}</g>`;
}

// The mane is one continuous shape from the forelock tuft down the neck to the back. With the head
// level the tuft already touches the neck mane. With the nose lowered (rot below -5) the head turns
// about (150,110), the tuft swings away and the head and neck leave a notch between them, so the mane
// grows a bridge: a toothed strip from the tuft's right end to the neck mane's first tooth, closed
// under the notch so no background shows through. Drawn before the head, so the head covers the part
// of the strip that lies inside it.
function maneBridge(rot) {
  const a = (rot * Math.PI) / 180;
  const at = (x, y) => {
    const dx = x - 150, dy = y - 110;
    return [150 + dx * Math.cos(a) - dy * Math.sin(a), 110 + dx * Math.sin(a) + dy * Math.cos(a)];
  };
  const f = (n) => Math.round(n * 10) / 10;
  const pt = ([x, y]) => `${f(x)} ${f(y)}`;
  const tip = at(164, 78), base = at(156, 88), b = [160, 84];
  const d = [b[0] - tip[0], b[1] - tip[1]];
  const along = (t, dy) => [tip[0] + d[0] * t, tip[1] + d[1] * t + dy];
  return {
    start: `M ${pt(base)} L ${pt(tip)} L ${pt(along(0.3, -7))} L ${pt(along(0.5, 4))} L ${pt(along(0.72, -6))} L 160 84`,
    close: 'L 153 92 Z',
  };
}

function neckAndMane(rot = 0) {
  const bridge = rot < -5 ? maneBridge(rot) : null;
  const mane = `${bridge ? bridge.start : 'M160 84'} L166 74 L166 88 L175 82 L173 96 L183 92 L181 106 L191 104 L189 118 L199 118 L197 132 L192 130 C182 122 170 108 160 84 ${bridge ? bridge.close : 'Z'}`;
  return `<path d="M130 176 C124 146 126 122 136 102 L162 86 C172 108 184 124 198 134 L194 182 Z" ${fill('body')}/>
    <path d="${mane}" ${fill('mane')}/>`;
}

function bodyAndLegs() {
  const leg = (x, far) => `<rect x="${x}" y="186" width="14" height="28" rx="6" ${fill('body', far ? 'opacity:.8' : '')}/><rect x="${x}" y="205" width="14" height="9" rx="4" style="fill:${v('mane')}"/>`;
  return `${leg(222, true)}${leg(160, true)}
    <path d="M254 150 C268 158 270 182 263 198" ${stroke('mane', 5)}/><ellipse cx="263" cy="201" rx="5.5" ry="9" style="fill:${v('mane')}"/>
    <path d="M130 164 C128 142 150 134 192 134 C236 134 258 144 258 170 C258 192 248 200 238 200 L150 200 C138 200 131 186 130 164 Z" ${fill('body')}/>
    <ellipse cx="190" cy="190" rx="44" ry="9" style="fill:${v('muzzle')};opacity:.5"/>
    ${leg(238, false)}${leg(144, false)}`;
}

function stack(cx, base, w, h, o = {}) {
  const l = cx - w / 2, r = cx + w / 2, top = base - h;
  const body = `M${l} ${base} C${l + w * 0.03} ${top + h * 0.45} ${cx - w * 0.28} ${top} ${cx} ${top} C${cx + w * 0.28} ${top} ${r - w * 0.03} ${top + h * 0.45} ${r} ${base} Z`;
  if (o.dashed) return `<path d="${body}" style="fill:none;stroke:var(--m-ink2,#8a8078);stroke-width:3;stroke-dasharray:2 8;stroke-linecap:round;stroke-linejoin:round"/>`;
  const s = [];
  for (let i = 0; i < 5; i++) { const x = l + w * (0.2 + i * 0.15), y = top + h * (0.42 + (i % 2) * 0.2); s.push(`M${x} ${y} l${6 - i} ${h * 0.2}`); }
  return `<path d="${body}" ${fill('hay')}/><path d="${s.join(' ')}" ${stroke('straw', 3)}/>
    <path d="M${l + w * 0.12} ${base - h * 0.34} Q${cx} ${base - h * 0.22} ${r - w * 0.12} ${base - h * 0.34}" ${stroke('band', 4)}/>`;
}

const ALT = {
  deciding: 'Donkey standing between two haystacks, looking at the left one with one ear turned to the other',
  result: 'Donkey happily eating from the right haystack, the left one gone',
  empty: 'Sleepy donkey with its head low between two empty haystack outlines',
};

function scene(pose) {
  const P = {
    deciding: { h: { rot: 4, eye: 'open', look: -2.6, earN: -14, earF: 34 }, flip: false, L: {}, R: {} },
    result: { h: { rot: -30, eye: 'happy', earN: 4, earF: 22, mouth: 'straw' }, flip: true, L: { gone: true }, R: {} },
    empty: { h: { rot: -38, eye: 'sleepy', earN: -52, earF: -36 }, flip: false, L: { dashed: true }, R: { dashed: true } },
  }[pose];
  const side = (cx, o) => (o.gone
    ? `<path d="M${cx - 30} 212 l8 -6 M${cx - 8} 212 l-3 -9 M${cx + 14} 212 l6 -8" ${stroke('straw', 3)}/>`
    : stack(cx, 212, 84, 90, o));
  const dx = pose === 'result' ? 8 : 0;
  const donkey = `<g transform="${P.flip ? 'translate(360 0) scale(-1 1) ' : ''}translate(${dx} 0)">${bodyAndLegs()}${neckAndMane(P.h.rot ?? 0)}<g transform="translate(0 0)">${head(P.h)}</g></g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 240" role="img" aria-label="${ALT[pose]}">
    <ellipse cx="180" cy="216" rx="160" ry="8" style="fill:${v('ground')}"/>
    ${side(44, P.L)}${side(316, P.R)}${donkey}</svg>`;
}

// Mark for 20 to 32 px: tile, two mounds, one big simple head. Not a scaled copy of the full head.
function mark() {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" role="img" aria-label="Buridan donkey mark">
    <defs><clipPath id="mk"><rect width="200" height="200" rx="44"/></clipPath></defs>
    <g clip-path="url(#mk)">
      <rect width="200" height="200" style="fill:var(--m-tile,${D.tile})"/>
      <path d="M-4 204 L-4 176 C4 162 26 162 38 178 L46 204 Z" ${fill('hay')}/>
      <path d="M204 204 L204 176 C196 162 174 162 162 178 L154 204 Z" ${fill('hay')}/>
      <g transform="translate(-49 0) scale(1.15)">
        <path d="M134 108 L162 90 C172 112 186 130 200 138 L200 200 L128 200 Z" ${fill('body')}/>
        <path d="M160 86 L168 76 L168 90 L178 84 L176 100 L188 96 L186 112 L198 110 L198 130 C182 124 168 108 160 86 Z" ${fill('mane')}/>
        ${head({ simple: true, eye: 'open', look: -1.5, earN: -8, earF: 20 })}
      </g>
    </g></svg>`;
}

export function mascot(kind) { return kind === 'mark' ? mark() : scene(kind); }

// Head and neck only (profile), for margin notes and stickers.
export function headOnly(opts = {}) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="60 0 160 200" role="img" aria-label="Buridan donkey">
    ${neckAndMane(opts.rot ?? 0)}${head(opts)}</svg>`;
}
