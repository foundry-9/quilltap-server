/**
 * Shared pieces of the per-file Scriptorium routes.
 *
 * `/api/v1/mount-points/[id]/files/<path>` is the canonical file surface; the
 * older `/blobs/<path>` handlers answer the same questions about the same
 * paths. What both must agree on lives here once: how a catch-all path is
 * decoded and normalised (and what a malformed one answers) and how a caption body is
 * validated, so the two cannot drift apart again.
 *
 * @module lib/api/mount-file-route
 */

import type { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { badRequest } from '@/lib/api/responses';
import { FileOpError } from '@/lib/mount-index/file-op-error';
import { normaliseRelativePath } from '@/lib/mount-index/path-utils';

/** The longest caption a store file may carry. */
export const MAX_FILE_DESCRIPTION_LENGTH = 10_000;

/**
 * Decode a catch-all `[...path]` into a store-relative path, normalised once
 * (`normaliseRelativePath`: `a//b.webp` and `./x` name `a/b.webp` and `x`), so
 * both routes look up the same spelling. Malformed percent-encoding (a stray
 * "%") or a traversing path throws `FileOpError('INVALID_PATH')`, which
 * `fileOpFailure` answers as a 400 — never the 500 a bare `URIError` becomes.
 */
export function joinMountPath(parts: string[]): string {
  let decoded: string;
  try {
    decoded = parts.map(p => decodeURIComponent(p)).join('/');
  } catch {
    throw new FileOpError('Malformed percent-encoding in path', 'INVALID_PATH');
  }
  const relativePath = normaliseRelativePath(decoded);
  if (relativePath !== decoded) {
    logger.debug('[Mount Points v1] Normalised a file route path', { requested: decoded, relativePath });
  }
  return relativePath;
}

/** The body of a caption-only update: `description` is required. */
export const descriptionBodySchema = z.object({
  description: z.string().max(MAX_FILE_DESCRIPTION_LENGTH),
});

/**
 * Read a JSON `{ description }` body. A body that is not JSON, lacks
 * `description`, or carries a non-string or over-long one is a 400; the
 * caption is never defaulted to an empty string.
 */
export async function parseDescriptionBody(
  req: NextRequest
): Promise<{ ok: true; description: string } | { ok: false; response: NextResponse }> {
  const body = await req.json().catch(() => null);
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
