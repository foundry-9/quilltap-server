/**
 * `quilltap maintenance run`, step 3: the orphaned mount-index file sweep.
 *
 * A mount index whose tables came from the schema translator carries no
 * foreign keys, so deleting a `doc_mount_files` row cascades to nothing. The
 * sweep therefore deletes an orphan's document and blob payload itself, as the
 * server's `gcOrphanedFileRow` does. A bare `DELETE FROM doc_mount_files`
 * (what this step used to run) left that payload behind for good.
 *
 * @jest-environment node
 */

'use strict';

const path = require('path');
// The real driver, by absolute path: jest maps the bare specifier to a mock.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));
const { sweepOrphanedMountFiles } = require('../maintenance-commands');

// The tables as the schema translator creates them: no REFERENCES anywhere.
function createIndex({ withDocuments = true, withBlobs = true } = {}) {
  const db = new Database(':memory:');
  db.exec('CREATE TABLE doc_mount_files (id TEXT PRIMARY KEY, sha256 TEXT)');
  db.exec('CREATE TABLE doc_mount_file_links (id TEXT PRIMARY KEY, fileId TEXT, mountPointId TEXT)');
  if (withDocuments) db.exec('CREATE TABLE doc_mount_documents (id TEXT PRIMARY KEY, fileId TEXT, content TEXT)');
  if (withBlobs) db.exec('CREATE TABLE doc_mount_blobs (id TEXT PRIMARY KEY, fileId TEXT, data BLOB)');
  return db;
}

const ids = (db, table, column = 'id') =>
  db.prepare(`SELECT ${column} AS v FROM ${table} ORDER BY v`).all().map((row) => row.v);

describe('sweepOrphanedMountFiles', () => {
  it('deletes an orphaned file row together with its document and blob payload', () => {
    const db = createIndex();
    db.exec(`
      INSERT INTO doc_mount_files VALUES ('linked', 'a'), ('orphan-doc', 'b'), ('orphan-blob', 'c');
      INSERT INTO doc_mount_file_links VALUES ('link-1', 'linked', 'mp-1');
      INSERT INTO doc_mount_documents VALUES ('d-linked', 'linked', 'kept'), ('d-orphan', 'orphan-doc', 'gone');
      INSERT INTO doc_mount_blobs VALUES ('b-linked', 'linked', x'01'), ('b-orphan', 'orphan-blob', x'02');
    `);

    expect(sweepOrphanedMountFiles(db)).toBe(2);

    expect(ids(db, 'doc_mount_files')).toEqual(['linked']);
    expect(ids(db, 'doc_mount_documents')).toEqual(['d-linked']);
    expect(ids(db, 'doc_mount_blobs')).toEqual(['b-linked']);
    expect(ids(db, 'doc_mount_file_links')).toEqual(['link-1']);
  });

  it('leaves content alone while any link, in any store, still references it', () => {
    const db = createIndex();
    db.exec(`
      INSERT INTO doc_mount_files VALUES ('shared', 'a');
      INSERT INTO doc_mount_file_links VALUES ('link-1', 'shared', 'mp-1'), ('link-2', 'shared', 'mp-2');
      INSERT INTO doc_mount_documents VALUES ('d-shared', 'shared', 'kept');
    `);

    expect(sweepOrphanedMountFiles(db)).toBe(0);
    expect(ids(db, 'doc_mount_files')).toEqual(['shared']);
    expect(ids(db, 'doc_mount_documents')).toEqual(['d-shared']);
  });

  it('copes with an index that never created a payload table', () => {
    // Both payload tables are minted lazily; a document-only index has no
    // `doc_mount_blobs`, and deleting from a missing table would throw.
    const db = createIndex({ withBlobs: false });
    db.exec(`
      INSERT INTO doc_mount_files VALUES ('orphan', 'a');
      INSERT INTO doc_mount_documents VALUES ('d-orphan', 'orphan', 'gone');
    `);

    expect(sweepOrphanedMountFiles(db)).toBe(1);
    expect(ids(db, 'doc_mount_documents')).toEqual([]);

    const bare = createIndex({ withDocuments: false, withBlobs: false });
    bare.exec("INSERT INTO doc_mount_files VALUES ('orphan', 'a')");
    expect(sweepOrphanedMountFiles(bare)).toBe(1);
  });

  it('does nothing on a database with no mount-index tables', () => {
    expect(sweepOrphanedMountFiles(new Database(':memory:'))).toBe(0);
  });
});
