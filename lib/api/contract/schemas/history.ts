/**
 * Request schemas for a running history's actions on a project or a group
 * (`?action=history`, `history-sweep`, `history-filing`) and for scene closes
 * on a chat (`?action=scene-close…`). The routes parse with these objects and
 * the registry declares them. Data layer: imports `zod` and the history
 * schemas only.
 */
import { z } from 'zod';
import { SceneScopeSchema } from '@/lib/schemas/history.types';

/** `PUT ?action=history`: start the history, or change its sweep. */
export const updateHistorySchema = z.object({
  /** Start the history when the owner keeps none. */
  start: z.boolean().optional(),
  sweepEnabled: z.boolean().optional(),
  /** A group's history only: the projects whose chats it reads. Empty means every chat. */
  sourceProjectIds: z.array(z.uuid()).optional(),
  /** Move `sweepFrom` (an ISO date or date-time). */
  sweepFrom: z.string().min(1).optional(),
});

/** `POST ?action=history-filing`: review one filing. */
export const historyFilingActionSchema = z.object({
  filingId: z.uuid(),
  op: z.enum(['mark-reviewed', 'delete', 'clear', 'accept', 'discard']),
  /** For `accept`: the operator's edited standing facts. */
  text: z.string().max(200_000).optional(),
});

/** One item as the close dialog sends it back. */
export const sceneCloseItemInputSchema = z.object({
  lead: z.string().min(1).max(200),
  text: z.string().min(1).max(4000),
  timePhrase: z.string().max(120).nullable().optional(),
  firstMessageId: z.string().nullable().optional(),
  lastMessageId: z.string().nullable().optional(),
  witnessCharacterIds: z.array(z.string()).default([]),
  scopes: z.array(SceneScopeSchema).default([]),
  worldChange: z.string().max(1000).nullable().optional(),
});

/** `POST ?action=scene-close-draft`: draft one slice of the stretch through a message. */
export const sceneCloseDraftSchema = z.object({
  throughMessageId: z.string().min(1),
  /** The message after which this slice starts; absent for the first slice. */
  afterMessageId: z.string().nullable().optional(),
});

/** `POST ?action=scene-close-standing`: propose standing facts for the histories a world change reaches. */
export const sceneCloseStandingSchema = z.object({
  items: z.array(sceneCloseItemInputSchema).max(200),
});

/** `POST ?action=scene-close`: file a close, or record a dismissal. */
export const sceneCloseSchema = z.object({
  throughMessageId: z.string().min(1),
  title: z.string().max(200).default(''),
  dismiss: z.boolean().optional(),
  items: z.array(sceneCloseItemInputSchema).max(200).default([]),
  /** Per history id: the standing facts the operator confirmed in the dialog. */
  standing: z.array(z.object({
    scope: SceneScopeSchema,
    text: z.string().max(200_000),
    baseMtime: z.number().nullable(),
  })).default([]),
});

/** `POST ?action=scene-close-refile`: file a stored close to the histories that did not take their entry. */
export const sceneCloseRefileSchema = z.object({
  sceneCloseId: z.uuid(),
});

/** `POST ?action=scene-close-dismiss-before`: dismiss everything before a message. */
export const sceneCloseDismissBeforeSchema = z.object({
  beforeMessageId: z.string().min(1),
});

/** `DELETE ?action=scene-close`: optionally the close the operator meant (refused unless it is the latest). */
export const sceneCloseQuery = z.object({
  sceneCloseId: z.string().optional(),
});
