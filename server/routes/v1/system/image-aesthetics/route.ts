/**
 * System API v1 - Default Image Aesthetics
 *
 * GET /api/v1/system/image-aesthetics?kind=lantern|aurora
 *   - Read the Quilltap General store's aesthetic file (single tier; no fallback).
 * PUT /api/v1/system/image-aesthetics?kind=lantern|aurora
 *   - Write (or, when `content` is blank, delete) that file.
 *
 * These back the two "Default Aesthetic" editors on the Images settings tab.
 * `kind=lantern` → `lantern-aesthetics.md` (general/scene look);
 * `kind=aurora`  → `aurora-aesthetics.md` (how people and outfits are depicted).
 * The doc-store file is the source of truth; the editors are views over it.
 */

import { createContextHandler } from '@/lib/api/middleware';
import { successResponse, badRequest, serverError } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import { getGeneralMountPointIdOrThrow } from '@/lib/instance-settings';
import {
  parseAestheticKind,
  aestheticContentSchema,
  readAesthetic,
  writeAesthetic,
} from '@/lib/image-gen/aesthetic';

export const GET = createContextHandler(async (req: Request) => {
  const kind = parseAestheticKind(req);
  if (!kind) {
    return badRequest('Query param "kind" must be "lantern" or "aurora"');
  }
  // A failed read throws (a 500 from the middleware), as the file's own read
  // does: an editor opened empty would save over the stored text.
  const mountId = await getGeneralMountPointIdOrThrow();
  if (!mountId) {
    // Quilltap General store not provisioned yet — nothing to show.
    logger.debug('[System v1] No General store yet; default image aesthetic is empty', { kind });
    return successResponse({ content: '' });
  }
  const content = await readAesthetic(mountId, kind);
  return successResponse({ content });
});

export const PUT = createContextHandler(async (req: Request) => {
  const kind = parseAestheticKind(req);
  if (!kind) {
    return badRequest('Query param "kind" must be "lantern" or "aurora"');
  }
  const mountId = await getGeneralMountPointIdOrThrow();
  if (!mountId) {
    return serverError('Quilltap General document store is not available');
  }
  // Blank content deletes the file, so a body that isn't `{ content: string }`
  // must throw (a 400 from the middleware), never read as blank (#920).
  const { content } = aestheticContentSchema.parse(await req.json());
  await writeAesthetic(mountId, kind, content);
  logger.info('[System v1] Default image aesthetic updated', {
    kind,
    mountPointId: mountId,
    length: content.trim().length,
    deleted: content.trim().length === 0,
  });
  return successResponse({ success: true });
});
