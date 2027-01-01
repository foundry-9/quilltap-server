/**
 * Managed-file gates and guidance in lib/tools/handlers/doc-edit/shared.ts
 * (docs/developer/features/complete/vault-4-15-managed-field-write-guidance.md):
 *
 *   - assertPeerVaultCoreClosedToWrites — no character writes another
 *     character's core files or scenarios, however the vault came into reach
 *   - assertNotOwnerOverlayFile — a project's or group's settings files are the
 *     operator's
 *   - managedFieldNoteFor — a character reading or writing her OWN managed file
 *     is handed that field's rules
 *
 * Plus the pure classification beneath them.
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

jest.mock('@/lib/doc-edit', () => {
  class PathResolutionError extends Error {
    code: string;
    constructor(message: string, code: string) {
      super(message);
      this.name = 'PathResolutionError';
      this.code = code;
    }
  }
  return { PathResolutionError, resolveDocEditPath: jest.fn(), reindexSingleFile: jest.fn() };
});

jest.mock('@/lib/mount-index/embedding-scheduler', () => ({
  enqueueEmbeddingJobsForMountPoint: jest.fn(),
}));

jest.mock('@/lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('@/lib/services/system-prompt-compiler/character-fanout', () => ({
  recompileCharacterSeats: jest.fn(async () => ({ chatsTouched: 1, seatsRecompiled: 1 })),
}));

import {
  assertCharacterMayWrite,
  assertCharacterMayRead,
  assertNotOwnerOverlayFile,
  assertPeerVaultCoreClosedToWrites,
  managedFieldNoteFor,
  type DocEditToolContext,
} from '@/lib/tools/handlers/doc-edit/shared';
import {
  classifyVaultManagedFile,
  isPeerVaultClosedToWrites,
} from '@/lib/characters/vault/core-guard';
import {
  CORE_VAULT_FILE_SUMMARIES,
  PROMPT_SEMANTICS,
  SCENARIO_FILE_SUMMARY,
  managedFieldGuidance,
} from '@/lib/services/character-field-semantics';
import { PathResolutionError } from '@/lib/doc-edit';
import { getRepositories } from '@/lib/repositories/factory';
import { recompileCharacterSeats } from '@/lib/services/system-prompt-compiler/character-fanout';
import type { ResolvedPath } from '@/lib/doc-edit';

const mockGetRepositories = getRepositories as jest.MockedFunction<typeof getRepositories>;

const ME = 'char-me';
const PEER = 'char-peer';
const MY_VAULT = 'mp-my-vault';
const PEER_VAULT = 'mp-peer-vault';
const PROJECT_STORE = 'mp-project-official';
const GROUP_STORE = 'mp-group-official';
const LINKED_STORE = 'mp-linked';

function wireRepos() {
  mockGetRepositories.mockReturnValue({
    characters: {
      findHoldersOfStores: jest.fn(async ([mountPointId]: readonly string[]) =>
        mountPointId === MY_VAULT ? [{ id: ME, name: 'Leilani', mountPointId }] : mountPointId === PEER_VAULT ? [{ id: PEER, name: 'Marguerite', mountPointId }] : []
      ),
      findByIdRaw: jest.fn(async (id: string) =>
        id === ME ? { id: ME, characterDocumentMountPointId: MY_VAULT } : null
      ),
    },
    projects: {
      findHoldersOfStores: jest.fn(async ([mountPointId]: readonly string[]) =>
        mountPointId === PROJECT_STORE ? [{ id: 'p1', name: 'The Harbour Book', mountPointId }] : []
      ),
    },
    groups: {
      findHoldersOfStores: jest.fn(async ([mountPointId]: readonly string[]) =>
        mountPointId === GROUP_STORE ? [{ id: 'g1', name: 'The Crew', mountPointId }] : []
      ),
    },
    docMountPoints: { findById: jest.fn(async () => null) },
    docMountFileLinks: {
      findByMountPointAndPath: jest.fn(async () => null),
      findByMountPointId: jest.fn(async () => []),
    },
  } as unknown as ReturnType<typeof getRepositories>);
}

function at(mountPointId: string, relativePath: string): ResolvedPath {
  return { absolutePath: '', scope: 'document_store', mountPointId, relativePath };
}

const me: DocEditToolContext = { chatId: 'c', userId: 'u', characterId: ME };
const operator: DocEditToolContext = { chatId: 'c', userId: 'u', operatorOverride: true };

async function expectDenied(promise: Promise<unknown>): Promise<PathResolutionError> {
  try {
    await promise;
  } catch (err) {
    expect(err).toBeInstanceOf(PathResolutionError);
    expect((err as PathResolutionError & { code: string }).code).toBe('ACCESS_DENIED');
    return err as PathResolutionError;
  }
  throw new Error('Expected ACCESS_DENIED but nothing was thrown');
}

beforeEach(() => {
  jest.clearAllMocks();
  wireRepos();
});

describe('classifyVaultManagedFile', () => {
  it('names root-level files, prompts and scenarios, case-insensitively', () => {
    expect(classifyVaultManagedFile('Manifesto.md')).toEqual({ kind: 'root-file', rootFile: 'manifesto.md' });
    expect(classifyVaultManagedFile('prompts/Default.MD')).toEqual({ kind: 'prompt' });
    expect(classifyVaultManagedFile('Scenarios/harbour.md')).toEqual({ kind: 'scenario' });
  });

  it('is null for folders, open folders and non-Markdown files in the item folders', () => {
    expect(classifyVaultManagedFile('')).toBeNull();
    expect(classifyVaultManagedFile('Knowledge/tides.md')).toBeNull();
    expect(classifyVaultManagedFile('Scenarios/map.png')).toBeNull();
    expect(classifyVaultManagedFile('Wardrobe/coat.md')).toBeNull();
  });
});

describe('managedFieldGuidance', () => {
  it('uses the one set of summaries, and has none for a stray root file', () => {
    expect(managedFieldGuidance({ kind: 'root-file', rootFile: 'manifesto.md' })).toBe(
      CORE_VAULT_FILE_SUMMARIES['manifesto.md']
    );
    expect(managedFieldGuidance({ kind: 'scenario' })).toBe(SCENARIO_FILE_SUMMARY);
    expect(managedFieldGuidance({ kind: 'prompt' })).toContain(PROMPT_SEMANTICS.replace(/^- /, ''));
    expect(managedFieldGuidance({ kind: 'root-file', rootFile: 'notes.md' })).toBeNull();
  });
});

describe('isPeerVaultClosedToWrites', () => {
  it('closes the core and Scenarios, and leaves open folders alone', () => {
    expect(isPeerVaultClosedToWrites('personality.md', 'file')).toBe(true);
    expect(isPeerVaultClosedToWrites('Prompts/default.md', 'file')).toBe(true);
    expect(isPeerVaultClosedToWrites('Scenarios/harbour.md', 'file')).toBe(true);
    expect(isPeerVaultClosedToWrites('Scenarios', 'folder')).toBe(true);
    expect(isPeerVaultClosedToWrites('Knowledge/tides.md', 'file')).toBe(false);
    expect(isPeerVaultClosedToWrites('Knowledge', 'folder')).toBe(false);
  });
});

describe('assertPeerVaultCoreClosedToWrites', () => {
  it.each(['manifesto.md', 'properties.json', 'Prompts/default.md', 'Scenarios/harbour.md', 'brand-new.md'])(
    "refuses a write to another character's %s, naming the owner",
    async (path) => {
      const err = await expectDenied(assertCharacterMayWrite(at(PEER_VAULT, path), me));
      expect(err.message).toContain('Marguerite');
    }
  );

  it("leaves another character's open folders to the existing rules", async () => {
    await expect(assertCharacterMayWrite(at(PEER_VAULT, 'Knowledge/tides.md'), me)).resolves.toBeUndefined();
  });

  it("refuses folder operations in another character's core", async () => {
    await expectDenied(assertPeerVaultCoreClosedToWrites(at(PEER_VAULT, 'Prompts'), me, 'folder'));
    await expectDenied(assertPeerVaultCoreClosedToWrites(at(PEER_VAULT, 'Scenarios/old'), me, 'folder'));
    await expect(
      assertPeerVaultCoreClosedToWrites(at(PEER_VAULT, 'Diary'), me, 'folder')
    ).resolves.toBeUndefined();
  });

  it('never stands between a character and her own vault, or a store that is no vault', async () => {
    await expect(assertCharacterMayWrite(at(MY_VAULT, 'manifesto.md'), me)).resolves.toBeUndefined();
    await expect(assertCharacterMayWrite(at(MY_VAULT, 'Scenarios/harbour.md'), me)).resolves.toBeUndefined();
    await expect(assertCharacterMayWrite(at(LINKED_STORE, 'manifesto.md'), me)).resolves.toBeUndefined();
  });

  it('does not restrict the operator', async () => {
    await expect(assertCharacterMayWrite(at(PEER_VAULT, 'manifesto.md'), operator)).resolves.toBeUndefined();
  });

  it('leaves reads of a peer core file open', async () => {
    await expect(assertCharacterMayRead(at(PEER_VAULT, 'manifesto.md'), me)).resolves.toBeUndefined();
  });
});

describe('assertNotOwnerOverlayFile', () => {
  it.each(['instructions.md', 'Description.md', 'properties.json', 'state.json'])(
    "refuses a write to a project's %s and points at the operator",
    async (path) => {
      const err = await expectDenied(assertCharacterMayWrite(at(PROJECT_STORE, path), me));
      expect(err.message).toContain('The Harbour Book');
      expect(err.message).toContain('operator');
    }
  );

  it("refuses a write to a group's instructions.md", async () => {
    const err = await expectDenied(assertCharacterMayWrite(at(GROUP_STORE, 'instructions.md'), me));
    expect(err.message).toContain('The Crew');
  });

  it('refuses a caller with no character too (anything but the operator)', async () => {
    await expectDenied(
      assertNotOwnerOverlayFile(at(PROJECT_STORE, 'instructions.md'), { chatId: 'c', userId: 'u' })
    );
  });

  it('leaves every other file in the store, and the same names elsewhere, writable', async () => {
    await expect(assertCharacterMayWrite(at(PROJECT_STORE, 'notes.md'), me)).resolves.toBeUndefined();
    await expect(assertCharacterMayWrite(at(PROJECT_STORE, 'Drafts/instructions.md'), me)).resolves.toBeUndefined();
    await expect(assertCharacterMayWrite(at(LINKED_STORE, 'instructions.md'), me)).resolves.toBeUndefined();
  });

  it('leaves reads open and does not restrict the operator', async () => {
    await expect(assertCharacterMayRead(at(PROJECT_STORE, 'instructions.md'), me)).resolves.toBeUndefined();
    await expect(assertCharacterMayWrite(at(PROJECT_STORE, 'instructions.md'), operator)).resolves.toBeUndefined();
  });
});

describe('managedFieldNoteFor', () => {
  it("appends the field's rules to a write of her own core file", async () => {
    const note = await managedFieldNoteFor(at(MY_VAULT, 'manifesto.md'), me, 'write');
    expect(note).toContain(CORE_VAULT_FILE_SUMMARIES['manifesto.md']);
    expect(note).toContain('correct it now');
  });

  it('speaks on a read too, and for prompts and scenarios', async () => {
    expect(await managedFieldNoteFor(at(MY_VAULT, 'identity.md'), me, 'read')).toContain(
      CORE_VAULT_FILE_SUMMARIES['identity.md']
    );
    expect(await managedFieldNoteFor(at(MY_VAULT, 'Prompts/default.md'), me, 'write')).toContain('SYSTEM PROMPTS');
    expect(await managedFieldNoteFor(at(MY_VAULT, 'Scenarios/harbour.md'), me, 'write')).toContain(
      SCENARIO_FILE_SUMMARY
    );
  });

  it('is silent for anything that is not her own managed file', async () => {
    expect(await managedFieldNoteFor(at(MY_VAULT, 'Knowledge/tides.md'), me, 'write')).toBe('');
    expect(await managedFieldNoteFor(at(MY_VAULT, 'stray.md'), me, 'write')).toBe('');
    expect(await managedFieldNoteFor(at(PEER_VAULT, 'manifesto.md'), me, 'read')).toBe('');
    expect(await managedFieldNoteFor(at(PROJECT_STORE, 'description.md'), me, 'read')).toBe('');
    expect(await managedFieldNoteFor(at(MY_VAULT, 'manifesto.md'), operator, 'write')).toBe('');
  });

  it('rebuilds her identity stacks after a write to her own core file or prompt, so "live from your next turn" is true', async () => {
    const recompile = recompileCharacterSeats as jest.MockedFunction<typeof recompileCharacterSeats>;

    const note = await managedFieldNoteFor(at(MY_VAULT, 'personality.md'), me, 'write');
    expect(note).toContain('live from your next turn');
    expect(recompile).toHaveBeenCalledWith(ME, expect.objectContaining({ reason: expect.any(String) }));

    recompile.mockClear();
    await managedFieldNoteFor(at(MY_VAULT, 'Prompts/default.md'), me, 'write');
    expect(recompile).toHaveBeenCalledTimes(1);

    // A read, a scenario, a peer's file: no rebuild.
    recompile.mockClear();
    await managedFieldNoteFor(at(MY_VAULT, 'personality.md'), me, 'read');
    const scenarioNote = await managedFieldNoteFor(at(MY_VAULT, 'Scenarios/harbour.md'), me, 'write');
    await managedFieldNoteFor(at(PEER_VAULT, 'personality.md'), me, 'write');
    expect(recompile).not.toHaveBeenCalled();
    expect(scenarioNote).not.toContain('live from your next turn');
  });

  it('does not promise "live from your next turn" in the job child, where it cannot rebuild', async () => {
    const recompile = recompileCharacterSeats as jest.MockedFunction<typeof recompileCharacterSeats>;
    process.env.QUILLTAP_JOB_CHILD = '1';
    try {
      const note = await managedFieldNoteFor(at(MY_VAULT, 'personality.md'), me, 'write');
      expect(note).not.toContain('live from your next turn');
      expect(note).toContain('earlier version');
      expect(recompile).not.toHaveBeenCalled();
    } finally {
      delete process.env.QUILLTAP_JOB_CHILD;
    }
  });
});
