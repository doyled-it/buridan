// Builders for platform chrome stand-ins and small shared parts. Approximations of native chrome.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mascot, headOnly } from './mascot.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const iconCache = {};
export function icon(name, cls = '') {
  if (!iconCache[name]) {
    const raw = fs.readFileSync(path.join(here, 'icons', `${name}.svg`), 'utf8');
    // Lucide (ISC): keep paths, drop fixed size so CSS controls it
    iconCache[name] = raw.replace(/<!--[\s\S]*?-->/g, '').replace(/ width="24"| height="24"/g, '').replace('<svg', '<svg aria-hidden="true"');
  }
  return iconCache[name].replace('<svg', `<svg class="ic ${cls}"`);
}

const attrs = (s) => Object.fromEntries([...s.matchAll(/(\w+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
const av = (who, cls = '') => `<span class="av ${who} ${cls}" role="img" aria-label="${who === 'p1' ? 'Alex' : 'Sam'}">${who === 'p1' ? 'A' : 'S'}</span>`;
export const avatar = av;

export function status(platform) {
  const bars = '<span class="sig"><i style="height:4px"></i><i style="height:7px"></i><i style="height:10px"></i><i style="height:12px"></i></span>';
  const right = `<span class="right">${bars}${icon('wifi')}<span class="batt"></span></span>`;
  if (platform === 'ios') return `<div class="status"><span>7:42</span><span class="island"></span>${right.replace('class="ic ', 'style="width:17px;height:17px" class="ic ')}</div>`;
  return `<div class="status"><span>7:42</span><span class="punch"></span>${right.replace('class="ic ', 'style="width:16px;height:16px" class="ic ')}</div>`;
}

function iosBtn(token) {
  if (token === 'close') return `<span class="gbtn round glass" role="button" aria-label="Close">${icon('x')}</span>`;
  if (token === 'back') return `<span class="gbtn round glass" role="button" aria-label="Back">${icon('chevron-left')}</span>`;
  if (token === 'plus') return `<span class="gbtn round glass" role="button" aria-label="Add idea">${icon('plus')}</span>`;
  if (token === 'avatars') return `<span class="gbtn glass avatar-btn" style="padding:0 8px;gap:0" role="button" aria-label="Alex and Sam, settings">${av('p1', 'sm')}<span style="margin-left:-6px">${av('p2', 'sm')}</span></span>`;
  if (token === 'save') return `<span class="gbtn tinted" role="button">Save</span>`;
  if (token.startsWith('text:')) return `<span class="gbtn glass" role="button">${token.slice(5)}</span>`;
  return '';
}
function mdBtn(token) {
  if (token === 'close') return `<span class="md-ib" role="button" aria-label="Close">${icon('x')}</span>`;
  if (token === 'back') return `<span class="md-ib" role="button" aria-label="Back">${icon('arrow-left')}</span>`;
  if (token === 'avatars') return `<span class="md-ib" style="width:auto;padding:0 8px;border-radius:24px" role="button" aria-label="Alex and Sam, settings">${av('p1', 'sm')}<span style="margin-left:-6px">${av('p2', 'sm')}</span></span>`;
  if (token === 'save') return `<span class="md-tbtn filled" role="button">Save</span>`;
  if (token.startsWith('text:')) return `<span class="md-tbtn" role="button">${token.slice(5)}</span>`;
  return '';
}

export function nav(platform, a) {
  const lead = a.lead && a.lead !== 'none' ? a.lead : '';
  const trail = (a.trail || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (platform === 'ios') {
    const bar = `<div class="ios-nav"><div class="grp">${lead ? iosBtn(lead) : ''}</div>${a.large ? '' : `<div class="ios-title-inline">${a.title}</div>`}<div class="grp">${trail.map(iosBtn).join('')}</div></div>`;
    return bar + (a.large ? `<h1 class="ios-large" style="margin:0">${a.title}</h1>` : '');
  }
  const trailMd = trail.filter((t) => t !== 'plus');
  return `<div class="md-top">${lead ? `<span class="lead">${mdBtn(lead)}</span>` : ''}<div class="title">${a.title}</div>${trailMd.map(mdBtn).join('')}</div>`;
}

const TABS = [['tonight', 'Tonight', 'moon'], ['ideas', 'Ideas', 'lightbulb'], ['history', 'History', 'history']];
export function tabs(platform, a) {
  if (platform === 'ios') {
    return `${a.fade ? '<div class="edge-fade"></div>' : ''}<nav class="ios-tabs" aria-label="Main"><div class="capsule glass">${TABS.map(([id, label, ic]) => `<span class="tab ${a.active === id ? 'on' : ''}">${icon(ic)}${label}</span>`).join('')}</div><span class="sbtn glass" role="button" aria-label="Search">${icon('search')}</span></nav><div class="homebar"></div>`;
  }
  const fab = a.fab ? `<span class="md-fab" role="button">${icon('plus')}Add idea</span>` : '';
  return `${fab}<nav class="md-nav" aria-label="Main"><div class="items">${TABS.map(([id, label, ic]) => `<span class="item ${a.active === id ? 'on' : ''}"><span class="pill">${icon(ic)}</span>${label}</span>`).join('')}</div><div class="handle"></div></nav>`;
}
export function homebar(platform) {
  return platform === 'ios' ? '<div class="homebar"></div>' : '<div class="md-nav" style="height:24px;background:transparent"><div class="handle" style="bottom:10px"></div></div>';
}

export function fill(tpl, ctx) {
  const { platform, variant = '' } = ctx;
  let s = tpl;
  s = s.replace(/\{\{#(ios|android)\}\}([\s\S]*?)\{\{\/\1\}\}/g, (_, p, body) => (p === platform ? body : ''));
  s = s.replace(/\{\{#v:(\w+)\}\}([\s\S]*?)\{\{\/v\}\}/g, (_, v, body) => (v === variant ? body : ''));
  s = s.replace(/\{\{#nv:(\w+)\}\}([\s\S]*?)\{\{\/nv\}\}/g, (_, v, body) => (v !== variant ? body : ''));
  s = s.replace(/\{\{status\}\}/g, () => status(platform));
  s = s.replace(/\{\{nav ([^}]*)\}\}/g, (_, a) => nav(platform, attrs(a)));
  s = s.replace(/\{\{tabs ([^}]*)\}\}/g, (_, a) => tabs(platform, attrs(a)));
  s = s.replace(/\{\{homebar\}\}/g, () => homebar(platform));
  s = s.replace(/\{\{icon:([\w-]+)(?: ([\w-]+))?\}\}/g, (_, n, c) => icon(n, c || ''));
  s = s.replace(/\{\{mascot:(\w+)\}\}/g, (_, k) => mascot(k));
  s = s.replace(/\{\{head:(\w+)\}\}/g, (_, k) => headOnly({
    deciding: { eye: 'open', px: -3, tilt: -6, earL: -30, earR: 26 },
    result: { eye: 'happy', tilt: 5, mouth: 'smile' },
  }[k]));
  s = s.replace(/\{\{av:(p1|p2)(?: (\w+))?\}\}/g, (_, w, c) => av(w, c || ''));
  s = s.replace(/\{\{strike\}\}/g, '<span class="strike" aria-hidden="true"><svg viewBox="0 0 300 44" preserveAspectRatio="none"><path d="M4 30 C70 24 150 16 296 10" stroke-width="4"/><path d="M10 38 C90 32 170 26 288 20" stroke-width="2" opacity=".8"/></svg></span>');
  return s;
}
