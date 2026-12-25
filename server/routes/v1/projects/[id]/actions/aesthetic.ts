/**
 * Projects API v1 - Default Aesthetic Actions
 *
 * GET /api/v1/projects/[id]?action=aesthetic&kind=lantern|aurora
 *   - Read this project's official-store aesthetic file (single tier; no fallback).
 * PUT /api/v1/projects/[id]?action=aesthetic&kind=lantern|aurora
 *   - Write (or, when `content` is blank, delete) that file. Deleting restores the
 *     Quilltap General fallback for image generation.
 *
 * These are doc-store files (`lantern-aesthetics.md` / `aurora-aesthetics.md`) in
 * the project's OFFICIAL document store — not project properties.
 */

import { exists } from '@/lib/api/middleware';
import { badRequest, notFound, serverError, successResponse, type ApiResponse } from '@/lib/api/responses';
import { logger } from '@/lib/logger';
import type { RequestContext } from '@/lib/api/middleware';
import {
  parseAestheticKind,
  aestheticContentSchema,
  readAesthetic,
  writeAesthetic,
} from '@/lib/image-gen/aesthetic';

export async function handleGetAesthetic(
  req: Request,
  projectId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const project = await repos.projects.findById(projectId);
  if (!exists(project)) {
    return notFound('Project');
  }
  const kind = parseAestheticKind(req);
  if (!kind) {
    return badRequest('Query param "kind" must be "lantern" or "aurora"');
  }
  if (!project.officialMountPointId) {
    return successResponse({ content: '' });
  }
  const content = await readAesthetic(project.officialMountPointId, kind);
  return successResponse({ content });
}

export async function handlePutAesthetic(
  req: Request,
  projectId: string,
  { repos }: RequestContext
): Promise<ApiResponse> {
  const project = await repos.projects.findById(projectId);
  if (!exists(project)) {
    return notFound('Project');
  }
  const kind = parseAestheticKind(req);
  if (!kind) {
    return badRequest('Query param "kind" must be "lantern" or "aurora"');
  }
  if (!project.officialMountPointId) {
    return serverError('Project has no official document store to write the aesthetic into');
  }
  // Blank content deletes the file, so a body that isn't `{ content: string }`
  // must throw (a 400 from the middleware), never read as blank (#920).
  const { content } = aestheticContentSchema.parse(await req.json());
  await writeAesthetic(project.officialMountPointId, kind, content);
  logger.info('[Projects v1] Project aesthetic updated', {
    projectId,
    kind,
    length: content.trim().length,
    deleted: content.trim().length === 0,
  });
  return successResponse({ success: true });
}
