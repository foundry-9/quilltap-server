/**
 * History and scene-close type definitions
 *
 * A project, a group or Quilltap General can **keep a history**: a row in
 * `histories` and the folder `Knowledge/History/` in that owner's store. A
 * daily **sweep** reads what is new in the history's source chats and files
 * one dated **entry** (an ordinary document). A **close** is the operator's
 * own filing for one stretch of one Salon chat, recorded in
 * `chat_scene_closes`.
 *
 * The tables are the record: nothing may infer what was swept, filed or
 * reviewed from the files, because the operator and the characters are free
 * to edit them.
 *
 * Design of record: docs/developer/features/complete/scene-closing-and-history.md
 *
 * @module schemas/history.types
 */

import { z } from 'zod';
import { UUIDSchema, TimestampSchema } from './common.types';

// ============================================================================
// HISTORIES
// ============================================================================

export const HistoryOwnerKindSchema = z.enum(['project', 'group', 'general']);
export type HistoryOwnerKind = z.infer<typeof HistoryOwnerKindSchema>;

export const HistorySchema = z.object({
  id: UUIDSchema,
  ownerKind: HistoryOwnerKindSchema,
  /**
   * The project's or group's id; null for Quilltap General. The SQLite
   * backend reads a NULL column back as undefined, so the default turns it
   * back into null (without it no General history could be read).
   */
  ownerId: UUIDSchema.nullable().default(null),
  /** Whether the daily sweep runs for this history. General is never swept. */
  sweepEnabled: z.boolean().default(false),
  /** A group's history only: the projects whose chats it reads. Empty means no narrowing. */
  sourceProjectIds: z.array(UUIDSchema).default([]),
  /** Nothing spoken before this time is ever swept. */
  sweepFrom: TimestampSchema,
  /** When the last sweep finished. */
  lastSweptAt: TimestampSchema.nullable().optional(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type History = z.infer<typeof HistorySchema>;

// ============================================================================
// SWEEP CURSORS
// ============================================================================

export const HistorySweepCursorSchema = z.object({
  /** `<historyId>:<chatId>`. */
  id: z.string(),
  historyId: UUIDSchema,
  chatId: UUIDSchema,
  /** The last message the sweep read in this chat. */
  lastMessageId: z.string(),
  /** That message's timestamp: the fallback when the message is deleted. */
  lastMessageAt: TimestampSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type HistorySweepCursor = z.infer<typeof HistorySweepCursorSchema>;

// ============================================================================
// FILINGS
// ============================================================================

export const HistoryFilingKindSchema = z.enum(['entry', 'standing-proposal']);
export type HistoryFilingKind = z.infer<typeof HistoryFilingKindSchema>;

export const HistoryFilingOriginSchema = z.enum(['sweep', 'close']);
export type HistoryFilingOrigin = z.infer<typeof HistoryFilingOriginSchema>;

/** An entry is unreviewed, reviewed or discarded (deleted or cleared by the operator); a proposal is pending, accepted or discarded. */
export const HistoryFilingStatusSchema = z.enum([
  'unreviewed',
  'reviewed',
  'pending',
  'accepted',
  'discarded',
]);
export type HistoryFilingStatus = z.infer<typeof HistoryFilingStatusSchema>;

/** Per chat: the first and last message read. Never the text. */
export const HistoryFilingSourceSchema = z.object({
  chatId: UUIDSchema,
  chatTitle: z.string().optional(),
  firstMessageId: z.string(),
  lastMessageId: z.string(),
  itemCount: z.number().int().min(0).optional(),
});
export type HistoryFilingSource = z.infer<typeof HistoryFilingSourceSchema>;

export const HistoryFilingSchema = z.object({
  id: UUIDSchema,
  historyId: UUIDSchema,
  kind: HistoryFilingKindSchema,
  origin: HistoryFilingOriginSchema,
  /** The close, when `origin` is `close`. */
  sceneCloseId: UUIDSchema.nullable().optional(),
  /** The document written, for an entry. */
  mountPointId: z.string().nullable().optional(),
  path: z.string().nullable().optional(),
  /** Groups the files of one run or one close, so Recent History counts them as one place. */
  runId: z.string().nullable().optional(),
  /** The bold leads of the entry's items, in order (Recent History reads these, not the file). */
  leads: z.array(z.string()).default([]),
  sources: z.array(HistoryFilingSourceSchema).default([]),
  itemCount: z.number().int().min(0).default(0),
  /** For a proposal: the new world-change facts it folds in. */
  facts: z.array(z.string()).default([]),
  /** For a proposal: the proposed standing-facts file. */
  proposedText: z.string().nullable().optional(),
  /** For a proposal: the standing-facts file's mtime when it was proposed (null when it did not exist). */
  baseMtime: z.number().nullable().optional(),
  status: HistoryFilingStatusSchema,
  filedAt: TimestampSchema,
  settledAt: TimestampSchema.nullable().optional(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type HistoryFiling = z.infer<typeof HistoryFilingSchema>;

// ============================================================================
// SCENE CLOSES
// ============================================================================

export const SceneCloseKindSchema = z.enum(['filed', 'dismissed']);
export type SceneCloseKind = z.infer<typeof SceneCloseKindSchema>;

/** Where an item reaches at a close, beyond its witnesses. */
export const SceneScopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('group'), id: UUIDSchema }),
  z.object({ kind: z.literal('project'), id: UUIDSchema }),
  z.object({ kind: z.literal('general') }),
]);
export type SceneScope = z.infer<typeof SceneScopeSchema>;

/** One confirmed item of a close's all-seeing record. */
export const SceneRecordItemSchema = z.object({
  lead: z.string(),
  text: z.string(),
  timePhrase: z.string().nullable().optional(),
  /** First and last message the item was drawn from; null for an item added by hand. */
  firstMessageId: z.string().nullable().optional(),
  lastMessageId: z.string().nullable().optional(),
  /** Character ids of the item's witnesses. */
  witnessCharacterIds: z.array(z.string()).default([]),
  /** The wider scopes the operator chose. Empty means witnesses only. */
  scopes: z.array(SceneScopeSchema).default([]),
  /** The bare fact of a world change, when the toggle is on. */
  worldChange: z.string().nullable().optional(),
});
export type SceneRecordItem = z.infer<typeof SceneRecordItemSchema>;

export const ChatSceneCloseSchema = z.object({
  id: UUIDSchema,
  chatId: UUIDSchema,
  /** 1-based position among the chat's closes. */
  seq: z.number().int().min(1),
  kind: SceneCloseKindSchema,
  throughMessageId: z.string(),
  throughAt: TimestampSchema,
  title: z.string().default(''),
  record: z.array(SceneRecordItemSchema).default([]),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});
export type ChatSceneClose = z.infer<typeof ChatSceneCloseSchema>;

/**
 * The day an entry is about, read from its file name: `<day>.md`, or
 * `<day>-<n>.md` when that day already had one (`chooseEntryPath` in
 * `lib/history/entry.ts` writes these). Null for any other name.
 */
export function historyEntryDay(path: string): string | null {
  const match = /(\d{4}-\d{2}-\d{2})(?:-\d+)?\.md$/.exec(path)
  return match ? match[1] : null
}
