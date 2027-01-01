/**
 * How a text or an address names a stored picture: the one definition, shared
 * by the chat gallery, which lists the pictures woven into the prose, and by
 * the lookup of the operator's profile picture.
 *
 * The recogniser is pure. {@link findProfilePictures} reads the aliases.
 *
 * @module files/picture-references
 */

import path from 'node:path';

import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { logger } from '@/lib/logger';
import type { RepositoryContainer } from '@/lib/repositories/factory';

/**
 * `![alt](url)` or `![alt](<url>)`. The alt text may hold brackets. A bare url
 * runs to the first whitespace or closing paren, and may hold a pair of parens
 * itself, as the name of a second `fern (2).webp` does.
 */
const MARKDOWN_IMAGE_RE = /!\[(?:[^[\]]|\[[^[\]]*\]|\[)*\]\(\s*(?:<([^<>\n]*)>|((?:[^()\s]|\([^()\s]*\))+))/g;
// The id segment is matched loosely and the lookup is the arbiter: a path that
// looks like a file URL but names nothing is a skip, and a stricter pattern
// here would only turn "not found" into "not even looked for".
const FILE_URL_RE = /^\/api\/v1\/files\/([A-Za-z0-9_-]+)(?:[/?#]|$)/;
const BLOB_URL_RE = /^\/api\/v1\/mount-points\/([^/]+)\/blobs\/(.+)$/;
const IMAGE_EXTENSIONS = new Set(['.webp', '.png', '.jpg', '.jpeg', '.gif', '.avif', '.svg']);

export type PictureReference =
  /** A link id, or a retired `files.id` in older text. */
  | { kind: 'file'; id: string }
  | { kind: 'blob'; mountPointId: string; relativePath: string }
  /** A path in the vault of whoever wrote the text, as the Salon draws it. */
  | { kind: 'relative'; relativePath: string }
  /** An address in the app, or a relative one, that names no stored picture. */
  | { kind: 'unknown' };

/** Undoes `encodeMountBlobPath`, or leaves a path that is not encoded as it is. */
function decodedPath(value: string): string {
  try {
    return value.split('/').map(decodeURIComponent).join('/');
  } catch {
    return value;
  }
}

/** What one address names, or null for one that lies outside the app. */
export function pictureReferenceOf(url: string): PictureReference | null {
  if (!url || url.startsWith('data:') || /^([a-z]+:)?\/\//i.test(url)) return null;
  const file = FILE_URL_RE.exec(url);
  if (file) return { kind: 'file', id: file[1] };
  const blob = BLOB_URL_RE.exec(url);
  if (blob) return { kind: 'blob', mountPointId: blob[1], relativePath: decodedPath(blob[2]) };
  if (url.startsWith('/') || !IMAGE_EXTENSIONS.has(path.posix.extname(url).toLowerCase())) return { kind: 'unknown' };
  return { kind: 'relative', relativePath: url };
}

/** The Markdown images of a text that lie in the app, in the order they are written. */
export function pictureReferencesIn(text: string): PictureReference[] {
  return Array.from(text.matchAll(MARKDOWN_IMAGE_RE), (match) => pictureReferenceOf(match[1] ?? match[2]))
    .filter((reference): reference is PictureReference => reference !== null);
}

/**
 * Which of these stored files is the operator's profile picture, with the
 * addresses it is stored under (`users.image`). An address names a file by its
 * link id or by a retired `files.id`. Asked by the delete door and by a
 * character's delete alike.
 *
 * @throws when the operator's row or the aliases cannot be read
 */
export async function findProfilePictures(
  linkIds: readonly string[],
  repos: Pick<RepositoryContainer, 'users' | 'docMountLinkAliases'>,
): Promise<Map<string, string[]>> {
  const named = (await repos.users.findImages()).flatMap((address) => {
    const reference = pictureReferenceOf(address);
    return reference?.kind === 'file' ? [{ id: reference.id, address }] : [];
  });
  const wanted = new Set(linkIds);
  const others = named.filter(({ id }) => !wanted.has(id)).map(({ id }) => id);
  const aliased = others.length > 0
    ? await withStrictRepositoryFailures(() => repos.docMountLinkAliases.findLinkIdsByLegacyFileIds(others))
    : new Map<string, string>();

  const found = new Map<string, string[]>();
  for (const { id, address } of named) {
    const linkId = wanted.has(id) ? id : aliased.get(id);
    if (!linkId || !wanted.has(linkId)) continue;
    found.set(linkId, [...(found.get(linkId) ?? []), address]);
  }
  logger.debug('Looked up which files are the profile picture', {
    context: 'files.picture-references', addresses: named.length, asked: linkIds.length, found: found.size,
  });
  return found;
}
