/**
 * @jest-environment node
 *
 * Output-module behaviour the S4.P3 review asked for, driven through the
 * binary on fixture instances:
 *
 * - a table of ~200,000 rows prints (widths by a loop, not a spread);
 * - `docs read` of a large filesystem file streams with backpressure and
 *   arrives byte for byte;
 * - what `instances restore-key` rests on (the proof table) is its preview,
 *   shown in every output mode; since Phase 4 the guard (§5.5) replaces its
 *   confirmation questions, so without --write it changes nothing and exits 2;
 * - the `--lock-override` warning about a live holder always prints on stderr.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const { buildFixtureInstance, loadDriver, BIN, QUILLTAP_PKG } = require('../../../helpers/cli-fixture-instance');

const env = (extra = {}) => ({ ...process.env, NO_COLOR: '1', ...extra });

describe('large output', () => {
  let fixture;
  beforeAll(() => { fixture = buildFixtureInstance(); });
  afterAll(() => fixture.cleanup());

  it('prints a 200,000-row raw SQL table', () => {
    const sql = 'WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM c WHERE x<200000) SELECT x FROM c';
    const r = spawnSync(process.execPath, [BIN, 'db', sql, '-d', fixture.root], {
      encoding: 'utf8', env: env(), maxBuffer: 64 * 1024 * 1024,
    });
    expect(r.stderr).not.toMatch(/Maximum call stack/);
    expect(r.status).toBe(0);
    const lines = r.stdout.trimEnd().split('\n');
    expect(lines[0].trim()).toBe('x');
    expect(lines[lines.length - 1].trim()).toBe('200000');
  }, 60000);

  it('docs read streams a large filesystem file through unchanged', () => {
    const Database = loadDriver();
    const storeDir = path.join(fixture.root, 'store');
    fs.mkdirSync(storeDir);
    const bytes = crypto.randomBytes(24 * 1024 * 1024);
    fs.writeFileSync(path.join(storeDir, 'big.bin'), bytes);
    const db = new Database(path.join(fixture.root, 'data', 'quilltap-mount-index.db'));
    const t = new Date().toISOString();
    db.prepare(`INSERT INTO doc_mount_points (id, name, basePath, mountType, createdAt, updatedAt) VALUES (?, ?, ?, 'filesystem', ?, ?)`)
      .run('fs-store-1', 'Folder', storeDir, t, t);
    db.prepare(`INSERT INTO doc_mount_files (id, sha256, fileType, source, fileSizeBytes, createdAt, updatedAt) VALUES (?, ?, 'binary', 'filesystem', ?, ?, ?)`)
      .run('fs-file-1', 'z'.repeat(64), bytes.length, t, t);
    db.prepare(`INSERT INTO doc_mount_file_links (id, fileId, mountPointId, relativePath, fileName, lastModified, createdAt, updatedAt) VALUES (?, ?, ?, 'big.bin', 'big.bin', ?, ?, ?)`)
      .run('fs-link-1', 'fs-file-1', 'fs-store-1', t, t, t);
    db.close();

    const r = spawnSync(process.execPath, [BIN, 'docs', 'read', 'Folder', 'big.bin', '--force', '-d', fixture.root], {
      env: env(), maxBuffer: 64 * 1024 * 1024,
    });
    expect(r.status).toBe(0);
    expect(Buffer.compare(r.stdout, bytes)).toBe(0);
  }, 60000);
});

describe('restore-key shows what it rests on, whatever the output mode, and writes only with --write', () => {
  let root;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-restore-prompt-'));
    const Database = loadDriver();
    fs.mkdirSync(path.join(root, 'data'));
    // Unencrypted databases: the pepper cannot be proved, which the preview says.
    for (const file of ['quilltap.db', 'quilltap-llm-logs.db', 'quilltap-mount-index.db']) {
      const db = new Database(path.join(root, 'data', file));
      db.exec('CREATE TABLE t (a TEXT)');
      db.close();
    }
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  const run = (extra) => spawnSync(process.execPath, [BIN, 'instances', 'restore-key', '-d', root, ...extra], {
    encoding: 'utf8',
    input: 'y\n',
    env: env({ ENCRYPTION_MASTER_PEPPER: crypto.randomBytes(32).toString('base64'), HOME: root }),
  });
  const keyFile = () => path.join(root, 'data', 'quilltap.dbkey');

  it.each([[['-q']], [[]]])('restore-key %j without --write: the proof table, then WRITE_REQUIRED (2)', (extra) => {
    const r = run(extra);
    expect(r.stdout).toMatch(/quilltap\.db\s+unencrypted \(nothing to check against\)/);
    expect(r.stdout).toMatch(/No encrypted database exists here/);
    expect(r.stdout).toMatch(/Would write .*quilltap\.dbkey/);
    expect(r.stderr).toMatch(/^Error: Nothing was changed; add --write to apply, or --dry-run to preview\./m);
    // A piped stdin is not a terminal: the "y" on it is never read as an answer.
    expect(r.status).toBe(2);
    expect(fs.existsSync(keyFile())).toBe(false);
  });

  it('restore-key --json without --write: the preview is error.details', () => {
    const r = run(['--json']);
    expect(r.status).toBe(2);
    const env = JSON.parse(r.stdout);
    expect(env.error.code).toBe('WRITE_REQUIRED');
    expect(env.error.details).toEqual(expect.objectContaining({ proved: false, pepperSource: 'environment', existing: 'none' }));
    expect(fs.existsSync(keyFile())).toBe(false);
  });

  it('restore-key --dry-run: the preview is the result (0)', () => {
    const r = run(['--dry-run', '--json']);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).data).toEqual(expect.objectContaining({ dryRun: true, proved: false }));
    expect(fs.existsSync(keyFile())).toBe(false);
  });

  it('restore-key without --write names the passphrase choice in its hint', () => {
    const r = run(['--json']);
    expect(JSON.parse(r.stdout).error.hint).toMatch(/--passphrase <passphrase>.*--no-passphrase/);
  });

  it.each([['--write'], ['--yes'], ['-y']])('restore-key %s --no-passphrase writes the key file, with no passphrase', (flag) => {
    const r = run([flag, '--no-passphrase', '--json']);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).data).toEqual(expect.objectContaining({ passphrase: 'none', proved: false }));
    expect(fs.existsSync(keyFile())).toBe(true);
  });

  it('restore-key --write --passphrase writes the key file under that passphrase', () => {
    const r = run(['--write', '--passphrase', 'brass-lantern', '--json']);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).data).toEqual(expect.objectContaining({ passphrase: 'set' }));
    expect(fs.existsSync(keyFile())).toBe(true);
  });

  it('restore-key --write with neither, off a terminal: INPUT_REQUIRED (2), naming both, before the lock', () => {
    const r = run(['--write', '--json']);
    expect(r.status).toBe(2);
    const e = JSON.parse(r.stdout).error;
    expect(e.code).toBe('INPUT_REQUIRED');
    expect(e.hint).toMatch(/--passphrase <passphrase>.*--no-passphrase/);
    expect(fs.existsSync(keyFile())).toBe(false);
    expect(fs.existsSync(path.join(root, 'data', 'quilltap.lock'))).toBe(false);
  });
});

describe('--lock-override always warns about a live holder', () => {
  let root;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'qtap-override-warn-'));
    fs.mkdirSync(path.join(root, 'data'));
    const now = new Date().toISOString();
    fs.writeFileSync(path.join(root, 'data', 'quilltap.lock'), JSON.stringify({
      pid: process.pid, hostname: os.hostname(), startedAt: now, lastHeartbeat: now,
      environment: 'local', processTitle: 'node', processArgv0: process.argv[0], history: [],
    }));
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  it.each([[['-q']], [['--json']], [['--json', '-q']]])('%j', (extra) => {
    const r = spawnSync(process.execPath, [BIN, 'db', '--lock-override', '-d', root, ...extra], { encoding: 'utf8', env: env() });
    expect(r.status).toBe(0);
    expect(r.stderr).toContain(`WARNING: Overriding lock held by live process (PID ${process.pid}, local).`);
    if (extra.includes('--json')) {
      expect(JSON.parse(r.stdout).warnings.map((w) => w.code)).toContain('LOCK_OVERRIDDEN_HELD');
    }
  });
});

describe('the sink copies a stream with backpressure', () => {
  it('pauses while the destination is full and resumes on drain', async () => {
    const { Readable, Writable } = require('stream');
    const output = require(path.join(QUILLTAP_PKG, 'lib', 'cli', 'output'));
    let maxBuffered = 0;
    const received = [];
    const dest = new Writable({
      highWaterMark: 1,
      write(chunk, _enc, cb) {
        // What sits in the destination's buffer, waiting: without backpressure
        // the whole source piles up here.
        maxBuffered = Math.max(maxBuffered, this.writableLength);
        received.push(chunk);
        setImmediate(cb);
      },
    });
    const chunks = Array.from({ length: 200 }, (_, i) => Buffer.from(`chunk ${i}\n`));
    const source = Readable.from(chunks, { objectMode: false });
    const sink = output.createOutput({ stdout: dest, stderr: { write() {} } });
    await sink.streamFrom(source);
    await new Promise((r) => dest.end(r));
    expect(Buffer.concat(received).toString()).toBe(Buffer.concat(chunks).toString());
    // Backpressure: the reader never ran far ahead of the writer.
    expect(maxBuffered).toBeLessThanOrEqual(2 * 'chunk 199\n'.length);
    expect(dest.writableLength).toBe(0);
  });
});
