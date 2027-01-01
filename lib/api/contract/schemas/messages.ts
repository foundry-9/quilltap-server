/**
 * Request schemas for the `/api/v1/messages` routes. The routes parse with
 * these objects and the registry (`../resources/messages.ts`) declares them,
 * so the two never disagree. The `…Query` objects describe what a handler reads
 * one parameter at a time; the handlers do not parse with them. Data layer:
 * imports only `zod`.
 */
import { z } from 'zod';

// ============================================================================
// /api/v1/messages
// ============================================================================

/** Describes what `GET /api/v1/messages` and `POST /api/v1/messages` read; the handlers do not parse with it. */
export const messagesChatQuery = z.object({
  chatId: z.string().optional(),
});

/** Describes what `GET /api/v1/messages?action=transcript` reads; the handler does not parse with it. */
export const transcriptQuery = z.object({
  chatId: z.string().optional(),
  knownVersion: z.string().optional(),
});

// ============================================================================
// /api/v1/messages/[id]
// ============================================================================

export const editMessageSchema = z.object({
  content: z.string().min(1, 'Content is required'),
  /** Retire the memories the old text formed and extract them again from the new. */
  regenerateMemories: z.boolean().optional(),
});

export const swipeActionSchema = z.object({
  swipeIndex: z.int().min(0).optional(), // For switching swipes
});

export const reattributeActionSchema = z.object({
  newParticipantId: z.uuid('New participant ID is required'),
});

/**
 * What becomes of the memories of a line that is deleted or regenerated. Describes
 * what `readLineMemoryChoice` reads (`lib/api/line-memory-choice.ts`), which does
 * not parse with it.
 */
export const lineMemoryQuery = z.object({
  memoryAction: z.string().optional(),
  skipConfirmation: z.string().optional(),
  warnedOf: z.string().optional(),
});

/** Describes what `POST /api/v1/messages/[id]?action=swipe` reads to regenerate; the handler does not parse with it. */
export const swipeQuery = lineMemoryQuery.extend({
  stream: z.string().optional(),
});

/** Describes what `DELETE /api/v1/messages/[id]` reads; the handler does not parse with it. */
export const deleteMessageQuery = lineMemoryQuery;
