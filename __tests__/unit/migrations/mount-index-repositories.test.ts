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

import { isMissingColumnsOnly, openMountIndexForRepositories } from '../../../migrations/lib/mount-index-repositories';
import { findTableShapeProblem } from '../../../lib/database/table-shape';
import { logger } from '../../../migrations/lib/logger';
import { z } from 'zod';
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

  // A table that lacks a column is damage the boot check reports without
  // stopping the start; it may be a table this migration never writes.
  it('goes on, with a warning, when a table exists but lacks a schema column', async () => {
    mockGetRepositories.mockReturnValue({
      docMountFiles: repo('mountIndex'),
      docMountChunks: repo('mountIndex', 'table doc_mount_chunks is missing column embeddingModel'),
      docMountLinkMeta: repo(
        'mountIndex',
        'doc_mount_link_meta in mount-index database is missing columns: a, b; doc_mount_link_subjects in mount-index database is missing columns: c',
      ),
    });

    await expect(openMountIndexForRepositories({})).resolves.toEqual({ ok: true });

    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('missing columns'),
      expect.objectContaining({ degraded: [expect.stringContaining('docMountChunks'), expect.stringContaining('docMountLinkMeta')] }),
    );
  });

  it('still refuses when one repository lacks a column and another has no table', async () => {
    mockGetRepositories.mockReturnValue({
      docMountChunks: repo('mountIndex', 'table doc_mount_chunks is missing column embeddingModel'),
      docMountFiles: repo('mountIndex', 'table doc_mount_files does not exist'),
    });

    const result = await openMountIndexForRepositories({});

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('docMountFiles');
    expect(!result.ok && result.reason).not.toContain('docMountChunks');
  });

  it('refuses when no mount-index repository is found, rather than passing with nothing ensured', async () => {
    mockGetRepositories.mockReturnValue({ characters: repo('main') });

    const result = await openMountIndexForRepositories({});

    expect(result.ok).toBe(false);
    expect(!result.ok && result.reason).toContain('no mount-index repository');
  });
});

describe('isMissingColumnsOnly', () => {
  // The real shape check's wording, so a change to it fails here.
  const shapeProblem = (tables: Array<{ type: string }>, columns: string[]) =>
    findTableShapeProblem(
      (async (sql: string) => (sql.includes('sqlite_master') ? tables : columns.map((name) => ({ name })))) as never,
      'doc_mount_chunks',
      z.object({ id: z.string(), content: z.string(), embedding: z.string() }),
    );

  it('accepts what the shape check says about a table that lacks columns', async () => {
    expect(isMissingColumnsOnly((await shapeProblem([{ type: 'table' }], ['id', 'content']))!)).toBe(true);
    expect(isMissingColumnsOnly((await shapeProblem([{ type: 'table' }], ['id']))!)).toBe(true);
  });

  it('rejects a table that does not exist, a view in its place, and an ensure that failed', async () => {
    expect(isMissingColumnsOnly((await shapeProblem([], []))!)).toBe(false);
    expect(isMissingColumnsOnly((await shapeProblem([{ type: 'view' }], []))!)).toBe(false);
    expect(isMissingColumnsOnly('doc_mount_blobs in mount-index database: disk I/O error')).toBe(false);
    expect(isMissingColumnsOnly('Mount index database unavailable: not initialized')).toBe(false);
    expect(isMissingColumnsOnly('doc_mount_link_meta in mount-index database is missing columns: a; doc_mount_link_subjects in mount-index database: no such table')).toBe(false);
  });
});
