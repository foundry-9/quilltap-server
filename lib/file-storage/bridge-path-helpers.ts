/**
 * Bridge path helpers
 *
 * Filename and path rules shared by the mount-point write bridges and the
 * ingest pipeline beneath them: what a safe leaf name is, and which path is
 * free. The write itself is `store-blob.ts`.
 *
 * @module file-storage/bridge-path-helpers
 */

import path from 'path';
import { createHash } from 'crypto';
import { getRepositories } from '@/lib/repositories/factory';
import { normaliseRelativePath } from '@/lib/mount-index/path-utils';

/**
 * The folder of Quilltap Uploads that composer uploads are stored in, and that
 * Quilltap puts nothing else in. It tells a picture that was uploaded in its
 * chat from one that was there before (`lib/files/files-of-deleted-chats.ts`),
 * so the writer and that rule share the name.
 */
export const CHAT_UPLOADS_FOLDER = 'chat';

/** Where a character's vault keeps its main portrait, and every generated one (`writeCharacterAvatarToVault`). */
export const VAULT_MAIN_AVATAR_PATH = 'images/avatar.webp';
export const VAULT_AVATAR_HISTORY_FOLDER = 'images/history';

/**
 * Whether a path in a character's vault is where Quilltap stores a portrait. A
 * picture anywhere else in the vault was put there by somebody.
 */
export function isVaultAvatarPath(relativePath: string): boolean {
  return relativePath === VAULT_MAIN_AVATAR_PATH || path.posix.dirname(relativePath) === VAULT_AVATAR_HISTORY_FOLDER;
}

/**
 * Characters disallowed in a leaf filename. Mirrors the cross-platform
 * superset of unsafe characters (Windows + POSIX + control bytes).
 */
export const UNSAFE_LEAF_CHARS = /[\/\\:*?"<>|\x00-\x1f\x7f]/g;

/**
 * Strip directory components, collapse runs of underscores, and trim leading
 * dots/underscores from a filename. Falls back to `'unnamed'` if nothing
 * survives.
 */
export function sanitizeLeafName(filename: string): string {
  const basename = filename.split(/[\\/]/).pop() ?? filename;
  let safe = basename.replace(UNSAFE_LEAF_CHARS, '_').replace(/_{2,}/g, '_');
  safe = safe.replace(/^[_.]+/, '').replace(/[_.]+$/, '');
  return safe || 'unnamed';
}

/**
 * A folder a writer was asked to file under, as a store path: separators
 * collapsed and traversal refused (`normaliseRelativePath`, which throws
 * `FileOpError('INVALID_PATH')` on `..`), and each of its names made safe as
 * a leaf is. `''` for the store root (`/`, empty, null).
 */
export function safeStoreFolder(folderPath: string | null | undefined): string {
  return normaliseRelativePath(folderPath ?? '', { allowRoot: true })
    .split('/')
    .map(seg => seg.replace(UNSAFE_LEAF_CHARS, '_'))
    .filter(seg => seg.length > 0)
    .join('/');
}

/**
 * Find a free relative path under a mount point. If `desired` is already
 * taken, bumps with `(2)`, `(3)`, … up to 999; falls back to a sha-tagged
 * suffix if everything in that range collides.
 *
 * `isReserved` marks paths another in-flight write has already claimed but
 * not yet written; they count as taken. This only checks: a writer picks its
 * path through `reserveUniquePath` (`lib/mount-index/unique-path-reservation.ts`).
 */
export async function resolveUniqueRelativePath(
  mountPointId: string,
  desired: string,
  isReserved: (candidate: string) => boolean = () => false,
): Promise<string> {
  // A path is taken when ANY file is linked there, whatever its content: a
  // text document holds its path as surely as a blob does, and a blob written
  // onto it would replace it. A folder holds its path too.
  const repos = getRepositories();
  const taken = async (candidate: string): Promise<boolean> =>
    isReserved(candidate) || !!(await repos.docMountFileLinks.findByMountPointAndPath(mountPointId, candidate))
      || !!(await repos.docMountFolders.findByMountPointAndPath(mountPointId, candidate));
  if (!(await taken(desired))) return desired;

  const dir = path.posix.dirname(desired);
  const ext = path.extname(desired);
  const stem = path.posix.basename(desired, ext);
  const prefix = dir === '.' || dir === '' ? '' : `${dir}/`;

  for (let attempt = 2; attempt <= 999; attempt++) {
    const candidate = `${prefix}${stem} (${attempt})${ext}`;
    if (!(await taken(candidate))) return candidate;
  }
  const hash = createHash('sha1').update(`${desired}:${Date.now()}`).digest('hex').slice(0, 8);
  return `${prefix}${stem}-${hash}${ext}`;
}
