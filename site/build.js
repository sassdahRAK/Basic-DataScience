#!/usr/bin/env node
'use strict';

/*
  Build script for the study site. No dependencies. Run from the site folder.
  Usage:
    node build.js            assemble index.html from src/shell.html and src/<prefix>-*.html
    node build.js --check    validate index.html (exit 1 on any error)
    node build.js --links    HEAD-check every external https link with curl (always exit 0)
*/

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const SITE = __dirname;
const SRC = path.join(SITE, 'src');
const OUT = path.join(SITE, 'index.html');
const SHELL = path.join(SRC, 'shell.html');

const SUBJECTS = [
  { prefix: 'de', panel: 'tab-de', name: 'Data Engineering' },
  { prefix: 'dv', panel: 'tab-dv', name: 'Data Visualization' },
  { prefix: 'sda', panel: 'tab-sda', name: 'Statistical Data Analysis' },
  { prefix: 'pm', panel: 'tab-pm', name: 'Project Management' }
];

const MIN_FRAGMENT_BYTES = 40 * 1024;
const MIN_SUBJECT_BYTES = 150 * 1024;
const DASH_SPACE = '-' + '-' + ' ';
const COMMENT_OPEN = '<' + '!' + '-' + '-';

function kb(bytes) {
  return (bytes / 1024).toFixed(1) + ' KB';
}

function listFragments(prefix) {
  if (!fs.existsSync(SRC)) {
    return [];
  }
  const re = new RegExp('^' + prefix + '-.+\\.html$');
  return fs
    .readdirSync(SRC)
    .filter((f) => re.test(f) && f !== 'shell.html')
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
}

function build() {
  if (!fs.existsSync(SHELL)) {
    console.error('ERROR: missing ' + SHELL);
    process.exit(1);
  }
  let html = fs.readFileSync(SHELL, 'utf8');
  const summary = [];
  for (const s of SUBJECTS) {
    const files = listFragments(s.prefix);
    const placeholder = '{{include:' + s.prefix + '-*}}';
    if (html.indexOf(placeholder) === -1) {
      console.error('ERROR: placeholder ' + placeholder + ' not found in shell.html');
      process.exit(1);
    }
    const parts = files.map((f) => fs.readFileSync(path.join(SRC, f), 'utf8').replace(/\s+$/, ''));
    const body = parts.join('\n\n');
    html = html.split(placeholder).join(body);
    summary.push(s.prefix + ': ' + files.length + ' fragment(s) ' + (files.length ? '[' + files.join(', ') + ']' : '(none yet)'));
  }
  const leftover = html.match(/\{\{include:[^}]*\}\}/g);
  if (leftover) {
    console.error('ERROR: unresolved placeholders: ' + leftover.join(', '));
    process.exit(1);
  }
  fs.writeFileSync(OUT, html, 'utf8');
  console.log('Wrote ' + OUT + ' (' + kb(Buffer.byteLength(html)) + ')');
  summary.forEach((l) => console.log('  ' + l));
}

/* Line lookup: newline offsets are built once per text (single slot cache), then binary searched. */
let lineCacheText = null;
let lineCacheOffsets = null;

function newlineOffsets(text) {
  if (lineCacheText === text && lineCacheOffsets) {
    return lineCacheOffsets;
  }
  let count = 0;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
    count += 1;
  }
  const offsets = new Uint32Array(count);
  let k = 0;
  for (let i = text.indexOf('\n'); i !== -1; i = text.indexOf('\n', i + 1)) {
    offsets[k] = i;
    k += 1;
  }
  lineCacheText = text;
  lineCacheOffsets = offsets;
  return offsets;
}

function lineOf(text, index) {
  const offsets = newlineOffsets(text);
  /* Count newlines located before position index (same result as the old linear scan). */
  let lo = 0;
  let hi = offsets.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (offsets[mid] < index) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo + 1;
}

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr']);

function checkBalance(label, text, errors) {
  /* Tag balance for the tags that break layout when unbalanced. */
  const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b[^>]*?(\/?)>/g;
  const stack = [];
  let m;
  let reported = 0;
  /* Remove script, style and svg text bodies is not needed; svg tags are normal tags. */
  const cleaned = text.replace(/<script\b[\s\S]*?<\/script>/gi, (s) => s.replace(/[^\n]/g, ' ')).replace(/<style\b[\s\S]*?<\/style>/gi, (s) => s.replace(/[^\n]/g, ' '));
  while ((m = tagRe.exec(cleaned)) !== null) {
    const closing = m[1] === '/';
    const name = m[2].toLowerCase();
    const selfClose = m[3] === '/';
    if (VOID.has(name) || selfClose) {
      continue;
    }
    if (!closing) {
      stack.push({ name, line: lineOf(cleaned, m.index) });
    } else {
      let found = -1;
      for (let i = stack.length - 1; i >= 0; i -= 1) {
        if (stack[i].name === name) {
          found = i;
          break;
        }
      }
      if (found === -1) {
        if (reported < 5) {
          errors.push(label + ': stray closing </' + name + '> at line ' + lineOf(cleaned, m.index));
        }
        reported += 1;
      } else {
        const unclosed = stack.splice(found);
        unclosed.shift();
        unclosed.forEach((u) => {
          if (u.name !== 'p' && u.name !== 'li' && reported < 5) {
            errors.push(label + ': <' + u.name + '> opened at line ' + u.line + ' is not closed before </' + name + '> at line ' + lineOf(cleaned, m.index));
            reported += 1;
          }
        });
      }
    }
  }
  stack.forEach((u) => {
    if (u.name !== 'p' && u.name !== 'li' && reported < 8) {
      errors.push(label + ': <' + u.name + '> opened at line ' + u.line + ' is never closed');
      reported += 1;
    }
  });
}

function check() {
  const errors = [];
  const warnings = [];

  if (!fs.existsSync(OUT)) {
    console.error('ERROR: index.html does not exist. Run: node build.js');
    process.exit(1);
  }
  const html = fs.readFileSync(OUT, 'utf8');

  /* Complete document: doctype, head metadata, stylesheet, script and asset files. */
  if (!/^\s*<!doctype html>/i.test(html)) {
    errors.push('index.html must start with <!doctype html> (otherwise the page renders in quirks mode)');
  }
  if (!/<html\b[^>]*\slang="[^"]+"/i.test(html)) {
    errors.push('index.html is missing <html lang="...">');
  }
  if (!/<head\b[^>]*>[\s\S]*<\/head>/i.test(html)) {
    errors.push('index.html is missing <head>...</head>');
  }
  if (!/<body\b[^>]*>[\s\S]*<\/body>/i.test(html)) {
    errors.push('index.html is missing <body>...</body>');
  }
  if (!/<meta\b[^>]*\scharset\s*=\s*"?utf-8"?/i.test(html)) {
    errors.push('index.html is missing <meta charset="utf-8">');
  }
  if (!/<meta\b[^>]*\sname="viewport"[^>]*\scontent="[^"]*width=device-width[^"]*"/i.test(html)) {
    errors.push('index.html is missing <meta name="viewport" content="width=device-width, initial-scale=1">');
  }
  if (!/<title>\s*[^<\s][^<]*<\/title>/i.test(html)) {
    errors.push('index.html is missing a non empty <title>');
  }
  if (!/<link\b[^>]*\srel="stylesheet"[^>]*\shref="assets\/style\.css"|<link\b[^>]*\shref="assets\/style\.css"[^>]*\srel="stylesheet"/i.test(html)) {
    errors.push('index.html is missing <link rel="stylesheet" href="assets/style.css">');
  }
  if (!/<script\b[^>]*\ssrc="assets\/app\.js"/i.test(html)) {
    errors.push('index.html is missing <script src="assets/app.js">');
  }
  for (const f of ['style.css', 'app.js']) {
    if (!fs.existsSync(path.join(SITE, 'assets', f))) {
      errors.push('asset file assets/' + f + ' does not exist');
    }
  }

  /* Forbidden sequences, in index.html and in each source fragment. */
  const scanTargets = [{ label: 'index.html', text: html }];
  if (fs.existsSync(SRC)) {
    fs.readdirSync(SRC)
      .filter((f) => f.endsWith('.html'))
      .forEach((f) => scanTargets.push({ label: 'src/' + f, text: fs.readFileSync(path.join(SRC, f), 'utf8') }));
  }
  for (const f of ['app.js', 'style.css']) {
    const p = path.join(SITE, 'assets', f);
    if (fs.existsSync(p)) {
      scanTargets.push({ label: 'assets/' + f, text: fs.readFileSync(p, 'utf8') });
    }
  }
  for (const t of scanTargets) {
    let idx = t.text.indexOf(DASH_SPACE);
    let count = 0;
    while (idx !== -1 && count < 5) {
      errors.push(t.label + ': double hyphen followed by space at line ' + lineOf(t.text, idx) + ': "' + t.text.slice(Math.max(0, idx - 25), idx + 25).replace(/\n/g, ' ') + '"');
      count += 1;
      idx = t.text.indexOf(DASH_SPACE, idx + 1);
    }
    if (t.label.endsWith('.html')) {
      const c = t.text.indexOf(COMMENT_OPEN);
      if (c !== -1) {
        errors.push(t.label + ': HTML comment at line ' + lineOf(t.text, c));
      }
    }
  }

  /* Structure of index.html without script and style bodies. */
  const structural = html.replace(/<script\b[\s\S]*?<\/script>/gi, (s) => s.replace(/[^\n]/g, ' '));

  /* Duplicate ids. */
  const idRe = /\sid\s*=\s*"([^"]*)"/g;
  const seen = new Map();
  let m;
  while ((m = idRe.exec(structural)) !== null) {
    const id = m[1];
    if (!seen.has(id)) {
      seen.set(id, []);
    }
    seen.get(id).push(lineOf(structural, m.index));
  }
  for (const [id, lines] of seen) {
    if (lines.length > 1) {
      errors.push('duplicate id "' + id + '" at lines ' + lines.join(', '));
    }
  }

  /* Anchors. */
  const hrefRe = /<a\b[^>]*?\shref\s*=\s*"([^"]*)"[^>]*>/gi;
  while ((m = hrefRe.exec(structural)) !== null) {
    const href = m[1];
    const tag = m[0];
    const line = lineOf(structural, m.index);
    if (href === '#' || href === '') {
      errors.push('empty or bare href "' + href + '" at line ' + line);
      continue;
    }
    if (href.startsWith('#')) {
      let target = href.slice(1);
      try {
        target = decodeURIComponent(target);
      } catch (e) {
        /* keep raw */
      }
      if (!seen.has(target)) {
        errors.push('anchor ' + href + ' does not resolve (line ' + line + ')');
      }
    }
    if (/\sclass\s*=\s*"[^"]*\bcite\b[^"]*"/.test(tag)) {
      if (!href.startsWith('#ref-')) {
        errors.push('a.cite href must start with #ref- (line ' + line + '): ' + href);
      }
    }
    if (/^http:\/\//i.test(href)) {
      warnings.push('plain http link at line ' + line + ': ' + href);
    }
  }

  /* Images. */
  const imgRe = /<img\b[^>]*>/gi;
  while ((m = imgRe.exec(structural)) !== null) {
    const line = lineOf(structural, m.index);
    if (!/\salt\s*=\s*"[^"]+"/.test(m[0])) {
      errors.push('img without alt text at line ' + line);
    }
    if (!/\sloading\s*=\s*"lazy"/.test(m[0])) {
      errors.push('img without loading="lazy" at line ' + line);
    }
    const src = /\ssrc\s*=\s*"([^"]*)"/.exec(m[0]);
    if (src && !/^https?:\/\//.test(src[1]) && !/^data:/.test(src[1])) {
      const p = path.join(SITE, src[1]);
      if (!fs.existsSync(p)) {
        errors.push('local image missing: ' + src[1] + ' (line ' + line + ')');
      }
    }
  }

  /* Tag balance for the whole page. */
  checkBalance('index.html', structural, errors);

  /* Panels. */
  const panelSizes = {};
  for (const s of SUBJECTS) {
    const re = new RegExp('<section\\b[^>]*\\sid="' + s.panel + '"[^>]*>([\\s\\S]*?)</section>\\s*(?=<section\\b[^>]*\\sid="tab-|<p\\b[^>]*id="shell-empty")', 'i');
    const pm = re.exec(structural);
    if (!pm) {
      errors.push('panel #' + s.panel + ' not found in index.html');
      continue;
    }
    panelSizes[s.panel] = Buffer.byteLength(pm[1].trim());
    if (pm[1].replace(/\s+/g, '').length === 0) {
      errors.push('panel #' + s.panel + ' is empty');
    }
  }

  /* Fragments. */
  console.log('Fragment size table (minimum ' + kb(MIN_FRAGMENT_BYTES) + ' each, ' + kb(MIN_SUBJECT_BYTES) + ' per subject)');
  console.log('------------------------------------------------------------');
  for (const s of SUBJECTS) {
    const files = listFragments(s.prefix);
    let total = 0;
    let hasRefs = false;
    console.log(s.name + ' (' + s.prefix + '-*)');
    if (files.length === 0) {
      console.log('  (no fragments)');
      errors.push(s.name + ': no fragments found (src/' + s.prefix + '-*.html)');
    }
    for (const f of files) {
      const text = fs.readFileSync(path.join(SRC, f), 'utf8');
      const size = Buffer.byteLength(text);
      total += size;
      const lessons = (text.match(/<section\b[^>]*class="[^"]*\blesson\b/g) || []).length;
      const hasRef = /<section\b[^>]*class="[^"]*\brefs-block\b/.test(text);
      if (hasRef) {
        hasRefs = true;
      }
      const ok = size >= MIN_FRAGMENT_BYTES;
      console.log('  ' + (ok ? 'ok  ' : 'LOW ') + f.padEnd(28) + kb(size).padStart(10) + '  lessons: ' + String(lessons).padStart(2) + '  refs-block: ' + (hasRef ? 'yes' : 'no'));
      if (!ok) {
        errors.push('fragment src/' + f + ' is ' + kb(size) + ', needs at least ' + kb(MIN_FRAGMENT_BYTES));
      }
      if (hasRef) {
        const items = (text.match(/<li\s+id="ref-[^"]+"/g) || []).length;
        if (items < 12) {
          errors.push('src/' + f + ': only ' + items + ' reference items, needs at least 12');
        }
        const refIds = new Set();
        const refRe = /<li\s+id="(ref-[^"]+)"/g;
        let rm;
        while ((rm = refRe.exec(text)) !== null) {
          refIds.add(rm[1]);
        }
        const cited = new Set();
        const citeRe = /<a\b[^>]*class="[^"]*\bcite\b[^"]*"[^>]*href="#(ref-[^"]+)"|<a\b[^>]*href="#(ref-[^"]+)"[^>]*class="[^"]*\bcite\b/g;
        let cm;
        while ((cm = citeRe.exec(text)) !== null) {
          cited.add(cm[1] || cm[2]);
        }
        const uncited = [...refIds].filter((r) => !cited.has(r));
        if (uncited.length) {
          warnings.push('src/' + f + ': references never cited in the text: ' + uncited.join(', '));
        }
      }
    }
    const subjOk = total >= MIN_SUBJECT_BYTES;
    console.log('  ' + (subjOk ? 'ok  ' : 'LOW ') + 'subject total'.padEnd(28) + kb(total).padStart(10) + '  refs-block: ' + (hasRefs ? 'yes' : 'no'));
    if (files.length && !subjOk) {
      errors.push(s.name + ': total ' + kb(total) + ' is below ' + kb(MIN_SUBJECT_BYTES));
    }
    if (files.length && !hasRefs) {
      errors.push(s.name + ': no section.refs-block found in any fragment');
    }
  }
  console.log('------------------------------------------------------------');
  console.log('index.html total: ' + kb(Buffer.byteLength(html)));

  /* Required shell hooks used by app.js. */
  for (const id of ['shell-tabs', 'shell-toc-list', 'shell-search', 'shell-search-full', 'shell-expand', 'shell-collapse', 'shell-top', 'shell-progress-bar', 'shell-home', 'shell-layout', 'shell-empty']) {
    if (!seen.has(id)) {
      errors.push('shell element #' + id + ' is missing (app.js needs it)');
    }
  }

  warnings.forEach((w) => console.log('WARN: ' + w));
  if (errors.length) {
    console.error('\nCHECK FAILED: ' + errors.length + ' problem(s)');
    errors.forEach((e) => console.error('  ERROR: ' + e));
    process.exit(1);
  }
  console.log('\nCHECK PASSED');
}

function links() {
  if (!fs.existsSync(OUT)) {
    console.log('index.html does not exist. Run: node build.js');
    return;
  }
  const html = fs.readFileSync(OUT, 'utf8');
  const urls = new Set();
  const re = /\s(?:href|src)\s*=\s*"(https:\/\/[^"]+)"/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    urls.add(m[1].replace(/&amp;/g, '&'));
  }
  const list = [...urls];
  console.log('Checking ' + list.length + ' external https link(s) with curl HEAD');
  const failures = [];
  list.forEach((u, i) => {
    const r = spawnSync('curl', ['-sI', '-L', '-o', '/dev/null', '-m', '20', '-A', 'Mozilla/5.0 (study-site-link-check)', '-w', '%{http_code}', u], { encoding: 'utf8' });
    let code = (r.stdout || '').trim();
    if (r.error) {
      code = 'curl-error';
    }
    if (code !== '200') {
      const g = spawnSync('curl', ['-s', '-L', '-o', '/dev/null', '-m', '20', '-r', '0-0', '-A', 'Mozilla/5.0 (study-site-link-check)', '-w', '%{http_code}', u], { encoding: 'utf8' });
      const code2 = (g.stdout || '').trim();
      if (code2 === '200' || code2 === '206') {
        code = code2;
      }
    }
    const good = code === '200' || code === '206';
    if (!good) {
      failures.push({ u, code });
    }
    process.stdout.write((good ? '.' : 'F') + ((i + 1) % 60 === 0 ? '\n' : ''));
  });
  console.log('\n' + (failures.length ? failures.length + ' link(s) failed:' : 'All links returned 200.'));
  failures.forEach((f) => console.log('  ' + f.code + '  ' + f.u));
}

const args = process.argv.slice(2);
if (args.includes('--check')) {
  check();
} else if (args.includes('--links')) {
  links();
} else {
  build();
}
