/**
 * A request body field that names a stored file, checked before a reference
 * is written (refactor 4.17 file identity spec §5.1, Phase 5).
 *
 * A reference write (a character's portrait, a chat's avatar, an item's
 * current picture, a message's attachments, the profile avatar) stores a
 * link id and nothing else. `requireLinkIdField` asks the resolver's
 * `assertLinkId` and turns its refusal into a 400 that names the field, so a
 * client still sending a retired `files.id` is told which field is wrong.
 *
 * Server-only.
 *
 * @module api/stored-file-field
 */

import type { NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { badRequest } from '@/lib/api/responses';
import { assertLinkId, StoredFileRefError } from '@/lib/files/stored-file-ref';
import type { RepositoryContainer } from '@/lib/repositories/factory';
import type { DocMountFileLinkWithContent } from '@/lib/schemas/mount-index.types';

/** The link a field names, or the 400 that refuses it. */
export type LinkIdFieldCheck =
  | { ok: true; link: DocMountFileLinkWithContent }
  | { ok: false; response: NextResponse };

/**
 * Check that `id`, sent in the body field `field`, is a stored file's link
 * id. Anything else (a `files.id`, a deleted link, a stranger) is a 400 whose
 * message names the field. Other failures are thrown.
 */
export async function requireLinkIdField(
  id: string,
  field: string,
  repos: Pick<RepositoryContainer, 'docMountFileLinks'>,
): Promise<LinkIdFieldCheck> {
  try {
    const link = await assertLinkId(id, repos, field);
    logger.debug('[Stored file field] Field names a stored file', { field, linkId: link.id });
    return { ok: true, link };
  } catch (error) {
    if (error instanceof StoredFileRefError) {
      logger.info('[Stored file field] Refused a field that names no stored file', { field, id });
      return { ok: false, response: badRequest(error.message) };
    }
    throw error;
  }
}

/** {@link requireLinkIdField} for every id in an array field; the first refusal answers. */
export async function requireLinkIdsField(
  ids: readonly string[],
  field: string,
  repos: Pick<RepositoryContainer, 'docMountFileLinks'>,
): Promise<{ ok: true } | { ok: false; response: NextResponse }> {
  for (const id of ids) {
    const check = await requireLinkIdField(id, field, repos);
    if (!check.ok) return check;
  }
  return { ok: true };
}
