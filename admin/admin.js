// Site admin for Maja Pavić's portfolio.
//
// A static page: there is no server and no secret in this code. Everything it changes goes to the
// site's GitHub repository through GitHub's API as one commit per "Publish", signed in with an
// access key (a GitHub token limited to this one repository). The key is kept in this browser only,
// encrypted with a password; the password unlocks it for the open tab and is never stored.
// After a commit, the GitHub Action in .github/workflows/deploy.yml rebuilds and publishes the site.
'use strict';
(() => {

// ---------- settings ----------

const CFG = {
  owner: 'nirtusbro',
  repo: 'majasajt',
  branch: 'main',
  projectsPath: 'data/projects.json',
  sitePath: 'data/site.json',
  cvPath: 'maja-pavic-cv-2026.pdf',   // build.js links to the same file
  maxImageW: 2664,       // px; wider pictures are scaled down in the browser
  smallW: 800,           // px; the extra version phones download
  quality: 0.86,
  keepWebpUnderMB: 1,    // a WebP already small enough is uploaded untouched
  maxSvgMB: 1,
  maxPdfMB: 15,
};

// On localhost, "?mock" points the page at a stand-in API (used for testing without GitHub).
const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
const MOCK = LOCAL && new URLSearchParams(location.search).has('mock');
const API = MOCK ? location.origin + '/__gh' : 'https://api.github.com';
const REPO = `/repos/${CFG.owner}/${CFG.repo}`;
const RAW = `https://raw.githubusercontent.com/${CFG.owner}/${CFG.repo}/${CFG.branch}/`;
// Named after this site: other sites under the same github.io address share this browser storage.
const STORE_KEY = 'majasajt-admin-key-v1';
const ROW_W = 1504, GAP = 12;     // width of the page's content and the gap between pictures, in px
const MAX_COLS = 4;

// ---------- state ----------

let token = null;            // the access key, in memory only while unlocked
let base = null;             // what GitHub has: { head, treeSha, files: Map(path → sha), projectsRaw, siteRaw, projectsText, siteText }
let projects = [];           // working copy of data/projects.json
let site = {};               // working copy of data/site.json
const pending = new Map();   // repo path → { blob, url, kind, file }: files added here, not uploaded yet
const recent = new Map();    // repo path → object URL of files published in this session (the live site lags a minute)
const NEW = Symbol('new');   // marks a project that is not on GitHub yet
const SLUG_SET = Symbol('slugSet'); // the address of a new project was typed by hand: stop following the name
const CARD_SET = Symbol('cardSet'); // the same for its card title
let view = { name: 'list' };
let deploy = null;           // { sha, state: 'building' | 'live' | 'failed' | 'unknown', url }
let drag = null;             // what is being dragged: { kind: 'card', index } | { kind: 'item', ri, ci, li, ii }
let publishing = false;

const $app = document.getElementById('app');

// ---------- small helpers ----------

// h('div', { class: 'x', onclick: fn, style: { aspectRatio: '1/2', '--cols': 2 } }, child, 'text', [more])
// Styles go through the CSSOM, never a style="" attribute, so the page's Content-Security-Policy holds.
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') {
      for (const [p, val] of Object.entries(v)) {
        if (val == null) continue;
        if (p.startsWith('--')) el.style.setProperty(p, String(val)); else el.style[p] = val;
      }
    } else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else if (typeof v === 'boolean' && k in el) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat(Infinity)) {
    if (kid == null || kid === false) continue;
    el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mb = (bytes) => (bytes / 1048576).toFixed(1) + ' MB';
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function slugify(s) {
  return String(s).normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'dj').replace(/Đ/g, 'Dj').replace(/ß/g, 'ss')
    .toLowerCase().replace(/&/g, ' and ').replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
}
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const rand = () => Math.random().toString(36).slice(2, 7).padEnd(5, '0');
const paragraphs = (text) => text.split(/\n[ \t]*\n+/).map((s) => s.trim()).filter(Boolean);

// ---------- the access key at rest ----------
// AES-GCM with a key derived from the password (PBKDF2-SHA256, 600k rounds). Only the encrypted
// form is written to localStorage; a wrong password simply fails to decrypt.

const enc = new TextEncoder(), dec = new TextDecoder();
const toB64 = (buf) => { let s = ''; for (const b of new Uint8Array(buf)) s += String.fromCharCode(b); return btoa(s); };
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

async function deriveKey(password, salt, rounds) {
  const material = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: rounds, hash: 'SHA-256' },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function sealKey(tok, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const rounds = 600000;
  const key = await deriveKey(password, salt, rounds);
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(tok));
  return { v: 1, rounds, salt: toB64(salt), iv: toB64(iv), data: toB64(data) };
}
async function openKey(box, password) {
  try {
    const key = await deriveKey(password, fromB64(box.salt), box.rounds);
    return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(box.iv) }, key, fromB64(box.data)));
  } catch (e) { throw new Error('That password is not right.'); }
}
function storedKey() {
  try { const box = JSON.parse(localStorage.getItem(STORE_KEY)); return box && box.v === 1 && box.data ? box : null; }
  catch (e) { return null; }
}

// ---------- GitHub API ----------

class ApiError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
function explain(status, msg) {
  if (status === 401) return 'GitHub did not accept the access key. It may have expired or been revoked; ask for a new one.';
  if (status === 403 && /rate limit|abuse|secondary/i.test(msg)) return 'GitHub is asking to slow down. Wait a minute and try again.';
  if (status === 403) return 'The access key is not allowed to do this.';
  if (status === 404) return 'GitHub could not find the site\'s repository with this access key.';
  if (status >= 500) return 'GitHub is having trouble right now. Try again in a minute.';
  return msg || `GitHub answered with an error (${status}).`;
}
async function gh(path, opt = {}) {
  const headers = { Accept: opt.raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json' };
  const tok = opt.anon ? null : (opt.token || token);
  if (tok) headers.Authorization = 'Bearer ' + tok;
  let body;
  if (opt.body) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(opt.body); }
  let res;
  try { res = await fetch(API + path, { method: opt.method || 'GET', headers, body, cache: 'no-store' }); }
  catch (e) { throw new ApiError(0, 'Could not reach GitHub. Check the internet connection and try again.'); }
  if (!res.ok) {
    let msg = '';
    try { msg = (await res.json()).message || ''; } catch (e) { /* no body */ }
    throw new ApiError(res.status, explain(res.status, msg));
  }
  if (opt.raw) return res.text();
  return res.status === 204 ? null : res.json();
}

async function fetchRepo() {
  const ref = await gh(`${REPO}/git/ref/heads/${CFG.branch}`);
  const head = ref.object.sha;
  const commit = await gh(`${REPO}/git/commits/${head}`);
  const tree = await gh(`${REPO}/git/trees/${commit.tree.sha}?recursive=1`);
  const files = new Map(tree.tree.filter((t) => t.type === 'blob').map((t) => [t.path, t.sha]));
  const [projectsRaw, siteRaw] = await Promise.all([
    gh(`${REPO}/contents/${CFG.projectsPath}?ref=${head}`, { raw: true }),
    gh(`${REPO}/contents/${CFG.sitePath}?ref=${head}`, { raw: true }),
  ]);
  const parsedProjects = JSON.parse(projectsRaw), parsedSite = JSON.parse(siteRaw);
  if (!Array.isArray(parsedProjects)) throw new Error('The project list on GitHub is not in the expected format.');
  return {
    head, treeSha: commit.tree.sha, files, projectsRaw, siteRaw,
    projectsText: projectsJson(parsedProjects), siteText: siteJson(parsedSite),
  };
}
function setBase(fresh) {
  base = fresh;
  base.bySlug = new Map(JSON.parse(base.projectsRaw).map((p) => [p.slug, p]));
}
async function loadRepo() {
  setBase(await fetchRepo());
  projects = JSON.parse(base.projectsRaw);
  site = JSON.parse(base.siteRaw);
}

// A key is only worth saving if it can write: creating a loose blob proves "Contents: write"
// without changing anything on the site (an unreferenced blob is never part of the repository's files).
async function verifyKey(tok) {
  await gh(REPO, { token: tok });
  try {
    await gh(`${REPO}/git/blobs`, { token: tok, method: 'POST', body: { content: 'site admin access check', encoding: 'utf-8' } });
  } catch (e) {
    if (e.status === 403 || e.status === 404) throw new Error('This access key can read the site but cannot change it. It needs "Contents: Read and write" for the site\'s repository.');
    throw e;
  }
}

// ---------- data: files a project refers to ----------

// A gallery row is one picture, or { columns: [{ w, lines: [picture | [picture, picture]] }] }.
const rowItems = (row) => (row.columns ? row.columns.flatMap((c) => c.lines.flat()) : [row]);
const allItems = (p) => (p.gallery || []).flatMap(rowItems);

// Every picture the site points at.
function referenced(list, s) {
  const set = new Set();
  const add = (it) => { if (it) for (const k of ['src', 'small']) if (it[k]) set.add(it[k]); };
  for (const p of list) { add(p.titleArt); add(p.hero); allItems(p).forEach(add); }
  add(s.idCard);
  return set;
}

const pathFor = (slug, file) => `img/${slug || 'untitled'}-${file}`;
const stem = (name) => slugify(name.replace(/\.[^.]+$/, '')).slice(0, 40) || 'picture';
function addPending(kind, slug, file, blob) {
  const path = kind === 'fixed' ? file : pathFor(slug, file);
  const old = pending.get(path);
  if (old) URL.revokeObjectURL(old.url);
  pending.set(path, { blob, url: URL.createObjectURL(blob), kind, file });
  return path;
}
// A new project's address can still change after files were added: move its files to the final names.
function rehome(p) {
  for (const it of [p.titleArt, p.hero, ...allItems(p)]) {
    if (!it) continue;
    for (const key of ['src', 'small']) {
      const entry = it[key] && pending.get(it[key]);
      if (!entry || entry.kind === 'fixed') continue;
      const want = pathFor(p.slug, entry.file);
      if (want === it[key]) continue;
      pending.delete(it[key]); pending.set(want, entry); it[key] = want;
    }
  }
}

// ---------- data: text of the files ----------

const CANON = ['slug', 'title', 'cardTitle', 'cardAccent', 'discipline', 'size', 'services', 'cardServices', 'industry', 'year',
  'description', 'titleArt', 'text', 'hero', 'focus', 'gallery'];
function clean(p) {
  const o = {};
  for (const k of CANON) if (p[k] !== undefined && p[k] !== null) o[k] = p[k];
  for (const k of Object.keys(p)) if (!(k in o) && p[k] != null) o[k] = p[k];
  return o;
}
const projectsJson = (list) => JSON.stringify(list.map(clean), null, 1) + '\n';
const siteJson = (s) => JSON.stringify(s, null, 2) + '\n';
// A project without its place in the home page layout, which changes when its neighbours move.
const contentOf = (p) => JSON.stringify({ ...clean(p), size: null });
const fixedPending = () => [...pending.entries()].filter(([, e]) => e.kind === 'fixed');
function isDirty() {
  return !!base && (projectsJson(projects) !== base.projectsText || siteJson(site) !== base.siteText || fixedPending().length > 0);
}

// ---------- data: rows of the home page ----------
// The home page is made of full rows: wide + narrow, narrow + wide, or three equal cards. Sizes belong
// to places, not to projects, so moving, adding or deleting a project never leaves a hole.

const SHAPES = { ws: ['wide', 'slim'], sw: ['slim', 'wide'], ttt: ['third', 'third', 'third'], w: ['wide'] };
function homeShapes(list) {
  const out = [];
  for (let i = 0; i < list.length;) {
    if (list[i].size === 'third' && i + 2 < list.length) { out.push('ttt'); i += 3; }
    else if (i + 1 < list.length) { out.push(list[i].size === 'slim' ? 'sw' : 'ws'); i += 2; }
    else { out.push('w'); i++; }
  }
  return out;
}
function applyShapes(shapes) {
  shapes.flatMap((s) => SHAPES[s]).forEach((size, i) => { projects[i].size = size; });
}
function shapesPlusOne(shapes) {
  const s = shapes.slice(), one = s.indexOf('w'), three = s.lastIndexOf('ttt');
  if (one >= 0) s[one] = 'ws';
  else if (three >= 0) s.splice(three, 1, 'ws', 'sw');
  else if (s.length) s[s.length - 1] = 'ttt';
  else s.push('w');
  return s;
}
function shapesMinusOne(shapes) {
  const s = shapes.slice(), one = s.indexOf('w'), three = s.lastIndexOf('ttt');
  if (one >= 0) s.splice(one, 1);
  else if (three >= 0) s[three] = 'ws';
  else if (s.length > 1) s.splice(-2, 2, 'ttt');
  else s[0] = 'w';
  return s;
}

// ---------- data: gallery rows ----------
// The editor works on rows of { cols: [{ w, lines: [[picture], [picture, picture]] }] } and writes the
// shortest form back. Column widths are worked out so that all columns of a row end at the same height.

const ratioOf = (it) => (it.crop ? it.crop[0] / it.crop[1] : it.w / it.h);

function getRows(p) {
  return (p.gallery || []).map((row) => (row.columns
    ? { cols: row.columns.map((c) => ({ w: c.w, lines: c.lines.map((l) => (Array.isArray(l) ? l.slice() : [l])) })) }
    : { cols: [{ lines: [[row]] }] }));
}
function setRows(p, rows) {
  p.gallery = rows.map((r) => (r.cols.length === 1 ? r.cols[0].lines[0][0] : {
    columns: r.cols.map((c) => ({ ...(c.w ? { w: c.w } : {}), lines: c.lines.map((l) => (l.length === 1 ? l[0] : l)) })),
  }));
}
function fitRow(row) {
  const n = row.cols.length;
  row.cols.forEach((c) => { delete c.w; });
  if (n < 2) return;
  // A column that is w wide is k*w + c tall.
  const parts = row.cols.map(({ lines: ls }) => {
    let k = 0, c = GAP * (ls.length - 1);
    for (const l of ls) {
      const sum = l.reduce((s, it) => s + ratioOf(it), 0);
      k += 1 / sum; c -= GAP * (l.length - 1) / sum;
    }
    return { k, c };
  });
  const free = ROW_W - GAP * (n - 1);
  const height = (free + parts.reduce((s, q) => s + q.c / q.k, 0)) / parts.reduce((s, q) => s + 1 / q.k, 0);
  const widths = parts.map((q) => (height - q.c) / q.k);
  // Columns under 250px wrap (see .col in style.css); nearly equal ones need no numbers.
  if (Math.min(...widths) < 260 || Math.max(...widths) / Math.min(...widths) < 1.02) return;
  row.cols.forEach((c, i) => { c.w = Math.round(widths[i]); });
}
// Drops what became empty (null = a picture taken away), turns a one-column row into full-width
// rows, and refits the rows in `touched`.
function tidyRows(rows, touched) {
  const out = [];
  for (const row of rows) {
    row.cols = row.cols.map((c) => ({ ...c, lines: c.lines.map((l) => l.filter(Boolean)).filter((l) => l.length) })).filter((c) => c.lines.length);
    if (!row.cols.length) continue;
    if (row.cols.length > 1) { if (touched.has(row)) fitRow(row); out.push(row); continue; }
    for (const l of row.cols[0].lines) {
      if (l.length === 1) { if (touched.has(row)) delete l[0].crop; out.push({ cols: [{ lines: [l] }] }); }
      else { const r = { cols: l.map((it) => ({ lines: [[it]] })) }; fitRow(r); out.push(r); }
    }
  }
  return out;
}
// where: { newRowAt } · { ri, newColAt } · { ri, ci, li, ii, side: 'top' | 'bottom' | 'left' | 'right' }
// Returns the row the pictures went into (null for rows of their own).
function placeItems(rows, items, where) {
  if (where.ri == null || !rows[where.ri]) {
    const at = where.newRowAt != null ? Math.min(where.newRowAt, rows.length) : rows.length;
    rows.splice(at, 0, ...items.map((it) => { delete it.crop; return { cols: [{ lines: [[it]] }] }; }));
    return null;
  }
  const row = rows[where.ri];
  const col = where.ci != null ? row.cols[where.ci] : null;
  if (!col) {
    const live = row.cols.filter((c) => c.lines.flat().some(Boolean)).length;
    const room = Math.max(1, MAX_COLS - live);
    const cols = items.slice(0, room).map((it) => ({ lines: [[it]] }));
    items.slice(room).forEach((it) => cols[cols.length - 1].lines.push([it]));
    row.cols.splice(where.newColAt != null ? where.newColAt : row.cols.length, 0, ...cols);
    return row;
  }
  const line = col.lines[where.li];
  if (line && (where.side === 'left' || where.side === 'right') && items.length === 1 && line.filter(Boolean).length < 2) {
    line.splice(where.ii + (where.side === 'right' ? 1 : 0), 0, items[0]);
  } else {
    col.lines.splice(where.li + (where.side === 'top' || where.side === 'left' ? 0 : 1), 0, ...items.map((it) => [it]));
  }
  return row;
}

// ---------- preparing files in the browser ----------

function decodeImage(file) {
  const viaTag = () => new Promise((resolve, reject) => {
    const img = new Image(), url = URL.createObjectURL(file);
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`"${file.name}" could not be read as an image.`)); };
    img.src = url;
  });
  if (!window.createImageBitmap) return viaTag();
  return createImageBitmap(file).catch(viaTag);
}

const isSvg = (file) => file.type === 'image/svg+xml';

// → { blob, w, h, ext, small }. Pictures become WebP, at most maxW wide, with a second version for
// phones. Browsers that cannot write WebP (Safari) get JPG, or PNG where transparency has to stay.
async function prepareImage(file, { maxW = CFG.maxImageW, small = true, keepAlpha = false } = {}) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error(`"${file.name}" is not a JPG, PNG or WebP image.`);
  }
  const src = await decodeImage(file);
  const sw = src.width, sh = src.height;
  if (!sw || !sh) throw new Error(`"${file.name}" could not be read as an image.`);
  const draw = async (w, hgt) => {
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = hgt;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, w, hgt);
    const save = (type) => new Promise((resolve) => canvas.toBlob(resolve, type, CFG.quality));
    let blob = await save('image/webp');
    if (blob && blob.type !== 'image/webp' && !(keepAlpha && file.type !== 'image/jpeg')) {
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, hgt);
      blob = await save('image/jpeg');
    }
    if (!blob) throw new Error(`"${file.name}" could not be converted.`);
    return blob;
  };
  const w = Math.min(sw, maxW), hgt = Math.max(1, Math.round(sh * w / sw));
  const untouched = w === sw && file.type === 'image/webp' && file.size <= CFG.keepWebpUnderMB * 1048576;
  const out = { blob: untouched ? file : await draw(w, hgt), w, h: hgt };
  if (small && w > CFG.smallW) out.small = await draw(CFG.smallW, Math.max(1, Math.round(sh * CFG.smallW / sw)));
  if (src.close) src.close();
  out.ext = extOf(out.blob);
  return out;
}
const extOf = (blob) => ({ 'image/webp': 'webp', 'image/png': 'png' }[blob.type] || 'jpg');
const byName = (files) => files.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
const dragHasFiles = (e) => [...(e.dataTransfer.types || [])].includes('Files');

// A picture as the data files keep it.
async function makeItem(file, slug, options) {
  const im = await prepareImage(file, options);
  const name = `${stem(file.name)}-${rand()}`;
  const it = { src: addPending('picture', slug, `${name}.${im.ext}`, im.blob) };
  if (im.small) it.small = addPending('picture', slug, `${name}-800.${extOf(im.small)}`, im.small);
  it.w = im.w; it.h = im.h; it.alt = '';
  return it;
}

// Title artwork: an SVG is kept as it is, a picture is made web-sized. Its width is a percentage of
// the column; 870 units across fill it, the scale the existing titles were drawn at.
async function makeTitleArt(file, slug) {
  let blob = file, ext = 'svg', w, hgt;
  if (isSvg(file)) {
    if (file.size > CFG.maxSvgMB * 1048576) throw new Error(`"${file.name}" is ${mb(file.size)}. Keep title artwork under ${CFG.maxSvgMB} MB.`);
    const svg = new DOMParser().parseFromString(await file.text(), 'image/svg+xml').documentElement;
    if (svg.nodeName !== 'svg') throw new Error(`"${file.name}" could not be read as an SVG.`);
    const box = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    w = box.length === 4 && box[2] > 0 ? box[2] : parseFloat(svg.getAttribute('width'));
    hgt = box.length === 4 && box[3] > 0 ? box[3] : parseFloat(svg.getAttribute('height'));
    if (!(w > 0 && hgt > 0)) throw new Error(`"${file.name}" has no size. Export it again with a width and height.`);
  } else {
    const im = await prepareImage(file, { maxW: 1740, small: false, keepAlpha: true });
    ({ blob, ext, w } = im); hgt = im.h;
  }
  return {
    src: addPending('picture', slug, `title-${rand()}.${ext}`, blob),
    w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(hgt)), width: Math.min(100, Math.max(20, Math.round(w / 8.7))),
  };
}

function fileToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(new Error('A file could not be read.'));
    reader.readAsDataURL(blob);
  });
}

// ---------- feedback: toasts, busy chip, modal ----------

const $toasts = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
const $busy = h('div', { class: 'busy', hidden: true });
document.body.append($toasts, $busy);

function toast(message, kind = '') {
  const el = h('div', { class: 'toast' + (kind ? ' toast--' + kind : ''), onclick: () => el.remove() }, message);
  $toasts.append(el);
  setTimeout(() => el.remove(), kind === 'error' ? 15000 : 7000);
}
const fail = (e) => { console.error(e); toast(e && e.message ? e.message : 'Something went wrong.', 'error'); };

let busyCount = 0;
function busy(on, text) {
  busyCount += on ? 1 : -1;
  if (text) $busy.textContent = text;
  $busy.hidden = busyCount <= 0;
}

// modal({ title, body, actions: [{ label, value, kind }] }) → the chosen value (null for Escape / backdrop).
// body can be a function: it gets done(value), for content that closes the box itself.
function modal({ title, body, actions }) {
  return new Promise((resolve) => {
    const done = (value) => { document.removeEventListener('keydown', onKey); wrap.remove(); resolve(value); };
    const onKey = (e) => { if (e.key === 'Escape') done(null); };
    const buttons = actions.map((a) => h('button', {
      class: 'btn' + (a.kind ? ' btn--' + a.kind : ''), type: 'button', onclick: () => done(a.value),
    }, a.label));
    const wrap = h('div', { class: 'modal', onmousedown: (e) => { if (e.target === wrap) done(null); } },
      h('div', { class: 'modal__box', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
        h('h2', null, title), h('div', { class: 'modal__body' }, typeof body === 'function' ? body(done) : body), h('div', { class: 'modal__actions' }, buttons)));
    document.addEventListener('keydown', onKey);
    document.body.append(wrap);
    const last = actions[actions.length - 1];
    buttons[last.kind === 'danger' ? 0 : buttons.length - 1].focus();
  });
}
function progressModal(title) {
  const text = h('p', null, 'Starting…'), bar = h('span');
  const wrap = h('div', { class: 'modal' },
    h('div', { class: 'modal__box', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      h('h2', null, title), h('div', { class: 'modal__body' }, text, h('div', { class: 'progress' }, bar))));
  document.body.append(wrap);
  return {
    set(message, fraction) { text.textContent = message; if (fraction != null) bar.style.width = Math.round(fraction * 100) + '%'; },
    close() { wrap.remove(); },
  };
}

// ---------- media previews ----------

function mediaUrl(path) {
  const p = pending.get(path);
  return (p && p.url) || recent.get(path) || null;
}
// Shows a repository file: a local copy if it was added in this session, else the live site's,
// else (not deployed yet) straight from GitHub.
function mediaImg(path, alt = '') {
  const img = h('img', { alt, loading: 'lazy', decoding: 'async' });
  img.draggable = false;
  const local = mediaUrl(path);
  if (!local) img.addEventListener('error', () => { img.src = RAW + path; }, { once: true });
  img.src = local || '../' + path;
  return img;
}
// The picture of a project the way its card frames it.
const CARD_RATIO = { wide: '877 / 580', slim: '626 / 580', third: '493 / 520' };
function cardBox(p) {
  const pop = p.hero && p.hero.pop;
  const pic = p.hero && p.hero.src ? mediaImg(p.hero.small || p.hero.src) : null;
  if (pic && p.focus) pic.style.objectPosition = `${p.focus[0]}% ${p.focus[1]}%`;
  return h('span', { class: 'cardbox' + (pop ? ' is-pop' : ''), style: { aspectRatio: CARD_RATIO[p.size] } },
    pic || h('span', { class: 'cardbox__empty' }, 'No picture yet'));
}
const cardName = (p) => [p.cardTitle || 'Untitled project', p.cardAccent && h('em', null, ' ' + p.cardAccent)];
const cardLine = (p) => [p.cardServices || p.services, p.year].filter(Boolean).join(', ');

// ---------- rendering ----------

let $pubbar = null;
function render() {
  const y = window.scrollY;
  $app.className = '';
  if (!token || !base) { $app.replaceChildren(loginView()); return; }
  $pubbar = publishBar();
  const body = view.name === 'project' && projects[view.index] ? projectView(projects[view.index])
    : view.name === 'site' ? siteView() : listView();
  $app.replaceChildren(topBar(), body, $pubbar);
  window.scrollTo(0, y);
}
function go(next) { view = next; render(); window.scrollTo(0, 0); }
// Call after every change to the working copy.
function touch() { if ($pubbar) $pubbar.hidden = !isDirty(); }

function topBar() {
  const tab = (label, name) => h('button', {
    class: 'tab' + ((view.name === name || (name === 'list' && view.name === 'project')) ? ' is-on' : ''),
    type: 'button', onclick: () => go({ name }),
  }, label);
  return h('header', { class: 'top' },
    h('div', { class: 'top__brand' }, h('span', null, 'Site admin')),
    h('nav', { class: 'tabs', 'aria-label': 'Sections' }, tab('Projects', 'list'), tab('About & contact', 'site')),
    h('div', { class: 'top__right' },
      h('span', { id: 'deploy-slot' }, deployChip()),
      h('a', { class: 'hide-s', href: '../', target: '_blank', rel: 'noopener' }, 'View site ↗'),
      h('button', { class: 'btn btn--small', type: 'button', onclick: lock }, 'Lock')));
}

function deployChip() {
  if (!deploy) return null;
  const text = {
    building: 'Updating the live site…',
    live: 'Live site is up to date',
    failed: 'Saved, but the site build failed',
    unknown: 'Saved. The live site updates in a few minutes',
  }[deploy.state];
  const cls = 'deploy deploy--' + deploy.state;
  return deploy.url && deploy.state === 'failed'
    ? h('a', { class: cls, href: deploy.url, target: '_blank', rel: 'noopener', title: 'Open the build report' }, text)
    : h('span', { class: cls }, text);
}

function publishBar() {
  return h('div', { class: 'pubbar', hidden: !isDirty() },
    h('div', { class: 'pubbar__text' }, 'Unpublished changes'),
    h('button', { class: 'btn btn--small', type: 'button', onclick: discard }, 'Discard'),
    h('button', { class: 'btn btn--small btn--primary', type: 'button', onclick: () => publish().catch(fail) }, 'Review & publish'));
}

// ---------- login ----------

function loginView(message) {
  const box = storedKey();
  const error = h('div', { class: 'login__error', role: 'alert', hidden: !message }, message || '');
  const showError = (text) => { error.textContent = text; error.hidden = false; };
  let card;

  const submit = async (fn, button, label) => {
    error.hidden = true; button.disabled = true; button.textContent = 'Checking…';
    try { await fn(); } catch (e) { showError(e.message || 'Something went wrong.'); button.disabled = false; button.textContent = label; }
  };
  const field = (label, input, hint) => h('label', { class: 'field' },
    h('span', { class: 'field__label' }, label), input, hint && h('span', { class: 'field__hint' }, hint));

  if (box) {
    const pass = h('input', { class: 'input', type: 'password', autocomplete: 'current-password', required: true });
    const button = h('button', { class: 'btn btn--primary', type: 'submit' }, 'Unlock');
    card = h('form', {
      class: 'login__card',
      onsubmit: (e) => {
        e.preventDefault();
        submit(async () => { await signIn(await openKey(box, pass.value)); }, button, 'Unlock');
      },
    },
      h('div', { class: 'login__mark' }), h('h1', null, 'Site admin'),
      h('p', { class: 'login__lead' }, 'Enter your password to edit the site.'),
      field('Password', pass), error, button,
      h('p', { class: 'login__alt' }, 'Forgot the password or got a new access key? ',
        h('button', {
          class: 'link', type: 'button',
          onclick: async () => {
            const ok = await modal({
              title: 'Set up again?',
              body: h('p', null, 'This removes the saved access key from this browser. You will need to paste the access key again and choose a password.'),
              actions: [{ label: 'Cancel', value: false }, { label: 'Remove and set up again', value: true, kind: 'primary' }],
            });
            if (ok) { localStorage.removeItem(STORE_KEY); render(); }
          },
        }, 'Set up again')));
    setTimeout(() => pass.focus());
  } else {
    const key = h('input', { class: 'input', type: 'password', autocomplete: 'off', spellcheck: false, required: true });
    const p1 = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', required: true, minlength: 8 });
    const p2 = h('input', { class: 'input', type: 'password', autocomplete: 'new-password', required: true, minlength: 8 });
    const button = h('button', { class: 'btn btn--primary', type: 'submit' }, 'Save and open');
    card = h('form', {
      class: 'login__card',
      onsubmit: (e) => {
        e.preventDefault();
        submit(async () => {
          const tok = key.value.trim();
          if (p1.value.length < 8) throw new Error('Choose a password of at least 8 characters.');
          if (p1.value !== p2.value) throw new Error('The two passwords are not the same.');
          await verifyKey(tok);
          localStorage.setItem(STORE_KEY, JSON.stringify(await sealKey(tok, p1.value)));
          await signIn(tok);
        }, button, 'Save and open');
      },
    },
      h('div', { class: 'login__mark' }), h('h1', null, 'Set up this browser'),
      h('p', { class: 'login__lead' }, 'Paste the access key you were given and choose a password. The key is saved on this device only, locked with your password.'),
      field('Access key', key), field('New password', p1, 'At least 8 characters. You will type it each time you open this page.'),
      field('Repeat password', p2), error, button);
    setTimeout(() => key.focus());
  }
  return h('main', { class: 'login' }, card);
}

async function signIn(tok) {
  token = tok;
  try { await loadRepo(); } catch (e) { token = null; base = null; throw e; }
  view = { name: 'list' };
  render();
}
async function lock() {
  if (isDirty()) {
    const ok = await modal({
      title: 'Lock without publishing?',
      body: h('p', null, 'Your unpublished changes will be lost.'),
      actions: [{ label: 'Keep editing', value: false }, { label: 'Lock anyway', value: true, kind: 'danger' }],
    });
    if (!ok) return;
  }
  token = null; base = null; projects = []; site = {}; deploy = null;
  clearPending();
  render();
}
function clearPending() {
  for (const e of pending.values()) URL.revokeObjectURL(e.url);
  pending.clear();
}

// ---------- projects list ----------

function isChanged(p) {
  if (p[NEW]) return false;
  const before = base.bySlug.get(p.slug);
  return !before || contentOf(before) !== contentOf(p);
}

function listView() {
  const shapes = homeShapes(projects);
  const move = (from, to) => {
    if (to < 0 || to >= projects.length || from === to) return;
    projects.splice(to, 0, projects.splice(from, 1)[0]);
    applyShapes(shapes);
    touch(); render();
  };
  const moveRow = (r, by) => {
    const groups = []; let at = 0;
    for (const s of shapes) { groups.push({ s, list: projects.slice(at, at + SHAPES[s].length) }); at += SHAPES[s].length; }
    groups.splice(r + by, 0, groups.splice(r, 1)[0]);
    projects = groups.flatMap((g) => g.list);
    applyShapes(groups.map((g) => g.s));
    touch(); render();
  };
  const card = (p, i) => {
    const after = (e) => { const r = el.getBoundingClientRect(); return e.clientX > r.left + r.width / 2; };
    const clear = () => el.classList.remove('drop-before', 'drop-after');
    const el = h('div', {
      class: `pcard pcard--${p.size}`, draggable: true,
      ondragstart: (e) => { drag = { kind: 'card', index: i }; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', p.slug || 'new'); el.classList.add('is-dragging'); },
      ondragend: () => { drag = null; el.classList.remove('is-dragging'); },
      ondragover: (e) => {
        if (!drag || drag.kind !== 'card') return;
        e.preventDefault(); clear();
        el.classList.add(after(e) ? 'drop-after' : 'drop-before');
      },
      ondragleave: clear,
      ondrop: (e) => {
        if (!drag || drag.kind !== 'card') return;
        e.preventDefault(); clear();
        let to = i + (after(e) ? 1 : 0);
        if (drag.index < to) to--;
        const from = drag.index; drag = null;
        move(from, to);
      },
    },
      h('button', { class: 'pcard__open', type: 'button', 'aria-label': `Edit ${p.title || 'new project'}`, onclick: () => go({ name: 'project', index: i }) },
        cardBox(p),
        h('span', { class: 'pcard__title' }, cardName(p)),
        h('span', { class: 'pcard__tags' }, cardLine(p))),
      p[NEW] ? h('span', { class: 'badge' }, 'New') : isChanged(p) ? h('span', { class: 'badge' }, 'Edited') : null,
      h('div', { class: 'pcard__tools' },
        iconButton('←', 'Move earlier', () => move(i, i - 1), i === 0),
        iconButton('→', 'Move later', () => move(i, i + 1), i === projects.length - 1)));
    return el;
  };
  let at = 0;
  const rows = shapes.map((s, r) => {
    const start = at; at += SHAPES[s].length;
    return h('div', { class: 'hrow' },
      h('div', { class: 'hrow__cards' }, projects.slice(start, at).map((p, k) => card(p, start + k))),
      h('div', { class: 'hrow__tools' },
        iconButton('↑', 'Move this row up', () => moveRow(r, -1), r === 0),
        (s === 'ws' || s === 'sw') && iconButton('⇄', 'Swap the wide and the narrow place', () => { shapes[r] = s === 'ws' ? 'sw' : 'ws'; applyShapes(shapes); touch(); render(); }),
        iconButton('↓', 'Move this row down', () => moveRow(r, 1), r === shapes.length - 1)));
  });
  return h('main', { class: 'page' },
    h('div', { class: 'page__head' },
      h('h1', null, 'Projects'),
      h('p', { class: 'hint' }, 'Laid out as on the home page. Drag a card to move it; the rows stay full.'),
      h('button', { class: 'btn btn--primary', type: 'button', onclick: newProject }, '+ New project')),
    h('div', { class: 'home' }, rows));
}

function newProject() {
  const shapes = shapesPlusOne(homeShapes(projects));
  const p = {
    slug: '', title: '', cardTitle: '', discipline: site.disciplines[0].key, size: 'wide', services: '', industry: '',
    year: String(new Date().getFullYear()), text: [], hero: { src: '', w: 1329, h: 1372, alt: '' }, gallery: [],
  };
  p[NEW] = true;
  projects.unshift(p);
  applyShapes(shapes);
  touch();
  go({ name: 'project', index: 0 });
}

// ---------- project editor ----------

function iconButton(sign, label, onclick, disabled = false) {
  return h('button', { class: 'btn btn--icon', type: 'button', title: label, 'aria-label': label, disabled, onclick }, sign);
}
// Sets a text field, or removes it from the data when it is left empty.
const setOptional = (o, k, v) => { if (v.trim()) o[k] = v; else delete o[k]; };

function panel(title, hint, body, bodyClass = '') {
  return h('section', { class: 'panel' },
    h('div', { class: 'panel__head' }, h('h2', null, title), hint && h('p', null, hint)),
    h('div', { class: 'panel__body ' + bodyClass }, body));
}
function textField(label, value, oninput, { hint, placeholder, type = 'text' } = {}) {
  return h('label', { class: 'field' }, h('span', { class: 'field__label' }, label),
    h('input', { class: 'input', type, value: value || '', placeholder, oninput: (e) => { oninput(e.target.value); touch(); } }),
    hint && h('span', { class: 'field__hint' }, hint));
}
function areaField(label, value, oninput, { hint, short } = {}) {
  return h('label', { class: 'field' }, h('span', { class: 'field__label' }, label),
    h('textarea', { class: 'textarea' + (short ? ' textarea--short' : ''), value: value || '', oninput: (e) => { oninput(e.target.value); touch(); } }),
    hint && h('span', { class: 'field__hint' }, hint));
}
// A hidden file input behind a button-looking label.
function fileButton(label, { accept, multiple = false, cls = 'btn btn--small' }, onFiles) {
  const input = h('input', {
    class: 'sr', type: 'file', accept, multiple,
    onchange: () => { const files = [...input.files]; input.value = ''; if (files.length) onFiles(files); },
  });
  return h('label', { class: cls }, input, label);
}
// A box that shows one picture and takes a new one by click or drop.
function slot({ label, ratio, wide, content, emptyText, accept, onFile, onRemove, note }) {
  const input = h('input', {
    class: 'sr', type: 'file', accept,
    onchange: () => { const f = input.files[0]; input.value = ''; if (f) onFile(f); },
  });
  const box = h('label', {
    class: 'slot__box', style: { aspectRatio: ratio },
    ondragover: (e) => { if (drag) return; e.preventDefault(); box.classList.add('is-over'); },
    ondragleave: () => box.classList.remove('is-over'),
    ondrop: (e) => { e.preventDefault(); box.classList.remove('is-over'); const f = e.dataTransfer.files[0]; if (f) onFile(f); },
  }, input, content || h('span', { class: 'slot__empty' }, emptyText));
  return h('div', { class: 'slot' + (wide ? ' slot--wide' : '') },
    h('div', { class: 'slot__label' }, label), box,
    content && h('div', { class: 'slot__tools' },
      fileButton('Replace', { accept }, (files) => onFile(files[0])),
      onRemove && h('button', { class: 'btn btn--small', type: 'button', onclick: onRemove }, 'Remove')),
    note && h('p', { class: 'slot__note' }, note));
}

const IMAGE_TYPES = 'image/jpeg,image/png,image/webp';
// Runs a file-preparing job with the busy chip, then redraws.
async function work(label, fn) {
  busy(true, label);
  try { await fn(); } catch (e) { fail(e); } finally { busy(false); touch(); render(); }
}

function projectView(p) {
  const isNew = !!p[NEW];
  const heading = h('h1', { class: 'editor__title' }, p.title || 'New project');
  const slugInput = isNew && h('input', {
    class: 'input input--slug', value: p.slug, 'aria-label': 'Web address of the project', spellcheck: false,
    oninput: (e) => { p[SLUG_SET] = true; p.slug = slugify(e.target.value); touch(); },
    onblur: (e) => { e.target.value = p.slug; },
  });
  const work0 = new URL('../work/', location.href);

  // --- card preview and typed title, redrawn while typing ---
  const cardSlot = h('div', { class: 'cardpreview' });
  const plate = h('div', { class: 'plate' });
  const paint = () => {
    cardSlot.replaceChildren(cardBox(p), h('span', { class: 'pcard__title' }, cardName(p)), h('span', { class: 'pcard__tags' }, cardLine(p)));
    const art = p.titleArt;
    if (art) {
      const pic = mediaImg(art.src, p.title); pic.style.width = art.width + '%'; pic.style.height = 'auto';
      plate.replaceChildren(pic);
    } else plate.replaceChildren(h('span', { class: 'plate__text' }, cardName(p)));
  };

  const cardTitle = textField('Name on the card', p.cardTitle, (v) => { p[CARD_SET] = true; p.cardTitle = v; paint(); });
  const basics = [
    textField('Name', p.title, (v) => {
      p.title = v; heading.textContent = v || 'New project';
      if (isNew && !p[SLUG_SET]) { p.slug = slugify(v); slugInput.value = p.slug; }
      if (isNew && !p[CARD_SET]) { p.cardTitle = v.toUpperCase(); cardTitle.querySelector('input').value = p.cardTitle; }
      paint();
    }, { hint: 'Used in the browser tab and by Google.' }),
    h('div', { class: 'field' }, h('span', { class: 'field__label' }, 'Web address'),
      h('div', { class: 'slug' }, work0.host + work0.pathname, isNew ? slugInput : h('strong', null, p.slug), '/'),
      h('span', { class: 'field__hint' }, isNew ? 'Made from the name. It cannot be changed after the project is published.' : 'Fixed, so links to this project keep working.')),
    cardTitle,
    textField('Name on the card, italic part', p.cardAccent, (v) => { setOptional(p, 'cardAccent', v); paint(); }, { hint: 'Optional, the grey serif words after the name, for example "della Nonna".' }),
    h('label', { class: 'field' }, h('span', { class: 'field__label' }, 'Discipline'),
      h('span', null, h('select', { class: 'select', onchange: (e) => { p.discipline = e.target.value; touch(); } },
        site.disciplines.map((d) => h('option', { value: d.key, selected: d.key === p.discipline }, d.label)))),
      h('span', { class: 'field__hint' }, 'Which filter on the home page shows this project.')),
    textField('Services', p.services, (v) => { p.services = v; paint(); }, { hint: 'For example: Packaging design' }),
    textField('Services on the card', p.cardServices, (v) => { setOptional(p, 'cardServices', v); paint(); }, { hint: 'Optional, when the card should say something else.' }),
    textField('Industry', p.industry, (v) => { p.industry = v; }),
    textField('Year', p.year, (v) => { p.year = v; paint(); }),
  ];

  // --- big title ---
  const art = p.titleArt;
  const title = h('div', { class: 'panel__body--text' }, plate,
    h('div', { class: 'slot__tools' },
      fileButton(art ? 'Replace the artwork' : 'Upload title artwork', { accept: 'image/svg+xml,image/png,image/webp' }, (files) => work('Preparing the title…', async () => {
        p.titleArt = await makeTitleArt(files[0], p.slug);
      })),
      art && h('button', { class: 'btn btn--small', type: 'button', onclick: () => { delete p.titleArt; touch(); render(); } }, 'Use typed text instead')),
    art && h('label', { class: 'field field--top' }, h('span', { class: 'field__label' }, 'Width'),
      h('input', { type: 'range', min: 20, max: 100, step: 0.1, value: art.width, oninput: (e) => { art.width = Number(e.target.value); paint(); touch(); } })),
    h('p', { class: 'slot__note' }, art
      ? 'This title is a drawing: it does not change when you edit the name above. Upload new artwork or switch to typed text.'
      : 'Without artwork the name on the card is used, set in the site\'s fonts. Artwork is an SVG (or transparent PNG) with white letters.'));

  // --- main picture ---
  const hero = p.hero || (p.hero = { src: '', w: 1329, h: 1372, alt: '' });
  const setFocus = (axis, v) => {
    const f = p.focus ? p.focus.slice() : [50, 50];
    f[axis] = v;
    if (f[0] === 50 && f[1] === 50) delete p.focus; else p.focus = f;
    paint(); touch();
  };
  const slider = (label, axis) => h('label', { class: 'field' }, h('span', { class: 'field__label' }, label),
    h('input', { type: 'range', min: 0, max: 100, value: p.focus ? p.focus[axis] : 50, oninput: (e) => setFocus(axis, Number(e.target.value)) }));
  const cover = [
    h('div', { class: 'slots' },
      slot({
        label: 'Picture', ratio: hero.src ? `${hero.w} / ${hero.h}` : '1329 / 1372', accept: IMAGE_TYPES,
        content: hero.src ? h('span', { class: 'fill' + (hero.pop ? ' is-pop' : '') }, mediaImg(hero.small || hero.src, hero.alt)) : null,
        emptyText: 'Drop a picture here or click to choose',
        onFile: (file) => work('Preparing the picture…', async () => {
          const it = await makeItem(file, p.slug, { keepAlpha: true });
          p.hero = { ...it, alt: '' }; delete p.focus;
        }),
      }),
      h('div', { class: 'slot slot--card' }, h('div', { class: 'slot__label' }, 'Card on the home page'), cardSlot)),
    h('div', { class: 'panel__body--text field--top' },
      textField('Description of the picture', hero.alt, (v) => { hero.alt = v; }, { hint: 'What it shows, in a few words. Read aloud to people who cannot see it, and used by Google.' }),
      hero.src && !hero.pop && slider('Card crop, left to right', 0),
      hero.src && !hero.pop && slider('Card crop, top to bottom', 1),
      hero.src && h('div', { class: 'field' }, h('label', { class: 'check' },
        h('input', { type: 'checkbox', checked: !!hero.pop, onchange: (e) => { if (e.target.checked) hero.pop = true; else delete hero.pop; touch(); render(); } }),
        'Cut-out on yellow, popping out of the frame (for pictures with a transparent background)'))),
  ];

  const text = [
    areaField('About the project', (p.text || []).join('\n\n'), (v) => { p.text = paragraphs(v); }, { hint: 'Leave an empty line between paragraphs.' }),
    areaField('Short description', p.description, (v) => { setOptional(p, 'description', v.trim()); },
      { short: true, hint: 'Optional. Shown by Google and when a link is shared; without it the first sentence of the text is used.' }),
  ];

  paint();
  return h('main', { class: 'page' },
    h('div', { class: 'crumbs' },
      h('button', { class: 'link', type: 'button', onclick: () => go({ name: 'list' }) }, '← All projects'),
      !isNew && h('a', { href: `../work/${p.slug}/`, target: '_blank', rel: 'noopener' }, 'Open the live page ↗')),
    heading,
    panel('Basics', null, basics, 'panel__body--text'),
    panel('Big title', 'The large name on the project page, and under "Next project" on the page before it.', title),
    panel('Main picture', 'On the home page card and at the top of the project page. About 1329 × 1372 works best.', cover),
    panel('Text', null, text, 'panel__body--text'),
    panel('Gallery', 'Drag pictures to move them: drop between rows for a full-width row, between columns for a new column, or on an edge of another picture to put it beside, above or below. Heights are matched automatically.', galleryEditor(p)),
    panel('Delete', null, h('div', null,
      h('button', { class: 'btn btn--danger', type: 'button', onclick: () => deleteProject(p) }, isNew ? 'Discard this new project' : 'Delete this project'))));
}

async function deleteProject(p) {
  const isNew = !!p[NEW];
  if (!isNew && projects.length === 1) return toast('The site needs at least one project.', 'error');
  const ok = await modal({
    title: isNew ? 'Discard this new project?' : `Delete "${p.title}"?`,
    body: h('p', null, isNew ? 'Everything you added to it here will be lost.'
      : 'It disappears from the site, with its pictures, when you publish. Until you publish, "Discard" brings it back.'),
    actions: [{ label: 'Cancel', value: false }, { label: isNew ? 'Discard' : 'Delete', value: true, kind: 'danger' }],
  });
  if (!ok) return;
  const i = projects.indexOf(p), shapes = shapesMinusOne(homeShapes(projects));
  if (i >= 0) { projects.splice(i, 1); applyShapes(shapes); }
  touch();
  go({ name: 'list' });
}

// ---------- gallery editor ----------

function galleryEditor(p) {
  const rows = getRows(p);
  const commit = (touched) => { setRows(p, tidyRows(rows, touched)); touch(); render(); };

  const addFiles = (files, where) => work(`Preparing ${plural(files.length, 'file')}…`, async () => {
    const items = [], errors = [];
    for (const f of byName(files)) {
      try { items.push(await makeItem(f, p.slug)); } catch (e) { errors.push(e.message); }
    }
    if (items.length) {
      const now = getRows(p);          // the gallery may have changed while the files were prepared
      setRows(p, tidyRows(now, new Set([placeItems(now, items, where)])));
    }
    if (errors.length) toast(errors.join('\n'), 'error');
  });
  // Leaves a hole where the picture was, so that positions stay valid until everything is in place.
  const moveItem = (from, to) => {
    const src = rows[from.ri], line = src.cols[from.ci].lines[from.li], it = line[from.ii];
    if (to.ri === from.ri && to.ci === from.ci && to.li === from.li && to.ii === from.ii) return;
    line[from.ii] = null;
    commit(new Set([src, placeItems(rows, [it], to)]));
  };
  // One drop target for both pictures being moved and files from the computer.
  const dropTarget = (el, where, mark = () => el.classList.add('is-over'), unmark = () => el.classList.remove('is-over')) => {
    el.addEventListener('dragover', (e) => {
      if (!(drag && drag.kind === 'item') && !dragHasFiles(e)) return;
      e.preventDefault(); e.stopPropagation(); unmark(); mark(e);
    });
    el.addEventListener('dragleave', unmark);
    el.addEventListener('drop', (e) => {
      e.preventDefault(); e.stopPropagation(); unmark();
      const to = where(e);
      if (e.dataTransfer.files.length) return addFiles([...e.dataTransfer.files], to);
      if (drag && drag.kind === 'item') { const from = drag; drag = null; moveItem(from, to); }
    });
    return el;
  };

  const wrap = h('div', { class: 'gal' });

  // --- one picture: description and moves that do not need dragging ---
  const pictureDialog = async (pos) => {
    const { ri, ci, li, ii } = pos, row = rows[ri], col = row.cols[ci], line = col.lines[li], it = line[ii];
    const full = row.cols.length === 1;
    const can = {
      left: ii > 0 || ci > 0, right: ii < line.length - 1 || ci < row.cols.length - 1,
      up: li > 0, down: li < col.lines.length - 1,
      join: ri > 0 && rows[ri - 1].cols.length < MAX_COLS, own: !full,
    };
    const action = await modal({
      title: 'Picture',
      body: (done) => [
        h('div', { class: 'picdlg' }, mediaImg(it.small || it.src, it.alt)),
        textField('Description', it.alt, (v) => { it.alt = v; }, { hint: 'What it shows, in a few words. Read aloud to people who cannot see it.' }),
        h('div', { class: 'field' }, h('label', { class: 'check' },
          h('input', {
            type: 'checkbox', checked: !!it.next,
            onchange: (e) => { allItems(p).forEach((x) => { delete x.next; }); if (e.target.checked) it.next = true; touch(); },
          }), 'Show this one under "Next project" (otherwise the last picture)')),
        h('div', { class: 'field' }, h('span', { class: 'field__label' }, 'Move'), h('div', { class: 'field__row' },
          [['left', '← Left'], ['right', 'Right →'], ['up', '↑ Up'], ['down', '↓ Down'], ['join', 'Into the row above'], ['own', 'To its own row']]
            .filter(([k]) => can[k]).map(([k, label]) => h('button', { class: 'btn btn--small', type: 'button', onclick: () => done(k) }, label)))),
        h('div', { class: 'field' }, h('div', { class: 'field__row' },
          fileButton('Replace the picture', { accept: IMAGE_TYPES }, (files) => {
            done(null);
            work('Preparing the picture…', async () => {
              const fresh = await makeItem(files[0], p.slug);
              // beside other pictures the new one takes over the frame, so the layout stays as it is
              const crop = full ? null : it.crop || [it.w, it.h];
              delete it.small; delete it.crop;
              Object.assign(it, fresh, crop ? { crop } : {});
            });
          }), !full && h('span', { class: 'field__hint' }, 'It is cropped to the same shape.'))),
      ],
      actions: [{ label: 'Done', value: null, kind: 'primary' }],
    });
    if ((action === 'left' || action === 'right') && col.lines.flat().length === 1) {
      // the only picture of its column: the columns change places
      row.cols.splice(action === 'left' ? ci - 1 : ci + 1, 0, row.cols.splice(ci, 1)[0]);
      commit(new Set());
    } else if (action === 'left') moveItem(pos, ii > 0 ? { ri, ci, li, ii: 0, side: 'left' } : { ri, ci: ci - 1, li: rows[ri].cols[ci - 1].lines.length - 1, side: 'bottom' });
    else if (action === 'right') moveItem(pos, ii < line.length - 1 ? { ri, ci, li, ii: 1, side: 'right' } : { ri, ci: ci + 1, li: rows[ri].cols[ci + 1].lines.length - 1, side: 'bottom' });
    else if (action === 'up') moveItem(pos, { ri, ci, li: li - 1, ii: 0, side: 'top' });
    else if (action === 'down') moveItem(pos, { ri, ci, li: li + 1, ii: 0, side: 'bottom' });
    else if (action === 'join') moveItem(pos, { ri: ri - 1, newColAt: rows[ri - 1].cols.length });
    else if (action === 'own') moveItem(pos, { newRowAt: ri + 1 });
    else render();
  };

  const itemEl = (it, pos) => {
    const line = rows[pos.ri].cols[pos.ci].lines[pos.li];
    const sideAt = (e) => {
      const r = el.getBoundingClientRect(), x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      const samePair = drag && drag.ri === pos.ri && drag.ci === pos.ci && drag.li === pos.li;
      if (line.length === 1 || samePair) { if (x < 0.28) return 'left'; if (x > 0.72) return 'right'; }
      return y < 0.5 ? 'top' : 'bottom';
    };
    const el = h('figure', {
      class: 'gitem', draggable: true, style: { aspectRatio: String(ratioOf(it)), flexGrow: String(ratioOf(it)) },
      ondragstart: (e) => { drag = { kind: 'item', ...pos }; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', 'picture'); el.classList.add('is-dragging'); wrap.classList.add('is-dragging'); },
      ondragend: () => { drag = null; el.classList.remove('is-dragging'); wrap.classList.remove('is-dragging'); },
    },
      mediaImg(it.small || it.src, it.alt),
      it.next && h('span', { class: 'tag' }, 'Next-project picture'),
      h('div', { class: 'gitem__tools' },
        iconButton('✎', 'Description, replace, move', () => pictureDialog(pos)),
        iconButton('✕', 'Remove', () => { line[pos.ii] = null; commit(new Set([rows[pos.ri]])); })));
    return dropTarget(el, (e) => ({ ...pos, side: sideAt(e) }),
      (e) => el.classList.add('drop-' + sideAt(e)),
      () => el.classList.remove('drop-left', 'drop-right', 'drop-top', 'drop-bottom'));
  };

  const rowEl = (row, ri) => {
    const colGap = (at) => {
      const el = h('div', { class: 'vgap' });
      return row.cols.length < MAX_COLS ? dropTarget(el, () => ({ ri, newColAt: at })) : el;
    };
    const swap = (to) => { rows.splice(to, 0, rows.splice(ri, 1)[0]); commit(new Set()); };
    return h('div', { class: 'grow' },
      h('div', { class: 'grow__bar' },
        h('span', { class: 'grow__name' }, `Row ${ri + 1}`),
        h('span', { class: 'grow__spacer' }),
        fileButton('+ Add to row', { accept: IMAGE_TYPES, multiple: true }, (files) => addFiles(files, { ri })),
        iconButton('↑', 'Move row up', () => swap(ri - 1), ri === 0),
        iconButton('↓', 'Move row down', () => swap(ri + 1), ri === rows.length - 1),
        iconButton('✕', 'Delete row', () => { rows.splice(ri, 1); commit(new Set()); })),
      h('div', { class: 'grow__cols' }, colGap(0), row.cols.map((c, ci) => [
        h('div', { class: 'gcol', style: { flexGrow: String(c.w || 1) } }, c.lines.map((l, li) => h('div', { class: 'gline' }, l.map((it, ii) => itemEl(it, { ri, ci, li, ii }))))),
        colGap(ci + 1)])));
  };
  const gap = (index) => dropTarget(h('div', { class: 'gap' }), () => ({ newRowAt: index }));

  rows.forEach((row, ri) => { wrap.append(gap(ri), rowEl(row, ri)); });
  if (rows.length) wrap.append(gap(rows.length));
  wrap.append(dropTarget(h('div', { class: 'dropzone' },
    h('div', null, h('strong', null, 'Drop pictures here'), ' to add them at the end, one row each.'),
    fileButton('Choose files', { accept: IMAGE_TYPES, multiple: true, cls: 'btn' }, (files) => addFiles(files, {})),
    h('div', null, 'JPG, PNG or WebP; they are made web-sized automatically.')), () => ({ newRowAt: rows.length })));
  return wrap;
}

// ---------- about & contact ----------

function siteView() {
  const about = site.about, cvNew = pending.get(CFG.cvPath);
  return h('main', { class: 'page' },
    h('div', { class: 'page__head' }, h('h1', null, 'About & contact')),
    panel('About', 'The section at the bottom of the home page.', [
      areaField('Opening, in large letters', about.lead, (v) => { about.lead = v.replace(/\s*\n\s*/g, ' ').trim(); }, { short: true }),
      areaField('Text', about.text.join('\n\n'), (v) => { about.text = paragraphs(v); }, { hint: 'Leave an empty line between paragraphs; they stand side by side on wide screens.' }),
    ], 'panel__body--text'),
    panel('Contact', 'Shown in the footer of every page.', [
      textField('Email', site.email, (v) => { site.email = v.trim(); }, { type: 'email' }),
      textField('LinkedIn', site.linkedin, (v) => { site.linkedin = v.trim(); }, { type: 'url', placeholder: 'https://www.linkedin.com/in/…' }),
      textField('Instagram', site.instagram, (v) => { site.instagram = v.trim(); }, { type: 'url', placeholder: 'https://www.instagram.com/…' }),
    ], 'panel__body--text'),
    panel('Site', null, [
      textField('Line at the top and bottom of every page', site.header, (v) => { site.header = v; }),
      areaField('Short description', site.description, (v) => { site.description = v.trim(); },
        { short: true, hint: 'One or two sentences shown by Google and when a link to the site is shared.' }),
    ], 'panel__body--text'),
    panel('ID card', 'The tilted card at the top of the home page. A picture with a transparent background or straight corners; the site rounds them.', [
      h('div', { class: 'slots' }, slot({
        label: 'Picture', ratio: `${site.idCard.w} / ${site.idCard.h}`, accept: IMAGE_TYPES, content: mediaImg(site.idCard.src),
        onFile: (file) => work('Preparing the ID card…', async () => {
          const it = await makeItem(file, 'id-card', { keepAlpha: true, maxW: 1640 });
          site.idCard = { ...it, alt: site.idCard.alt };
        }),
      })),
      h('div', { class: 'panel__body--text field--top' }, areaField('What the card says', site.idCard.alt, (v) => { site.idCard.alt = v.trim(); }, { short: true, hint: 'Read aloud to people who cannot see it. Update it when the card changes.' })),
    ]),
    panel('CV', 'The PDF behind "Download CV".', [
      h('p', { class: 'slot__note' }, cvNew ? `New file ready: ${mb(cvNew.blob.size)}. It replaces the current CV when you publish.`
        : h('a', { href: '../' + CFG.cvPath, target: '_blank', rel: 'noopener' }, 'Open the current CV ↗')),
      h('div', { class: 'slot__tools' }, fileButton('Replace with a new PDF', { accept: 'application/pdf' }, (files) => {
        const f = files[0];
        if (f.type !== 'application/pdf') return toast(`"${f.name}" is not a PDF.`, 'error');
        if (f.size > CFG.maxPdfMB * 1048576) return toast(`"${f.name}" is ${mb(f.size)}. Keep the CV under ${CFG.maxPdfMB} MB.`, 'error');
        addPending('fixed', '', CFG.cvPath, f); touch(); render();
      })),
      h('div', { class: 'field--top' }, textField('File name visitors get', site.cvName, (v) => { site.cvName = v.trim(); })),
    ], 'panel__body--text'));
}

// ---------- publish ----------

function problems() {
  const errors = [], warnings = [];
  const seen = new Set();
  const filled = (v) => typeof v === 'string' && !!v.trim();
  projects.forEach((p) => {
    const name = filled(p.title) ? `"${p.title.trim()}"` : 'A project';
    if (!filled(p.title)) errors.push('A project has no name.');
    if (!SLUG_RE.test(p.slug || '')) errors.push(`${name} needs a web address (letters, numbers and dashes).`);
    else if (seen.has(p.slug)) errors.push(`Two projects share the web address "${p.slug}". Change one of them.`);
    seen.add(p.slug);
    if (!filled(p.cardTitle)) errors.push(`${name} needs a name on the card.`);
    if (!filled(p.services)) errors.push(`${name} needs its services filled in.`);
    if (!(p.hero && p.hero.src)) errors.push(`${name} has no main picture.`);
    if (!p[NEW] && !isChanged(p)) return;
    if (!(p.text || []).length) warnings.push(`${name} has no text.`);
    if (!(p.gallery || []).length) warnings.push(`${name} has an empty gallery.`);
    const silent = [p.hero, ...allItems(p)].filter((it) => it && it.src && !filled(it.alt)).length;
    if (silent) warnings.push(`${name}: ${plural(silent, 'picture')} without a description.`);
  });
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(site.email || '')) errors.push('The contact email does not look right.');
  for (const [k, label] of [['linkedin', 'LinkedIn'], ['instagram', 'Instagram']]) if (!/^https:\/\/\S+$/.test(site[k] || '')) errors.push(`The ${label} address must start with https://`);
  if (!filled(site.about.lead)) errors.push('The opening of the About section is empty.');
  if (!filled(site.header)) errors.push('The line at the top of every page is empty.');
  if (!filled(site.description)) errors.push('The short description of the site is empty.');
  if (!/^[^\\/:*?"<>|]+\.pdf$/i.test(site.cvName || '')) errors.push('The CV file name must end with .pdf');
  return { errors, warnings };
}

function summarize() {
  const before = JSON.parse(base.projectsRaw);
  const was = new Map(before.map((p) => [p.slug, p])), now = new Map(projects.map((p) => [p.slug, p]));
  const list = [], short = [];
  for (const p of projects) if (!was.has(p.slug)) { list.push(`New project: ${p.title}`); short.push(`add "${p.title}"`); }
  for (const p of before) if (!now.has(p.slug)) { list.push(`Deleted project: ${p.title}`); short.push(`delete "${p.title}"`); }
  for (const p of projects) {
    const b = was.get(p.slug);
    if (b && contentOf(b) !== contentOf(p)) { list.push(`Edited: ${p.title}`); short.push(`edit "${p.title}"`); }
  }
  const order = (l) => l.map((p) => p.slug + p.size).join('|');
  if (before.length === projects.length && before.every((p) => now.has(p.slug)) && order(before) !== order(projects)) { list.push('Rearranged the home page'); short.push('rearrange home page'); }
  if (siteJson(site) !== base.siteText) { list.push('Edited the About & contact details'); short.push('edit about & contact'); }
  if (pending.has(CFG.cvPath)) { list.push('Replaced the CV'); short.push('new CV'); }
  if (!short.length) { list.push('Small changes'); short.push('small changes'); }
  let subject = 'Admin: ' + short.join('; ');
  let message = subject;
  if (subject.length > 72) { subject = `Admin: ${plural(short.length, 'change')}`; message = subject + '\n\n' + short.map((s) => '- ' + s).join('\n'); }
  return { list, message };
}

// The section to return to after the working copy was reloaded.
const sectionView = () => (view.name === 'site' ? 'site' : 'list');

async function discard() {
  const ok = await modal({
    title: 'Discard all unpublished changes?',
    body: h('p', null, 'Everything goes back to how it is on the live site.'),
    actions: [{ label: 'Keep editing', value: false }, { label: 'Discard changes', value: true, kind: 'danger' }],
  });
  if (!ok) return;
  try { await loadRepo(); }                // the latest from GitHub; if it cannot be reached, what was loaded before
  catch (e) { projects = JSON.parse(base.projectsRaw); site = JSON.parse(base.siteRaw); }
  clearPending();
  go({ name: sectionView() });
}

async function publish() {
  if (publishing) return;
  for (const p of projects) {
    for (const k of ['title', 'cardTitle', 'cardAccent', 'services', 'cardServices', 'industry', 'year']) if (typeof p[k] === 'string') p[k] = p[k].trim();
  }
  const { errors, warnings } = problems();
  if (errors.length) {
    await modal({
      title: 'A few things to fix first',
      body: h('ul', null, errors.map((e) => h('li', null, e))),
      actions: [{ label: 'OK', value: true, kind: 'primary' }],
    });
    return;
  }
  const { list, message } = summarize();
  const ok = await modal({
    title: 'Publish these changes?',
    body: [
      h('ul', null, list.map((l) => h('li', null, l))),
      warnings.length ? h('ul', { class: 'warn' }, warnings.map((w) => h('li', null, w))) : null,
      h('p', null, 'The live site updates about a minute after publishing.'),
    ],
    actions: [{ label: 'Not yet', value: false }, { label: 'Publish', value: true, kind: 'primary' }],
  });
  if (!ok) return;

  publishing = true;
  const progress = progressModal('Publishing…');
  const openSlug = view.name === 'project' && projects[view.index] ? projects[view.index].slug : null;
  try {
    projects.forEach(rehome);

    // Someone else may have changed the site since this page loaded it.
    progress.set('Checking the site…', 0.02);
    // A change made elsewhere to a file that was not touched here is simply taken over; a change to
    // the same file cannot be merged safely, so publishing stops rather than overwrite it.
    const fresh = await fetchRepo();
    if (fresh.head !== base.head) {
      const theirs = { projects: fresh.projectsText !== base.projectsText, site: fresh.siteText !== base.siteText };
      const mine = { projects: projectsJson(projects) !== base.projectsText, site: siteJson(site) !== base.siteText };
      const clash = ['projects', 'site'].find((k) => theirs[k] && mine[k]);
      if (clash) {
        const what = { projects: 'The projects were', site: 'The About & contact details were' }[clash];
        throw new Error(`${what} also changed from somewhere else since you opened this page, so publishing now would undo that change. Reload the page to get the latest version, then make your changes again.`);
      }
      if (theirs.projects) projects = JSON.parse(fresh.projectsRaw);
      if (theirs.site) site = JSON.parse(fresh.siteRaw);
      setBase(fresh);
    }

    const text = projectsJson(projects), siteText = siteJson(site);
    const refs = referenced(projects, site);
    const uploads = [...pending.entries()].filter(([path, e]) => e.kind === 'fixed' || refs.has(path));
    const entries = [];

    // 1. upload the new files, three at a time
    let done = 0;
    const total = uploads.length;
    const queue = uploads.slice();
    const worker = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [path, entry] = next;
        const blob = await gh(`${REPO}/git/blobs`, { method: 'POST', body: { content: await fileToBase64(entry.blob), encoding: 'base64' } });
        entries.push({ path, mode: '100644', type: 'blob', sha: blob.sha });
        done++;
        progress.set(`Uploading files… ${done} of ${total}`, 0.05 + 0.8 * (done / total));
      }
    };
    if (total) { progress.set(`Uploading files… 0 of ${total}`, 0.05); await Promise.all([worker(), worker(), worker()]); }

    // 2. the data files
    if (text !== base.projectsText) entries.push({ path: CFG.projectsPath, mode: '100644', type: 'blob', content: text });
    if (siteText !== base.siteText) entries.push({ path: CFG.sitePath, mode: '100644', type: 'blob', content: siteText });

    // 3. remove files nothing refers to any more, and the generated pages of deleted projects
    const before = JSON.parse(base.projectsRaw);
    const uploaded = new Set(entries.map((e) => e.path));
    for (const path of referenced(before, JSON.parse(base.siteRaw))) {
      if (!refs.has(path) && !uploaded.has(path) && base.files.has(path) && /^img\//.test(path)) {
        entries.push({ path, mode: '100644', type: 'blob', sha: null });
      }
    }
    const slugs = new Set(projects.map((p) => p.slug));
    for (const b of before) {
      const page = `work/${b.slug}/index.html`;
      if (!slugs.has(b.slug) && base.files.has(page)) entries.push({ path: page, mode: '100644', type: 'blob', sha: null });
    }
    if (!entries.length) { progress.close(); toast('Nothing to publish.'); return; }

    // 4. one commit with everything, then move the branch to it (never forced)
    progress.set('Saving…', 0.9);
    const tree = await gh(`${REPO}/git/trees`, { method: 'POST', body: { base_tree: base.treeSha, tree: entries } });
    const commit = await gh(`${REPO}/git/commits`, { method: 'POST', body: { message, tree: tree.sha, parents: [base.head] } });
    try {
      await gh(`${REPO}/git/refs/heads/${CFG.branch}`, { method: 'PATCH', body: { sha: commit.sha, force: false } });
    } catch (e) {
      if (e.status === 422 || e.status === 409) throw new Error('The site changed on GitHub while publishing. Nothing was lost here: press "Review & publish" again.');
      throw e;
    }

    // 5. start again from what is now on GitHub
    progress.set('Finishing…', 0.97);
    for (const [path, e] of uploads) recent.set(path, e.url);
    for (const [path, e] of pending) if (!recent.has(path) || recent.get(path) !== e.url) URL.revokeObjectURL(e.url);
    pending.clear();
    await loadRepo();
    const index = openSlug ? projects.findIndex((p) => p.slug === openSlug) : -1;
    view = index >= 0 ? { name: 'project', index } : { name: sectionView() };
    progress.close();
    toast('Published. The live site updates in about a minute.');
    watchDeploy(commit.sha);
    render();
  } catch (e) {
    progress.close();
    throw e;
  } finally {
    publishing = false;
  }
}

// Follows the GitHub Action that rebuilds the site after a publish.
async function watchDeploy(sha) {
  deploy = { sha, state: 'building' };
  const paint = () => {
    const slot = document.getElementById('deploy-slot');
    if (slot) slot.replaceChildren(...[deployChip()].filter(Boolean));
  };
  paint();
  const started = Date.now();
  let misses = 0;
  while (Date.now() - started < 8 * 60000) {
    await sleep(Date.now() - started < 30000 ? 5000 : 10000);
    if (!deploy || deploy.sha !== sha) return;
    let runs = [];
    const path = `${REPO}/actions/runs?head_sha=${sha}&per_page=10`;
    try { runs = (await gh(path)).workflow_runs || []; }
    catch (e) {
      // the key may not be allowed to read build results; the repository is public, so ask without it
      try { runs = (await gh(path, { anon: true })).workflow_runs || []; } catch (e2) { misses += 3; }
    }
    if (!deploy || deploy.sha !== sha) return;
    if (runs.length && runs.every((r) => r.status === 'completed')) {
      const failed = runs.find((r) => r.conclusion !== 'success' && r.conclusion !== 'skipped');
      deploy = { sha, state: failed ? 'failed' : 'live', url: failed && failed.html_url };
      if (failed) toast('Your changes are saved, but the site build failed, so the live site was not updated. Send the build report (the red label at the top) to whoever looks after the site.', 'error');
      return paint();
    }
    if (!runs.length && ++misses >= 9) break;       // no build showed up: stop guessing
  }
  if (deploy && deploy.sha === sha) { deploy = { sha, state: 'unknown' }; paint(); }
}

// ---------- start ----------

// A file dropped beside a drop target would otherwise make the browser leave the page.
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());
window.addEventListener('beforeunload', (e) => { if (token && isDirty()) { e.preventDefault(); e.returnValue = ''; } });

if (!window.isSecureContext || !window.crypto || !crypto.subtle) {
  $app.className = 'boot';
  $app.textContent = 'This page only works over a secure (https) connection.';
} else {
  render();
}

})();
