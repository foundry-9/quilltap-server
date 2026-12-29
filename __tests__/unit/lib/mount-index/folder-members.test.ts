/**
 * Which paths of a store's index lie in a folder (S8.P1). The disk is a table
 * here, so both kinds of disk are tested on every machine; the real ones are in
 * `folder-twins.integration.test.ts`.
 */

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({ debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));

import { promises as fs } from 'fs';
import path from 'path';

import { directoriesOfRow, isSpellingOf, membersOf, membersOfMoved, otherSpellingsOf, pathWithin } from '@/lib/mount-index/folder-members';
import { defineFence } from '../../../helpers/fence';

const BASE = path.resolve('/store');
const DATABASE = { id: 'db', mountType: 'database', basePath: '' } as const;
const FOLDER = { id: 'fs', mountType: 'filesystem', basePath: BASE } as const;

/** What is on disk, by path. `foldsCase` is a disk that ignores letter case and Unicode form. */
function useDisk(folders: readonly string[], { foldsCase = false, fails }: { foldsCase?: boolean; fails?: string } = {}) {
  const key = (p: string) => (foldsCase ? p.normalize('NFC').toLowerCase() : p);
  return jest.spyOn(fs, 'lstat').mockImplementation((async (absolute: string) => {
    const asked = path.relative(BASE, String(absolute)).split(path.sep).join('/');
    if (asked === fails) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
    const at = folders.findIndex((folder) => key(folder) === key(asked));
    if (at === -1) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    return { dev: BigInt(1), ino: BigInt(100 + at) };
  }) as never);
}
const thoseIn = async (isIn: (p: string) => Promise<boolean>, paths: string[]) => {
  const found: string[] = [];
  for (const p of paths) if (await isIn(p)) found.push(p);
  return found;
};

afterEach(() => jest.restoreAllMocks());

describe('membersOf', () => {
  it('goes by the index alone in a database store', async () => {
    const lstat = useDisk([]);
    expect(await thoseIn(membersOf(DATABASE, 'Café'), ['Café/a.md', 'café/Deep/b.md', 'CAFÉ/c.md', 'Café', 'Cafés/d.md']))
      .toEqual(['Café/a.md', 'café/Deep/b.md']);
    expect(lstat).not.toHaveBeenCalled();
  });

  it('takes every path but the empty one for the store itself', async () => {
    expect(await thoseIn(membersOf(FOLDER, ''), ['a.md', 'Lore/b.md', ''])).toEqual(['a.md', 'Lore/b.md']);
  });

  it('keeps apart two directories that the disk keeps apart', async () => {
    useDisk(['Lore', 'lore']);
    expect(await thoseIn(membersOf(FOLDER, 'Lore'), ['Lore/a.md', 'lore/b.md'])).toEqual(['Lore/a.md']);
    expect(await thoseIn(membersOf(FOLDER, 'lore'), ['Lore/a.md', 'lore/b.md'])).toEqual(['lore/b.md']);
  });

  it('takes any spelling the disk has one directory for', async () => {
    useDisk(['Café'], { foldsCase: true });
    expect(await thoseIn(membersOf(FOLDER, 'Café'), ['CAFÉ/a.md', 'Cafe\u0301/b.md', 'Cafe/c.md'])).toEqual(['CAFÉ/a.md', 'Cafe\u0301/b.md']);
  });

  it('goes by the index where the disk has neither, or not the other spelling', async () => {
    useDisk([]);
    expect(await thoseIn(membersOf(FOLDER, 'Café'), ['café/a.webp', 'CAFÉ/b.webp'])).toEqual(['café/a.webp']);
    useDisk(['Lore']);
    expect(await thoseIn(membersOf(FOLDER, 'Lore'), ['lore/a.webp'])).toEqual(['lore/a.webp']);
  });

  it('does not let a folder that is not there stand for the one that is', async () => {
    useDisk(['lore']);
    expect(await isSpellingOf(FOLDER, 'lore', 'Lore')).toBe(false);
  });

  it('asks the disk once for each spelling, however many files have it', async () => {
    const lstat = useDisk(['Lore', 'lore']);
    await thoseIn(membersOf(FOLDER, 'Lore'), Array.from({ length: 5000 }, (_, i) => `${i % 2 ? 'Lore' : 'lore'}/${i}.md`));
    expect(lstat).toHaveBeenCalledTimes(2);
  });

  it('throws when the disk cannot be asked, and never answers "not there"', async () => {
    useDisk(['Lore', 'lore'], { fails: 'lore' });
    await expect(membersOf(FOLDER, 'Lore')('lore/b.md')).rejects.toThrow('EIO');
  });
});

describe('directoriesOfRow', () => {
  /** What each directory of the store holds: its subdirectories, and files with a `!`. */
  const useListings = (listings: Record<string, string[]>) =>
    jest.spyOn(fs, 'readdir').mockImplementation((async (absolute: string) => {
      const held = listings[path.relative(BASE, String(absolute)).split(path.sep).join('/')];
      if (!held) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return held.map((name) => ({ name: name.replace('!', ''), isDirectory: () => !name.endsWith('!') }));
    }) as never);

  it('answers each directory that has the row, as the disk spells it, and no file or accented twin', async () => {
    useListings({ '': ['Lore', 'lore', 'Café', 'CAFÉ', 'LORE!'], Lore: ['Deep'], lore: ['Deep', 'EMPTY'] });
    const directoriesOf = directoriesOfRow(FOLDER);
    expect(await directoriesOf('Lore')).toEqual(['Lore', 'lore']);
    expect(await directoriesOf('Lore/Deep')).toEqual(['Lore/Deep', 'lore/Deep']);
    expect(await directoriesOf('Lore/Empty')).toEqual(['lore/EMPTY']);
    expect(await directoriesOf('Lore/Bare')).toEqual([]);
    expect(await directoriesOf('Café')).toEqual(['Café']);
  });

  it('reads a directory once, however many rows are below it, and throws when it cannot be read', async () => {
    const readdir = useListings({ '': ['Lore'], Lore: ['Deep'] });
    const directoriesOf = directoriesOfRow(FOLDER);
    for (let i = 0; i < 1000; i += 1) await directoriesOf(`Lore/${i}`);
    expect(readdir).toHaveBeenCalledTimes(2);
    readdir.mockRejectedValue(Object.assign(new Error('EIO: i/o error'), { code: 'EIO' }));
    await expect(directoriesOfRow(FOLDER)('Lore')).rejects.toThrow('EIO');
  });
});

describe('membersOfMoved', () => {
  it('leaves a folder that still stands under the other spelling', async () => {
    useDisk(['Legends', 'lore']);
    expect(await thoseIn(membersOfMoved(FOLDER, 'Lore', 'Legends'), ['Lore', 'Lore/a.md', 'lore', 'lore/b.md', 'Other/c.md'])).toEqual(['Lore', 'Lore/a.md']);
  });

  it('takes the other spelling when it went too, or is the destination', async () => {
    useDisk(['Legends']);
    expect(await thoseIn(membersOfMoved(FOLDER, 'Lore', 'Legends'), ['lore/b.md'])).toEqual(['lore/b.md']);
    useDisk(['LORE'], { foldsCase: true });
    expect(await thoseIn(membersOfMoved(FOLDER, 'Lore', 'LORE'), ['lore/b.md'])).toEqual(['lore/b.md']);
  });

  it('leaves the entries where they are when the disk cannot be asked', async () => {
    useDisk(['Legends'], { fails: 'lore' });
    expect(await thoseIn(membersOfMoved(FOLDER, 'Lore', 'Legends'), ['Lore/a.md', 'lore/b.md'])).toEqual(['Lore/a.md']);
  });
});

it('otherSpellingsOf names what the disk calls the folder and the index does not', async () => {
  useDisk(['Café'], { foldsCase: true });
  expect(await otherSpellingsOf(FOLDER, 'Café', ['Café/a.md', 'café/b.md', 'CAFÉ/c.md', 'CAFÉ/d.md', 'Lore/e.md'])).toEqual(['CAFÉ']);
  expect(await otherSpellingsOf(DATABASE, 'Café', ['CAFÉ/c.md'])).toEqual([]);
});

it('pathWithin goes by names, since another spelling can have another length', () => {
  expect(pathWithin('Cafe\u0301/Deep/a.md', 'Café')).toBe('Deep/a.md');
  expect(pathWithin('a.md', '')).toBe('a.md');
});

defineFence({
  name: 'a folder change folds a store path in one way',
  door: 'membersOf / isSpellingOf (folder-members.ts) for "is this in that folder", foldStorePath for a key',
  roots: [
    'lib/mount-index/folder-members.ts',
    'lib/mount-index/folder-ops.ts',
    'lib/mount-index/folder-paths.ts',
    'lib/mount-index/folder-store-index.ts',
    'lib/background-jobs/child/child-repositories-proxy.ts',
    'lib/database/repositories/doc-mount-documents.repository.ts',
  ],
  sees: ['lib/mount-index/folder-ops.ts'],
  find: /\.toLowerCase\(/g,
  catches: ['const isIn = p.toLowerCase().startsWith(`${folder.toLowerCase()}/`)'],
  passes: ['const key = foldStorePath(p)'],
});
