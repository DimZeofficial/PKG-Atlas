#!/usr/bin/env node
// Trim catalog descriptions to a readable length.
//
// Source harvest stores whatever the source page carried, which runs to
// several paragraphs. The detail page shows the whole thing and the card grid
// shows all of it too, so the catalog reads as a wall of text.
//
// The trim keeps whole sentences. It never cuts mid-sentence unless the first
// sentence alone is past the hard ceiling, and it never empties a description
// that had content. Entries already at or under the target are untouched.
//
// Usage:
//   node scripts/shorten-descriptions.mjs            # report only
//   node scripts/shorten-descriptions.mjs --write     # apply
//   node scripts/shorten-descriptions.mjs --target 220
//
// The originals stay in git history. Re-running with a different --target is
// the way to retune; no sidecar copy of the full text is committed, because
// the site never loads it and re-harvesting replaces descriptions anyway.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const gamesPath = join(root, 'data/games.json');

const args = process.argv.slice(2);
const write = args.includes('--write');
const targetIndex = args.indexOf('--target');
const TARGET = targetIndex >= 0 ? Number(args[targetIndex + 1]) : 280;

// A first sentence longer than this is cut at a word boundary instead of being
// kept whole. Below it the sentence stays intact even when it overshoots.
const HARD_MAX = 420;

if (!Number.isFinite(TARGET) || TARGET < 40) {
  console.error(`--target must be a number of at least 40 characters, got ${args[targetIndex + 1]}`);
  process.exit(1);
}

const doc = JSON.parse(readFileSync(gamesPath, 'utf8'));
const games = Array.isArray(doc) ? doc : doc.games;

if (!Array.isArray(games)) {
  console.error('games.json does not contain a games array');
  process.exit(1);
}

// A sentence ends at . ! ? or the ellipsis character, followed by whitespace
// and then something that can open a sentence. Requiring an opening character
// keeps "vs. Nintendo" and "4 with 1 experience" from splitting.
const SENTENCE_BREAK = /(?<=[.!?\u2026])\s+(?=["'([\u201C\u2018A-Z0-9])/g;

/** Split into sentences, keeping the terminator on each piece. */
function splitSentences(text) {
  const parts = text.split(SENTENCE_BREAK).map(s => s.trim()).filter(Boolean);
  return parts;
}

/** Collapse whitespace and strip debris a cut can leave behind. */
function tidy(text) {
  return text
    .replace(/\s+/g, ' ')
    .replace(/[\s,;:–—-]+$/u, '')
    .trim();
}

/** Cut at the last space at or under `limit`, never inside a word. */
function cutAtWord(text, limit) {
  if (text.length <= limit) return text;
  const slice = text.slice(0, limit + 1);
  const lastSpace = slice.lastIndexOf(' ');
  if (lastSpace < limit * 0.6) return text.slice(0, limit).replace(/\s+\S*$/, '');
  return slice.slice(0, lastSpace);
}

const stats = {
  total: games.length,
  alreadyShort: 0,
  trimmed: 0,
  hardCut: 0,
  skippedMarkup: 0,
  beforeTotal: 0,
  afterTotal: 0,
  longest: 0
};

const samples = [];

for (const game of games) {
  const original = typeof game.description === 'string' ? game.description : '';
  if (!original.trim()) {
    stats.alreadyShort += 1;
    continue;
  }

  // Markup would be cut mid-tag by a character-level trim. One entry carries
  // markup, so it is left alone rather than corrupted.
  if (/<[a-z]/i.test(original)) {
    stats.skippedMarkup += 1;
    stats.beforeTotal += original.length;
    stats.afterTotal += original.length;
    continue;
  }

  const flat = original.replace(/\s+/g, ' ').trim();
  stats.beforeTotal += flat.length;

  if (flat.length <= TARGET) {
    stats.alreadyShort += 1;
    stats.afterTotal += flat.length;
    if (flat !== original) game.description = flat;
    continue;
  }

  const sentences = splitSentences(flat);
  let kept = '';
  for (const sentence of sentences) {
    const candidate = kept ? `${kept} ${sentence}` : sentence;
    if (candidate.length > TARGET && kept) break;
    kept = candidate;
    if (kept.length >= TARGET) break;
  }

  // A first sentence past the hard ceiling is cut at a word boundary rather
  // than kept whole; anything under it stays intact even if it overshoots.
  if (kept.length > HARD_MAX) {
    const first = sentences[0] || flat;
    kept = first.length > HARD_MAX ? tidy(cutAtWord(first, HARD_MAX)) : kept;
    stats.hardCut += 1;
  }

  if (!kept) {
    // No usable sentence structure at all. Fall back to a word cut.
    kept = tidy(cutAtWord(flat, TARGET));
    stats.hardCut += 1;
  }

  kept = tidy(kept);
  if (!kept) {
    stats.beforeTotal += 0;
    continue;
  }

  stats.trimmed += 1;
  stats.afterTotal += kept.length;
  if (kept.length > stats.longest) stats.longest = kept.length;

  if (samples.length < 3 && flat.length > 900) {
    samples.push({ title: game.title, before: flat.length, after: kept.length, kept });
  }

  if (write && kept !== game.description) game.description = kept;
}

const pct = before => (before ? Math.round(((before - stats.afterTotal) / before) * 100) : 0);

console.log(`target ${TARGET} chars, hard ceiling ${HARD_MAX}`);
console.log(`entries           ${stats.total}`);
console.log(`already short     ${stats.alreadyShort}`);
console.log(`trimmed           ${stats.trimmed}`);
console.log(`word-level cuts   ${stats.hardCut}`);
console.log(`skipped (markup)  ${stats.skippedMarkup}`);
console.log(`chars             ${stats.beforeTotal} -> ${stats.afterTotal} (${pct(stats.beforeTotal)}% smaller)`);
console.log(`longest after     ${stats.longest}`);

for (const sample of samples) {
  console.log(`\n${sample.title}: ${sample.before} -> ${sample.after}`);
  console.log(`  ${sample.kept}`);
}

if (write) {
  const out = Array.isArray(doc) ? games : { ...doc, games };
  writeFileSync(gamesPath, `${JSON.stringify(out, null, 2)}\n`, 'utf8');
  console.log(`\nwrote ${gamesPath}`);
} else {
  console.log('\ndry run. pass --write to apply.');
}