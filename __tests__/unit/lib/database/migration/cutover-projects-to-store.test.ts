/**
 * Unit tests for the cutover-projects-to-store migration's legacy-row mapper.
 *
 * Focus: the coercion of the raw, pre-cutover `projects` columns (INTEGER
 * booleans, JSON-string arrays/object) back into the JS types the store writer
 * (`ProjectPropertiesSchema.parse`) expects, plus safe fallbacks on malformed
 * JSON. The mapper is pure, so the runtime-only deps are stubbed just to keep
 * importing the module light.
 */

import { describe, it, expect, beforeEach, jest } from '@jest/globals';

// Stub the runtime-only deps the migration module imports so importing the
// module under test doesn't drag the world in — we only exercise the mapper.
jest.mock('../../../../../migrations/lib/logger', () => ({
  logger: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));
jest.mock('../../../../../migrations/lib/database-utils', () => ({
  isSQLiteBackend: () => true,
  getSQLiteDatabase: () => ({ prepare: () => ({ run: mockProjectUpdate }) }),
  sqliteTableExists: () => true,
  getSQLiteTableColumns: () => [],
}));
const mockFindById = jest.fn();
const mockProjectUpdate = jest.fn();
const mockFindAllMounts = jest.fn<() => Promise<Array<{ name: string }>>>();
const mockCreateMount = jest.fn<(data: { name: string }) => Promise<{ id: string }>>();
const mockLink = jest.fn<(projectId: string, mountPointId: string) => Promise<void>>();
jest.mock('../../../../../lib/repositories/factory', () => ({
  getRepositories: () => ({
    docMountPoints: { findById: mockFindById, findAll: mockFindAllMounts, create: mockCreateMount },
    projectDocMountLinks: { link: mockLink },
  }),
}));
jest.mock('../../../../../lib/mount-index/project-store-naming', () => ({
  PROJECT_OWN_STORE_NAME_PREFIX: 'Project Files: ',
}));
jest.mock('../../../../../lib/projects/project-store/write-overlay', () => ({
  writeProjectStoreManagedFields: jest.fn(),
}));
jest.mock('../../../../../lib/mount-index/database-store', () => ({
  readDatabaseDocument: jest.fn(),
  readDatabaseDocumentIfExists: jest.fn(),
  moveDatabaseFile: jest.fn(),
}));

describe('mapLegacyProjectRow', () => {
  let mapLegacyProjectRow: typeof import('@/migrations/scripts/cutover-projects-to-store').mapLegacyProjectRow;

  beforeEach(async () => {
    jest.clearAllMocks();
    ({ mapLegacyProjectRow } = await import('@/migrations/scripts/cutover-projects-to-store'));
  });

  it('passes through the slim row fields verbatim', () => {
    const p = mapLegacyProjectRow({
      id: 'proj-1',
      name: 'Atlas',
      officialMountPointId: 'mount-1',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-02-02T00:00:00.000Z',
    });
    expect(p.id).toBe('proj-1');
    expect(p.name).toBe('Atlas');
    expect(p.officialMountPointId).toBe('mount-1');
    expect(p.createdAt).toBe('2026-01-01T00:00:00.000Z');
    expect(p.updatedAt).toBe('2026-02-02T00:00:00.000Z');
  });

  it('coerces INTEGER booleans into JS booleans', () => {
    expect(mapLegacyProjectRow({ id: 'a', name: 'A', allowAnyCharacter: 1 }).allowAnyCharacter).toBe(true);
    expect(mapLegacyProjectRow({ id: 'b', name: 'B', allowAnyCharacter: 0 }).allowAnyCharacter).toBe(false);
    // Missing → defaults to false (not nullable).
    expect(mapLegacyProjectRow({ id: 'c', name: 'C' }).allowAnyCharacter).toBe(false);
  });

  it('maps tri-state INTEGER columns to boolean|null', () => {
    expect(mapLegacyProjectRow({ id: 'a', name: 'A', defaultAgentModeEnabled: 1 }).defaultAgentModeEnabled).toBe(true);
    expect(mapLegacyProjectRow({ id: 'b', name: 'B', defaultAgentModeEnabled: 0 }).defaultAgentModeEnabled).toBe(false);
    expect(mapLegacyProjectRow({ id: 'c', name: 'C', defaultAgentModeEnabled: null }).defaultAgentModeEnabled).toBeNull();
    expect(mapLegacyProjectRow({ id: 'd', name: 'D' }).defaultAvatarGenerationEnabled).toBeNull();
  });

  it('parses the legacy JSON columns the store writer reads', () => {
    const p = mapLegacyProjectRow({
      id: 'a',
      name: 'JSONy',
      characterRoster: JSON.stringify(['char-1', 'char-2']),
      defaultDisabledTools: JSON.stringify(['tool-a']),
      defaultDisabledToolGroups: JSON.stringify(['plugin:mcp']),
      state: JSON.stringify({ turn: 3, score: 10 }),
    });
    expect(p.characterRoster).toEqual(['char-1', 'char-2']);
    expect(p.defaultDisabledTools).toEqual(['tool-a']);
    expect(p.defaultDisabledToolGroups).toEqual(['plugin:mcp']);
    expect(p.state).toEqual({ turn: 3, score: 10 });
  });

  it('falls back safely on malformed/absent JSON instead of throwing', () => {
    const p = mapLegacyProjectRow({
      id: 'a',
      name: 'Broken',
      characterRoster: '{not json',
      defaultDisabledTools: undefined,
      state: 'also not json',
    });
    expect(p.characterRoster).toEqual([]);
    expect(p.defaultDisabledTools).toEqual([]);
    expect(p.state).toEqual({});
  });

  it('defaults backgroundDisplayMode to theme and nullable string fields to null', () => {
    const p = mapLegacyProjectRow({ id: 'a', name: 'A' });
    expect(p.backgroundDisplayMode).toBe('theme');
    expect(p.description).toBeNull();
    expect(p.instructions).toBeNull();
    expect(p.color).toBeNull();
    expect(p.icon).toBeNull();
    expect(p.defaultImageProfileId).toBeNull();
    expect(p.officialMountPointId).toBeNull();
  });

  it('preserves an explicit backgroundDisplayMode', () => {
    expect(mapLegacyProjectRow({ id: 'a', name: 'A', backgroundDisplayMode: 'latest_chat' }).backgroundDisplayMode).toBe('latest_chat');
  });

  it('normalizes the modes retired in 4.9 to theme', () => {
    for (const retired of ['project', 'static']) {
      expect(
        mapLegacyProjectRow({ id: 'a', name: 'A', backgroundDisplayMode: retired }).backgroundDisplayMode
      ).toBe('theme');
    }
  });
});

describe('resolveStoreForLegacyProject', () => {
  let resolveStoreForLegacyProject: typeof import('@/migrations/scripts/cutover-projects-to-store').resolveStoreForLegacyProject;

  beforeEach(async () => {
    jest.clearAllMocks();
    ({ resolveStoreForLegacyProject } = await import('@/migrations/scripts/cutover-projects-to-store'));
  });

  it('uses an officialMountPointId whose store exists, without a validating read of the mount', async () => {
    const project = { id: 'p1', name: 'Church', officialMountPointId: 'mp-existing' } as never;
    const exists = jest.fn((id: string) => id === 'mp-existing');
    const result = await resolveStoreForLegacyProject(project, exists);
    expect(result).toBe('mp-existing');
    expect(exists).toHaveBeenCalledWith('mp-existing');
    // Critical: it must NOT probe the mount point through the repository (a
    // validating read that can mis-validate mid-migration and trigger a
    // duplicate store).
    expect(mockFindById).not.toHaveBeenCalled();
    expect(mockCreateMount).not.toHaveBeenCalled();
  });

  it('creates a store when officialMountPointId names none (#730)', async () => {
    mockFindAllMounts.mockResolvedValue([{ name: 'Project Files: Church' }]);
    mockCreateMount.mockResolvedValue({ id: 'mp-new' });
    mockLink.mockResolvedValue(undefined);
    const project = { id: 'p1', name: 'Church', officialMountPointId: 'mp-ghost' } as never;

    const result = await resolveStoreForLegacyProject(project, () => false);

    expect(result).toBe('mp-new');
    expect(mockCreateMount).toHaveBeenCalledTimes(1);
    expect(mockCreateMount.mock.calls[0][0].name).not.toBe('Project Files: Church');
    expect(mockLink).toHaveBeenCalledWith('p1', 'mp-new');
    expect(mockProjectUpdate).toHaveBeenCalledWith('mp-new', expect.any(String), 'p1');
    expect(mockFindById).not.toHaveBeenCalled();
  });
});

describe('overlay files and the user\'s own files (#729)', () => {
  let mod: typeof import('@/migrations/scripts/cutover-projects-to-store');

  beforeEach(async () => {
    mod = await import('@/migrations/scripts/cutover-projects-to-store');
  });

  const project = () =>
    mod.mapLegacyProjectRow({
      id: 'p1',
      name: 'Lighthouse',
      description: 'A novel about a keeper.',
      instructions: null,
      state: JSON.stringify({ chapter: 3 }),
    });

  it('recognises the files an earlier attempt of the cutover wrote', () => {
    const p = project();
    expect(mod.isCutoverOverlayFile('description.md', 'A novel about a keeper.', p)).toBe(true);
    expect(mod.isCutoverOverlayFile('instructions.md', '', p)).toBe(true);
    expect(mod.isCutoverOverlayFile('state.json', JSON.stringify({ chapter: 3 }, null, 2), p)).toBe(true);
    expect(
      mod.isCutoverOverlayFile('properties.json', JSON.stringify({ allowAnyCharacter: false, characterRoster: [] }), p),
    ).toBe(true);
  });

  it('takes anything else at those names for the user\'s own', () => {
    const p = project();
    expect(mod.isCutoverOverlayFile('instructions.md', '# How to assemble the lamp', p)).toBe(false);
    expect(mod.isCutoverOverlayFile('description.md', 'Notes on the island.', p)).toBe(false);
    expect(mod.isCutoverOverlayFile('state.json', '{"mine": true}', p)).toBe(false);
    expect(mod.isCutoverOverlayFile('properties.json', '{"width": 3, "height": 4}', p)).toBe(false);
    expect(mod.isCutoverOverlayFile('properties.json', 'not json', p)).toBe(false);
    // A blob at the path has no document content.
    expect(mod.isCutoverOverlayFile('description.md', null, p)).toBe(false);
  });

  it('names the file it moves aside after the original', () => {
    expect(mod.setAsideName('instructions.md', 1)).toBe('instructions (your file).md');
    expect(mod.setAsideName('Instructions.md', 2)).toBe('Instructions (your file 2).md');
    expect(mod.setAsideName('state.json', 1)).toBe('state (your file).json');
  });
});
