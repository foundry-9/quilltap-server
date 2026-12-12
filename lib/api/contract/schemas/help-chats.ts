/**
 * Request schemas for the `/api/v1/help-chats` routes. The routes parse with
 * these objects and the registry (`../resources/help-chats.ts`) declares them,
 * so the two never disagree. Data layer: imports only `zod`.
 */
import { z } from 'zod';

// ============================================================================
// /api/v1/help-chats
// ============================================================================

export const createHelpChatSchema = z.object({
  characterIds: z.array(z.string().uuid()).min(1, 'At least one character is required'),
  pageUrl: z.string(),
});

// ============================================================================
// /api/v1/help-chats/[id]
// ============================================================================

export const renameSchema = z.object({
  title: z.string().min(1, 'Title is required'),
});

export const updateContextSchema = z.object({
  pageUrl: z.string().min(1, 'Page URL is required'),
});

// ============================================================================
// /api/v1/help-chats/[id]/messages
// ============================================================================

export const sendMessageSchema = z.object({
  content: z.string().min(1, 'Message content is required'),
});
