/**
 * `quilltap maintenance run` and `maintenance status` (S16.P2):
 *   - `maintenance run` leaves `instance_settings.lastMaintenanceSweepAt`
 *     alone so the server still runs its own full daily pass.
 *   - Only a missing mount-index file counts as "none"; an unreadable mount
 *     index or a failed delete is reported, with `maintenance run` finishing
 *     the remaining sweeps and exiting 1, and `maintenance status` warning
 *     instead of claiming the file is absent.
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const {
  buildFixtureInstance,
  loadDriver,
  insert,
  BIN,
} = require('../../../helpers/cli-fixture-instance');

const OLD_TIME = '2020-01-01T00:00:00.000Z';

describe('quilltap maintenance run and status (S16.P2)', () => {
  let fixture;

  const dataFile = (name) => path.join(fixture.root, 'data', name);

  function runCli(args) {
    return spawnSync(process.execPath, [BIN, ...args, '-d', fixture.root], {
      encoding: 'utf8',
      env: {
        ...process.env,
        NO_COLOR: '1',
        HOME: fixture.root,
        USERPROFILE: fixture.root,
        APPDATA: fixture.root,
      },
    });
  }

  function withDb(fileName, fn) {
    const Database = loadDriver();
    const db = new Database(dataFile(fileName));
    try {
      return fn(db);
    } finally {
      db.close();
    }
  }

  function writeGarbageMountIndex() {
    fs.writeFileSync(dataFile('quilltap-mount-index.db'), Buffer.alloc(4096, 0x61));
  }

  beforeEach(() => {
    fixture = buildFixtureInstance();
    withDb('quilltap.db', (db) => {
      insert(db, 'instance_settings', {
        key: 'lastMaintenanceSweepAt',
        value: OLD_TIME,
      });
      insert(db, 'background_jobs', {
        id: 'old-job',
        userId: 'u1',
        type: 'MEMORY_EXTRACTION',
        status: 'COMPLETED',
        scheduledAt: OLD_TIME,
        completedAt: OLD_TIME,
        createdAt: OLD_TIME,
        updatedAt: OLD_TIME,
      });
    });
  });

  afterEach(() => {
    fixture.cleanup();
  });

  it('leaves lastMaintenanceSweepAt alone when set, and does not create it when absent', () => {
    const r1 = runCli(['maintenance', 'run', '--write', '--json']);
    expect(r1.status).toBe(0);

    const after1 = withDb('quilltap.db', (db) => ({
      oldJob: db.prepare("SELECT id FROM background_jobs WHERE id = 'old-job'").get(),
      lastSweep: db
        .prepare("SELECT value FROM instance_settings WHERE key = 'lastMaintenanceSweepAt'")
        .get(),
    }));
    expect(after1.oldJob).toBeUndefined();
    expect(after1.lastSweep).toEqual({ value: OLD_TIME });

    // Second case: delete the row first; after the run there is still no such row.
    withDb('quilltap.db', (db) => {
      db.prepare("DELETE FROM instance_settings WHERE key = 'lastMaintenanceSweepAt'").run();
    });

    const r2 = runCli(['maintenance', 'run', '--write', '--json']);
    expect(r2.status).toBe(0);

    const after2 = withDb('quilltap.db', (db) =>
      db
        .prepare("SELECT value FROM instance_settings WHERE key = 'lastMaintenanceSweepAt'")
        .get()
    );
    expect(after2).toBeUndefined();
  });

  it('fails the run in JSON mode when the mount index cannot be read, after finishing other sweeps', () => {
    writeGarbageMountIndex();

    const r = runCli(['maintenance', 'run', '--write', '--json']);
    expect(r.status).toBe(1);

    const doc = JSON.parse(r.stdout);
    expect(doc.ok).toBe(false);
    expect(doc.error.code).toBe('ERROR');
    expect(doc.error.details.orphanedFiles).toBeNull();
    expect(doc.error.details.completedJobs).toBe(1);
    expect(doc.warnings).toHaveLength(1);
    expect(doc.warnings[0].code).toBe('MOUNT_INDEX_UNREADABLE');

    const oldJob = withDb('quilltap.db', (db) =>
      db.prepare("SELECT id FROM background_jobs WHERE id = 'old-job'").get()
    );
    expect(oldJob).toBeUndefined();
    expect(fs.existsSync(dataFile('quilltap.lock'))).toBe(false);
  });

  it('reports the failed orphaned-files sweep in text mode and exits 1', () => {
    writeGarbageMountIndex();

    const r = runCli(['maintenance', 'run', '--write']);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('Maintenance run finished, but one sweep failed:');
    expect(r.stdout).toMatch(/Swept orphaned mount files:\s+\(failed\)/);
    expect(r.stdout).not.toMatch(/Swept orphaned mount files:\s+0/);
    expect(r.stderr).toContain('could not be swept');
  });

  it('fails the run when the mount index opens but refuses the delete', () => {
    withDb('quilltap-mount-index.db', (db) => {
      insert(db, 'doc_mount_files', {
        id: 'orphan-file',
        sha256: 'z'.repeat(64),
        fileType: 'markdown',
        source: 'database',
        fileSizeBytes: 40,
        createdAt: OLD_TIME,
        updatedAt: OLD_TIME,
      });
      db.exec(
        "CREATE TRIGGER refuse BEFORE DELETE ON doc_mount_files BEGIN SELECT RAISE(ABORT, 'refused by the test'); END"
      );
    });

    const r = runCli(['maintenance', 'run', '--write', '--json']);
    expect(r.status).toBe(1);

    const doc = JSON.parse(r.stdout);
    expect(doc.ok).toBe(false);
    expect(doc.error.code).toBe('ERROR');
    expect(doc.error.details.orphanedFiles).toBeNull();
    expect(doc.error.message).toContain('refused by the test');
    expect(doc.warnings).toHaveLength(1);
    expect(doc.warnings[0].code).toBe('MOUNT_INDEX_UNREADABLE');

    const orphan = withDb('quilltap-mount-index.db', (db) =>
      db.prepare("SELECT id FROM doc_mount_files WHERE id = 'orphan-file'").get()
    );
    expect(orphan).toEqual({ id: 'orphan-file' });

    const oldJob = withDb('quilltap.db', (db) =>
      db.prepare("SELECT id FROM background_jobs WHERE id = 'old-job'").get()
    );
    expect(oldJob).toBeUndefined();
    expect(fs.existsSync(dataFile('quilltap.lock'))).toBe(false);
  });

  it('status warns and prints (could not be read) when the mount index is unreadable', () => {
    writeGarbageMountIndex();

    const text = runCli(['maintenance', 'status']);
    expect(text.status).toBe(0);
    expect(text.stdout).toContain('(could not be read)');
    expect(text.stdout).not.toContain('(no mount-index db)');
    expect(text.stderr).toContain('could not be counted');

    const json = runCli(['maintenance', 'status', '--json']);
    expect(json.status).toBe(0);
    const doc = JSON.parse(json.stdout);
    expect(doc.ok).toBe(true);
    expect(doc.data.orphanedMountIndexFiles).toBeNull();
    expect(doc.warnings.map((w) => w.code)).toContain('MOUNT_INDEX_UNREADABLE');
  });

  it('treats a missing mount index as none in status and run', () => {
    fs.rmSync(dataFile('quilltap-mount-index.db'));

    const statusText = runCli(['maintenance', 'status']);
    expect(statusText.status).toBe(0);
    expect(statusText.stdout).toContain('(no mount-index db)');

    const statusJson = runCli(['maintenance', 'status', '--json']);
    expect(statusJson.status).toBe(0);
    const statusDoc = JSON.parse(statusJson.stdout);
    expect(statusDoc.data.orphanedMountIndexFiles).toBeNull();
    expect(statusDoc.warnings).toEqual([]);

    const runJson = runCli(['maintenance', 'run', '--write', '--json']);
    expect(runJson.status).toBe(0);
    const runDoc = JSON.parse(runJson.stdout);
    expect(runDoc.data.orphanedFiles).toBe(0);
    expect(runDoc.warnings).toEqual([]);
  });

  it('treats a mount index without its tables as holding no orphans', () => {
    fs.writeFileSync(dataFile('quilltap-mount-index.db'), '');

    const statusJson = runCli(['maintenance', 'status', '--json']);
    expect(statusJson.status).toBe(0);
    const statusDoc = JSON.parse(statusJson.stdout);
    expect(statusDoc.data.orphanedMountIndexFiles).toBe(0);
    expect(statusDoc.warnings).toEqual([]);

    const runJson = runCli(['maintenance', 'run', '--write', '--json']);
    expect(runJson.status).toBe(0);
    const runDoc = JSON.parse(runJson.stdout);
    expect(runDoc.data.orphanedFiles).toBe(0);
    expect(runDoc.warnings).toEqual([]);
  });
});
