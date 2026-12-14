#!/usr/bin/env node
/**
 * Runs the unit suite with coverage in sequential Jest shards, then merges the
 * shards' coverage into the one report `npm run test:coverage` has always
 * written: coverage/lcov.info, coverage/lcov-report/, coverage/coverage-summary.json
 * and a text table on stdout.
 *
 *   npm run test:coverage                       3 shards (the default)
 *   COVERAGE_SHARDS=4 npm run test:coverage     any other count
 *
 * CI runs the shards on separate runners at the same time and merges them in a
 * job of its own (.github/workflows/ci.yml), with the two modes below. A
 * shard's coverage names files by absolute path, so the shards and the merge
 * must run from the same checkout path, as GitHub's runners do.
 *
 *   node scripts/test-coverage-sharded.mjs --only-shard=2/4    run one shard, no merge
 *   node scripts/test-coverage-sharded.mjs --merge-only        merge coverage/shards/<n>/coverage-final.json
 *
 * Why shards: under the v8 provider every worker sends each loaded module's
 * coverage, with its original and transformed source, back to the Jest parent,
 * and the parent holds all of it until the run ends. At ~2,400 test files that
 * outgrew a 12 GB parent heap and CI's Test job aborted (exit 134). Each shard
 * is its own parent process, so it holds only its share; the merge afterwards
 * reads plain istanbul JSON, which is far smaller. If a shard runs out of heap
 * again, raise COVERAGE_SHARDS (in package.json's test:coverage script).
 *
 * Every shard runs even when an earlier one fails, so one red run reports every
 * failing suite; the command exits non-zero when any shard failed, and writes
 * the merged report only when they all passed. The coverage thresholds in
 * jest.config.ts are 0, so checking them per shard is harmless.
 *
 * The istanbul libraries are loaded through @jest/reporters — the package Jest
 * itself writes coverage reports with — so the merge always uses the same
 * versions Jest does and needs no dependency of its own.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const COVERAGE_DIR = path.join(ROOT, 'coverage');
const SHARDS_DIR = path.join(COVERAGE_DIR, 'shards');
const JEST_BIN = path.join(ROOT, 'node_modules', 'jest', 'bin', 'jest.js');
// Per-shard parent heap. A shard holds about 1/N of what the unsharded run did.
const SHARD_HEAP_MB = 8192;

function shardCount() {
  const raw = process.env.COVERAGE_SHARDS ?? '3';
  const n = Number.parseInt(raw, 10);
  if (!Number.isInteger(n) || n < 1 || String(n) !== raw.trim()) {
    console.error(`COVERAGE_SHARDS must be a positive integer, got "${raw}"`);
    process.exit(2);
  }
  return n;
}

function runShard(index, total, extraArgs) {
  const dir = path.join(SHARDS_DIR, String(index));
  console.log(`\n=== Coverage shard ${index}/${total} ===\n`);
  const started = Date.now();
  const result = spawnSync(
    process.execPath,
    [
      '--no-sparkplug',
      `--max-old-space-size=${SHARD_HEAP_MB}`,
      JEST_BIN,
      // An array option: it swallows following bare arguments as values, so it
      // goes first and is followed by flags, never by the caller's path filters.
      '--coverageReporters=json',
      '--coverage',
      `--shard=${index}/${total}`,
      `--coverageDirectory=${dir}`,
      ...extraArgs,
    ],
    { cwd: ROOT, stdio: 'inherit', env: process.env },
  );
  const seconds = Math.round((Date.now() - started) / 1000);
  const status = result.status ?? (result.signal ? `signal ${result.signal}` : 'unknown');
  console.log(`\n=== Coverage shard ${index}/${total} finished in ${seconds}s (exit ${status}) ===`);
  return { index, ok: result.status === 0, status, file: path.join(dir, 'coverage-final.json') };
}

function mergeAndReport(files) {
  const req = createRequire(createRequire(import.meta.url).resolve('@jest/reporters/package.json'));
  const libCoverage = req('istanbul-lib-coverage');
  const libReport = req('istanbul-lib-report');
  const reports = req('istanbul-reports');

  const map = libCoverage.createCoverageMap({});
  for (const file of files) {
    map.merge(JSON.parse(readFileSync(file, 'utf8')));
  }

  const context = libReport.createContext({ dir: COVERAGE_DIR, coverageMap: map });
  for (const name of ['text', 'lcov', 'json-summary']) {
    reports.create(name).execute(context);
  }
  console.log(`\nMerged coverage from ${files.length} shard(s) for ${map.files().length} files into ${COVERAGE_DIR}`);
}

/** `--only-shard=i/n` → [i, n]; exits on anything else. */
function parseOnlyShard(value) {
  const match = /^(\d+)\/(\d+)$/.exec(value);
  const index = match ? Number(match[1]) : 0;
  const total = match ? Number(match[2]) : 0;
  if (!match || index < 1 || index > total) {
    console.error(`--only-shard takes <index>/<total> with 1 <= index <= total, got "${value}"`);
    process.exit(2);
  }
  return [index, total];
}

/** One shard, for a runner that is one of several; its coverage stays in coverage/shards/<index>/. */
function runOneShard(value, extraArgs) {
  const [index, total] = parseOnlyShard(value);
  rmSync(path.join(SHARDS_DIR, String(index)), { recursive: true, force: true });
  mkdirSync(SHARDS_DIR, { recursive: true });
  const result = runShard(index, total, extraArgs);
  if (!result.ok) process.exit(1);
  if (!existsSync(result.file)) {
    console.error(`\nShard ${index} passed but wrote no coverage-final.json — check the jest config`);
    process.exit(1);
  }
}

/** The report from shards other runners ran: every coverage/shards/<n>/coverage-final.json. */
function mergeOnly() {
  const dirs = existsSync(SHARDS_DIR) ? readdirSync(SHARDS_DIR).filter((d) => /^\d+$/.test(d)).sort((a, b) => a - b) : [];
  const files = dirs.map((d) => path.join(SHARDS_DIR, d, 'coverage-final.json'));
  const missing = files.filter((f) => !existsSync(f));
  if (files.length === 0 || missing.length > 0) {
    console.error(files.length === 0 ? `No shards under ${SHARDS_DIR}` : `Missing: ${missing.join(', ')}`);
    process.exit(1);
  }
  mergeAndReport(files);
  rmSync(SHARDS_DIR, { recursive: true, force: true });
}

function main() {
  const args = process.argv.slice(2);
  if (args.includes('--merge-only')) return mergeOnly();
  const only = args.find((a) => a.startsWith('--only-shard='));
  if (only) return runOneShard(only.slice('--only-shard='.length), args.filter((a) => a !== only));

  const total = shardCount();
  const extraArgs = process.argv.slice(2);

  rmSync(COVERAGE_DIR, { recursive: true, force: true });
  mkdirSync(SHARDS_DIR, { recursive: true });

  const results = [];
  for (let i = 1; i <= total; i++) {
    results.push(runShard(i, total, extraArgs));
  }

  const failed = results.filter((r) => !r.ok);
  if (failed.length > 0) {
    console.error(`\n${failed.length} of ${total} coverage shard(s) failed: ${failed.map((r) => `${r.index} (exit ${r.status})`).join(', ')}`);
    process.exit(1);
  }

  const missing = results.filter((r) => !existsSync(r.file));
  if (missing.length > 0) {
    console.error(`\nShard(s) ${missing.map((r) => r.index).join(', ')} passed but wrote no coverage-final.json — check the jest config`);
    process.exit(1);
  }

  mergeAndReport(results.map((r) => r.file));
  rmSync(SHARDS_DIR, { recursive: true, force: true });
}

main();
