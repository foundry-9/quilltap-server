/**
 * Request schemas for the `/api/v1/projects` routes (Prospero). The routes
 * parse with these objects and the registry (`../resources/projects.ts`)
 * declares them, so the two never disagree. Data layer: imports `zod` and the
 * project schema's own defaults.
 */
import { z } from 'zod';
import { GlyphSvgSchema } from '@/lib/schemas/glyph.types';
import { linkIdField, refusedFileIdField } from '@/lib/schemas/stored-file-fields';
import { DEFAULT_ALLOW_ANY_CHARACTER } from '@/lib/schemas/project.types';

// Nullable-optional fields mirror updateProjectSchema (below): the
// create dialogs send `description || null` for a blank field, so `null` must
// validate here too (bug 98) — the handler already coerces falsy to null.
export const createProjectSchema = z.object({
  name: z.string().min(1, 'Name is required').max(100),
  description: z.string().max(2000).nullable().optional(),
  instructions: z.string().max(10000).nullable().optional(),
  allowAnyCharacter: z.boolean().prefault(DEFAULT_ALLOW_ANY_CHARACTER),
  characterRoster: z.array(z.uuid()).prefault([]),
  color: z.string().regex(/^#(?:[0-9a-fA-F]{3}){1,2}$/).nullable().optional(),
  icon: z.string().max(50).nullable().optional(),
  iconSvg: GlyphSvgSchema.nullable().optional(),
});

export const updateProjectSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(2000).nullable().optional(),
  instructions: z.string().max(10000).nullable().optional(),
  allowAnyCharacter: z.boolean().optional(),
  characterRoster: z.array(z.uuid()).optional(),
  color: z.string().regex(/^#(?:[0-9a-fA-F]{3}){1,2}$/).nullable().optional(),
  icon: z.string().max(50).nullable().optional(),
  iconSvg: GlyphSvgSchema.nullable().optional(),
  defaultAgentModeEnabled: z.boolean().nullable().optional(),
  defaultAvatarGenerationEnabled: z.boolean().nullable().optional(),
  defaultImageProfileId: z.string().uuid().nullable().optional(),
  defaultRoleplayTemplateId: z.string().uuid().nullable().optional(),
  defaultAlertCharactersOfLanternImages: z.boolean().nullable().optional(),
  answerConfirmationOverride: z.enum(['ON', 'OFF']).nullable().optional(),
  brahmaConnectionProfileId: z.string().uuid().nullable().optional(),
  webSearchProviderName: z.string().trim().min(1).max(100).nullable().optional(),
  backgroundDisplayMode: z.enum(['latest_chat', 'theme']).optional(),
});

export const addCharacterSchema = z.object({
  characterId: z.uuid(),
});

export const removeCharacterSchema = z.object({
  characterId: z.uuid(),
});

export const addChatSchema = z.object({
  chatId: z.uuid(),
});

export const removeChatSchema = z.object({
  chatId: z.uuid(),
});

/** The file by its link id; `fileId` is refused (refactor 4.17 Phase 5). */
export const addFileSchema = z.object({
  linkId: linkIdField(),
  ...refusedFileIdField,
});

/** The file by its link id; `fileId` is refused (refactor 4.17 Phase 5). */
export const removeFileSchema = z.object({
  linkId: linkIdField(),
  ...refusedFileIdField,
});

export const updateToolSettingsSchema = z.object({
  defaultDisabledTools: z.array(z.string()),
  defaultDisabledToolGroups: z.array(z.string()),
});

/** Describes what `GET /api/v1/projects/[id]?action=list-chats` reads (`readPagination`); the handler does not parse with it. */
export const listProjectChatsQuery = z.object({
  limit: z.string().optional(),
  offset: z.string().optional(),
});

/** Describes what `?action=aesthetic` reads (`parseAestheticKind`, `lib/image-gen/aesthetic.ts`); the handlers do not parse with it. */
export const aestheticKindQuery = z.object({
  kind: z.string().optional(),
});

/** Describes what `GET /api/v1/projects/[id]/scenarios` reads (`lib/mount-index/scenario-item-route-factory.ts`); the handler does not parse with it. */
export const listProjectScenariosQuery = z.object({
  includeArchived: z.string().optional(),
});
