#!/usr/bin/env node
'use strict';
// Desktop toolbar: at 1280x800 every results filter select must be wide
// enough to show its first option in full, and have a visible label.
// Plain node, no browser: reads site/index.html, simulates the base
// (desktop) .toolbar grid at a 1280px viewport, and checks the markup.
const fs = require('fs');
const path = require('path');

const html = fs.readFileSync(path.join(__dirname, '..', '..', 'site', 'index.html'), 'utf8');
const failures = [];
const check = (ok, msg) => { if (!ok) failures.push(msg); };

// Split the stylesheet where the narrow layouts begin: the rules before it are desktop rules.
const styleStart = html.indexOf('<style>');
const styleEnd = html.indexOf('</style>', styleStart);
const css = html.slice(styleStart, styleEnd);
const mediaAt = css.indexOf('@media (max-width: 1060px)');
const baseCss = mediaAt === -1 ? css : css.slice(0, mediaAt);
const mediaCss = mediaAt === -1 ? '' : css.slice(mediaAt);

const rule = (block, selector) => {
  const re = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}');
  const m = block.match(re);
  return m ? m[1] : null;
};

// --- Desktop grid: must wrap, not force 11 controls into one row ---
const toolbar = rule(baseCss, '.toolbar');
check(toolbar !== null, 'no base .toolbar rule');
let minTrack = null;
if (toolbar) {
  const cols = toolbar.match(/grid-template-columns:\s*repeat\(\s*(auto-fit|auto-fill)\s*,\s*minmax\(\s*(\d+)px/);
  check(cols !== null, '.toolbar does not wrap with repeat(auto-fit|auto-fill, minmax(...px, 1fr))');
  if (cols) minTrack = Number(cols[2]);
  check(!/repeat\(\s*8\s*,/.test(toolbar) && !/repeat\(\s*11\s*,/.test(toolbar),
    '.toolbar still forces a fixed row of selects');
}
if (minTrack !== null) {
  check(minTrack >= 150, `toolbar minmax is ${minTrack}px, below 150px`);
  // Simulate 1280px: .wrap is min(1220px, 100vw - 28px), .panel pads 9px a side.
  const wrap = Math.min(1220, 1280 - 28);
  const content = wrap - 18;
  const gapMatch = toolbar.match(/gap:\s*(?:(\d+)px\s+)?(\d+)px/);
  const gap = gapMatch ? Number(gapMatch[2]) : 7;
  const columns = Math.max(1, Math.floor((content + gap) / (minTrack + gap)));
  const track = (content - (columns - 1) * gap) / columns;
  check(track >= 150, `at 1280px each toolbar track is ${track.toFixed(1)}px, first option is cut off`);
  check(columns < 11, `at 1280px the toolbar still puts all 11 controls in one row (${columns} columns)`);
}

// Search must take a full row on desktop.
check(/\.toolbar\s*>\s*(?:\.field\.search-field|input)[^{]*\{[^}]*grid-column:\s*1\s*\/\s*-1/.test(baseCss),
  'search control is not full width on desktop');

// --- Every select: visible label above it, same id, same first option ---
const SELECTS = [
  ['gpu-filter', 'all hardware'], ['engine-filter', 'all engines'],
  ['spec-filter', 'all MTP/spec'], ['thinking-filter', 'all thinking'],
  ['family-filter', 'all families'], ['backend-filter', 'all backends'],
  ['level-filter', 'all levels'], ['prompt-filter', 'all prompts'],
];
for (const [id, firstOption] of SELECTS) {
  check(new RegExp(`<select\\s[^>]*id="${id}"`).test(html), `select #${id} missing or id changed`);
  check(new RegExp(`fillSelect\\('${id}',\\s*'${firstOption.replace('/', '\\/')}'`).test(html),
    `first option for #${id} is no longer '${firstOption}'`);
  // Label must be a visible <label for> inside the same .field wrapper as the select.
  const fieldRe = new RegExp(
    `<div class="field">\\s*<label(?![^>]*sr-only)[^>]*for="${id}"[^>]*>[^<]+</label>\\s*<select\\s[^>]*id="${id}"`, 's');
  check(fieldRe.test(html), `#${id} has no visible label above it (sr-only or missing)`);
  check(!new RegExp(`<label class="sr-only" for="${id}"`).test(html), `#${id} label is still sr-only`);
}
check(new RegExp(`<label(?![^>]*sr-only)[^>]*for="search"`).test(html), 'search has no visible label');
check(html.includes('placeholder="filter model, engine, quant, MTP, caveat"'), 'search placeholder changed');

// --- Narrow layouts must not change ---
const m1060 = mediaCss.match(/@media \(max-width: 1060px\) \{([\s\S]*?)\n    \}/);
check(m1060 !== null, '1060px media query missing');
if (m1060) {
  check(/\.toolbar\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/.test(m1060[1]),
    '1060px toolbar layout changed');
  check(/\.toolbar\s*>\s*(?:\.field\.search-field|input)[^{]*\{[^}]*grid-column:\s*1\s*\/\s*-1/.test(m1060[1]),
    '1060px search full-width rule changed');
}
check(/@media \(max-width: 720px\) \{[\s\S]*?\.toolbar\s*\{[^}]*grid-template-columns:\s*1fr/.test(mediaCss),
  '720px single-column toolbar layout changed');

// Filter logic still reads the same ids.
for (const id of [...SELECTS.map(([i]) => i), 'search', 'archived-filter', 'raw-filter']) {
  check(html.includes(`getElementById('${id}')`), `filter logic no longer reads #${id}`);
}

if (failures.length) {
  console.error(`FAIL test_site_desktop_filters.js (${failures.length}):`);
  for (const f of failures) console.error('  - ' + f);
  process.exit(1);
}
console.log('ok test_site_desktop_filters.js');
