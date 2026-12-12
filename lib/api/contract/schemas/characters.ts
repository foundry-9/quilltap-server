/**
 * Request schemas for the `/api/v1/characters` routes. The routes parse with
 * these objects and the registry (`../resources/characters.ts`) declares them,
 * so the two never disagree. The `…Query` objects describe what a handler reads
 * one parameter at a time; the handlers do not parse with them. Data layer:
 * imports only `zod`.
 */
import { z } from 'zod';

// ============================================================================
// /api/v1/characters
// ============================================================================

export const quickCreateSchema = z.object({
  name: z.string().min(1, 'Name is required').max(100),
  defaultConnectionProfileId: z.uuid().optional(),
});

export const wizardRequestSchema = z.object({
  primaryProfileId: z.uuid(),
  visionProfileId: z.uuid().optional(),
  sourceType: z.enum(['existing', 'upload', 'gallery', 'document', 'skip']),
  imageId: z.uuid().optional(),
  documentId: z.uuid().optional(),
  characterName: z.string(),
  existingData: z
    .object({
      title: z.string().optional(),
      identity: z.string().optional(),
      description: z.string().optional(),
      manifesto: z.string().optional(),
      personality: z.string().optional(),
      scenarios: z.array(z.object({ id: z.string(), title: z.string(), content: z.string() })).optional(),
      exampleDialogues: z.string().optional(),
      systemPrompt: z.string().optional(),
      firstMessage: z.string().optional(),
      pronouns: z
        .object({ subject: z.string(), object: z.string(), possessive: z.string() })
        .nullable()
        .optional(),
      aliases: z.array(z.string()).optional(),
    })
    .optional(),
  background: z.string(),
  fieldsToGenerate: z.array(
    z.enum([
      'name',
      'title',
      'identity',
      'description',
      'manifesto',
      'personality',
      'scenarios',
      'exampleDialogues',
      'firstMessage',
      'systemPrompt',
      'properties',
      'physicalDescription',
      'wardrobeItems',
    ])
  ),
  characterId: z.uuid().optional(),
});

/** Describes what `GET /api/v1/characters` reads; the handler does not parse with it. */
export const listCharactersQuery = z.object({
  archived: z.string().optional(),
  npc: z.string().optional(),
  controlledBy: z.string().optional(),
});

// ============================================================================
// /api/v1/characters/[id]
// ============================================================================

export const avatarSchema = z.object({
  imageId: z.string().nullable(),
});

export const addTagSchema = z.object({
  tagId: z.uuid(),
});

export const removeTagSchema = z.object({
  tagId: z.uuid(),
});

export const setDefaultPartnerSchema = z.object({
  partnerId: z.uuid().nullable(),
});

export const generateExternalPromptSchema = z.object({
  connectionProfileId: z.string().uuid(),
  systemPromptId: z.string().uuid(),
  scenarioId: z.string().uuid().optional(),
  maxTokens: z.number().int().min(1000).max(20000),
});

const renameReplacementPairSchema = z.object({
  oldValue: z.string().min(1, 'Find value is required'),
  newValue: z.string().min(1, 'Replace value is required'),
  caseSensitive: z.boolean().default(false),
});

export const renameSchema = z.object({
  primaryRename: renameReplacementPairSchema.optional(),
  additionalReplacements: z.array(renameReplacementPairSchema).default([]),
  dryRun: z.boolean().default(true),
});

/** `?action=patch-metadata`: keys to set and keys to remove, merged server-side. */
export const patchMetadataSchema = z
  .object({
    set: z.record(z.string(), z.unknown()).optional(),
    unset: z.array(z.string()).optional(),
  })
  .strict();

/** Describes what `GET /api/v1/characters/[id]?action=export` reads; the handler does not parse with it. */
export const exportCharacterQuery = z.object({
  format: z.string().optional(),
});

/** Describes what `GET /api/v1/characters/[id]?action=chats` reads; the handler does not parse with it. */
export const characterChatsQuery = z.object({
  search: z.string().optional(),
  limit: z.string().optional(),
  offset: z.string().optional(),
});

/** Describes what `DELETE /api/v1/characters/[id]` reads; the handler does not parse with it. */
export const deleteCharacterQuery = z.object({
  cascadeChats: z.string().optional(),
  cascadeImages: z.string().optional(),
});

// ============================================================================
// /api/v1/characters/[id]/avatar-rolls and /photos
// ============================================================================

export const avatarRollsListQuerySchema = z.object({
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).optional(),
});

export const photosListQuerySchema = z.object({
  limit: z.number().int().min(1).max(200).optional(),
  offset: z.number().int().min(0).optional(),
});

// ============================================================================
// /api/v1/characters/[id]/plugin-data
// ============================================================================

export const upsertPluginDataSchema = z.object({
  pluginName: z.string().min(1).max(200),
  data: z.unknown(),
});

// ============================================================================
// /api/v1/characters/[id]/prompts
// ============================================================================

export const createPromptSchema = z.object({
  name: z.string().min(1).max(100),
  content: z.string().min(1),
  isDefault: z.boolean().prefault(false),
});

export const updatePromptSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  content: z.string().min(1).optional(),
  isDefault: z.boolean().optional(),
});

// ============================================================================
// /api/v1/characters/[id]/scenarios
// ============================================================================

export const createScenarioSchema = z.object({
  title: z.string().min(1).max(200),
  content: z.string().min(1),
  description: z.string().max(500).optional(),
  archived: z.boolean().optional(),
});

export const updateScenarioSchema = z.object({
  title: z.string().min(1).max(200).optional(),
  content: z.string().min(1).optional(),
  description: z.string().max(500).optional(),
  archived: z.boolean().optional(),
});

/** Describes what `GET /api/v1/characters/[id]/scenarios` reads; the handler does not parse with it. */
export const listCharacterScenariosQuery = z.object({
  includeArchived: z.string().optional(),
});

/** Describes what `PUT` and `DELETE /api/v1/characters/[id]/scenarios` read; the handlers do not parse with it. */
export const characterScenarioItemQuery = z.object({
  scenarioId: z.string().optional(),
});
