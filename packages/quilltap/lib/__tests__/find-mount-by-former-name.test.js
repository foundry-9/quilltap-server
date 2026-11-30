/**
 * The CLI looks a document store up by name in SQL, so it mirrors the last
 * step of the server's `matchStoreRef` itself: a store still answers to a name
 * it used to carry (`doc_mount_points.formerNames`), so a script written
 * before a rename keeps working. Never a guess: two claimants match neither,
 * and a database from before the column existed has no former names.
 *
 * @jest-environment node
 */

'use strict';

const path = require('path');

// The real driver: `better-sqlite3` is auto-mocked for unit tests.
const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));
const { findMountByFormerName } = require('../db-helpers');

let db;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec(`CREATE TABLE doc_mount_points (id TEXT PRIMARY KEY, name TEXT NOT NULL, formerNames TEXT NOT NULL DEFAULT '[]')`);
});
afterEach(() => db.close());

const insert = (id, name, formerNames) =>
  db.prepare('INSERT INTO doc_mount_points (id, name, formerNames) VALUES (?, ?, ?)').run(id, name, formerNames);

it('finds the store that used to carry the name, ignoring case and surrounding space', () => {
  insert('a', 'Novel', JSON.stringify(['Novel Drafts']));
  insert('b', 'Lore', '[]');
  expect(findMountByFormerName(db, '  novel drafts ')).toMatchObject({ id: 'a', name: 'Novel' });
});

it('finds nothing for a name no store used to carry', () => {
  insert('a', 'Novel', JSON.stringify(['Novel Drafts']));
  expect(findMountByFormerName(db, 'Lore')).toBeNull();
  expect(findMountByFormerName(db, '')).toBeNull();
});

it('matches neither store when two claim one former name', () => {
  insert('a', 'One', JSON.stringify(['Shared']));
  insert('b', 'Two', JSON.stringify(['shared']));
  expect(findMountByFormerName(db, 'Shared')).toBeNull();
});

it('reads a malformed column as no former names', () => {
  insert('a', 'Novel', 'not json');
  insert('b', 'Lore', JSON.stringify({ not: 'an array' }));
  expect(findMountByFormerName(db, 'Novel Drafts')).toBeNull();
});

it('finds nothing in a database from before stores kept their former names', () => {
  const old = new Database(':memory:');
  old.exec('CREATE TABLE doc_mount_points (id TEXT PRIMARY KEY, name TEXT NOT NULL)');
  old.prepare('INSERT INTO doc_mount_points (id, name) VALUES (?, ?)').run('a', 'Novel');
  expect(findMountByFormerName(old, 'Novel Drafts')).toBeNull();
  old.close();
});
