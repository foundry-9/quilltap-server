/**
 * Tests for the per-document policy gates in
 * lib/tools/handlers/doc-edit/shared.ts.
 *
 * These four helpers are the single chokepoint every doc_* handler funnels
 * through, so exercising them directly covers the character_read / character_write
 * enforcement for the whole tool family:
 *
 *   - assertCharacterMayRead  (doc_read_*, doc_open_document, copy source)
 *   - assertCharacterMayWrite (doc_str_replace/insert/update_*, delete, move source)
 *   - assertCharacterMayCreateAt (doc_write_file, a new folder or document, move and copy dest)
 *   - characterReadRuleFor (doc_list_files / doc_grep filtering)
 *   - assertCharacterMayMoveFolder (doc_move_folder; doc_delete_folder asks folderHoldsProtectedFile)
 *
 * Security-critical invariants pinned here:
 *   - character_read:false reads/writes report NOT_FOUND (existence not leaked)
 *   - character_write:false (but readable) reports a read-only ACCESS_DENIED
 *   - operatorOverride bypasses every gate (governs characters, not the human)
 */

import { describe, it, expect, beforeEach } from '@jest/globals';

jest.mock('@/lib/logging/create-logger', () => ({
  createServiceLogger: () => ({
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  }),
}));

// Mock the doc-edit barrel so we don't drag in native converters; supply the
// resolver's own error class, which the helpers throw a kind of.
jest.mock('@/lib/doc-edit', () => ({
  PathResolutionError: jest.requireActual<typeof import('@/lib/doc-edit/path-resolver')>('@/lib/doc-edit/path-resolver').PathResolutionError,
  resolveDocEditPath: jest.fn(),
  reindexSingleFile: jest.fn(),
}));

jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn(),
}));

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

import {
  assertCharacterMayRead,
  assertCharacterMayWrite,
  assertCharacterMayCreateAt,
  characterReadRuleFor,
  assertCharacterMayMoveFolder,
  type DocEditToolContext,
} from '@/lib/tools/handlers/doc-edit/shared';
import { PathResolutionError } from '@/lib/doc-edit';
import { getRepositories } from '@/lib/repositories/factory';
import type { ResolvedPath } from '@/lib/doc-edit';

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>;

interface PolicyLink {
  id: string;
  relativePath: string;
  allowCharacterRead?: boolean;
  allowCharacterWrite?: boolean;
}

function wireRepos(links: PolicyLink[]) {
  const byPath = async (_mp: string, rel: string) =>
    links.find(l => l.relativePath.toLowerCase() === rel.toLowerCase()) ?? null;
  mockGetRepositories.mockReturnValue({
    docMountPoints: { findById: jest.fn(async () => null) },
    docMountFileLinks: {
      findByMountPointAndPath: jest.fn(byPath),
      findByMountPointId: jest.fn(async () => links),
    },
  } as unknown as ReturnType<typeof getRepositories>);
}

function resolved(relativePath: string, mountPointId: string | undefined = 'mp-1'): ResolvedPath {
  return {
    absolutePath: `/base/${relativePath}`,
    scope: 'document_store',
    mountPointId,
    relativePath,
  };
}

const charCtx: DocEditToolContext = { chatId: 'c', userId: 'u', characterId: 'char-1' };
const operatorCtx: DocEditToolContext = { chatId: 'c', userId: 'u', operatorOverride: true };

async function expectPathError(promise: Promise<unknown>, code: string): Promise<PathResolutionError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(PathResolutionError);
    expect((err as PathResolutionError).code).toBe(code);
    return err as PathResolutionError;
  }
  throw new Error(`Expected a PathResolutionError(${code}) but none was thrown`);
}

describe('assertCharacterMayRead', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it('throws NOT_FOUND for a character_read:false document (does not leak existence)', async () => {
    wireRepos([{ id: 'l1', relativePath: 'Roleplay/secret.md', allowCharacterRead: false }]);
    const err = await expectPathError(
      assertCharacterMayRead(resolved('Roleplay/secret.md'), charCtx),
      'NOT_FOUND'
    );
    expect(err.message).toContain('File not found');
    expect(err.message).not.toMatch(/denied|read-only|policy/i);
  });

  it('resolves for a readable document', async () => {
    wireRepos([{ id: 'l1', relativePath: 'Notes/open.md', allowCharacterRead: true }]);
    await expect(assertCharacterMayRead(resolved('Notes/open.md'), charCtx)).resolves.toBeUndefined();
  });

  it('operatorOverride bypasses the read gate (no repo lookup)', async () => {
    wireRepos([{ id: 'l1', relativePath: 'Roleplay/secret.md', allowCharacterRead: false }]);
    const repos = mockGetRepositories.mock.results;
    await expect(assertCharacterMayRead(resolved('Roleplay/secret.md'), operatorCtx)).resolves.toBeUndefined();
    // The operator branch returns before touching repositories.
    expect(repos.length).toBe(0);
  });

  it('no-op when the resolved path has no mountPointId (non-mount scope)', async () => {
    wireRepos([]);
    await expect(
      assertCharacterMayRead(resolved('legacy.md', undefined), charCtx)
    ).resolves.toBeUndefined();
  });

  it('no-op when no link row exists yet (unindexed path)', async () => {
    wireRepos([]);
    await expect(assertCharacterMayRead(resolved('brand/new.md'), charCtx)).resolves.toBeUndefined();
  });
});

describe('assertCharacterMayWrite', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it('throws ACCESS_DENIED (read-only) for a readable character_write:false document', async () => {
    wireRepos([{ id: 'l1', relativePath: 'Shared/locked.md', allowCharacterRead: true, allowCharacterWrite: false }]);
    const err = await expectPathError(
      assertCharacterMayWrite(resolved('Shared/locked.md'), charCtx),
      'ACCESS_DENIED'
    );
    expect(err.message).toMatch(/read-only/i);
  });

  it('throws NOT_FOUND for a character_read:false document (existence wins over read-only)', async () => {
    wireRepos([{ id: 'l1', relativePath: 'Roleplay/secret.md', allowCharacterRead: false, allowCharacterWrite: false }]);
    const err = await expectPathError(
      assertCharacterMayWrite(resolved('Roleplay/secret.md'), charCtx),
      'NOT_FOUND'
    );
    expect(err.message).toContain('File not found');
  });

  it('resolves for a fully-permissive document', async () => {
    wireRepos([{ id: 'l1', relativePath: 'Notes/open.md', allowCharacterRead: true, allowCharacterWrite: true }]);
    await expect(assertCharacterMayWrite(resolved('Notes/open.md'), charCtx)).resolves.toBeUndefined();
  });

  it('resolves when creating a brand-new file (no link row)', async () => {
    wireRepos([]);
    await expect(assertCharacterMayWrite(resolved('Notes/new.md'), charCtx)).resolves.toBeUndefined();
  });

  it('operatorOverride bypasses the write gate', async () => {
    wireRepos([{ id: 'l1', relativePath: 'Shared/locked.md', allowCharacterRead: true, allowCharacterWrite: false }]);
    await expect(assertCharacterMayWrite(resolved('Shared/locked.md'), operatorCtx)).resolves.toBeUndefined();
  });
});

describe('assertCharacterMayCreateAt', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it.each(['file', 'folder'] as const)('gives one answer for a closed file and a read-only one, for a new %s', async (making) => {
    const said = [];
    for (const allowCharacterRead of [true, false]) {
      wireRepos([{ id: 'l1', relativePath: 'Notes/x.md', allowCharacterRead, allowCharacterWrite: false }]);
      said.push((await expectPathError(assertCharacterMayCreateAt(resolved('Notes/x.md'), charCtx, making), 'ACCESS_DENIED')).message);
    }
    expect(said[0]).toBe(said[1]);
    expect(said[0]).toMatch(/^That path cannot be written: Notes\/x\.md\./);
    expect(said[0]).not.toMatch(/read-only|closed|hidden|exists/i);
  });

  it('lets a free path and an open file through, and never stops the operator', async () => {
    wireRepos([{ id: 'l1', relativePath: 'Notes/open.md' }, { id: 'l2', relativePath: 'Notes/k.md', allowCharacterRead: false }]);
    await expect(assertCharacterMayCreateAt(resolved('Notes/new.md'), charCtx)).resolves.toBeUndefined();
    await expect(assertCharacterMayCreateAt(resolved('Notes/open.md'), charCtx)).resolves.toBeUndefined();
    await expect(assertCharacterMayCreateAt(resolved('Notes/k.md'), operatorCtx)).resolves.toBeUndefined();
  });
});

describe('characterReadRuleFor', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it('closes the character_read:false links, in any letter case', async () => {
    wireRepos([
      { id: 'a', relativePath: 'Roleplay/Secret.md', allowCharacterRead: false },
      { id: 'b', relativePath: 'Notes/open.md', allowCharacterRead: true },
      { id: 'c', relativePath: 'Vault/Hidden.md', allowCharacterRead: false },
    ]);
    const { isClosed } = await characterReadRuleFor('mp-1', charCtx);
    expect(['roleplay/secret.md', 'Vault/Hidden.md', 'Notes/open.md'].map(isClosed)).toEqual([true, true, false]);
  });

  it('closes nothing to the operator', async () => {
    wireRepos([{ id: 'a', relativePath: 'Roleplay/secret.md', allowCharacterRead: false }]);
    const { isClosed, isClosedOnDisk } = await characterReadRuleFor('mp-1', operatorCtx);
    expect([isClosed('Roleplay/secret.md'), await isClosedOnDisk('Roleplay/secret.md')]).toEqual([false, false]);
  });
});

describe('assertCharacterMayMoveFolder', () => {
  beforeEach(() => { jest.clearAllMocks(); });

  it('throws ACCESS_DENIED in the same words for a closed document and for a read-only one, naming neither', async () => {
    const said = [];
    for (const readable of [true, false]) {
      wireRepos([
        { id: 'a', relativePath: 'Roleplay/notes.md', allowCharacterRead: true, allowCharacterWrite: true },
        { id: 'b', relativePath: 'Roleplay/secret.md', allowCharacterRead: readable, allowCharacterWrite: false },
      ]);
      const err = await expectPathError(assertCharacterMayMoveFolder(resolved('Roleplay'), charCtx), 'ACCESS_DENIED');
      expect(err.message).not.toContain('secret');
      said.push(err.message);
    }
    expect(said[0]).toBe(said[1]);
  });

  it('resolves when the folder contains only open documents', async () => {
    wireRepos([
      { id: 'a', relativePath: 'Roleplay/notes.md', allowCharacterRead: true, allowCharacterWrite: true },
    ]);
    await expect(
      assertCharacterMayMoveFolder(resolved('Roleplay'), charCtx)
    ).resolves.toBeUndefined();
  });

  it('does not match a sibling folder sharing a name prefix', async () => {
    // "Notes-archive/locked.md" must NOT be treated as inside "Notes".
    wireRepos([
      { id: 'a', relativePath: 'Notes-archive/locked.md', allowCharacterRead: false, allowCharacterWrite: false },
      { id: 'b', relativePath: 'Notes/open.md', allowCharacterRead: true, allowCharacterWrite: true },
    ]);
    await expect(
      assertCharacterMayMoveFolder(resolved('Notes'), charCtx)
    ).resolves.toBeUndefined();
  });

  it('operatorOverride bypasses the folder guard', async () => {
    wireRepos([
      { id: 'b', relativePath: 'Roleplay/secret.md', allowCharacterRead: false, allowCharacterWrite: false },
    ]);
    await expect(
      assertCharacterMayMoveFolder(resolved('Roleplay'), operatorCtx)
    ).resolves.toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// A path the disk opens under another spelling
// ---------------------------------------------------------------------------

describe('a path the disk spells differently from the caller', () => {
  // The store's index folds ASCII letters only, so to it `CAFÉ.md` is not
  // `Café.md`. A disk that ignores case (or Unicode form) opens the one as
  // the other. The resolver reports the disk's spelling; the gates must ask
  // the policy under it, or the file is read under a name with no policy row.
  const asciiFold = (p: string) => p.replace(/[A-Z]+/g, run => run.toLowerCase());

  function wireStore(links: PolicyLink[]) {
    mockGetRepositories.mockReturnValue({
      docMountPoints: { findById: jest.fn(async () => null) },
      docMountFileLinks: {
        findByMountPointAndPath: jest.fn(async (_mp: string, rel: string) =>
          links.find(l => asciiFold(l.relativePath) === asciiFold(rel)) ?? null),
        findByMountPointId: jest.fn(async () => links),
      },
    } as unknown as ReturnType<typeof getRepositories>);
  }

  const typedAs = (typed: string, onDisk: string): ResolvedPath => ({
    ...resolved(typed),
    diskRelativePath: onDisk,
  });

  it('refuses a read of a character_read:false file reached by a non-ASCII case variant', async () => {
    wireStore([{ id: 'l1', relativePath: 'Café.md', allowCharacterRead: false }]);

    const err = await expectPathError(assertCharacterMayRead(typedAs('CAFÉ.md', 'Café.md'), charCtx), 'NOT_FOUND');

    // Named as typed: nothing about the stored spelling is given away.
    expect(err.message).toBe('File not found: CAFÉ.md');
  });

  it('refuses a write to a character_write:false file reached the same way', async () => {
    wireStore([{ id: 'l1', relativePath: 'Menus/Café.md', allowCharacterRead: true, allowCharacterWrite: false }]);

    await expectPathError(
      assertCharacterMayWrite(typedAs('Menus/CAFÉ.md', 'Menus/Café.md'), charCtx),
      'ACCESS_DENIED',
    );
  });

  it('refuses a folder move over a protected file when the folder is typed in another Unicode form', async () => {
    const stored = 'Caf\u00e9/secret.md';                 // é as one code point
    const typedFolder = 'Cafe\u0301';                      // e + combining accent
    wireStore([{ id: 'l1', relativePath: stored, allowCharacterWrite: false }]);

    await expectPathError(
      assertCharacterMayMoveFolder(typedAs(typedFolder, 'Caf\u00e9'), charCtx),
      'ACCESS_DENIED',
    );
  });

  it('still lets a readable file through, and a path with no row under either spelling', async () => {
    wireStore([{ id: 'l1', relativePath: 'Café.md', allowCharacterRead: true, allowCharacterWrite: true }]);

    await expect(assertCharacterMayRead(typedAs('CAFÉ.md', 'Café.md'), charCtx)).resolves.toBeUndefined();
    await expect(assertCharacterMayWrite(typedAs('MENUS/new.md', 'Menus/new.md'), charCtx)).resolves.toBeUndefined();
  });
});
