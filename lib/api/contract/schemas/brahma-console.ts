/**
 * Request schemas for the `/api/v1/brahma-console` routes (Brahma). The routes
 * parse with these objects and the registry (`../resources/brahma-console.ts`)
 * declares them, so the two never disagree. Data layer: imports only `zod` and
 * `lib/schemas/**`.
 */
import { z } from 'zod';
import { ConsoleContextRefSchema, ConsoleModeEnum } from '@/lib/schemas/chat.types';

// ============================================================================
// /api/v1/brahma-console
// ============================================================================

export const createBrahmaChatSchema = z
  .object({
    /** Connection profile (model) to start on. Defaults to the user's default profile. */
    connectionProfileId: z.string().uuid().optional(),
    /** `'writing'` opens a Writing Assistant conversation; fixed for its life. */
    mode: ConsoleModeEnum.optional(),
    /** Writing Assistant sources; only with `mode: 'writing'`. */
    context: z.array(ConsoleContextRefSchema).max(200).optional(),
  })
  .strict();

export const discardUploadSchema = z.object({ fileId: z.string().uuid() }).strict();

// ============================================================================
// /api/v1/brahma-console/[id]
// ============================================================================

export const renameSchema = z.object({
  title: z.string().min(1, 'Title is required'),
});

export const setModelSchema = z.object({
  connectionProfileId: z.string().uuid('A connection profile id is required'),
});

export const setContextSchema = z
  .object({
    context: z.array(ConsoleContextRefSchema).max(200),
  })
  .strict();

export const saveOutputSchema = z
  .object({
    messageId: z.string().min(1),
    mountPointId: z.string().uuid(),
    /** Folder inside the store; '' is the top. */
    folderPath: z.string().max(1000).default(''),
    filename: z.string().min(1).max(255),
    onConflict: z.enum(['fail', 'overwrite']).optional(),
  })
  .strict();

// ============================================================================
// /api/v1/brahma-console/[id]/messages
// ============================================================================

export const sendMessageSchema = z
  .object({
    content: z.string(),
    /** Attachment ids (mount-file link ids under Brahma/ in Quilltap General). */
    fileIds: z.array(z.string().uuid()).max(50).optional(),
  })
  .refine(
    (body) => body.content.trim().length > 0 || (body.fileIds?.length ?? 0) > 0,
    { message: 'Message content is required', path: ['content'] }
  );
