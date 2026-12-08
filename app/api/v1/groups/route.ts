/**
 * Groups API v1 - Collection Endpoint
 *
 * GET /api/v1/groups - List all groups
 * GET /api/v1/groups?characterIds=<id,id,...> - Only groups any of those
 *     characters belongs to (the Scenario Builder's save targets)
 * POST /api/v1/groups - Create a new group
 */

import { NextRequest } from 'next/server';
import { createContextHandler, type RequestContext } from '@/lib/api/middleware';
import { dispatchAction } from '@/lib/api/middleware/actions';
import { handleGroupScenarios } from './actions/scenarios';
import { z } from 'zod';
import { logger } from '@/lib/logger';
import { created, successResponse } from '@/lib/api/responses';
import { API } from '@/lib/api/contract';

// ============================================================================
// Schemas
// ============================================================================

const createGroupSchema = z.object({
  name: z.string().min(1, 'Name is required').max(100),
  description: z.string().max(2000).nullable().optional(),
  // Standing instructions ("the group prompt") — injected into the system
  // prompt of every member character's turns. Max mirrors GroupSchema.
  instructions: z.string().max(10000).nullable().optional(),
  color: z.string().regex(/^#(?:[0-9a-fA-F]{3}){1,2}$/).nullable().optional(),
  icon: z.string().max(50).nullable().optional(),
});

// ============================================================================
// GET Handler
// ============================================================================

/**
 * GET /api/v1/groups — list groups (optionally `?characterIds=` members)
 * GET /api/v1/groups?action=scenarios&characterIds=… — the scenarios of those
 *   characters' groups (formerly `/api/v1/groups/scenarios`, removed in 4.14)
 */
export const GET = createContextHandler((req: NextRequest, ctx: RequestContext) =>
  dispatchAction(req, API['/api/v1/groups'].GET, { scenarios: () => handleGroupScenarios(req, ctx) }, () => handleListGroups(req, ctx))
);

async function handleListGroups(req: NextRequest, { user, repos }: RequestContext) {
  let groups = await repos.groups.findAll();

  // Optional membership filter. Only character ids this user can read are
  // trusted (`repos.characters` is user-scoped), mirroring `?action=scenarios`.
  const rawCharacterIds = req.nextUrl.searchParams.get('characterIds');
  if (rawCharacterIds !== null) {
    const requested = rawCharacterIds.split(',').map((s) => s.trim()).filter(Boolean);
    const memberGroupIds = new Set<string>();
    for (const characterId of requested) {
      const character = await repos.characters.findById(characterId);
      if (!character) continue;
      const memberships = await repos.groupCharacterMembers.findByCharacterId(characterId);
      for (const m of memberships) memberGroupIds.add(m.groupId);
    }
    groups = groups.filter((g) => memberGroupIds.has(g.id));
    logger.debug('[Groups v1] Filtered groups by character membership', {
      userId: user.id,
      requested: requested.length,
      matched: groups.length,
    });
  }

  // Sort by createdAt descending
  groups.sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

  // Enrich with member counts
  const enrichedGroups = await Promise.all(
    groups.map(async (group) => {
      const members = await repos.groupCharacterMembers.findByGroupId(group.id);
      return {
        ...group,
        _count: {
          members: members.length,
        },
      };
    })
  );

  return successResponse({ groups: enrichedGroups });
}

// ============================================================================
// POST Handler
// ============================================================================

async function handleCreateGroup(req: NextRequest, { user, repos }: RequestContext) {
  const body = await req.json();
  const validatedData = createGroupSchema.parse(body);

  // repos.groups.create provisions the official document store and writes
  // the group properties before returning a fully-hydrated group.
  const group = await repos.groups.create({
    name: validatedData.name,
    description: validatedData.description || null,
    instructions: validatedData.instructions || null,
    color: validatedData.color || null,
    icon: validatedData.icon || null,
    state: {},
  });

  logger.info('[Groups v1] Group created', {
    groupId: group.id,
    name: group.name,
  });

  // create() handles the store; ensure the Scenarios/ and Knowledge/ folders
  // too (it doesn't) so they're usable immediately. Non-fatal — the GET /scenarios
  // endpoint and the startup hook also ensure them.
  try {
    if (group.officialMountPointId) {
      const { resolveScenarioLocation } = await import('@/lib/scenarios/location');
      const { ensureGroupKnowledgeFolder } = await import('@/lib/mount-index/group-knowledge');
      await resolveScenarioLocation('group', group.id, repos, user.id, { ensure: true });
      await ensureGroupKnowledgeFolder(group.officialMountPointId);
    }
  } catch (ensureError) {
    logger.warn('[Groups v1] Failed to ensure group Scenarios/Knowledge folders on create', {
      groupId: group.id,
      error: ensureError instanceof Error ? ensureError.message : String(ensureError),
    });
  }

  return created({ group });
}

// An undeclared ?action= is the request wrapper's 400, never a create (#219, #521).
export const POST = createContextHandler((req: NextRequest, ctx: RequestContext) =>
  handleCreateGroup(req, ctx)
);
