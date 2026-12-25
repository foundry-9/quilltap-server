/**
 * `CharactersRepository.removeTagFromAll` takes a tag that is being deleted off
 * every character, archived ones and ones with an unreadable vault included
 * (#911). The tag route used to call `update()` on each hydrated character:
 * the archive guard threw part way through, so the tag could never be deleted.
 */

jest.mock('@/lib/logger', () => {
  const l = { child: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
  l.child.mockReturnValue(l);
  return { logger: l };
});
jest.mock('@/lib/mount-index/database-store', () => ({
  writeDatabaseDocument: jest.fn(),
  readDatabaseDocumentIfExists: jest.fn(),
  deleteDatabaseDocument: jest.fn(),
  DatabaseStoreError: class extends Error {},
}));

import { CharacterArchivedError, CharactersRepository } from '@/lib/database/repositories/characters.repository';
import { writeDatabaseDocument } from '@/lib/mount-index/database-store';

const TAG = '7d2e4f60-1a3b-4c5d-8e9f-0a1b2c3d4e5f';
const OTHER = '5e6f7a8b-9c0d-4e1f-8a2b-3c4d5e6f7a8b';
const THEN = '2026-11-01T00:00:00.000Z';
const LIVE = '11111111-1111-4111-8111-111111111111';
const ARCHIVED = '11111111-1111-4111-8111-111111111112';
const NO_VAULT = '11111111-1111-4111-8111-111111111113';
const UNTAGGED = '11111111-1111-4111-8111-111111111114';

function character(id: string, extra: Record<string, unknown> = {}) {
  return {
    id, userId: '33333333-3333-4333-8333-333333333333', name: `Player ${id.slice(-1)}`,
    tags: [OTHER, TAG], partnerLinks: [], avatarOverrides: [], isFavorite: false, npc: false, controlledBy: 'llm',
    characterDocumentMountPointId: '22222222-2222-4222-8222-222222222222', defaultSystemPromptId: null,
    createdAt: THEN, updatedAt: THEN, ...extra,
  };
}

let rows: Map<string, Record<string, unknown>>;
let find: jest.Mock;
let updateOne: jest.Mock;
let repo: CharactersRepository;

beforeEach(() => {
  jest.clearAllMocks();
  rows = new Map([
    character(LIVE),
    character(ARCHIVED, { archivedAt: THEN }),
    character(NO_VAULT, { characterDocumentMountPointId: null }),
    character(UNTAGGED, { tags: [OTHER] }),
  ].map((row) => [row.id, row]));
  find = jest.fn(async () => [...rows.values()].map((row) => ({ ...row })));
  updateOne = jest.fn(async (filter: { id: string }, update: { $set: Record<string, unknown> }) => {
    rows.set(filter.id, { ...rows.get(filter.id), ...update.$set });
    return { matchedCount: 1 };
  });
  repo = new CharactersRepository();
  jest.spyOn(repo as any, 'getCollection').mockResolvedValue({
    find,
    findOne: jest.fn(async (filter: { id: string }) => rows.get(filter.id) ?? null),
    updateOne,
  });
});

describe('CharactersRepository.removeTagFromAll', () => {
  it('takes the tag off live, archived and vaultless characters, and nothing else', async () => {
    expect(await repo.removeTagFromAll(TAG)).toBe(3);

    for (const id of [LIVE, ARCHIVED, NO_VAULT, UNTAGGED]) expect(rows.get(id)!.tags).toEqual([OTHER]);
    expect(rows.get(ARCHIVED)!.archivedAt).toBe(THEN);
    expect(rows.get(UNTAGGED)!.updatedAt).toBe(THEN);
    for (const [, update] of updateOne.mock.calls) {
      expect(Object.keys(update.$set).sort()).toEqual(['tags', 'updatedAt']);
    }
    expect(writeDatabaseDocument).not.toHaveBeenCalled();
  });

  it('throws when the characters cannot be read, rather than reporting none', async () => {
    find.mockRejectedValue(new Error('disk I/O error'));
    await expect(repo.removeTagFromAll(TAG)).rejects.toThrow('disk I/O error');
  });

  it('leaves the archive guard on an ordinary tag removal', async () => {
    await expect(repo.removeTag(ARCHIVED, TAG)).rejects.toThrow(CharacterArchivedError);
    expect(rows.get(ARCHIVED)!.tags).toEqual([OTHER, TAG]);
  });
});
