/**
 * How a text or an address names a stored picture: the one definition, shared
 * by the chat gallery, which lists the pictures woven into the prose, and by a
 * character's delete, which keeps them.
 *
 * The recogniser is pure. {@link findPicturesNamed} reads the aliases.
 *
 * @module files/picture-references
 */

import path from 'node:path';

import { withStrictRepositoryFailures } from '@/lib/database/repositories/strict-failures';
import { logger } from '@/lib/logger';
import { foldStorePath } from '@/lib/mount-index/store-path-fold';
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
 * Which of these pictures the references name, by link id, each with the
 * references that name it. A relative path is taken to
 * name every picture at that path, whoever wrote it: for a caller that keeps
 * what is named, too many is safe.
 *
 * @throws when the aliases of retired ids cannot be read
 */
export async function findPicturesNamed(
  references: readonly PictureReference[],
  pictures: ReadonlyArray<{ linkId: string; mountPointId?: string; relativePath?: string }>,
  repos: Pick<RepositoryContainer, 'docMountLinkAliases'>,
): Promise<Map<string, PictureReference[]>> {
  const wanted = new Set(pictures.map(({ linkId }) => linkId));
  const byPlace = new Map<string, string>();
  const byPath = new Map<string, string[]>();
  for (const { linkId, mountPointId, relativePath } of pictures) {
    if (!mountPointId || !relativePath) continue;
    const at = foldStorePath(relativePath);
    byPlace.set(`${mountPointId}/${at}`, linkId);
    byPath.set(at, [...(byPath.get(at) ?? []), linkId]);
  }

  const named = new Map<string, PictureReference[]>();
  const names = (linkId: string, reference: PictureReference) => {
    const known = named.get(linkId);
    if (known) known.push(reference);
    else named.set(linkId, [reference]);
  };
  const others: Array<Extract<PictureReference, { kind: 'file' }>> = [];
  for (const reference of references) {
    if (reference.kind === 'file') {
      if (wanted.has(reference.id)) names(reference.id, reference);
      else others.push(reference);
    } else if (reference.kind === 'blob') {
      const linkId = byPlace.get(`${reference.mountPointId}/${foldStorePath(reference.relativePath)}`);
      if (linkId) names(linkId, reference);
    } else if (reference.kind === 'relative') {
      for (const linkId of byPath.get(foldStorePath(reference.relativePath)) ?? []) names(linkId, reference);
    }
  }
  if (others.length > 0) {
    const aliased = await withStrictRepositoryFailures(() => repos.docMountLinkAliases.findLinkIdsByLegacyFileIds(others.map(({ id }) => id)));
    for (const reference of others) {
      const linkId = aliased.get(reference.id);
      if (linkId && wanted.has(linkId)) names(linkId, reference);
    }
  }
  logger.debug('Looked up which pictures some references name', {
    context: 'files.picture-references', references: references.length, pictures: pictures.length, named: named.size,
  });
  return named;
}

/**
 * Which of these stored files is the operator's profile picture, with the
 * addresses it is stored under (`users.image`). Asked by the delete door and by
 * a character's delete alike.
 *
 * @throws when the operator's row or the aliases cannot be read
 */
export async function findProfilePictures(
  linkIds: readonly string[],
  repos: Pick<RepositoryContainer, 'users' | 'docMountLinkAliases'>,
): Promise<Map<string, string[]>> {
  const addressOf = new Map((await repos.users.findImages()).flatMap((address) => {
    const reference = pictureReferenceOf(address);
    return reference ? [[reference, address] as const] : [];
  }));
  const named = await findPicturesNamed([...addressOf.keys()], linkIds.map((linkId) => ({ linkId })), repos);
  return new Map([...named].map(([linkId, references]) => [linkId, references.map((reference) => addressOf.get(reference)!)]));
}
