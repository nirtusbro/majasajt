#!/usr/bin/env node
// Generates index.html and work/<slug>/index.html from data/site.json and data/projects.json.
// No dependencies. Run:  node build.js
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = __dirname;
const readJson = (file) => {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8')); }
  catch (e) { console.error(`Build stopped: ${file} cannot be read (${e.message}).`); process.exit(1); }
};
const site = readJson('data/site.json');
const projects = readJson('data/projects.json');
const CV = 'maja-pavic-cv-2026.pdf';
// Social networks need the full address of the share picture (1200 x 630), so the domain is set here.
const SHARE_IMAGE = 'https://majapavic.design/img/social-share.png';

const esc = (s) => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ---------- validate ----------
// The data files can be edited from the admin page (admin/), so they are checked before anything is
// written: a broken entry stops the build (and, on GitHub, the deploy) and the live site stays as it was.

const SIZES = { wide: '58vw', slim: '41vw', third: '33vw' };

function validate() {
  const errors = [];
  const isStr = (v) => typeof v === 'string';
  const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
  const filled = (v) => isStr(v) && !!v.trim();
  const texts = (v) => Array.isArray(v) && v.every(isStr);
  const pos = (v) => typeof v === 'number' && v > 0;
  const file = (at, src) => {
    if (!isStr(src) || !/^img\/[A-Za-z0-9][A-Za-z0-9._-]*$/.test(src)) errors.push(`${at}: "${src}" is not a valid picture path`);
    else if (!fs.existsSync(path.join(ROOT, src))) errors.push(`${at}: file not found: ${src}`);
  };
  const picture = (at, it) => {
    if (!isObj(it)) { errors.push(`${at}: not a picture`); return; }
    file(at, it.src);
    if (it.small !== undefined) file(`${at} (small version)`, it.small);
    if (!pos(it.w) || !pos(it.h)) errors.push(`${at}: w and h must be positive numbers`);
    if (it.alt !== undefined && !isStr(it.alt)) errors.push(`${at}: alt must be text`);
    if (it.crop !== undefined && !(Array.isArray(it.crop) && it.crop.length === 2 && it.crop.every(pos))) errors.push(`${at}: crop must be two positive numbers`);
  };

  if (!isObj(site)) errors.push('data/site.json: not an object');
  else {
    for (const k of ['name', 'title', 'header', 'description', 'email', 'cvName']) if (!filled(site[k])) errors.push(`data/site.json: ${k} is missing`);
    for (const k of ['linkedin', 'instagram']) if (!isStr(site[k]) || !/^https:\/\/\S+$/.test(site[k])) errors.push(`data/site.json: ${k} must start with https://`);
    if (!isObj(site.about) || !filled(site.about.lead) || !texts(site.about.text)) errors.push('data/site.json: about needs a lead and a list of paragraphs');
    picture('data/site.json: idCard', site.idCard);
    if (!Array.isArray(site.disciplines) || !site.disciplines.every((d) => isObj(d) && /^[A-Z]+$/.test(d.key) && filled(d.label))) errors.push('data/site.json: disciplines need a key and a label');
  }

  const keys = new Set((site && Array.isArray(site.disciplines) ? site.disciplines : []).map((d) => d && d.key));
  const seen = new Set();
  if (!Array.isArray(projects) || !projects.length) errors.push('data/projects.json must be a list of projects');
  (Array.isArray(projects) ? projects : []).forEach((p, i) => {
    if (!isObj(p)) { errors.push(`project ${i + 1}: not an object`); return; }
    const at = `project ${i + 1} (${p.slug || p.title || 'untitled'})`;
    if (!isStr(p.slug) || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(p.slug)) errors.push(`${at}: slug must be lowercase letters, numbers and dashes`);
    else if (seen.has(p.slug)) errors.push(`${at}: slug "${p.slug}" is used twice`);
    seen.add(p.slug);
    for (const k of ['title', 'cardTitle', 'services']) if (!filled(p[k])) errors.push(`${at}: ${k} is missing`);
    for (const k of ['cardAccent', 'cardServices', 'industry', 'year', 'description']) if (p[k] !== undefined && !isStr(p[k])) errors.push(`${at}: ${k} must be text`);
    if (!keys.has(p.discipline)) errors.push(`${at}: discipline "${p.discipline}" is not in data/site.json`);
    if (!Object.hasOwn(SIZES, p.size)) errors.push(`${at}: size must be wide, slim or third`);
    if (p.focus !== undefined && !(Array.isArray(p.focus) && p.focus.length === 2 && p.focus.every((n) => typeof n === 'number' && n >= 0 && n <= 100))) errors.push(`${at}: focus must be two numbers from 0 to 100`);
    if (p.titleArt !== undefined) {
      picture(`${at} titleArt`, p.titleArt);
      if (isObj(p.titleArt) && !(pos(p.titleArt.width) && p.titleArt.width <= 100)) errors.push(`${at} titleArt: width must be a percentage`);
    }
    if (!texts(p.text)) errors.push(`${at}: text must be a list of paragraphs`);
    picture(`${at} hero`, p.hero);
    if (!Array.isArray(p.gallery)) { errors.push(`${at}: gallery must be a list`); return; }
    p.gallery.forEach((row, r) => {
      const where = `${at} gallery row ${r + 1}`;
      if (!isObj(row) || row.columns === undefined) { picture(where, row); return; }
      if (!Array.isArray(row.columns) || !row.columns.length) { errors.push(`${where}: columns must be a list`); return; }
      row.columns.forEach((c, n) => {
        if (!isObj(c) || !Array.isArray(c.lines) || !c.lines.length) { errors.push(`${where} column ${n + 1}: empty`); return; }
        if (c.w !== undefined && !pos(c.w)) errors.push(`${where} column ${n + 1}: w must be a positive number`);
        c.lines.flat().forEach((it, k) => picture(`${where} column ${n + 1} picture ${k + 1}`, it));
      });
    });
  });

  if (errors.length) {
    console.error(`Build stopped: ${errors.length} problem${errors.length > 1 ? 's' : ''} in the data files.\n` + errors.map((e) => '  - ' + e).join('\n'));
    process.exit(1);
  }
}
validate();

// ---------- shared pieces ----------

// An <img>. rel is the way back to the site's root ("" or "../../").
function img(rel, it, sizes, { alt = it.alt || '', cls = '', style = '', eager = false } = {}) {
  const srcset = it.small ? ` srcset="${rel}${it.small} 800w, ${rel}${it.src} ${it.w}w" sizes="${sizes}"` : '';
  return `<img src="${rel}${it.src}"${srcset} width="${it.w}" height="${it.h}" alt="${esc(alt)}"`
    + (cls ? ` class="${cls}"` : '') + (style ? ` style="${style}"` : '')
    + (eager ? ' fetchpriority="high">' : ' loading="lazy" decoding="async">');
}

function head(rel, title, description) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="theme-color" content="#1b1918">
<meta property="og:type" content="website">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:image" content="${SHARE_IMAGE}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="Maja’s Portfolio, with the designer ID card of Maja Pavić">
<meta name="twitter:card" content="summary_large_image">
<link rel="icon" href="${rel}favicon.svg" type="image/svg+xml">
<link rel="preload" href="${rel}fonts/instrument-sans-latin.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${rel}css/style.css">
`;
}
function header(rel) {
  return `<body>
<a class="skip" href="#main">Skip to content</a>
<div class="wrap">
<header class="site-header">
  <a href="${rel || './'}">${esc(site.header)}</a>
  <nav aria-label="Main">
    <a href="${rel}#work">WORK</a>
    <a href="${rel}#about">ABOUT</a>
    <a href="#contact">CONTACT</a>
  </nav>
</header>
`;
}
const contactLinks = () => `      <a class="link" href="mailto:${esc(site.email)}">${esc(site.email)}</a>
      <a class="link" href="${esc(site.linkedin)}">LinkedIn</a>
      <a class="link" href="${esc(site.instagram)}">Instagram</a>`;

const cardTitle = (p) => esc(p.cardTitle) + (p.cardAccent ? ` <em>${esc(p.cardAccent)}</em>` : '');

// The big project name: drawn artwork when there is some, otherwise the card title set in the site's fonts,
// scaled so that its longest word fits the column.
function bigTitle(rel, p, tag) {
  if (p.titleArt) {
    const a = p.titleArt;
    const pic = `<img class="title" src="${rel}${a.src}" width="${a.w}" height="${a.h}" alt="${esc(p.title)}" style="width: ${a.width.toFixed(1)}%">`;
    return `<${tag}>${pic}</${tag}>`;
  }
  const longest = Math.max(...p.cardTitle.split(/\s+/).map((w) => w.length), ...(p.cardAccent || '').split(/\s+/).map((w) => w.length * 0.75));
  return `<${tag} class="title-text"><span style="--fs: ${Math.min(19, 100 / (0.72 * longest)).toFixed(1)}">${cardTitle(p)}</span></${tag}>`;
}

// ---------- home ----------

function tile(p) {
  const style = p.focus ? `object-position: ${p.focus[0]}% ${p.focus[1]}%` : '';
  return `    <a class="tile ${p.size} zoom" data-discipline="${p.discipline}" href="work/${p.slug}/">
      <div class="frame${p.hero.pop ? ' pop' : ''}">${img('', p.hero, `(max-width: 640px) 100vw, ${SIZES[p.size]}`, { style })}</div>
      <h2>${cardTitle(p)}</h2>
      <p>${esc([p.cardServices || p.services, p.year].filter(Boolean).join(', '))}</p>
    </a>`;
}

function homePage() {
  return head('', site.title, site.description) + `<script src="js/main.js" defer></script>
</head>
` + header('') + `
<main id="main">
  <section class="hero" aria-label="Introduction">
    <div class="stage">
      ${img('', site.idCard, '(max-width: 700px) 92vw, 480px', { cls: 'id-card', eager: true })}
    </div>
    <h1><img class="cover-title" src="img/title-cover.svg" width="1771" height="423" alt="Maja’s Portfolio"></h1>
    <nav class="disciplines" aria-label="Filter work by discipline">
${site.disciplines.map((d) => `    <a href="#work" data-filter="${d.key}">${esc(d.label)}</a>`).join('\n')}
    </nav>
  </section>

  <section class="work" id="work" aria-label="Work">
    <div class="filter-bar" aria-live="polite" hidden><span></span><button type="button">Show all work</button></div>
    <div class="grid">
${projects.map(tile).join('\n')}
    </div>
  </section>

  <section class="about" id="about">
    <h2><img src="img/title-about.svg" width="568" height="116" alt="About" loading="lazy"></h2>
    <div class="about-text">
      <p class="lead">${esc(site.about.lead)}</p>
      <div class="columns">
${site.about.text.map((t) => `        <p>${esc(t)}</p>`).join('\n')}
      </div>
      <a class="link cv-link" href="${CV}" download="${esc(site.cvName)}">Download CV (PDF)</a>
    </div>
  </section>
</main>

<footer class="contact" id="contact">
  <div class="contact-links">
${contactLinks()}
  </div>
  <div class="small">
    <span>${esc(site.header)}</span>
    <a class="link" href="#main">BACK TO TOP</a>
  </div>
</footer>
</div>
</body>
</html>
`;
}

// ---------- project pages ----------

const ratio = (it) => (it.crop ? it.crop[0] / it.crop[1] : it.w / it.h);

function gallery(rel, p) {
  const shot = (it, sizes, extra = []) => {
    const style = [...(it.crop ? [`aspect-ratio: ${it.crop[0]} / ${it.crop[1]}`] : []), ...extra].join('; ');
    return img(rel, it, sizes, { cls: 'shot', style });
  };
  const COL = '(max-width: 560px) 100vw, 50vw';
  const line = (l) => {
    if (!Array.isArray(l)) return `      ${shot(l, COL)}\n`;
    // Pictures of different proportions get different widths, so the pair keeps one height.
    const even = Math.max(...l.map(ratio)) / Math.min(...l.map(ratio)) < 1.02;
    return `      <div class="pair">\n${l.map((it) => `        ${shot(it, COL, even ? [] : [`flex-grow: ${ratio(it).toFixed(3)}`])}\n`).join('')}      </div>\n`;
  };
  return p.gallery.map((row) => (row.columns
    ? `  <div class="row">\n${row.columns.map((c) => `    <div class="col"${c.w ? ` style="--w: ${c.w}"` : ''}>\n${c.lines.map(line).join('')}    </div>\n`).join('')}  </div>\n`
    : `  ${shot(row, '100vw')}\n`)).join('');
}

// The picture that stands for a project under "Next project": the one marked in the gallery, else the last one.
function nextPicture(p) {
  const all = p.gallery.flatMap((row) => (row.columns ? row.columns.flatMap((c) => c.lines.flat()) : [row]));
  return all.find((it) => it.next) || all[all.length - 1] || p.hero;
}

function projectPage(p, next) {
  const rel = '../../';
  const title = `${p.title}, ${p.services.toLowerCase().replace('ux/ui', 'UX/UI')} by ${site.name}`;
  const first = p.text[0] || '';
  const description = p.description || (/^.*?[.!?](?=\s|$)/.exec(first) || [first])[0] || title;
  const meta = [['SERVICES', p.services], ['INDUSTRY', p.industry], ['YEAR', p.year]].filter(([, v]) => v);
  const cover = p.hero.pop
    ? `<div class="pop-hero">${img(rel, p.hero, '(max-width: 900px) 82vw, 41vw', { eager: true })}</div>`
    : `<div>${img(rel, p.hero, '(max-width: 900px) 100vw, 50vw', { cls: 'shot', eager: true })}</div>`;
  const rows = gallery(rel, p);
  return head(rel, title, description) + '</head>\n' + header(rel) + `
<main class="case" id="main">
  <section class="case-hero">
    <div class="case-info">
      ${bigTitle(rel, p, 'h1')}
      <div class="case-text">
        <dl class="meta">
${meta.map(([k, v]) => `          <div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join('\n')}
        </dl>
        <div class="copy">
${p.text.map((t) => `          <p>${esc(t)}</p>`).join('\n')}
        </div>
      </div>
    </div>
    ${cover}
  </section>
${rows ? '\n' + rows : ''}</main>

<nav class="next" aria-label="Next project">
  <a class="zoom" href="../${next.slug}/">
    <div class="next-name"><span>NEXT PROJECT</span>${bigTitle(rel, next, 'div')}</div>
    <div class="frame">${img(rel, nextPicture(next), '(max-width: 900px) 100vw, 50vw', { alt: '' })}</div>
  </a>
</nav>

<footer class="case-footer small" id="contact">
  <span>${esc(site.header)}</span>
  <div>
${contactLinks()}
  </div>
</footer>
</div>
</body>
</html>
`;
}

// ---------- write ----------

function write(file, html) {
  const full = path.join(ROOT, file);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, html);
}
write('index.html', homePage());
projects.forEach((p, i) => write(`work/${p.slug}/index.html`, projectPage(p, projects[(i + 1) % projects.length])));

// Pages of projects that are no longer in the data.
const slugs = new Set(projects.map((p) => p.slug));
for (const dir of fs.readdirSync(path.join(ROOT, 'work'))) {
  if (slugs.has(dir)) continue;
  const full = path.join(ROOT, 'work', dir);
  fs.rmSync(path.join(full, 'index.html'), { force: true });
  if (fs.statSync(full).isDirectory() && !fs.readdirSync(full).length) fs.rmdirSync(full);
}
console.log(`Built index.html and ${projects.length} project pages.`);
