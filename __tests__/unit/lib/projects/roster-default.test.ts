/**
 * The project roster default (refactor 4.17, data-model leftovers, Phase 3).
 *
 * `allowAnyCharacter` has one default, `DEFAULT_ALLOW_ANY_CHARACTER` (`true`),
 * declared in `lib/schemas/project.types.ts`. A `properties.json` that lacks
 * the key (hand-edited in the Scriptorium, or written by something outside the
 * repository) must hydrate as an OPEN roster, the same as every create path
 * gives a new project. Before this phase the Zod schema defaulted to `false`,
 * so such a file read as a closed roster and `projectRosterAdmits` refused any
 * character not on it (T-b).
 *
 * The overlay and the roster policy are real; only the repository factory
 * (and through it the doc-store reads) is mocked.
 */

import fs from 'node:fs';
import path from 'node:path';
import { getRepositories } from '@/lib/repositories/factory';
import { applyProjectStoreOverlayOne } from '@/lib/projects/project-store/read-overlay';
import { applyProjectStoreWriteOverlay } from '@/lib/projects/project-store/write-overlay';
import {
  readDatabaseDocumentIfExists,
  writeDatabaseDocument,
} from '@/lib/mount-index/database-store';
import { projectRosterAdmits } from '@/lib/projects/roster-access';
import { ProjectsRepository } from '@/lib/database/repositories/projects.repository';
import { createProjectSchema } from '@/lib/api/contract/schemas/projects';
import {
  DEFAULT_ALLOW_ANY_CHARACTER,
  ProjectPropertiesSchema,
  type Project,
} from '@/lib/schemas/project.types';

jest.mock('@/lib/repositories/factory');
jest.mock('@/lib/mount-index/database-store', () => ({
  ...jest.requireActual('@/lib/mount-index/database-store'),
  guardDocumentWrites: async () => undefined,
  readDatabaseDocumentIfExists: jest.fn(),
  writeDatabaseDocument: jest.fn(),
}));

const mockGetRepositories = jest.mocked(getRepositories);
const mockRead = jest.mocked(readDatabaseDocumentIfExists);
const mockWrite = jest.mocked(writeDatabaseDocument);

const PROJECT_ID = '55555555-5555-4555-8555-555555555555';
const MOUNT = 'mount-roster-default';
const ON_ROSTER = '66666666-6666-4666-8666-666666666666';
const OFF_ROSTER = '77777777-7777-4777-8777-777777777777';

/** The slim post-cutover row: every property lives in the store. */
function rawRow(): Project {
  return {
    id: PROJECT_ID,
    name: 'The Lighthouse Society',
    officialMountPointId: MOUNT,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  } as unknown as Project;
}

/**
 * Wire the factory mock: the doc-store holds `properties.json` with the given
 * body, and `projects` is a real `ProjectsRepository` whose `findById` runs the
 * real read overlay over the slim row.
 */
function mockWorld(properties: Record<string, unknown>): ProjectsRepository {
  const files: Record<string, string> = { 'properties.json': JSON.stringify(properties) };
  const findMany = jest.fn(async (ids: string[], p: string) =>
    ids.includes(MOUNT) && p in files ? [{ mountPointId: MOUNT, content: files[p] }] : [],
  );
  mockRead.mockImplementation(async (mountPointId: string, p: string) =>
    mountPointId === MOUNT && p in files ? files[p] : null,
  );
  mockWrite.mockResolvedValue(undefined as never);
  const projects = new ProjectsRepository();
  jest.spyOn(projects, 'findByIdRaw').mockImplementation(async (id: string) =>
    id === PROJECT_ID ? rawRow() : null,
  );
  jest
    .spyOn(projects, 'findById')
    .mockImplementation(async (id: string) =>
      id === PROJECT_ID ? applyProjectStoreOverlayOne(rawRow()) : null,
    );
  mockGetRepositories.mockReturnValue({
    docMountFileLinks: { findByMountPointAndPath: async () => null },
    docMountDocuments: { findManyByMountPointsAndPath: findMany },
    projects,
  } as unknown as ReturnType<typeof getRepositories>);
  return projects;
}

beforeEach(() => jest.clearAllMocks());

describe('a properties.json without allowAnyCharacter', () => {
  it('hydrates as an open roster', async () => {
    mockWorld({ characterRoster: [ON_ROSTER] });
    const project = await applyProjectStoreOverlayOne(rawRow());
    expect(project).not.toBeNull();
    expect(project!.allowAnyCharacter).toBe(true);
  });

  it('admits a character who is not on the roster', async () => {
    mockWorld({ characterRoster: [ON_ROSTER] });
    await expect(projectRosterAdmits(PROJECT_ID, ON_ROSTER)).resolves.toBe(true);
    await expect(projectRosterAdmits(PROJECT_ID, OFF_ROSTER)).resolves.toBe(true);
  });

  it('writes the open default into the file at the next property write', async () => {
    mockWorld({ characterRoster: [ON_ROSTER] });
    await applyProjectStoreWriteOverlay(PROJECT_ID, { color: '#336699' });
    const written = mockWrite.mock.calls.filter((c) => c[1] === 'properties.json');
    expect(written).toHaveLength(1);
    const body = JSON.parse(written[0][2] as string) as Record<string, unknown>;
    expect(body.color).toBe('#336699');
    expect(body.characterRoster).toEqual([ON_ROSTER]);
    expect(body.allowAnyCharacter).toBe(true);
  });

  it('still honours an explicit false', async () => {
    mockWorld({ allowAnyCharacter: false, characterRoster: [ON_ROSTER] });
    await expect(projectRosterAdmits(PROJECT_ID, ON_ROSTER)).resolves.toBe(true);
    await expect(projectRosterAdmits(PROJECT_ID, OFF_ROSTER)).resolves.toBe(false);
  });
});

describe('DEFAULT_ALLOW_ANY_CHARACTER is the one default', () => {
  it('is true', () => {
    expect(DEFAULT_ALLOW_ANY_CHARACTER).toBe(true);
  });

  it('is what the Zod schema, the API create schema and the repository create give', () => {
    expect(ProjectPropertiesSchema.parse({}).allowAnyCharacter).toBe(DEFAULT_ALLOW_ANY_CHARACTER);
    expect(createProjectSchema.parse({ name: 'The Lighthouse Society' }).allowAnyCharacter).toBe(
      DEFAULT_ALLOW_ANY_CHARACTER,
    );
    const repo = new ProjectsRepository() as unknown as {
      prepareCreateData(data: Record<string, unknown>): Record<string, unknown>;
    };
    expect(repo.prepareCreateData({ name: 'The Lighthouse Society' }).allowAnyCharacter).toBe(
      DEFAULT_ALLOW_ANY_CHARACTER,
    );
  });

  it('is read by name in each of the three places, never restated as a literal', () => {
    const root = path.resolve(__dirname, '../../../..');
    const sites = [
      'lib/schemas/project.types.ts',
      'lib/database/repositories/projects.repository.ts',
      'lib/api/contract/schemas/projects.ts',
    ];
    for (const site of sites) {
      const source = fs.readFileSync(path.join(root, site), 'utf8');
      const defaults = source
        .split('\n')
        .filter((line) => /allowAnyCharacter\b.*(default|prefault|\?\?)/.test(line));
      expect({ site, defaults: defaults.length }).toEqual({ site, defaults: 1 });
      expect({ site, line: defaults[0] }).toEqual({
        site,
        line: expect.stringContaining('DEFAULT_ALLOW_ANY_CHARACTER'),
      });
    }
  });
});
