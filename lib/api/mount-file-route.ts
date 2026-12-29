/**
 * Shared pieces of the per-file Scriptorium routes.
 *
 * `/api/v1/mount-points/[id]/files/<path>` is the canonical file surface; the
 * older `/blobs/<path>` handlers answer the same questions about the same
 * paths. What both must agree on lives here once: how a catch-all path is
 * joined and normalised and how a caption body is validated, so the two cannot
 * drift apart again.
 *
 * @module lib/api/mount-file-route
 */

import { logger } from '@/lib/logger';
import { descriptionBodySchema } from '@/lib/api/contract/schemas/mount-points';
import { badRequest, type ApiResponse } from '@/lib/api/responses';
import { normaliseRelativePath } from '@/lib/mount-index/path-utils';

/**
 * Join a catch-all `[...path]` into a store-relative path, normalised once
 * (`normaliseRelativePath`: `a//b.webp` and `./x` name `a/b.webp` and `x`), so
 * both routes look up the same spelling. The router has already percent-decoded
 * each segment, and answered 400 to one that does not decode: decoding again
 * here would refuse a name with a bare "%" and read `50%20off.md` as
 * `50 off.md`, another file. A traversing path throws
 * `FileOpError('INVALID_PATH')`, which `fileOpFailure` answers as a 400.
 */
export function joinMountPath(parts: string[]): string {
  const requested = parts.join('/');
  const relativePath = normaliseRelativePath(requested);
  if (relativePath !== requested) {
    logger.debug('[Mount Points v1] Normalised a file route path', { requested, relativePath });
  }
  return relativePath;
}

/**
 * Read a JSON `{ description }` body. One that is not JSON is thrown on, for
 * `fileOpFailure`'s 400; one that lacks `description`, or carries a non-string or over-long one is a 400; the
 * caption is never defaulted to an empty string.
 */
export async function parseDescriptionBody(
  req: Request
): Promise<{ ok: true; description: string } | { ok: false; response: ApiResponse }> {
  const body = await req.json();
  const parsed = descriptionBodySchema.safeParse(body);
  if (!parsed.success) {
    logger.debug('[Mount Points v1] Rejected a caption body', {
      issues: parsed.error.issues.map(i => i.message),
    });
    return {
      ok: false,
      response: badRequest(`Invalid body: ${parsed.error.issues.map(i => i.message).join(', ')}`),
    };
  }
  return { ok: true, description: parsed.data.description };
}
