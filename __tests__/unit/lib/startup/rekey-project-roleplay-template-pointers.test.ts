/**
 * The one-time repair of the projects' roleplay template links is finished only
 * when every project was looked at (refactor 5.1, S1.P4). On a real instance:
 * `stores-names-and-owners.integration.test.ts`.
 */

jest.mock('@/lib/instance-settings/raw-sync', () => ({
  readInstanceSettingTextSync: jest.fn(),
  deleteInstanceSettingSync: jest.fn(),
}));

import { useFakeRepositories, type Stubs } from '../../../helpers/fake-repositories';
import { deleteInstanceSettingSync, readInstanceSettingTextSync } from '@/lib/instance-settings/raw-sync';
import { noteDataChange } from '@/lib/instance-settings/data-changes';
import type { SkippedRow } from '@/lib/database/repositories/every-row';
import { rekeyProjectRoleplayTemplatePointers } from '@/lib/startup/rekey-project-roleplay-template-pointers';

const readMap = jest.mocked(readInstanceSettingTextSync);
const clearMap = jest.mocked(deleteInstanceSettingSync);

const projects = (rows: Array<{ id: string; defaultRoleplayTemplateId: string | null }>, skipped: SkippedRow[] = []) =>
  useFakeRepositories({ projects: { readEvery: async () => ({ rows, skipped }), update: async () => rows[0] } } as unknown as Stubs);

beforeEach(() => {
  jest.clearAllMocks();
  readMap.mockReturnValue(JSON.stringify({ old: 'fixed' }));
});

it('re-points the projects that name an old id, and clears the map', async () => {
  const repos = projects([{ id: 'p1', defaultRoleplayTemplateId: 'old' }, { id: 'p2', defaultRoleplayTemplateId: 'other' }, { id: 'p3', defaultRoleplayTemplateId: null }]);

  expect(await rekeyProjectRoleplayTemplatePointers()).toEqual({ scanned: 3, updated: 1, errors: 0 });
  expect(repos.mocks.projects.update.mock.calls).toEqual([['p1', { defaultRoleplayTemplateId: 'fixed' }]]);
  expect(clearMap).toHaveBeenCalledTimes(1);
});

it.each(['invalid', 'store-unreadable'] as const)('keeps the map for a project that was left out (%s), and re-points the others', async (reason) => {
  const repos = projects([{ id: 'p1', defaultRoleplayTemplateId: 'old' }], [{ id: 'p2', reason, issues: ['x'] }]);

  expect(await rekeyProjectRoleplayTemplatePointers()).toEqual({ scanned: 2, updated: 1, errors: 1 });
  expect(repos.mocks.projects.update).toHaveBeenCalledTimes(1);
  expect(clearMap).not.toHaveBeenCalled();
});

it('keeps the map when the projects cannot be read', async () => {
  const repos = projects([]);
  repos.failReads('projects', 'readEvery');

  await expect(rekeyProjectRoleplayTemplatePointers()).rejects.toMatchObject({ code: 'READ_FAILED' });
  expect(clearMap).not.toHaveBeenCalled();
});

it('keeps the map when an update fails', async () => {
  const repos = projects([{ id: 'p1', defaultRoleplayTemplateId: 'old' }]);
  repos.failWrite('projects', 'update');

  expect(await rekeyProjectRoleplayTemplatePointers()).toEqual({ scanned: 1, updated: 0, errors: 1 });
  expect(clearMap).not.toHaveBeenCalled();
});

it('keeps the map when a restore lands meanwhile: it may be another one (S15.P3)', async () => {
  const repos = projects([{ id: 'p1', defaultRoleplayTemplateId: 'old' }]);
  repos.mocks.projects.update.mockImplementation((async () => { noteDataChange(); return null; }) as never);

  expect(await rekeyProjectRoleplayTemplatePointers()).toMatchObject({ updated: 1, errors: 0 });
  expect(clearMap).not.toHaveBeenCalled();
});

it('reads no project when there is no map', async () => {
  readMap.mockReturnValue(null);
  const repos = projects([]);

  await rekeyProjectRoleplayTemplatePointers();

  expect(repos.mocks.projects.readEvery).not.toHaveBeenCalled();
});
