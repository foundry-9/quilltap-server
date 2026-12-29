/**
 * Request schemas for the `/api/v1/memories` routes (The Commonplace Book).
 * The routes parse with these objects and the registry
 * (`../resources/memories.ts`) declares them, so the two never disagree.
 * Data layer: imports only `zod` and `lib/schemas/**`.
 */
import { z } from 'zod';
import {
  MemoryConsolidationSettingsSchema,
  MemoryExtractionLimitsSchema,
  MemoryExtractionModeSettingsSchema,
  MemoryMaintenanceCapSchema,
  MemoryMaintenancePhaseTogglesSchema,
  MemoryRecallSettingsSchema,
} from '@/lib/schemas/settings.types';
import { patchSchemaOf } from '@/lib/schemas/patch-schema';

export const searchMemorySchema = z.object({
  characterId: z.uuid('Character ID is required'),
  query: z.string().min(1, 'Search query is required'),
  limit: z.number().min(1).max(100).prefault(20),
  minImportance: z.number().min(0).max(1).optional(),
  minScore: z.number().min(0).max(1).optional(),
  source: z.enum(['AUTO', 'MANUAL', 'CONSOLIDATED']).optional(),
});

/** `?action=repair`. Strict: a misspelled `characterId` or `dryRun` must not widen a live run. */
export const repairSchema = z.strictObject({
  /** One character; omitted, every memory in the instance. */
  characterId: z.uuid().optional(),
  dryRun: z.boolean().optional(),
});

export const generateEmbeddingsSchema = z.object({
  characterId: z.uuid('Character ID is required'),
});

export const rebuildIndexSchema = z.object({
  characterId: z.uuid('Character ID is required'),
  confirm: z.literal(true, {
    error: () => 'Must confirm rebuild with confirm: true',
  }),
});

// The maintenance settings validate through their own schema (bounds included,
// overrides too); unknown keys such as the retired merge knobs are stripped.
// `perCharacterCapOverrides` carries the characters that changed: a cap to set,
// null to take one away. The others keep theirs.
export const maintenanceConfigSchema = z.object({
  enabled: z.boolean().optional(),
  phases: patchSchemaOf(MemoryMaintenancePhaseTogglesSchema).optional(),
  perCharacterCap: MemoryMaintenanceCapSchema.optional(),
  perCharacterCapOverrides: z.record(z.string(), MemoryMaintenanceCapSchema.nullable()).optional(),
});

// Every settings write validates through the façade's own schemas, as a patch:
// an omitted key stays omitted, so a card that sends one field changes one
// field (bug 244 — `.partial()` alone re-applies every default).
export const extractionLimitsConfigSchema = patchSchemaOf(MemoryExtractionLimitsSchema);

export const recallConfigSchema = patchSchemaOf(MemoryRecallSettingsSchema);

export const consolidationConfigSchema = patchSchemaOf(MemoryConsolidationSettingsSchema);

export const extractionModeConfigSchema = patchSchemaOf(MemoryExtractionModeSettingsSchema);

/** `?action=backfill-embeddings`. Strict: a misspelled `characterId` must not widen the run. */
export const backfillStartSchema = z.strictObject({
  /** Restrict backfill to one character; omit to backfill all of user's characters. */
  characterId: z.uuid().optional(),
  /** Batch size per call (caller may poll repeatedly for large backlogs). */
  batchSize: z.number().int().min(1).max(2000).prefault(500),
});

export const anchorGateProbeSchema = z.object({
  characterId: z.string().uuid(),
  limit: z.number().int().min(1).max(200).optional(),
});

// Validation schema for updating a memory
export const updateMemorySchema = z.object({
  // Trimmed: a blank edit is a 400 (bug 236).
  content: z.string().trim().min(1).optional(),
  summary: z.string().trim().min(1).optional(),
  keywords: z.array(z.string()).optional(),
  tags: z.array(z.uuid()).optional(),
  importance: z.number().min(0).max(1).optional(),
  aboutCharacterId: z.uuid().nullable().optional(),
  chatId: z.uuid().nullable().optional(),
  relatedMemoryIds: z.array(z.uuid()).optional(),
  /** Standing fact: always remembered in full (inner-circle-recall.md Part C). */
  keystone: z.boolean().optional(),
  /**
   * What the caller had read in the fields it changes, exactly as read. A field
   * someone else has changed since is not overwritten: the edit is a 409 (#1095).
   */
  loaded: z.object({
    content: z.string().optional(),
    summary: z.string().optional(),
    keywords: z.array(z.string()).optional(),
    importance: z.number().optional(),
    keystone: z.boolean().optional(),
  }).optional(),
});

/** Describes what `GET /api/v1/memories` reads; the handler does not parse with it. */
export const listMemoriesQuery = z.object({
  characterId: z.string().optional(),
  chatId: z.string().optional(),
  messageId: z.string().optional(),
  search: z.string().optional(),
  minImportance: z.string().optional(),
  source: z.string().optional(),
  tier: z.string().optional(),
  keystone: z.string().optional(),
  sortBy: z.string().optional(),
  sortOrder: z.string().optional(),
  limit: z.string().optional(),
  offset: z.string().optional(),
});

/** Describes what `GET /api/v1/memories?action=embeddings` and `?action=maintenance-status` read; the handlers do not parse with it. */
export const memoryCharacterQuery = z.object({
  characterId: z.string().optional(),
});

/** Describes what `DELETE /api/v1/memories` reads; the handler does not parse with it. */
export const deleteChatMemoriesQuery = z.object({
  chatId: z.string().optional(),
});
