/**
 * `openMountIndexForRepositories()`: a migration that writes through the
 * live repositories opens the mount index and has every mount-index
 * repository create its table first. On an upgrade from before 4.4 the
 * provisioning migrations leave only `doc_mount_points` and
 * `doc_mount_folders`, and the repositories join one another's tables, so
 * the character cutover failed with "no such table: doc_mount_files".
 *
 * Guards:
 *   - migrations/lib/mount-index-repositories.ts
 */

jest.mock('../../../migrations/lib/logger', () => ({
  logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

jest.mock('../../../lib/repositories/factory', () => ({
  getRepositories: jest.fn(),
}));

jest.mock('../../../lib/database/backends/sqlite/mount-index-client', () => ({
  getMountIndexSQLiteClient: jest.fn(),
}));

jest.mock('../../../lib/database/config', () => ({
  loadMountIndexConfig: jest.fn(() => ({})),
}));

import { openMountIndexForRepositories } from '../../../migrations/lib/mount-index-repositories';
import { getRepositories } from '../../../lib/repositories/factory';
import { getMountIndexSQLiteClient } from '../../../lib/database/backends/sqlite/mount-index-client';

const mockGetRepositories = getRepositories as jest.Mock;
const mockGetClient = getMountIndexSQLiteClient as jest.Mock;

function repo(dbTarget: string, problem: string | null = null) {
  return { dbTarget, verifyStructure: jest.fn(async () => problem) };
}

describe('openMountIndexForRepositories', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetClient.mockReturnValue({});
  });

  it('ensures every mount-index repository table, once each, and no other database', async () => {
    const files = repo('mountIndex');
    const links = repo('mountIndex');
    const characters = repo('main');
    const logs = repo('llmLogs');
    mockGetRepositories.mockReturnValue({
      docMountFiles: files,
      docMountFileLinks: links,
      docMountFilesAlias: files,
      characters,
      llmLogs: logs,
      plainHelper: { dbTarget: 'mountIndex' },
    });

    await expect(openMountIndexForRepositories({})).resolves.toEqual({ ok: true });

    expect(files.verifyStructure).toHaveBeenCalledTimes(1);
    expect(links.verifyStructure).toHaveBeenCalledTimes(1);
    expect(characters.verifyStructure).not.toHaveBeenCalled();
    expect(logs.verifyStructure).not.toHaveBeenCalled();
  });

  it('refuses when the mount index cannot be opened, before touching a repository', async () => {
    const files = repo('mountIndex');
    mockGetRepositories.mockReturnValue({ docMountFiles: files });
    mockGetClient.mockReturnValue(null);

    const result = await openMountIndexForRepositories({});

    expect(result).toEqual({ ok: false, reason: 'the mount-index database could not be opened' });
    expect(files.verifyStructure).not.toHaveBeenCalled();
  });

  it('refuses when a table cannot be made usable, naming the repository', async () => {
    mockGetRepositories.mockReturnValue({
      docMountFiles: repo('mountIndex', 'doc_mount_files is a view'),
      docMountFileLinks: repo('mountIndex'),
    });

    const result = await openMountIndexForRepositories({});

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('docMountFiles: doc_mount_files is a view');
  });

  it('refuses when no mount-index repository is found, rather than passing with nothing ensured', async () => {
    mockGetRepositories.mockReturnValue({ characters: repo('main') });

    const result = await openMountIndexForRepositories({});

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('no mount-index repository');
  });
});
