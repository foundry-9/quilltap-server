'use strict';

/**
 * `quilltap file-verify` — force-download an instance's cloud-evicted data files.
 *
 * An instance can live in a cloud-synced folder (iCloud Drive on macOS today;
 * OneDrive / Google Drive File Stream on Windows later). Those providers EVICT
 * idle files to dataless placeholders. If a database file is still dataless when
 * SQLite/SQLCipher opens it, the read fails with "file is not a database" or
 * returns partially-materialized garbage — which has wedged whole startups.
 *
 * The server does this automatically at boot (Phase -1, before the .dbkey is
 * read). This command is the manual/diagnostic twin for the CLI, which opens the
 * encrypted databases directly and benefits from the same guarantee. It needs no
 * passphrase and never decrypts anything — it just reads the bytes to nowhere,
 * which is what faults a dataless file in.
 *
 * Logic MIRRORS the TypeScript source of truth at
 * `lib/startup/materialize-cloud-files.ts`. Keep them in sync.
 */

const fs = require('fs');
const path = require('path');
const { printDefaultInstanceHint } = require('./db-helpers');
const { out } = require('./cli/output');
const { CliError } = require('./cli/errors');

const DEFAULT_STALL_MS = 30_000;
const READ_CHUNK_BYTES = 8 * 1024 * 1024;

// ---------- detection (platform seam) ----------

const STAT_BLOCK_BYTES = 512;

// macOS not-fully-materialized heuristic: a real file (size > 0) whose locally
// allocated blocks hold fewer bytes than its size has not finished downloading.
// Covers both the fully-evicted placeholder (blocks === 0, mirrors SF_DATALESS)
// and the partially-materialized file (blocks > 0 but blocks*512 < size) — the
// latter still fails SQLite open with "file is not a database". A fully-resident
// file always reports blocks*512 >= size (allocation rounds up), so this never
// flags a healthy file. Zero-byte files are never flagged. Other platforms are a
// no-op, as in the server's materializeCloudFiles: on Linux a sparse or
// compressed file would read as evicted, and Windows reports no block count.
function isDetectionSupported(platform = process.platform) {
  return platform === 'darwin';
}

function isDatalessStat(stat, platform = process.platform) {
  if (!isDetectionSupported(platform)) return false;
  return stat.size > 0 && stat.blocks * STAT_BLOCK_BYTES < stat.size;
}

function listTopLevelFiles(dataDir) {
  let entries;
  try {
    entries = fs.readdirSync(dataDir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue; // skip directories (backups/) and symlinks
    const full = path.join(dataDir, entry.name);
    let stat;
    try {
      stat = fs.statSync(full);
    } catch {
      continue;
    }
    out.push({ name: entry.name, full, size: stat.size, dataless: isDatalessStat(stat) });
  }
  return out;
}

// ---------- streaming materialize with per-chunk stall guard ----------

function streamMaterialize(filePath, stallMs) {
  return new Promise((resolve, reject) => {
    const stream = fs.createReadStream(filePath, { highWaterMark: READ_CHUNK_BYTES });
    let timer;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        stream.destroy(new Error(`stalled — no data for ${Math.round(stallMs / 1000)}s`));
      }, stallMs);
    };
    arm();
    stream.on('data', () => arm()); // discard chunk; the read faults the bytes in
    stream.on('end', () => {
      clearTimeout(timer);
      resolve();
    });
    stream.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

// ---------- options ----------

/** The options file-verify reads, from what the parser read (`input.flags`). */
function options(input) {
  const f = input.flags;
  return {
    all: Boolean(f.all),
    stallMs: f['stall-ms'] !== undefined ? (Number(f['stall-ms']) || DEFAULT_STALL_MS) : DEFAULT_STALL_MS,
  };
}

// ---------- main entry point ----------

/**
 * `data`: `{ dataDir, detectionSupported, checked, targeted, downloaded,
 * failed, failedNames }`. Evicted files are what the command is for, not a
 * problem it reports: finding and fetching them is success (exit 0). A file
 * that did not finish downloading is ERROR (exit 1), with the summary as the
 * error's `details`.
 */
async function fileVerify(input, ctx) {
  const flags = options(input);
  const o = out();

  const resolved = ctx.instance();
  printDefaultInstanceHint(resolved);
  // resolved.dataDir already points at the instance's data/ directory.
  const targetDir = resolved.dataDir;

  const supported = isDetectionSupported();
  if (!supported) {
    const message =
      'Evicted-file detection is supported on macOS only; on this platform no file is reported as evicted.' +
      (flags.all ? '' : ' Pass --all to read every top-level file anyway.');
    o.warn('DETECTION_UNSUPPORTED', message, { text: message });
  }

  const files = listTopLevelFiles(targetDir);
  const targets = flags.all ? files : files.filter((f) => f.dataless);

  const summary = {
    dataDir: targetDir,
    detectionSupported: supported,
    checked: files.length,
    targeted: targets.length,
    downloaded: 0,
    failed: 0,
    failedNames: [],
  };

  if (targets.length === 0) {
    if (!o.json) {
      o.line(
        `Nothing to fetch — all ${files.length} top-level file(s) in ${targetDir} are already ashore.`,
      );
    }
    return summary;
  }

  if (!o.json) {
    o.line(
      `Fetching ${targets.length} file(s) down from the cloud (of ${files.length} top-level):`,
    );
  }

  for (let i = 0; i < targets.length; i++) {
    const file = targets[i];
    const mb = (file.size / (1024 * 1024)).toFixed(1);
    if (!o.json) {
      o.write(`  Coaxing «${file.name}» (${mb} MB) down — ${i + 1}/${targets.length}… `);
    }
    try {
      await streamMaterialize(file.full, flags.stallMs);
      summary.downloaded++;
      if (!o.json) o.line('secured.');
    } catch (err) {
      summary.failed++;
      summary.failedNames.push(file.name);
      if (!o.json) o.line(`failed (${err.message}).`);
    }
  }

  if (!o.json) {
    o.line(
      `Done — ${summary.downloaded} secured, ${summary.failed} failed.` +
        (summary.failed ? ` Failed: ${summary.failedNames.join(', ')}` : ''),
    );
  }

  if (summary.failed > 0) {
    throw new CliError(
      'ERROR',
      `${summary.failed} file(s) did not finish downloading: ${summary.failedNames.join(', ')}`,
      { hint: 'Check the connection and the cloud service, then run it again (with a larger --stall-ms for a very large file).', details: summary },
    );
  }
  return summary;
}

module.exports = {
  handlers: { fileVerify },
  options,
  isDatalessStat,
  isDetectionSupported,
};
