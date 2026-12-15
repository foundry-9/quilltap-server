/**
 * Request schemas for the `/api/v1/groups` routes. The routes parse with these
 * objects and the registry (`../resources/groups.ts`) declares them, so the
 * two never disagree. Data layer: imports only `zod` and `lib/schemas/**`.
 */
import { z } from 'zod';
import { GlyphSvgSchema } from '@/lib/schemas/glyph.types';

export const createGroupSchema = z.object({
  name: z.string().min(1, 'Name is required').max(100),
  description: z.string().max(2000).nullable().optional(),
  // Standing instructions ("the group prompt") — injected into the system
  // prompt of every member character's turns. Max mirrors GroupSchema.
  instructions: z.string().max(10000).nullable().optional(),
  color: z.string().regex(/^#(?:[0-9a-fA-F]{3}){1,2}$/).nullable().optional(),
  icon: z.string().max(50).nullable().optional(),
  iconSvg: GlyphSvgSchema.nullable().optional(),
});

export const updateGroupSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(2000).nullable().optional(),
  // Standing instructions ("the group prompt") — injected into the system
  // prompt of every member character's turns. Max mirrors GroupSchema.
  instructions: z.string().max(10000).nullable().optional(),
  color: z.string().regex(/^#(?:[0-9a-fA-F]{3}){1,2}$/).nullable().optional(),
  icon: z.string().max(50).nullable().optional(),
  iconSvg: GlyphSvgSchema.nullable().optional(),
});

export const addMemberSchema = z.object({
  characterId: z.uuid(),
});

export const removeMemberSchema = z.object({
  characterId: z.uuid(),
});

/** Describes what `GET /api/v1/groups` reads; the handler does not parse with it. */
export const listGroupsQuery = z.object({
  characterIds: z.string().optional(),
});

/** Describes what `GET /api/v1/groups?action=scenarios` reads; the handler does not parse with it. */
export const groupScenariosQuery = z.object({
  characterIds: z.string().optional(),
  includeArchived: z.string().optional(),
});

/** Describes what `GET /api/v1/groups/[id]/scenarios` reads (`lib/mount-index/scenario-item-route-factory.ts`); the handler does not parse with it. */
export const listGroupScenariosQuery = z.object({
  includeArchived: z.string().optional(),
});
