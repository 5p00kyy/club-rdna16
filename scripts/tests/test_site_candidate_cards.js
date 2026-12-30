'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const html = fs.readFileSync(path.join(root, 'site', 'index.html'), 'utf8');
const data = JSON.parse(fs.readFileSync(path.join(root, 'site', 'data', 'presets.json'), 'utf8'));

// Pull the real helpers and renderer out of the page, in isolation.
function sliceBetween(startMarker, endMarker) {
  const start = html.indexOf(startMarker);
  assert.notEqual(start, -1, `marker not found: ${startMarker}`);
  const end = html.indexOf(endMarker, start);
  assert.notEqual(end, -1, `end marker not found after ${startMarker}: ${endMarker}`);
  return html.slice(start, end);
}

const code = [
  sliceBetween('    const formatNumber', '    const get ='),
  sliceBetween('    const get =', '    const unique ='),
  sliceBetween('    const escapeHtml', '    const laneLabel'),
  sliceBetween('    const laneLabel', '    const renderPresetCards'),
  sliceBetween('    const renderPresetCards', '    const presetStatus ='),
  sliceBetween('    const presetStatus =', '    const presetStatusRank'),
  sliceBetween('    const presetStatusRank', '    const presetBadgeClass'),
  sliceBetween('    const presetBadgeClass', '    const renderTierBar'),
].join('\n');

const captured = { html: '' };
const documentStub = {
  getElementById(id) {
    if (id === 'preset-list') return { set innerHTML(v) { captured.html = v; }, get innerHTML() { return captured.html; } };
    return { textContent: '', setAttribute() {}, classList: { toggle() {} } };
  },
  querySelectorAll() { return []; },
};

const factory = new Function(
  'document', 'GITHUB_BLOB', 'presetTier', 'allPresetCards',
  code + '\nrenderPresetCards(); return { formatNumber };'
);
const { formatNumber } = factory(documentStub, 'https://example.invalid/', 'all', data.presets);

const articles = captured.html.split('<article class="preset-card">').slice(1);
assert.equal(articles.length, data.presets.length, 'one article per preset card');
const byTitle = new Map();
for (const card of data.presets) {
  const article = articles.find((a) => a.includes(card.preset.title));
  assert.ok(article, `rendered article for ${card.preset.id}`);
  byTitle.set(card.preset.id, article);
}

const candidates = data.presets.filter((c) => !(c.published_evidence || []).length);
assert.ok(candidates.length >= 3, 'expected at least three candidate cards');
for (const card of candidates) {
  const article = byTitle.get(card.preset.id);
  const target = card.preset.context.target_tokens;
  assert.ok(Number.isFinite(target), `${card.preset.id} carries a target_tokens`);
  assert.ok(article.includes('target context (unvalidated)'), `${card.preset.id}: target label`);
  assert.ok(article.includes(formatNumber(target, 0)), `${card.preset.id}: shows target ${target}`);
  assert.ok(!article.includes('n/a'), `${card.preset.id}: no n/a`);
  assert.ok(!article.includes('n/a tok/s'), `${card.preset.id}: no n/a tok/s`);
  assert.ok(!article.includes('0 retrieval'), `${card.preset.id}: no 0 retrieval`);
  assert.equal((article.match(/no evidence yet/g) || []).length, 2, `${card.preset.id}: prefill and decode both say no evidence yet`);
  assert.ok(
    article.includes('No published evidence yet. Candidate until the uncached high-context profile passes review.'),
    `${card.preset.id}: candidate subline`
  );
}

// Cards with published evidence keep their measured text, unchanged.
for (const card of data.presets.filter((c) => (c.published_evidence || []).length)) {
  const article = byTitle.get(card.preset.id);
  const evidence = card.published_evidence[0];
  assert.ok(article.includes('tested context tier'), `${card.preset.id}: tested tier label`);
  assert.ok(article.includes(formatNumber(evidence.context.highest_useful_tokens, 0)), `${card.preset.id}: tested tier value`);
  assert.ok(article.includes(formatNumber(evidence.evidence.metrics.median_prefill_tok_s, 1) + ' tok/s'), `${card.preset.id}: prefill value`);
  assert.ok(article.includes(formatNumber(evidence.evidence.metrics.median_decode_tok_s, 1) + ' tok/s'), `${card.preset.id}: decode value`);
  assert.ok(article.includes(' actual prompt tokens · '), `${card.preset.id}: evidence subline`);
  assert.ok(article.includes(evidence.evidence.checks.retrieval_repeats + ' retrieval + ' + evidence.evidence.checks.sustained_generation_repeats + ' sustained checks'), `${card.preset.id}: check counts`);
  assert.ok(!article.includes('target context (unvalidated)'), `${card.preset.id}: no target label on evidence card`);
  assert.ok(!article.includes('no evidence yet'), `${card.preset.id}: no no-evidence text on evidence card`);
}

// The recommended card, pinned verbatim for its metric block.
const recommended = data.presets.find((c) => c.preset.status === 'recommended');
const recArticle = byTitle.get(recommended.preset.id);
assert.ok(recArticle.includes('<div class="k">tested context tier</div><div class="v">65,536</div>'), 'recommended tested tier');
assert.ok(recArticle.includes('<div class="k">prefill median</div><div class="v">357.3 tok/s</div>'), 'recommended prefill');
assert.ok(recArticle.includes('<div class="k">sustained decode</div><div class="v">30.4 tok/s</div>'), 'recommended decode');

// Synthetic doors: evidence presence, not status, decides the branch.
function render(cards) {
  const local = { html: '' };
  const doc = {
    getElementById(id) {
      if (id === 'preset-list') return { set innerHTML(v) { local.html = v; }, get innerHTML() { return local.html; } };
      return { textContent: '', setAttribute() {}, classList: { toggle() {} } };
    },
    querySelectorAll() { return []; },
  };
  factory(doc, 'https://example.invalid/', 'all', cards);
  return local.html;
}
const withEvidence = structuredClone(candidates[0]);
withEvidence.preset.status = 'candidate';
withEvidence.published_evidence = structuredClone(data.presets.find((c) => c.preset.status === 'recommended').published_evidence);
const noKey = structuredClone(candidates[1]);
delete noKey.published_evidence;
const noTarget = structuredClone(candidates[2]);
delete noTarget.preset.context;
const synthetic = render([withEvidence, noKey, noTarget]);
const synthByTitle = new Map(synthetic.split('<article class="preset-card">').slice(1).map((a) => [a, a]));
assert.ok([...synthByTitle.keys()].some((a) => a.includes('tested context tier') && a.includes('no evidence yet') === false), 'candidate status with published evidence keeps evidence branch');
assert.ok([...synthByTitle.keys()].some((a) => a.includes('target context (unvalidated)') && a.includes('102,400') && a.includes('no evidence yet')), 'missing published_evidence key takes target branch');
assert.ok([...synthByTitle.keys()].some((a) => a.includes('target context (unvalidated)') && a.includes('>n/a</div>')), 'missing target falls back to n/a, no invented number');

// Layout at 1280x800: "no evidence yet" (117 px) overflowed its 77 px box
// because .preset-metric .v is nowrap. Only those values may wrap; the
// base rule and every evidence value keep their one-line look.
assert.ok(
  /\.preset-metric \.v \{[^}]*white-space: nowrap;/.test(html),
  'base .preset-metric .v rule keeps white-space: nowrap'
);
assert.ok(
  /\.preset-metric \.v\.v-wrap \{[^}]*white-space: normal;/.test(html),
  '.preset-metric .v.v-wrap rule allows wrapping'
);
for (const card of candidates) {
  const article = byTitle.get(card.preset.id);
  assert.equal(
    (article.match(/<div class="v v-wrap">no evidence yet<\/div>/g) || []).length,
    2,
    `${card.preset.id}: prefill and decode use the wrapping class`
  );
  assert.equal((article.match(/<div class="v">no evidence yet<\/div>/g) || []).length, 0,
    `${card.preset.id}: no evidence value uses the nowrap class`);
  assert.ok(article.includes(`<div class="v">${formatNumber(card.preset.context.target_tokens, 0)}</div>`),
    `${card.preset.id}: context target keeps the one-line class`);
}
for (const card of data.presets.filter((c) => (c.published_evidence || []).length)) {
  assert.ok(!byTitle.get(card.preset.id).includes('v-wrap'),
    `${card.preset.id}: evidence values never use the wrapping class`);
}
assert.ok(!synthetic.includes('<div class="v">no evidence yet</div>'),
  'synthetic candidate cards: no nowrap no-evidence values');
assert.equal(
  (synthetic.match(/<div class="v v-wrap">no evidence yet<\/div>/g) || []).length,
  4,
  'synthetic candidate cards: two candidate cards wrap, evidence card does not'
);

console.log(`candidate cards: ${candidates.length} checked, evidence cards unchanged`);
