/**
 * Projects API v1 - Collection Endpoint
 *
 * GET /api/v1/projects - List all projects
 * POST /api/v1/projects - Create a new project
 */

import { NextRequest, NextResponse } from 'next/server';
import { createContextHandler } from '@/lib/api/middleware';
import { logger } from '@/lib/logger';
import { created, notFound, serverError, badRequest } from '@/lib/api/responses';
import { createProjectSchema } from '@/lib/api/contract/schemas/projects';
import { getErrorMessage, toError } from '@/lib/error-utils';
import { findProjectFileStats } from '@/lib/projects/project-file-stats';

// ============================================================================
// GET Handler
// ============================================================================

export const GET = createContextHandler(async (req: NextRequest, { repos }) => {
  try {

    let projects = await repos.projects.findAll();

    // Sort by createdAt descending
    projects.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    // Every project's file count as its Files card counts it (refactor 4.17
    // Phase 8 part 2): its rows from before 4.18 and the links with meta in
    // its own store, one file once. One batched read for all of them.
    const fileStats = await findProjectFileStats(projects.map((project) => project.id), repos);
    logger.debug('[Projects v1] Project file counts', { projects: projects.length });

    // Enrich with counts
    const enrichedProjects = await Promise.all(
      projects.map(async (project) => {
        // Count chats in this project (indexed on projectId)
        const chatCount = await repos.chats.count({ projectId: project.id });
        logger.debug('[Projects v1] Project chat count', { projectId: project.id, chatCount });

        return {
          ...project,
          _count: {
            chats: chatCount,
            files: fileStats.get(project.id)?.count ?? 0,
            characters: project.characterRoster.length,
          },
        };
      })
    );


    return NextResponse.json({ projects: enrichedProjects });
  } catch (error) {
    logger.error('[Projects v1] Error fetching projects', {}, toError(error));
    return serverError('Failed to fetch projects');
  }
});

// ============================================================================
// POST Handler
// ============================================================================

export const POST = createContextHandler(async (req: NextRequest, { repos }) => {
  const body = await req.json();
  const validatedData = createProjectSchema.parse(body);

  // `repos.projects.create` provisions the official document store and writes
  // the four overlay files (description/instructions/state/properties) before
  // returning a fully-hydrated project. It fails hard if the store can't be
  // provisioned — a storeless project would throw on every read.
  const project = await repos.projects.create({
    name: validatedData.name,
    description: validatedData.description || null,
    instructions: validatedData.instructions || null,
    allowAnyCharacter: validatedData.allowAnyCharacter,
    characterRoster: validatedData.characterRoster,
    color: validatedData.color || null,
    icon: validatedData.icon || null,
    iconSvg: validatedData.iconSvg || null,
    defaultDisabledTools: [],
    defaultDisabledToolGroups: [],
    state: {},
    backgroundDisplayMode: 'theme',
  });

  logger.info('[Projects v1] Project created', {
    projectId: project.id,
    name: project.name,
  });

  // create() handles the store + overlay files; ensure the Scenarios/ folder
  // too (it doesn't) so it's usable immediately. Non-fatal — the GET /scenarios
  // endpoint and the startup hook also ensure it.
  try {
    if (project.officialMountPointId) {
      const { resolveScenarioLocation } = await import('@/lib/scenarios/location');
      await resolveScenarioLocation('project', project.id, repos, { ensure: true });
    }
  } catch (ensureError) {
    logger.warn('[Projects v1] Failed to ensure project Scenarios folder on create', {
      projectId: project.id,
      error: getErrorMessage(ensureError),
    });
  }

  return created({ project });
});
