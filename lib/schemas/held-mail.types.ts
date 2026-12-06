/**
 * Held mail — a letter addressed to a disguise nobody is wearing, waiting for
 * someone to put it on. Rows live in `held_mail` and are read and written only
 * by `lib/post-office/`.
 *
 * Client-safe.
 *
 * @module schemas/held-mail.types
 */

import { z } from 'zod';
import { UUIDSchema, TimestampSchema } from './common.types';

export const HeldMailRowSchema = z.object({
  id: UUIDSchema,
  disguiseId: z.string().min(1),
  /** The disguise's name as the letter addressed it. */
  disguiseName: z.string().min(1),
  fromName: z.string().min(1),
  /** A character's id or a disguise's, as it will be stamped `fromCharacterId`. */
  fromPostalId: z.string().min(1),
  sentAt: TimestampSchema,
  /** The letter as it will be delivered, reply preface included. */
  body: z.string(),
  inReplyTo: z.string().nullable(),
  createdAt: TimestampSchema,
});
export type HeldMailRow = z.infer<typeof HeldMailRowSchema>;
