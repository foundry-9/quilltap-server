/**
 * A subprompt's identity survives a rename (refactor 4.17, data-model
 * leftovers §5.4, item T-c).
 *
 * A chat seat stores subprompt ids in `participants[].selectedSubpromptIds`.
 * The id is the file's frontmatter `id:` when it carries a valid one, and the
 * file name without `.md` otherwise, so a file renamed in the Scriptorium
 * after it has been saved once stays selected. Saving stamps the id; two
 * files claiming one id are separated; a new subprompt never takes an id a
 * renamed file still holds.
 *
 * The mount-index database store is an in-memory fake (as in
 * `lib/subprompts/__tests__/subprompts.test.ts`), so the file contents and
 * paths are exactly what the store would hold.
 */

// ── Subject ─────────────────────────────────────────────────────────────────
import {
  SUBPROMPTS_FOLDER,
  listCharacterSubprompts,
  readCharacterSubprompt,
  resolveSelectedSubprompts,
  createCharacterSubprompt,
  updateCharacterSubprompt,
  deleteCharacterSubprompt,
} from '@/lib/subprompts/subprompts';

// ── Mocks ─────────────────────────────────────────────────────────────────────
import {
  writeDatabaseDocument,
  readDatabaseDocument,
  listDatabaseFiles,
  deleteDatabaseDocument,
} from '@/lib/mount-index/database-store';
import { getRepositories } from '@/lib/repositories/factory';
import { parseFrontmatter } from '@/lib/doc-edit/markdown-parser';

jest.mock('@/lib/mount-index/database-store', () => {
  const actual = jest.requireActual('@/lib/mount-index/database-store');
  return {
    ...actual,
    writeDatabaseDocument: jest.fn(),
    readDatabaseDocument: jest.fn(),
    listDatabaseFiles: jest.fn(),
    deleteDatabaseDocument: jest.fn(),
  };
});
jest.mock('@/lib/mount-index/folder-paths', () => ({
  ensureFolderPath: jest.fn().mockResolvedValue(null),
}));
jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));
jest.mock('@/lib/mount-index/character-vault', () => ({
  ensureCharacterVault: jest.fn(),
}));
jest.mock('@/lib/characters/archive-guard', () => ({
  CharacterArchivedError: class CharacterArchivedError extends Error {
    constructor(id: string) {
      super(`Character ${id} is archived`);
      this.name = 'CharacterArchivedError';
    }
  },
}));

const { DatabaseStoreError } = jest.requireActual('@/lib/mount-index/database-store');

const CHAR = 'char-identity';
const VAULT = 'vault-identity';

/** relativePath → content, for the one vault these tests use. */
let files: Map<string, string>;

/** A subprompt file as a person or an older Quilltap would have written it. */
function fileText(fields: { id?: unknown; title: string }, body: string): string {
  const lines = ['---'];
  if (fields.id !== undefined) lines.push(`id: ${String(fields.id)}`);
  lines.push(`title: ${fields.title}`, '---', '', body, '');
  return lines.join('\n');
}

function put(name: string, text: string): void {
  files.set(`${SUBPROMPTS_FOLDER}/${name}`, text);
}

/** Rename a file the way the Scriptorium does: same bytes, new path. */
function rename(from: string, to: string): void {
  const fromPath = `${SUBPROMPTS_FOLDER}/${from}`;
  const text = files.get(fromPath);
  if (text === undefined) throw new Error(`no file ${fromPath}`);
  files.delete(fromPath);
  files.set(`${SUBPROMPTS_FOLDER}/${to}`, text);
}

function frontmatterOf(name: string): Record<string, unknown> {
  const text = files.get(`${SUBPROMPTS_FOLDER}/${name}`);
  if (text === undefined) throw new Error(`no file ${name}`);
  return parseFrontmatter(text).data ?? {};
}

beforeEach(() => {
  jest.clearAllMocks();
  files = new Map();

  jest.mocked(getRepositories).mockReturnValue({
    characters: {
      findByIdRaw: jest.fn(async (id: string) =>
        id === CHAR ? { id: CHAR, characterDocumentMountPointId: VAULT } : null),
    },
    docMountFolders: { findByMountPointAndPath: async () => null },
    docMountFileLinks: {
      findByMountPointAndPath: jest.fn(async (_vaultId: string, relativePath: string) =>
        files.has(relativePath) ? { relativePath } : null),
    },
  } as never);

  jest.mocked(writeDatabaseDocument).mockImplementation(async (_vaultId, relativePath, content) => {
    files.set(relativePath, content);
    return { mtime: 1_700_000_000_000 } as never;
  });
  jest.mocked(readDatabaseDocument).mockImplementation(async (_vaultId, relativePath) => {
    const content = files.get(relativePath);
    if (content === undefined) {
      throw new DatabaseStoreError(`not found: ${relativePath}`, 'NOT_FOUND');
    }
    return { content, mtime: 1_700_000_000_000, size: content.length } as never;
  });
  jest.mocked(deleteDatabaseDocument).mockImplementation(async (_vaultId, relativePath) =>
    files.delete(relativePath),
  );
  jest.mocked(listDatabaseFiles).mockImplementation(async (_vaultId, options) => {
    const folder = (options?.folder ?? '').replace(/^\/+/, '').replace(/\/+$/, '');
    const prefix = folder ? `${folder}/` : '';
    return [...files.keys()]
      .filter((relativePath) => !prefix || relativePath.startsWith(prefix))
      .map((relativePath) => ({ relativePath, kind: 'file' })) as never;
  });
});

describe('a renamed subprompt with a frontmatter id (T-c)', () => {
  beforeEach(() => {
    put('terse.md', fileText({ id: 'terse', title: 'Terse' }, 'You answer in one line.'));
    rename('terse.md', 'be-terse.md');
  });

  it('stays selected: the seat that ticked "terse" still gets its text', async () => {
    await expect(resolveSelectedSubprompts(CHAR, ['terse'])).resolves.toEqual([
      { title: 'Terse', content: 'You answer in one line.' },
    ]);
  });

  it('lists under its id, with the real path', async () => {
    const list = await listCharacterSubprompts(CHAR);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 'terse', path: `${SUBPROMPTS_FOLDER}/be-terse.md`, title: 'Terse' });
  });

  it('is read, updated and deleted by its id, at its new path', async () => {
    await expect(readCharacterSubprompt(CHAR, 'terse')).resolves.toMatchObject({
      id: 'terse',
      path: `${SUBPROMPTS_FOLDER}/be-terse.md`,
    });

    const updated = await updateCharacterSubprompt(CHAR, 'terse', { content: 'You answer in five words.' });
    expect(updated).toMatchObject({ id: 'terse', path: `${SUBPROMPTS_FOLDER}/be-terse.md` });
    expect(files.has(`${SUBPROMPTS_FOLDER}/terse.md`)).toBe(false);
    expect(frontmatterOf('be-terse.md')).toMatchObject({ id: 'terse', title: 'Terse' });

    await expect(deleteCharacterSubprompt(CHAR, 'terse')).resolves.toBe(true);
    expect(files.size).toBe(0);
  });

  it('matches the id without regard to case', async () => {
    await expect(resolveSelectedSubprompts(CHAR, ['TERSE'])).resolves.toHaveLength(1);
  });
});

describe('a subprompt without a frontmatter id', () => {
  it('is identified by its file name, so a rename before its first save changes the id', async () => {
    put('plain.md', fileText({ title: 'Plain' }, 'Plain speech.'));
    await expect(resolveSelectedSubprompts(CHAR, ['plain'])).resolves.toHaveLength(1);

    rename('plain.md', 'simple.md');
    await expect(resolveSelectedSubprompts(CHAR, ['plain'])).resolves.toEqual([]);
    await expect(resolveSelectedSubprompts(CHAR, ['simple'])).resolves.toEqual([
      { title: 'Plain', content: 'Plain speech.' },
    ]);
  });

  it('falls back to its file name when the frontmatter id is not a valid id', async () => {
    put('slashed.md', fileText({ id: 'a/b', title: 'Slashed' }, 's'));
    put('numbered.md', fileText({ id: 42, title: 'Numbered' }, 'n'));
    const ids = (await listCharacterSubprompts(CHAR)).map((s) => s.id).sort();
    expect(ids).toEqual(['numbered', 'slashed']);
  });
});

describe('saving stamps the id', () => {
  it('create writes the slug it picked as `id`, before `title`', async () => {
    const created = await createCharacterSubprompt(CHAR, { title: 'Be Terse', content: 'One line.' });
    expect(created.id).toBe('be-terse');
    const text = files.get(`${SUBPROMPTS_FOLDER}/be-terse.md`) ?? '';
    expect(frontmatterOf('be-terse.md')).toEqual({ id: 'be-terse', title: 'Be Terse' });
    expect(text.indexOf('id:')).toBeLessThan(text.indexOf('title:'));
  });

  it('update stamps the file name into a file that had no id, and a rename afterwards keeps it', async () => {
    put('plain.md', fileText({ title: 'Plain' }, 'Plain speech.'));
    await updateCharacterSubprompt(CHAR, 'plain', { title: 'Plainer' });
    expect(frontmatterOf('plain.md')).toEqual({ id: 'plain', title: 'Plainer' });

    rename('plain.md', 'plainer.md');
    await expect(resolveSelectedSubprompts(CHAR, ['plain'])).resolves.toEqual([
      { title: 'Plainer', content: 'Plain speech.' },
    ]);
  });

  it('a create right after a rename does not take the renamed file\'s id', async () => {
    const created = await createCharacterSubprompt(CHAR, { title: 'Tone', content: 'Warm.' });
    rename(`${created.id}.md`, 'warm-tone.md');
    const again = await createCharacterSubprompt(CHAR, { title: 'Tone', content: 'Cool.' });
    expect(again.id).toBe('tone-2');
    expect(frontmatterOf('warm-tone.md')).toMatchObject({ id: 'tone' });
    await expect(resolveSelectedSubprompts(CHAR, ['tone'])).resolves.toEqual([{ title: 'Tone', content: 'Warm.' }]);
  });
});

describe('two files claiming one id', () => {
  it('the first in path order keeps it when neither is named for it; the other takes its file name', async () => {
    put('a-copy.md', fileText({ id: 'shared', title: 'Copy' }, 'copy'));
    put('b-original.md', fileText({ id: 'shared', title: 'Original' }, 'original'));
    const byPath = Object.fromEntries((await listCharacterSubprompts(CHAR)).map((s) => [s.path, s.id]));
    expect(byPath).toEqual({
      [`${SUBPROMPTS_FOLDER}/a-copy.md`]: 'shared',
      [`${SUBPROMPTS_FOLDER}/b-original.md`]: 'b-original',
    });
  });

  it('the file named for the id keeps it, even when another comes first in path order', async () => {
    put('shared.md', fileText({ id: 'shared', title: 'Original' }, 'original'));
    put('copy-of-shared.md', fileText({ id: 'Shared', title: 'Copy' }, 'copy'));
    const byPath = Object.fromEntries((await listCharacterSubprompts(CHAR)).map((s) => [s.path, s.id]));
    expect(byPath).toEqual({
      [`${SUBPROMPTS_FOLDER}/shared.md`]: 'shared',
      [`${SUBPROMPTS_FOLDER}/copy-of-shared.md`]: 'copy-of-shared',
    });
    await expect(resolveSelectedSubprompts(CHAR, ['shared'])).resolves.toEqual([
      { title: 'Original', content: 'original' },
    ]);
  });

  it('a claimant whose file name is also taken gets a numbered suffix, which its next save stamps', async () => {
    put('x.md', fileText({ id: 'dup', title: 'X' }, 'x'));
    put('y.md', fileText({ id: 'dup', title: 'Y' }, 'y'));
    put('z.md', fileText({ id: 'y', title: 'Z' }, 'z'));
    const byPath = Object.fromEntries((await listCharacterSubprompts(CHAR)).map((s) => [s.path, s.id]));
    expect(byPath).toEqual({
      [`${SUBPROMPTS_FOLDER}/x.md`]: 'dup',
      [`${SUBPROMPTS_FOLDER}/y.md`]: 'y-2',
      [`${SUBPROMPTS_FOLDER}/z.md`]: 'y',
    });

    await updateCharacterSubprompt(CHAR, 'y-2', { content: 'y, edited' });
    expect(frontmatterOf('y.md')).toEqual({ id: 'y-2', title: 'Y' });
    expect(frontmatterOf('x.md')).toMatchObject({ id: 'dup' });
  });
});

describe('create avoids an id a frontmatter already holds', () => {
  it('skips a slug that a renamed file still claims', async () => {
    put('renamed.md', fileText({ id: 'be-terse', title: 'Be Terse' }, 'old'));
    const created = await createCharacterSubprompt(CHAR, { title: 'Be Terse', content: 'new' });
    expect(created.id).toBe('be-terse-2');
    expect(files.get(`${SUBPROMPTS_FOLDER}/renamed.md`)).toContain('old');
  });

  it('never writes over a file whose name is the slug but whose id is something else', async () => {
    put('be-terse.md', fileText({ id: 'terse', title: 'Terse' }, 'old'));
    const created = await createCharacterSubprompt(CHAR, { title: 'Be Terse', content: 'new' });
    expect(created.id).toBe('be-terse-2');
    expect(files.get(`${SUBPROMPTS_FOLDER}/be-terse.md`)).toContain('old');
    expect(frontmatterOf('be-terse-2.md')).toMatchObject({ id: 'be-terse-2' });
  });
});
