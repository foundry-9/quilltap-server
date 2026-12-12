#!/usr/bin/env node
/**
 * Type-checks __tests__/ and scripts/ through tsconfig.tests.json and compares
 * the errors with a baseline that may only shrink
 * (scripts/typecheck-tests.baseline.json).
 *
 *   npm run typecheck:tests                 pass only when the errors equal the baseline
 *   npm run typecheck:tests -- --update     lower the baseline after fixing errors
 *
 * The baseline counts errors per file and per error code, with no line numbers
 * (they drift). Only files under __tests__/ and scripts/ are counted: lib/ and
 * the rest of the app are `npx tsc`'s job, and plugin sources are checked by
 * `npm run build:plugins`. Diagnostics elsewhere are printed as "not counted".
 *
 * The check fails when any count rises (a new error: fix it) and when any count
 * falls (a stale baseline: run --update and commit it), so a stale higher count
 * can never absorb a regression. --update only lowers counts and removes
 * entries; it refuses, writing nothing, when a count would rise or a new file or
 * code would appear. Raising an entry means editing the JSON by hand, visible in
 * review; the only accepted reason is a moved test file.
 *
 * The functions are exported for __tests__/unit/scripts/typecheck-tests.test.ts;
 * the command runs only when this file is executed directly.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const BASELINE_FILE = 'scripts/typecheck-tests.baseline.json';
const COUNTED_ROOTS = ['__tests__/', 'scripts/'];

const DIAGNOSTIC = /^(.+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/;
const GLOBAL_DIAGNOSTIC = /^error (TS\d+): (.*)$/;

/**
 * Parse `tsc --pretty false` output. Each diagnostic is one
 * `file(line,col): error TSnnnn: message` line, followed by indented
 * continuation lines that belong to its message. Errors with no file (a broken
 * config) and lines that fit neither shape are returned in `unparsed`.
 */
export function parseTscOutput(text, root = ROOT) {
  const diagnostics = [];
  const unparsed = [];
  let last = null;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const match = DIAGNOSTIC.exec(line);
    if (match) {
      const [, file, lineNo, col, code, message] = match;
      last = { file: normalizeFile(file, root), line: Number(lineNo), col: Number(col), code, message, text: line };
      diagnostics.push(last);
      continue;
    }
    if (last && /^\s/.test(line)) {
      last.text += `\n${line}`;
      continue;
    }
    last = null;
    unparsed.push(line);
  }
  return { diagnostics, unparsed };
}

function normalizeFile(file, root) {
  const absolute = path.isAbsolute(file) ? file : path.resolve(root, file);
  return path.relative(root, absolute).split(path.sep).join('/');
}

export function isCounted(file) {
  return COUNTED_ROOTS.some((prefix) => file.startsWith(prefix));
}

/** Split diagnostics into the counted ones and the rest. */
export function partition(diagnostics) {
  const counted = [];
  const notCounted = [];
  for (const d of diagnostics) (isCounted(d.file) ? counted : notCounted).push(d);
  return { counted, notCounted };
}

/** `{ file: { code: count } }`, keys sorted at both levels. */
export function countByFileAndCode(diagnostics) {
  const counts = {};
  for (const d of diagnostics) {
    counts[d.file] ??= {};
    counts[d.file][d.code] = (counts[d.file][d.code] ?? 0) + 1;
  }
  return sortCounts(counts);
}

export function sortCounts(counts) {
  const sorted = {};
  for (const file of Object.keys(counts).sort()) {
    const codes = {};
    for (const code of Object.keys(counts[file]).sort()) codes[code] = counts[file][code];
    sorted[file] = codes;
  }
  return sorted;
}

/**
 * Every file and code whose count differs from the baseline, as `rises` (now
 * above the baseline, including new files and codes) and `falls` (below it,
 * including entries that went to zero).
 */
export function compareCounts(counts, baseline) {
  const rises = [];
  const falls = [];
  const files = new Set([...Object.keys(counts), ...Object.keys(baseline)]);
  for (const file of [...files].sort()) {
    const now = counts[file] ?? {};
    const was = baseline[file] ?? {};
    for (const code of [...new Set([...Object.keys(now), ...Object.keys(was)])].sort()) {
      const entry = { file, code, baseline: was[code] ?? 0, now: now[code] ?? 0 };
      if (entry.now > entry.baseline) rises.push(entry);
      else if (entry.now < entry.baseline) falls.push(entry);
    }
  }
  return { rises, falls };
}

export function formatBaseline(counts) {
  return `${JSON.stringify(sortCounts(counts), null, 2)}\n`;
}

/**
 * Decide the outcome of one run from tsc's output and the baseline. Pure: the
 * caller prints `lines`, writes `write` (if any) to the baseline file and exits
 * with `exitCode`.
 */
export function evaluate({ tscOutput, baseline, update = false, root = ROOT }) {
  const lines = [];
  const { diagnostics, unparsed } = parseTscOutput(tscOutput, root);

  if (unparsed.length > 0) {
    lines.push('typecheck:tests: tsc printed output that is not a file diagnostic (a broken config?):', '');
    for (const line of unparsed) lines.push(`  ${line}`);
    return { exitCode: 1, lines, write: null };
  }

  const { counted, notCounted } = partition(diagnostics);
  if (notCounted.length > 0) {
    lines.push(`Not counted (${notCounted.length}, outside __tests__/ and scripts/; they do not fail this check):`);
    for (const d of notCounted) lines.push(`  ${d.text.split('\n')[0]}`);
    lines.push('');
  }

  const counts = countByFileAndCode(counted);
  const { rises, falls } = compareCounts(counts, baseline);
  const total = counted.length;
  const files = Object.keys(counts).length;

  if (update) {
    if (rises.length > 0) {
      lines.push('typecheck:tests --update refused: these counts would rise, and the baseline only shrinks. Nothing was written.', '');
      for (const r of rises) lines.push(`  ${r.file} ${r.code}: baseline ${r.baseline}, now ${r.now}`);
      lines.push('', 'Fix the new error. The baseline only shrinks.');
      return { exitCode: 1, lines, write: null };
    }
    if (falls.length === 0) {
      lines.push(`typecheck:tests: the baseline is already current (${total} errors in ${files} files).`);
      return { exitCode: 0, lines, write: null };
    }
    for (const f of falls) lines.push(`  ${f.file} ${f.code}: baseline ${f.baseline}, now ${f.now}`);
    lines.push('', `typecheck:tests: baseline lowered to ${total} errors in ${files} files. Commit ${BASELINE_FILE}.`);
    return { exitCode: 0, lines, write: formatBaseline(counts) };
  }

  if (rises.length === 0 && falls.length === 0) {
    lines.push(`typecheck:tests: ${total} errors in ${files} files, equal to the baseline.`);
    return { exitCode: 0, lines, write: null };
  }

  if (rises.length > 0) {
    lines.push('typecheck:tests: new type errors in __tests__/ or scripts/:', '');
    for (const r of rises) {
      lines.push(`${r.file} ${r.code}: baseline ${r.baseline}, now ${r.now}`);
      for (const d of counted) {
        if (d.file === r.file && d.code === r.code) lines.push(...d.text.split('\n').map((l) => `  ${l}`));
      }
      lines.push('');
    }
    lines.push('Fix the new error. The baseline only shrinks.');
    if (falls.length > 0) lines.push('');
  }

  if (falls.length > 0) {
    lines.push('typecheck:tests: the baseline is stale; these counts fell:', '');
    for (const f of falls) lines.push(`  ${f.file} ${f.code}: baseline ${f.baseline}, now ${f.now}`);
    lines.push('', `Run \`npm run typecheck:tests -- --update\` and commit ${BASELINE_FILE}.`);
  }

  return { exitCode: 1, lines, write: null };
}

function runTsc() {
  const result = spawnSync(
    process.execPath,
    [path.join(ROOT, 'node_modules/typescript/bin/tsc'), '-p', 'tsconfig.tests.json', '--pretty', 'false'],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }
  );
  if (result.error) throw result.error;
  // tsc exits non-zero whenever it reports a diagnostic; a non-zero exit with
  // nothing on stdout means it failed some other way.
  if (result.status !== 0 && result.stdout.trim() === '') {
    process.stderr.write(result.stderr);
    console.error(`typecheck:tests: tsc exited ${result.status} without printing a diagnostic.`);
    process.exit(1);
  }
  return result.stdout;
}

function main() {
  const update = process.argv.includes('--update');
  const baselinePath = path.join(ROOT, BASELINE_FILE);
  if (!existsSync(baselinePath)) {
    console.error(`typecheck:tests: ${BASELINE_FILE} is missing. Restore it from git; it is never regenerated from scratch.`);
    process.exit(1);
  }
  const baseline = JSON.parse(readFileSync(baselinePath, 'utf8'));
  const { exitCode, lines, write } = evaluate({ tscOutput: runTsc(), baseline, update });
  for (const line of lines) (exitCode === 0 ? console.log : console.error)(line);
  if (write !== null) writeFileSync(baselinePath, write);
  process.exit(exitCode);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) main();
