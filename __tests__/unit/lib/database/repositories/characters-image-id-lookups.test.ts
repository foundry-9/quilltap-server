/**
 * The characters repository's image lookups against a real in-memory SQLite
 * database (#1031): `findByDefaultImageIds` and `findByAvatarOverrideImageIds`
 * take a whole folder's image ids and ask once, for a list longer than the
 * inline `IN` limit too, and answer each character once. The single-id forms
 * answer through them.
 */

import path from 'path';
import { randomUUID } from 'crypto';
import type { Database as DatabaseType } from 'better-sqlite3';

jest.mock('@/lib/logger', () => {
  const mock = { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn() };
  mock.child.mockReturnValue(mock);
  return { logger: mock };
});

import { CharactersRepository } from '@/lib/database/repositories/characters.repository';
import { SQLiteCollection } from '@/lib/database/backends/sqlite/backend';
import { INLINE_IN_LIST_LIMIT } from '@/lib/database/backends/sqlite/in-list';

const Database = require(path.join(process.cwd(), 'node_modules', 'better-sqlite3'));

const PORTRAIT = randomUUID();
const AVATAR_A = randomUUID();
const AVATAR_B = randomUUID();
const THEN = '2026-11-01T00:00:00.000Z';

let db: DatabaseType;
let repo: CharactersRepository;
let find: jest.SpyInstance;

beforeEach(() => {
  db = new Database(':memory:');
  db.exec('CREATE TABLE characters (id TEXT PRIMARY KEY, userId TEXT, name TEXT, defaultImageId TEXT, avatarOverrides TEXT, createdAt TEXT, updatedAt TEXT)');
  const insert = db.prepare('INSERT INTO characters VALUES (?, ?, ?, ?, ?, ?, ?)');
  const add = (name: string, defaultImageId: string | null, images: string[]) =>
    insert.run(randomUUID(), randomUUID(), name, defaultImageId, JSON.stringify(images.map((imageId) => ({ chatId: randomUUID(), imageId }))), THEN, THEN);
  add('Ottoline', PORTRAIT, []);
  add('Barnaby', null, [AVATAR_A, AVATAR_B]);
  add('Cordelia', randomUUID(), [randomUUID()]);
  add('Digby', null, []);

  const collection = new SQLiteCollection(db, 'characters', ['avatarOverrides'], ['avatarOverrides'], [], [], []);
  find = jest.spyOn(collection, 'find');
  repo = new CharactersRepository();
  jest.spyOn(repo as any, 'getCollection').mockResolvedValue(collection);
  // The vault overlay is not what these lookups are about.
  jest.spyOn(repo as any, 'hydrate').mockImplementation(async (rows) => rows);
});

afterEach(() => db.close());

const names = (found: Array<{ name: string }>) => found.map((character) => character.name);

it('finds the characters using any of several images, each once, in one read', async () => {
  expect(names(await repo.findByDefaultImageIds([AVATAR_A, PORTRAIT]))).toEqual(['Ottoline']);
  expect(find).toHaveBeenCalledTimes(1);
  expect(names(await repo.findByAvatarOverrideImageIds([AVATAR_A, AVATAR_B, PORTRAIT]))).toEqual(['Barnaby']);
  expect(find).toHaveBeenCalledTimes(2);
});

it('takes a list longer than the inline IN limit', async () => {
  const many = Array.from({ length: INLINE_IN_LIST_LIMIT + 50 }, () => randomUUID());
  expect(names(await repo.findByDefaultImageIds([...many, PORTRAIT]))).toEqual(['Ottoline']);
  expect(names(await repo.findByAvatarOverrideImageIds([...many, AVATAR_B]))).toEqual(['Barnaby']);
});

it('answers none for no images, without a read', async () => {
  expect(await repo.findByDefaultImageIds([])).toEqual([]);
  expect(await repo.findByAvatarOverrideImageIds([])).toEqual([]);
  expect(find).not.toHaveBeenCalled();
});

it('answers the single-image lookups the same way', async () => {
  expect(names(await repo.findByDefaultImageId(PORTRAIT))).toEqual(['Ottoline']);
  expect(names(await repo.findByAvatarOverrideImageId(AVATAR_A))).toEqual(['Barnaby']);
  expect(await repo.findByDefaultImageId(AVATAR_A)).toEqual([]);
});
