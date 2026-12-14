/**
 * The disguise ledger's rows — `chat_disguise_timeline`.
 *
 * One table, append-only, the only place a chat's disguise state exists. The
 * current state of a seat is its latest row; the past is the rows before it.
 * Written at runtime only by `ChatDisguiseTimelineRepository.record`, reached
 * only from `lib/disguises/wear.ts` and the arrival step (`seatArrivals`).
 *
 * Design of record: docs/developer/features/complete/disguises.md ("The ledger").
 *
 * Client-safe.
 *
 * @module schemas/chat-disguise-timeline.types
 */

import { z } from 'zod';
import { UUIDSchema, TimestampSchema } from './common.types';
import { DisguiseSnapshotSchema } from './disguise.types';

/** What a row does. */
export const DisguiseLedgerKindSchema = z.enum([
  'on',        // a wearing begins (closing any open one on the seat)
  'off',       // the open wearing ends
  'refresh',   // the open wearing's snapshot is replaced, nothing announced
  'audience',  // more seats are let in on the open wearing
]);
export type DisguiseLedgerKind = z.infer<typeof DisguiseLedgerKindSchema>;

/** How the room heard of the change. */
export const DisguiseAnnouncementSchema = z.enum([
  'arrival',   // the seat arrived in it: the Host's welcome introduced the disguise
  'swap',      // "Slip out, stroll in": to the room, a departure and an arrival
  'reveal',    // "Before their very eyes": everyone present knows from here on
  'none',      // "Not a word"
]);
export type DisguiseAnnouncement = z.infer<typeof DisguiseAnnouncementSchema>;

/** Where the row came from. */
export const DisguiseLedgerSourceSchema = z.enum([
  'operator',
  'chat-start',
  'participant-added',
  'merge',
  'continuation',
]);
export type DisguiseLedgerSource = z.infer<typeof DisguiseLedgerSourceSchema>;

/** Who is in on a wearing: everyone (including later arrivals), or these seats. */
export const DisguiseKnownToSchema = z.union([z.literal('everyone'), z.array(z.string().min(1))]);
export type DisguiseKnownTo = z.infer<typeof DisguiseKnownToSchema>;

/** `effectiveAt` of a chat-start row: before any message, so the whole seat is covered. */
export const DISGUISE_LEDGER_BASELINE_AT = '1970-01-01T00:00:00.000Z';

/** One `chat_disguise_timeline` row. */
export const ChatDisguiseTimelineRowSchema = z.object({
  id: UUIDSchema,
  chatId: UUIDSchema,
  /** The seat. */
  participantId: z.string().min(1),
  /** The wearer. No FK: characters may be archived tombstones. */
  characterId: z.string().min(1),
  /** Per (chat, seat), from 0. */
  entryIndex: z.number().int().min(0),
  /** When the row takes effect. */
  effectiveAt: TimestampSchema,
  kind: DisguiseLedgerKindSchema,
  /** The disguise's own id; null on an `off` row. */
  disguiseId: z.string().nullable(),
  /** Its name at that moment, for the post. */
  disguiseName: z.string().nullable(),
  /** What the wearing keeps of the disguise; null on an `off` row. */
  snapshot: DisguiseSnapshotSchema.nullable(),
  announcement: DisguiseAnnouncementSchema,
  knownTo: DisguiseKnownToSchema,
  /** The outfit history entry current before the disguise's outfit went on. */
  outfitEntryBefore: z.number().int().nullable(),
  /** The file the snapshot was taken from. */
  sourceMountPointId: z.string().nullable(),
  sourcePath: z.string().nullable(),
  /** The public Host row this change posted, if any. */
  hostMessageId: z.string().nullable(),
  source: DisguiseLedgerSourceSchema,
  createdAt: TimestampSchema,
});
export type ChatDisguiseTimelineRow = z.infer<typeof ChatDisguiseTimelineRowSchema>;

/** What a `record` call supplies: everything but the id, the index and the creation stamp. */
export type DisguiseLedgerEntryInput = Omit<ChatDisguiseTimelineRow, 'id' | 'entryIndex' | 'createdAt'> & {
  /** A caller that must hand the row on in memory (an arrival in the job child) mints the id itself. */
  id?: string;
};
