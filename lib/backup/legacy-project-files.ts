/**
 * The legacy `files/<projectId>/` directories of projects that name no
 * official document store, in backups and restores.
 *
 * A project that names no official store (one the project-store cutover and
 * the start-up backfill have not reached) keeps its files in
 * `files/<projectId>/`, and the doc tools read and write that directory as
 * the project's files (`resolveProjectPath`, `doc_grep`, `doc_list_files`).
 * Before 4.19 the filesystem watcher gave each file there a `files` row, and
 * the row carried it into a backup. With the table retired (refactor 4.17
 * Phase 11) nothing describes those files, so the backup reads the directory
 * itself: the same projects the stray-file survey leaves alone
 * (`lib/files/stray-files.ts`: `resolveProjectStore(id, { requireEnabled:
 * false }).status === 'unset'`, or a lookup that fails), and the same files
 * the `files/` scanner lists (no hidden files, no `.meta.json` sidecars, no
 * `_thumbnails/` or migration archive directories, no symlinks).
 *
 * Restore writes each file into its project's official store at the same
 * relative path, which is where the doc tools read a project's files once it
 * has a store, and every restored project has one: `projects.create`
 * provisions a fresh store for a project the backup gives none. Writing the
 * bytes back to `files/<projectId>/` would leave them where nothing reads
 * them for a project with a store (they would be strays). The store write
 * never overwrites: a name already taken gets a numbered suffix
 * (`collision: 'unique-suffix'`), and a bitmap is stored as WebP, as every
 * upload is.
 *
 * @module backup/legacy-project-files
 */

import path from 'path';
import { logger } from '@/lib/logger';
import { getFilesDir } from '@/lib/paths';
import { detectMimeType, scanDirectory, type ScannedFile } from '@/lib/file-storage/scanner';
import { resolveProjectStore } from '@/lib/mount-index/reach';
import { writeLibraryFileBytes } from '@/lib/file-storage/library-file-writer';
import { readArchiveFile } from './restore/archive-guard';
import type { BackupLegacyProjectFile } from './types';
import { getErrorMessage } from '@/lib/error-utils';
import { publicErrorMessage } from '@/lib/public-error-text';

const moduleLogger = logger.child({ module: 'backup:legacy-project-files' });

/** The backup's listing of the files, beside the other data files. */
export const LEGACY_PROJECT_FILES_JSON = 'legacy-project-files.json';

/** Where a project's file sits, relative to `files/` (on the instance and in the backup). */
export function legacyProjectFileKey(projectId: string, relativePath: string): string {
  return `${projectId}/${relativePath}`;
}

/**
 * Whether the doc tools treat `files/<projectId>/` as the project's files:
 * the project names no official store. A lookup that fails counts as yes, as
 * the stray-file survey counts it ("could not tell" never loses a file).
 */
async function usesLegacyDirectory(projectId: string): Promise<boolean> {
  try {
    const resolution = await resolveProjectStore(projectId, { requireEnabled: false, context: 'backup' });
    return resolution.status === 'unset';
  } catch (error) {
    moduleLogger.warn('Could not tell whether a project names a store; backing up its legacy directory', {
      projectId,
      error: getErrorMessage(error),
    });
    return true;
  }
}

/** The files in one project's legacy directory. */
async function scanLegacyDirectory(projectId: string, filesDir: string): Promise<ScannedFile[]> {
  // A project id is a path segment here: refuse anything that is not one.
  if (!projectId || projectId.includes('/') || projectId.includes('\\') || projectId.startsWith('.')) return [];
  return (await scanDirectory(filesDir, projectId)).filter((entry) => !entry.isDirectory);
}

/**
 * How many files stand in the legacy directory of each of these projects,
 * whose own rows are damaged: those that have any. Which store such a project
 * names cannot be told, and a backup without the project has nothing to put
 * its files in, so they are counted for the manifest and not carried.
 */
export async function countFilesOfDamagedProjects(
  projectIds: readonly string[],
  filesDir: string = getFilesDir(),
): Promise<Array<{ projectId: string; files: number }>> {
  const found: Array<{ projectId: string; files: number }> = [];
  for (const projectId of projectIds) {
    const files = (await scanLegacyDirectory(projectId, filesDir)).length;
    if (files > 0) found.push({ projectId, files });
  }
  moduleLogger.debug('Counted the files in the folders of damaged projects', { projects: projectIds.length, withFiles: found.length });
  return found;
}

/**
 * Every file in the legacy directory of each of these projects that names no
 * official store, in path order. A project with no directory contributes
 * nothing.
 */
export async function listLegacyProjectFiles(
  projectIds: readonly string[],
  filesDir: string = getFilesDir(),
): Promise<BackupLegacyProjectFile[]> {
  const files: BackupLegacyProjectFile[] = [];
  let projectsCarried = 0;
  for (const projectId of projectIds) {
    const scanned = await scanLegacyDirectory(projectId, filesDir);
    if (scanned.length === 0) continue;
    if (!(await usesLegacyDirectory(projectId))) continue;
    projectsCarried++;
    for (const entry of scanned) {
      const relativePath = entry.relativePath.slice(projectId.length + 1);
      files.push({ projectId, relativePath, size: entry.size, bytesKey: legacyProjectFileKey(projectId, relativePath) });
    }
  }
  files.sort((a, b) => a.bytesKey.localeCompare(b.bytesKey));
  moduleLogger.debug('Listed the legacy directories of projects that name no store', {
    projects: projectIds.length,
    projectsCarried,
    files: files.length,
  });
  return files;
}

/** One entry of a backup's listing, checked; null for one that does not describe a file. */
export function parseLegacyProjectFileEntry(value: unknown): BackupLegacyProjectFile | null {
  if (!value || typeof value !== 'object') return null;
  const { projectId, relativePath, size } = value as Record<string, unknown>;
  if (typeof projectId !== 'string' || !projectId || /[\\/]/.test(projectId) || projectId.startsWith('.')) return null;
  if (typeof relativePath !== 'string' || !relativePath || relativePath.startsWith('/')) return null;
  if (relativePath.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  return {
    projectId,
    relativePath,
    size: typeof size === 'number' && Number.isFinite(size) ? size : 0,
    bytesKey: legacyProjectFileKey(projectId, relativePath),
  };
}

/** What {@link restoreLegacyProjectFiles} did. */
export interface LegacyProjectFilesRestored {
  restored: number;
  /** Listed, but the bytes are not in the backup. */
  withoutBytes: number;
  failed: number;
}

/**
 * Write each listed file into its project's store (see the module note),
 * reading its bytes from the backup's `files/` directory. Per-file failures
 * become warnings; never throws.
 */
export async function restoreLegacyProjectFiles(
  rootPath: string,
  files: readonly BackupLegacyProjectFile[],
  warnings: string[],
): Promise<LegacyProjectFilesRestored> {
  const result: LegacyProjectFilesRestored = { restored: 0, withoutBytes: 0, failed: 0 };
  const filesRoot = path.join(rootPath, 'files');
  for (const file of files) {
    let bytes: Buffer;
    try {
      bytes = await readArchiveFile(filesRoot, file.bytesKey);
    } catch (error) {
      result.withoutBytes++;
      moduleLogger.debug('A legacy project file is not in the backup', { bytesKey: file.bytesKey, error: getErrorMessage(error) });
      continue;
    }
    const name = path.posix.basename(file.relativePath);
    const folder = path.posix.dirname(file.relativePath);
    try {
      const mimeType = detectMimeType(name);
      const written = await writeLibraryFileBytes({
        filename: name,
        content: bytes,
        contentType: mimeType,
        projectId: file.projectId,
        folderPath: folder === '.' ? '/' : `/${folder}/`,
        // Used only for a project-less write; a project's file goes to its store.
        subfolder: 'restored',
        meta: {
          category: mimeType.startsWith('image/') ? 'IMAGE' : 'DOCUMENT',
          source: 'UPLOADED',
          tags: [],
        },
      });
      result.restored++;
      moduleLogger.debug('Restored a legacy project file into its project\'s store', {
        projectId: file.projectId,
        relativePath: file.relativePath,
        linkId: written.linkId,
      });
    } catch (error) {
      result.failed++;
      warnings.push(`Failed to restore the project file "${file.relativePath}": ${publicErrorMessage(error)}`);
      moduleLogger.warn('Failed to restore a legacy project file', {
        projectId: file.projectId,
        relativePath: file.relativePath,
        error: getErrorMessage(error),
      });
    }
  }
  if (result.withoutBytes > 0) {
    warnings.push(`${result.withoutBytes} project file(s) the backup listed were not in it and were left out`);
  }
  moduleLogger.debug('Restored legacy project files', { listed: files.length, ...result });
  return result;
}
