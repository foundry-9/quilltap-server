#!/usr/bin/env node
/**
 * Checks every migration's `introducedInVersion` against the release that
 * first contained it (#759).
 *
 * The label decides what the baseline settles (`migrations/lib/baseline.ts`:
 * a skipped migration is settled when its label is strictly older than the
 * release that created the database). A label that is too old settles a
 * migration on databases that predate it; one that is too new leaves it
 * armed on databases created after it shipped. Nothing else reads the label,
 * so a wrong one goes unnoticed.
 *
 * The rule:
 *   - a migration some release tag already contains is labelled with the
 *     first such release. A release tag is `X.Y.Z` on the squashed `release`
 *     branch, so its tree is exactly what that release shipped;
 *   - a migration no release contains yet is labelled with a version after
 *     the newest release at or below the version in package.json, and no
 *     later than that version: on main, the release being worked on.
 *
 * A checkout with no release tags (a shallow CI clone) has nothing to compare
 * with; the check says so and passes.
 *
 *   node scripts/check-migration-labels.mjs          check (npm run lint)
 *   node scripts/check-migration-labels.mjs --list   print id, label and first release for every migration
 */

import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCRIPTS_DIR = path.join(ROOT, 'migrations/scripts');
const list = process.argv.includes('--list');

const require = createRequire(import.meta.url);
const { extractMigrationId } = require(path.join(ROOT, 'packages/quilltap/lib/migrations-source.js'));

/** Where a migration's id is defined: `id: '…'` or `const MIGRATION_ID = '…'`. */
const ID_DEFINITION = `(id:|MIGRATION_ID(: *[a-z]+)? *=) *['"][a-z0-9-]+['"]`;
const RELEASE_TAG = /^\d+\.\d+\.\d+$/;

function parse(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function compare(a, b) {
  const [pa, pb] = [parse(a), parse(b)];
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
}

/**
 * Every migration in the source tree: id, label and file. A file may define
 * more than one (a `-v1` and its `-v2`), so each `id:` line is paired with
 * the `introducedInVersion` that follows it inside the same object header,
 * before any function body. An `id:` in some other object (a file's local
 * `result()` helper) is closed by a `}` before any label, so it is skipped
 * rather than paired with the next definition's label.
 */
function readMigrations() {
  const found = [];
  for (const file of readdirSync(SCRIPTS_DIR).sort()) {
    if (!file.endsWith('.ts') || file === 'index.ts') continue;
    const content = readFileSync(path.join(SCRIPTS_DIR, file), 'utf8');
    const constantId = extractMigrationId(content);
    const lines = content.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const idLine = /^\s*id:\s*(?:['"]([^'"]+)['"]|(MIGRATION_ID))\s*,?\s*$/.exec(lines[i]);
      if (!idLine) continue;
      const id = idLine[1] ?? constantId;
      for (let j = i + 1; j < Math.min(i + 12, lines.length); j++) {
        if (/^\s*(async\s+)?(shouldRun|run)\b\s*[(:]/.test(lines[j])) break;
        if (/^\s*\}/.test(lines[j])) break;
        const label = /^\s*introducedInVersion:\s*['"]([^'"]+)['"]/.exec(lines[j])?.[1];
        if (label) {
          if (id) found.push({ id, label, file: `migrations/scripts/${file}` });
          break;
        }
      }
    }
  }
  return found;
}

/** The ids each release tag's tree defines, oldest release first. */
function firstReleaseOfEachId(tags) {
  const first = new Map();
  for (const tag of tags) {
    let output = '';
    try {
      output = git(['grep', '-h', '-E', ID_DEFINITION, tag, '--', 'migrations/scripts/*.ts']);
    } catch {
      // git grep exits 1 when nothing matches: a release from before migrations/scripts existed.
      continue;
    }
    for (const match of output.matchAll(/['"]([a-z0-9-]+)['"]/g)) {
      if (!first.has(match[1])) first.set(match[1], tag);
    }
  }
  return first;
}

let tags;
try {
  tags = git(['tag', '--list'])
    .split('\n')
    .map((tag) => tag.trim())
    .filter((tag) => RELEASE_TAG.test(tag))
    .sort(compare);
} catch {
  tags = [];
}
if (tags.length === 0) {
  console.log('check-migration-labels: no release tags in this checkout; nothing to compare with.');
  process.exit(0);
}

const migrations = readMigrations();
const firstRelease = firstReleaseOfEachId(tags);
const current = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const released = tags.filter((tag) => compare(tag, current) <= 0);
const newestRelease = released[released.length - 1] ?? null;

if (list) {
  for (const { id, label } of migrations) {
    console.log(`${id}\t${label}\t${firstRelease.get(id) ?? '(unreleased)'}`);
  }
  process.exit(0);
}

const problems = [];
for (const { id, label, file } of migrations) {
  if (!parse(label)) {
    problems.push(`${file}: ${id} is labelled "${label}", which is not a version.`);
    continue;
  }
  const first = firstRelease.get(id);
  if (first) {
    if (compare(label, first) !== 0) {
      problems.push(`${file}: ${id} is labelled ${label}, but ${first} is the first release that contains it.`);
    }
    continue;
  }
  const afterNewest = newestRelease === null || compare(label, newestRelease) > 0;
  if (!afterNewest || compare(label, current) > 0) {
    problems.push(
      `${file}: ${id} is in no release yet and is labelled ${label}; ` +
        `the label must be after ${newestRelease ?? 'the first release'} and no later than ${parse(current).join('.')} (package.json).`
    );
  }
}

if (problems.length > 0) {
  console.error(`check-migration-labels: ${problems.length} migration label(s) disagree with the releases:`);
  for (const problem of problems) console.error(`  ${problem}`);
  console.error('Set introducedInVersion to the release named. The label decides what the baseline settles (migrations/lib/baseline.ts).');
  process.exit(1);
}
console.log(`check-migration-labels: ${migrations.length} migration labels match their first release.`);
