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

/**
 * `GET ?action=picture-route`: what a Send would do with an attached picture
 * now (#657). `chatId` is the conversation (absent before one is opened);
 * `tried` the describers already tried on the composer's pictures, comma-separated.
 */
export const pictureRouteQuerySchema = z.object({
  chatId: z.string().uuid().optional(),
  tried: z.string().max(4000).optional(),
});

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

const ProfileIdSchema = z.string().min(1).max(100);

/** The picture route the composer showed at Send (#657); see `lib/console-engine/picture-consent.ts`. */
const ExpectedPictureRouteSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('sees') }).strict(),
  z.object({ kind: z.literal('described'), profileId: ProfileIdSchema }).strict(),
  z.object({ kind: z.literal('none') }).strict(),
]);

export const sendMessageSchema = z
  .object({
    content: z.string(),
    /** Attachment ids (mount-file link ids under Calliope/ in Quilltap General). */
    fileIds: z.array(z.string().uuid()).max(20).optional(),
    /** For pictures her model cannot read: the describers tried so far and the route the composer showed. */
    pictureRoute: z
      .object({
        tried: z.array(ProfileIdSchema).max(50),
        expected: ExpectedPictureRouteSchema.optional(),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((body) => body.content.trim().length > 0 || (body.fileIds?.length ?? 0) > 0, {
    message: 'Message content is required',
    path: ['content'],
  });
