/**
 * Request schemas for the `/api/v1/calliope` routes. The routes parse with
 * these objects and the registry (`../resources/calliope.ts`) declares them,
 * so the two never disagree. Data layer: imports only `zod`.
 */
import { z } from 'zod';

// ============================================================================
// /api/v1/calliope
// ============================================================================

const DraftIdSchema = z.string().regex(/^[a-z][a-z0-9-]*$/).max(64);

export const createCalliopeChatSchema = z
  .object({
    /** The theme draft the conversation is about. */
    draftId: DraftIdSchema,
    /** Connection profile (model) to start on. Defaults to Calliope's setting, then the default profile. */
    connectionProfileId: z.string().uuid().optional(),
  })
  .strict();

export const listSchema = z.object({ draftId: DraftIdSchema });

export const discardUploadSchema = z.object({ fileId: z.string().uuid() }).strict();

// ============================================================================
// /api/v1/calliope/[id]
// ============================================================================

export const renameSchema = z.object({ title: z.string().trim().min(1, 'Title is required').max(200) }).strict();

export const setModelSchema = z
  .object({ connectionProfileId: z.string().uuid('A connection profile id is required') })
  .strict();

export const decisionSchema = z.object({ proposalId: z.string().min(1) }).strict();

// ============================================================================
// /api/v1/calliope/[id]/messages
// ============================================================================

export const sendMessageSchema = z
  .object({
    content: z.string(),
    /** Attachment ids (mount-file link ids under Calliope/ in Quilltap General). */
    fileIds: z.array(z.string().uuid()).max(20).optional(),
  })
  .strict()
  .refine((body) => body.content.trim().length > 0 || (body.fileIds?.length ?? 0) > 0, {
    message: 'Message content is required',
    path: ['content'],
  });
