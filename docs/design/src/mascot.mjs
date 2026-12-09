// Buridan mascot: an original donkey drawn from plain shapes (ellipses, arcs, one head path).
// All colour and line style come from CSS custom properties (--m-*), each with a fallback,
// so one drawing serves every direction and both colour modes. Poses change only parameters.

const D = {
  body: '#8f86a8', muzzle: '#e9e3f1', inner: '#d9b6c4', mane: '#4b4466', ink: '#2b2540',
  eyew: '#fbfaff', hay: '#f1c94a', straw: '#b88a14', band: '#6a4fb3', line: 'none', sw: '0',
  ground: '#00000014', bg: '#f4f1fa',
};
const v = (k) => `var(--m-${k},${D[k]})`;
const fill = (k, extra = '') => `style="fill:${v(k)};stroke:var(--m-line,${D.line});stroke-width:var(--m-sw,${D.sw});stroke-linejoin:round;stroke-linecap:round;${extra}"`;
const stroke = (k, w) => `style="fill:none;stroke:${v(k)};stroke-width:${w};stroke-linecap:round;stroke-linejoin:round"`;

function head(o = {}) {
  const { eye = 'open', px = 0, py = 0, tilt = 0, earL = -16, earR = 16, mouth = 'flat' } = o;
  const ear = (side, rot) => {
    const cx = side === 'l' ? 68 : 132;
    return `<g transform="rotate(${rot} ${cx} 86)">
      <ellipse cx="${cx}" cy="48" rx="15" ry="39" ${fill('body')}/>
      <ellipse cx="${cx}" cy="52" rx="7" ry="26" style="fill:${v('inner')};stroke:none"/></g>`;
  };
  const eyes = [78, 122].map((x) => {
    if (eye === 'happy') return `<path d="M${x - 9} 104 Q${x} 91 ${x + 9} 104" ${stroke('ink', 3.6)}/>`;
    if (eye === 'sleepy') return `<path d="M${x - 9} 98 Q${x} 108 ${x + 9} 98" ${stroke('ink', 3.6)}/>`;
    return `<circle cx="${x}" cy="100" r="9.5" style="fill:${v('eyew')};stroke:var(--m-line,${D.line});stroke-width:calc(var(--m-sw,${D.sw}) * .6)"/>
      <circle cx="${x + px}" cy="${100 + py}" r="5.4" style="fill:${v('ink')}"/>
      <circle cx="${x + px - 1.6}" cy="${100 + py - 1.8}" r="1.7" style="fill:${v('eyew')}"/>`;
  }).join('');
  const mouths = {
    flat: `<path d="M91 160 Q100 164 109 160" ${stroke('ink', 3)}/>`,
    smile: `<path d="M87 157 Q100 171 113 157" ${stroke('ink', 3.2)}/>`,
    straw: `<path d="M87 157 Q100 171 113 157" ${stroke('ink', 3.2)}/><path d="M110 160 L150 148" ${stroke('straw', 4)}/><path d="M146 146 L154 147" ${stroke('straw', 3)}/>`,
  };
  return `<g transform="rotate(${tilt} 100 150)">
    ${ear('l', earL)}${ear('r', earR)}
    <path d="M50 98 C50 66 74 56 100 56 C126 56 150 66 150 98 C150 124 140 142 130 158 C122 172 78 172 70 158 C60 142 50 124 50 98 Z" ${fill('body')}/>
    <ellipse cx="100" cy="144" rx="31" ry="25" ${fill('muzzle')}/>
    <ellipse cx="90.5" cy="146" rx="3.4" ry="5" style="fill:${v('ink')}"/><ellipse cx="109.5" cy="146" rx="3.4" ry="5" style="fill:${v('ink')}"/>
    <path d="M86 58 C86 42 94 38 100 46 C106 38 114 42 114 58 C108 52 92 52 86 58 Z" ${fill('mane')}/>
    ${eyes}${mouths[mouth]}
  </g>`;
}

function stack(cx, base, w, h, o = {}) {
  const { dashed = false } = o;
  const l = cx - w / 2, r = cx + w / 2, top = base - h;
  const body = `M${l} ${base} C${l + w * 0.03} ${top + h * 0.45} ${cx - w * 0.28} ${top} ${cx} ${top} C${cx + w * 0.28} ${top} ${r - w * 0.03} ${top + h * 0.45} ${r} ${base} Z`;
  if (dashed) {
    return `<path d="${body}" style="fill:none;stroke:var(--m-ink2,${D.body});stroke-width:3;stroke-dasharray:2 8;stroke-linecap:round;stroke-linejoin:round"/>`;
  }
  const s = [];
  for (let i = 0; i < 5; i++) {
    const x = l + w * (0.2 + i * 0.15), y = top + h * (0.42 + (i % 2) * 0.2);
    s.push(`M${x} ${y} l${6 - i} ${h * 0.2}`);
  }
  return `<path d="${body}" ${fill('hay')}/>
    <path d="${s.join(' ')}" ${stroke('straw', 3)}/>
    <path d="M${l + w * 0.12} ${base - h * 0.34} Q${cx} ${base - h * 0.22} ${r - w * 0.12} ${base - h * 0.34}" ${stroke('band', 4)}/>`;
}

const SCENE_ALT = {
  deciding: 'Donkey between two haystacks, looking from one to the other',
  result: 'Donkey happily eating from one haystack',
  empty: 'Sleepy donkey between two empty haystack outlines',
};

function scene(pose) {
  const P = {
    deciding: { h: { eye: 'open', px: -3.2, py: 0, tilt: -6, earL: -34, earR: 30, mouth: 'flat' }, L: {}, R: {} },
    result: { h: { eye: 'happy', tilt: 5, earL: -10, earR: 12, mouth: 'straw' }, L: { gone: true }, R: {} },
    empty: { h: { eye: 'sleepy', tilt: 4, earL: -78, earR: 80, mouth: 'flat' }, L: { dashed: true }, R: { dashed: true } },
  }[pose];
  const side = (cx, o, h) => (o.gone
    ? `<path d="M${cx - 30} 212 l8 -6 M${cx - 8} 212 l-3 -9 M${cx + 14} 212 l6 -8" ${stroke('straw', 3)}/>`
    : stack(cx, 212, 112, h, o));
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 360 240" role="img" aria-label="${SCENE_ALT[pose]}">
    <ellipse cx="180" cy="216" rx="150" ry="9" style="fill:${v('ground')}"/>
    ${side(66, P.L, 92)}${side(294, P.R, 92)}
    <g ${fill('body')}><rect x="156" y="186" width="16" height="28" rx="6"/><rect x="188" y="186" width="16" height="28" rx="6"/></g>
    <rect x="156" y="204" width="16" height="10" rx="4" style="fill:${v('mane')}"/><rect x="188" y="204" width="16" height="10" rx="4" style="fill:${v('mane')}"/>
    <path d="M120 214 C116 168 142 150 180 150 C218 150 244 168 240 214 Z" ${fill('body')}/>
    <ellipse cx="180" cy="198" rx="28" ry="18" style="fill:${v('muzzle')};opacity:.55"/>
    <g transform="translate(94 10) scale(.86)">${head(P.h)}</g>
  </svg>`;
}

function mark() {
  // App icon direction: head between two haystack mounds on a tile. The tile colour is --m-tile.
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" role="img" aria-label="Buridan donkey mark">
    <rect width="200" height="200" rx="44" style="fill:var(--m-tile,#2d2561)"/>
    <path d="M0 200 L0 150 C14 130 40 128 54 150 L66 200 Z" ${fill('hay')}/>
    <path d="M200 200 L200 150 C186 130 160 128 146 150 L134 200 Z" ${fill('hay')}/>
    <g transform="translate(26 22) scale(.74)">${head({ eye: 'open', px: -2.6, tilt: -4, earL: -24, earR: 24, mouth: 'flat' })}</g>
  </svg>`;
}

export function mascot(kind) {
  if (kind === 'mark') return mark();
  return scene(kind);
}

export function headOnly(opts) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" role="img" aria-label="Buridan donkey">${head(opts)}</svg>`;
}
