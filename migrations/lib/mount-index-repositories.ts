/**
 * Open the mount index for a migration that writes through the live
 * repositories.
 *
 * The doc-mount repositories read their connection from a process-wide
 * singleton that the app backend opens after the migrations, so a migration
 * that calls them (the character and project cutovers, the `_general/` move)
 * must open it first. That alone is not enough on an upgrade from before the
 * mount index existed (before 4.4): the provisioning migrations create the
 * file with only `doc_mount_points` and `doc_mount_folders`, and each
 * repository creates its own table on first use. The repositories also join
 * one another's tables in raw SQL (links to `doc_mount_files`, documents to
 * links and files), so the first vault write failed with "no such table:
 * doc_mount_files" for a table nothing had touched yet.
 *
 * `openMountIndexForRepositories()` opens the connection and then runs every
 * mount-index repository's table ensure, through the same `verifyStructure()`
 * the boot-time structural check uses, so the whole current schema is in
 * place before the first write.
 *
 * It refuses when the database cannot be opened, when a table cannot be made
 * (the ensure failed, or something else holds its name), or when it finds no
 * repository to ask. A table that exists but lacks a schema column does not
 * stop the migration: that is damage the boot-time check already reports as
 * degraded without stopping the start, it may be in a table the caller never
 * writes, and a write that does need the column fails on its own as it did
 * before this helper existed. It is logged and the migration goes on.
 *
 * @module migrations/lib/mount-index-repositories
 */

import { getMountIndexSQLiteClient } from '../../lib/database/backends/sqlite/mount-index-client';
import { loadMountIndexConfig } from '../../lib/database/config';
import { getRepositories } from '../../lib/repositories/factory';
import type { RepositoryDbTarget } from '../../lib/database/repositories/base.repository';
import { logger } from './logger';

export type MountIndexForRepositories =
  | { ok: true }
  | { ok: false; reason: string };

interface MountIndexRepository {
  dbTarget: RepositoryDbTarget;
  verifyStructure(): Promise<string | null>;
}

function isMountIndexRepository(value: unknown): value is MountIndexRepository {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<MountIndexRepository>;
  const target: RepositoryDbTarget = 'mountIndex';
  return candidate.dbTarget === target && typeof candidate.verifyStructure === 'function';
}

/**
 * Whether a `verifyStructure()` problem says only that an existing table
 * lacks columns (`table X is missing column(s) ...`, one clause per table),
 * as against a table that could not be made or a database that is not there.
 */
export function isMissingColumnsOnly(problem: string): boolean {
  return problem.split('; ').every((clause) => /\bis missing columns?\b/.test(clause));
}

export async function openMountIndexForRepositories(
  context: Record<string, unknown>,
): Promise<MountIndexForRepositories> {
  const db = getMountIndexSQLiteClient(loadMountIndexConfig());
  if (!db) {
    return { ok: false, reason: 'the mount-index database could not be opened' };
  }

  const repos = getRepositories() as unknown as Record<string, unknown>;
  const seen = new Set<unknown>();
  const problems: string[] = [];
  const degraded: string[] = [];
  let ensured = 0;

  for (const [key, repo] of Object.entries(repos)) {
    if (seen.has(repo) || !isMountIndexRepository(repo)) continue;
    seen.add(repo);
    ensured++;
    const problem = await repo.verifyStructure();
    if (!problem) continue;
    (isMissingColumnsOnly(problem) ? degraded : problems).push(`${key}: ${problem}`);
  }

  if (ensured === 0) {
    problems.push('no mount-index repository was found to create its table');
  }

  if (degraded.length > 0) {
    logger.warn('Mount-index tables are missing columns; going on, since no table is missing', {
      ...context,
      degraded,
    });
  }

  if (problems.length > 0) {
    logger.error('Mount-index tables are not usable; refusing to write through the repositories', {
      ...context,
      problems,
    });
    return { ok: false, reason: `the mount-index tables are not usable (${problems.join('; ')})` };
  }

  logger.debug('Mount-index tables ensured for repository writes', { ...context, repositories: ensured });
  return { ok: true };
}
