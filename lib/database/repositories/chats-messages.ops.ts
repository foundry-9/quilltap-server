/**
 * Chat Messages Operations
 *
 * Handles message CRUD for chats: get, add, update, delete and
 * count. Also exports the ChatMessageRowSchema
 * used for SQLite collection initialization.
 */

import { StorytellerBidRecordSchema } from '@/lib/schemas/storyteller.types';
import { z } from 'zod';
import {
  ChatMetadata,
  ChatEvent,
  ChatEventSchema,
  DangerFlagSchema,
} from '@/lib/schemas/types';
import { UUIDSchema, TimestampSchema, JsonSchema, RoleEnum } from '@/lib/schemas/common.types';
import { QueryFilter, SortSpec } from '../interfaces';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import type { ChatOpsContext } from './chats-ops-context';
import { rawQuery } from '../manager';
import { sqlInList } from '../backends/sqlite/in-list';
import { safeQuery } from './safe-query';
import { withStrictRepositoryFailures } from './strict-failures';
import { runAtomicallyOnMainDb } from './main-db';
import { moveCursorsOffDoomedMessages, noteTurnsJoinedByDeletion } from './memory-extraction-cursors.repository';
import {
  computeSpokenThisCycleAfterMessage,
  computeCycleOrderAfterMessage,
  computeTurnQueueAfterMessage,
} from '@/lib/chat/turn-manager';
import {
  isCharacterAuthoredMessage,
  CHARACTER_AUTHORED_MESSAGE_FILTER,
  VISIBLE_MESSAGE_FILTER,
} from '@/lib/chat/chat-activity';
import { publishRealtime } from '@/lib/realtime/bus';

/**
 * Schema for individual chat message rows in SQLite
 * This schema represents the flattened message format with chatId added
 * for the normalized SQLite storage pattern
 */
export const ChatMessageRowSchema = z.object({
  id: UUIDSchema,
  chatId: UUIDSchema,
  type: z.string(),  // 'message' or 'system'
  role: RoleEnum.nullable().optional(),  // Only for type='message'
  content: z.string().nullable().optional(),  // For type='message'
  rawResponse: JsonSchema.nullable().optional(),  // JSON object
  tokenCount: z.number().nullable().optional(),
  promptTokens: z.number().nullable().optional(),
  completionTokens: z.number().nullable().optional(),
  swipeGroupId: z.string().nullable().optional(),
  swipeIndex: z.number().nullable().optional(),
  attachments: z.array(UUIDSchema).nullable().default([]),  // JSON array
  debugMemoryLogs: z.array(z.string()).nullable().optional(),  // JSON array
  thoughtSignature: z.string().nullable().optional(),
  // Reasoning / chain-of-thought from thinking models. DISPLAY ONLY — never re-fed to any model.
  reasoningContent: z.string().nullable().optional(),
  // Positioned reasoning blocks (JSON array) for splicing thinking into the prose. DISPLAY ONLY.
  reasoningSegments: z.array(z.object({
    anchorOffset: z.number(),
    content: z.string(),
    seq: z.number(),
  })).nullable().optional(),
  participantId: UUIDSchema.nullable().optional(),
  recoveryType: z.enum(['token_limit', 'token_limit_static', 'content_limit', 'content_limit_static']).nullable().optional(),
  // Server-side pre-rendered HTML for simple messages
  renderedHtml: z.string().nullable().optional(),
  // Danger content flags from gatekeeper classification
  dangerFlags: z.array(DangerFlagSchema).nullable().optional(),  // JSON array
  // Answer-confirmation results. Plain booleans so the schema translator
  // classifies them as boolean columns (INTEGER 0/1 in SQLite, hydrated back to
  // true/false on read — they don't start with 'is' so the naming fallback
  // wouldn't catch them).
  confirmed: z.boolean().nullable().optional(),
  confirmationChecked: z.boolean().nullable().optional(),
  confirmationRevised: z.boolean().nullable().optional(),
  confirmationNotes: z.string().nullable().optional(),
  confirmationOriginalContent: z.string().nullable().optional(),
  targetParticipantIds: z.array(UUIDSchema).nullable().optional(),  // JSON array — whisper targets
  isSilentMessage: z.union([z.boolean(), z.number().transform(v => v === 1)]).nullable().optional(),  // Whether message was generated while character was in silent mode (SQLite stores as 0/1)
  isEstablishedFact: z.union([z.boolean(), z.number().transform(v => v === 1)]).nullable().optional(),  // Operator line posted as established fact (Deus Ex Machina; SQLite stores as 0/1). Frame applied at read time, never stored.
  systemSender: z.enum(['lantern', 'aurora', 'librarian', 'concierge', 'prospero', 'host', 'commonplaceBook', 'ariel', 'carina', 'suparna', 'pascal']).nullable().optional(),  // Personified feature that authored this message in lieu of a participant
  systemKind: z.string().nullable().optional(),  // Sub-classification of a Staff-authored message (e.g. 'timestamp', 'project-context', 'memory-recap'). Always paired with systemSender.
  // Neutral, persona-free rewrite of `content` for Staff-authored messages.
  // Swapped into every character's LLM context when the chat has any non-user-
  // character participant with systemTransparency !== true. NULL on
  // participant-authored messages and on legacy Staff messages from before
  // the dual-body migration.
  opaqueContent: z.string().nullable().optional(),
  // Structured payload on Host announcements. Two shapes share this field:
  // (a) presence transitions — { participantId, toStatus } — for add/remove/
  // status-change. (b) off-scene character introductions — { introducedCharacterIds }
  // — stamped by the off-scene Host announcer so the context builder can
  // detect already-introduced characters. All fields optional; NULL on
  // announcements with no structured payload and on every non-Host message.
  hostEvent: z.object({
    participantId: UUIDSchema.optional(),
    toStatus: z.enum(['active', 'silent', 'absent', 'removed']).optional(),
    introducedCharacterIds: z.array(UUIDSchema).optional(),
  }).nullable().optional(),
  // Ad-hoc announcer metadata for user-authored announcement bubbles
  // (Insert Announcement composer button). Mutually exclusive with
  // systemSender. Shape: { kind: 'character', characterId } or
  // { kind: 'custom', displayName }.
  customAnnouncer: z.object({
    kind: z.enum(['character', 'custom']),
    characterId: UUIDSchema.nullable().optional(),
    displayName: z.string().nullable().optional(),
  }).nullable().optional(),
  // Carina (inline LLM queries) provenance, set on systemSender='carina'
  // messages. answererId = workspace character id of the answerer (drives
  // avatar resolution + prior-exchange continuity); question = the verbatim
  // text asked. NULL on every non-Carina message.
  carinaMeta: z.object({
    answererId: UUIDSchema,
    question: z.string(),
  }).nullable().optional(),
  // Storyteller mode: the bid a speaking turn carried out (round, tier, plan,
  // tools named). Re-applied on swipe/regenerate; never model-facing. NULL on
  // every message that was not a storyteller speaking turn.
  storytellerBid: StorytellerBidRecordSchema.nullable().optional(),
  // Pascal the Croupier (custom pseudo-tools) roll record, set on
  // systemSender='pascal' messages. The server rolled and the server picked the
  // outcome, so none of this is the model's account of its own luck.
  // This row schema describes what is STORED; the gate on the way in is
  // ChatEventSchema (lib/schemas/chat.types.ts), which addMessage parses
  // against — a field declared there but not here still persists, since this
  // shape only tells the backend that pascalMeta is a JSON column. Kept in
  // lockstep anyway: it is the account of the column a reader will consult.
  // toolTitle = display title at roll time (absent on older rows; readers fall
  // back to `tool`);
  // definitionTier/definitionMountId = the store the definition resolved from
  // (tiers shadow, so a name can differ per room); rollForm = 'range' or 'dice'
  // ('dice' carries notation + diceRolls); raw = untransformed roll, value =
  // what the outcome table tested; outcomeIndex/state = the winning entry and
  // its verdict; invokedBy = model reach vs. user Run-Tool vs. trigger phrase
  // (triggerPhrase = the phrase as written in the definition). NULL on every
  // non-Pascal message.
  pascalMeta: z.object({
    tool: z.string(),
    toolTitle: z.string().optional(),
    // chipLabel = the definition's chipLabel template rendered at roll time —
    // the per-run label the Salon chip and the bubble heading share. Absent on
    // older rows; readers fall back to toolTitle, then tool.
    chipLabel: z.string().optional(),
    definitionTier: z.enum(['character', 'participant', 'group', 'project', 'global']),
    definitionMountId: z.string(),
    params: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])),
    rollForm: z.enum(['range', 'dice']),
    notation: z.string().optional(),
    raw: z.number(),
    diceRolls: z.array(z.number()).optional(),
    value: z.number(),
    state: z.enum(['success', 'partial', 'failure', 'info']),
    outcomeIndex: z.number(),
    // The metadata keys the winning row tested, and what they held at roll time.
    metadataTested: z.record(z.string(), z.union([z.number(), z.string(), z.boolean()])).optional(),
    // The LLM consult, when one ran: the rendered prompt, whether it was
    // answered, and the output the table tested (the model's answer, or the
    // author's errorMessage on failure — `reason` records the technical cause
    // for the operator). `research` marks a researched answer: its reach and
    // how many tool calls it made. Absent when the tool consults nothing, or
    // the run posed no consult because nothing would have read the answer.
    llm: z.object({
      ok: z.boolean(),
      output: z.string(),
      prompt: z.string(),
      reason: z.string().optional(),
      provider: z.string().optional(),
      model: z.string().optional(),
      research: z.object({
        reach: z.enum(['chat', 'instance']),
        toolsExecuted: z.number(),
      }).optional(),
    }).optional(),
    // The side effects this run applied (the audit of the definition's
    // `effects` array): raw target, prior value (absent when none), what was
    // written, and — state targets only — the tier the write landed in. A
    // wardrobe change is targeted 'wardrobe.wear' / 'wardrobe.take_off' /
    // 'wardrobe.clear_slot', with the slots before and a WardrobeEffectRecord.
    // A filing is targeted 'file.project' / 'file.character' / 'file.general',
    // with `next` the filed document's published address.
    effects: z.array(z.object({
      target: z.string(),
      previous: z.unknown().optional(),
      next: z.unknown(),
      tier: z.enum(['chat', 'project', 'group', 'general']).optional(),
    })).optional(),
    invokedBy: z.enum(['llm', 'user', 'trigger']),
    triggerPhrase: z.string().optional(),
    callerParticipantId: UUIDSchema.optional(),
  }).nullable().optional(),
  // The route trail: every connection profile tried for this turn, in order,
  // with why each one stepped aside. NULL unless the turn had at least one
  // failure — a one-entry trail says nothing provider/modelName don't.
  // This row schema describes what is STORED; the gate on the way in is
  // ChatEventSchema (lib/schemas/chat.types.ts), which addMessage parses
  // against — a field declared there but not here still persists, since this
  // shape only tells the backend that routeTrail is a JSON column. Kept in
  // lockstep anyway: it is the account of the column a reader will consult.
  // via = how the profile came to be asked; outcome = 'answered' | 'failed'
  // (fell over on its own) | 'refused' (declined on content grounds);
  // trigger = the engine's failure class; evidence = how a refusal was
  // established ('typed-error' / 'provider-code' / 'finish-reason' /
  // 'message-pattern' stated by the provider, 'inferred' from an empty body on
  // a Concierge-flagged turn); profileKind = 'connection' (absent) or 'image'
  // for an image profile; detail = a short reason, capped at 200 chars, never
  // the full error body. On ASSISTANT rows the last entry always agrees with
  // this row's provider/modelName. Image-bearing rows (the TOOL row of a
  // generate_image call, a Lantern/Aurora bubble) carry an image trail.
  routeTrail: z.array(z.object({
    profileId: UUIDSchema,
    profileName: z.string(),
    provider: z.string(),
    modelName: z.string(),
    via: z.enum(['primary', 'retry', 'concierge', 'understudy', 'tier-pick']),
    outcome: z.enum(['answered', 'failed', 'refused']),
    trigger: z.enum(['auth', 'rate-limit', 'network', 'model-missing', 'provider-error', 'empty-response', 'moderation-refusal']).optional(),
    evidence: z.enum(['typed-error', 'provider-code', 'finish-reason', 'message-pattern', 'inferred']).optional(),
    profileKind: z.enum(['connection', 'image']).optional(),
    detail: z.string().max(200).optional(),
  })).nullable().optional(),
  // The Courier: when non-null, this row is a placeholder for a manual /
  // clipboard turn awaiting a pasted reply. Cleared on resolve.
  pendingExternalPrompt: z.string().nullable().optional(),
  // Full-context fallback alongside `pendingExternalPrompt` when delta mode
  // rendered a delta. Lets the bubble toggle to the full version.
  pendingExternalPromptFull: z.string().nullable().optional(),
  pendingExternalAttachments: z.array(z.object({
    fileId: UUIDSchema,
    filename: z.string(),
    mimeType: z.string(),
    sizeBytes: z.number(),
    downloadUrl: z.string(),
  })).nullable().optional(),
  // What the parked bundle carried and has yet to be marked delivered (informs,
  // mail alerts). Spent when the pasted reply is saved; dies with a cancel.
  pendingExternalDelivery: z.object({
    informRowIds: z.array(UUIDSchema),
    mailAlertsOwed: z.object({
      vaultId: UUIDSchema,
      paths: z.array(z.string()),
    }).nullable(),
  }).nullable().optional(),
  // Phase 3c: anchor tying a Staff-authored whisper to the compaction
  // generation under which it was produced. Set on per-character Librarian
  // summary whispers; null on every other message.
  summaryAnchor: z.object({
    compactionGeneration: z.number(),
  }).nullable().optional(),
  // For type='system'
  systemEventType: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  totalTokens: z.number().nullable().optional(),
  provider: z.string().nullable().optional(),
  modelName: z.string().nullable().optional(),
  estimatedCostUSD: z.number().nullable().optional(),
  createdAt: TimestampSchema,
});

/** A message whose `attachments` name a stored file ({@link ChatMessagesOps.findAttachmentUses}). */
export interface AttachmentUse {
  fileId: string;
  chatId: string;
  messageId: string;
}

export class ChatMessagesOps {
  constructor(private readonly ctx: ChatOpsContext) {}

  /**
   * How many of a chat's rows are bubbles in the transcript: what the chat's
   * `messageCount` stores (`countsAsVisibleMessage`, `@/lib/chat/chat-activity`).
   * A COUNT; no line is read or decoded.
   *
   * @throws when the lines cannot be counted. "Could not count" is never zero.
   */
  async countVisibleMessages(chatId: string): Promise<number> {
    return safeQuery(async () => {
      const messagesCollection = await this.ctx.getMessagesCollection();
      const count = await messagesCollection.countDocuments(
        { chatId, ...(VISIBLE_MESSAGE_FILTER as object) } as QueryFilter,
      );
      logger.debug('Visible messages counted', { chatId, count });
      return count;
    }, 'Failed to count the visible messages of a chat', { chatId });
  }

  /**
   * One stored counter for the chat row, read again after its lines changed.
   *
   * The lines are written by the time this runs. A read that fails must
   * neither store "none" nor report the write as failed, which would have the
   * caller make it a second time. So the counter is left out of the update and
   * keeps the value it had; the next line written or deleted puts it right.
   *
   * @param read Must throw when it cannot read.
   */
  private async counterUpdate<K extends 'messageCount' | 'lastMessageAt'>(
    chatId: string,
    counter: K,
    read: () => Promise<ChatMetadata[K]>,
  ): Promise<Partial<ChatMetadata>> {
    try {
      return { [counter]: await read() } as Partial<ChatMetadata>;
    } catch (error) {
      logger.error('A stored chat counter could not be brought up to date and was left as it was', {
        chatId,
        counter,
        error: getErrorMessage(error),
      });
      return {};
    }
  }

  /**
   * Announce that this chat's transcript changed.
   *
   * The single announcement point, and two halves that must never drift apart:
   * an atomic bump of the chat's `transcriptVersion` — the counter an open
   * Salon tab hands back so the server can answer "unchanged" without
   * serializing the conversation — and the `{topic:'chats', id}` hint that
   * tells it to ask. Publishing without bumping would be answered "unchanged"
   * and the change would never reach the display.
   *
   * **The bump is a raw `$inc`, and the column is deliberately absent from
   * `ChatMetadataSchema`.** Both halves of that matter. Every repository update
   * rewrites the *whole* validated row from a snapshot it read moments earlier,
   * so a counter carried in the schema could be rewound by any concurrent
   * chat-row write — two messages landing together would leave the counter
   * where a tab that read in between already thinks it is, and the second
   * message would never appear. Zod strips what it does not declare, so no
   * `update` can touch this column and `SET v = v + 1` is the only writer.
   * Read it back with `ChatsRepository.getTranscriptVersion`.
   *
   * `publishRealtime` is a no-op in the forked job child by construction
   * (`lib/realtime/bus.ts`), and a child's buffered `chats.*` writes are
   * replayed by the parent, which is what runs this method — so the hint fires
   * exactly once per change in both worlds, with no double-publish to reason
   * about. (The child's committed write batch announces the same topic from
   * `topicsForWriteBatch`; hints are idempotent and the bus coalesces them.)
   *
   * Public because the funnel is not quite the whole story: the
   * search-and-replace path (`ChatSearchOps.replaceInMessages`) rewrites
   * message rows directly, and a transcript change is a transcript change.
   *
   * @param chatId The chat whose transcript changed.
   */
  async announceTranscriptChange(chatId: string): Promise<void> {
    await safeQuery(async () => {
      const collection = await this.ctx.getCollection();
      await collection.updateOne(
        { id: chatId } as QueryFilter,
        { $inc: { transcriptVersion: 1 } } as never,
      );
      return true;
    }, 'Failed to bump transcript version', { chatId }, false);

    logger.debug('Transcript change announced', { chatId });
    publishRealtime('chats', chatId);
  }

  /**
   * Commit a transcript change: write the chat-row bookkeeping this message
   * write computed, then announce the change.
   *
   * The counter is bumped separately and atomically by
   * {@link announceTranscriptChange}, never folded into `updateData` — see
   * there for why that separation is the point rather than an inefficiency.
   *
   * @param chatId The chat whose transcript changed.
   * @param chat The chat row as already loaded by the caller, or null when it
   *   no longer exists or the write changes nothing on it — in which case
   *   there is no bookkeeping to write, but the change is still announced.
   * @param updateData Any other chat-row bookkeeping this write computed
   *   (message count, cycle state, `lastMessageAt`).
   */
  private async commitTranscriptChange(
    chatId: string,
    chat: ChatMetadata | null,
    updateData: Record<string, unknown> = {},
  ): Promise<void> {
    if (chat && Object.keys(updateData).length > 0) {
      await this.ctx.update(chatId, updateData as Partial<ChatMetadata>);
    }
    await this.announceTranscriptChange(chatId);
  }

  /**
   * Get all messages for a chat
   */
  async getMessages(chatId: string): Promise<ChatEvent[]> {
    return safeQuery(async () => {
      // Rows as stored, before validation: a corrupted one may lack anything.
      const messagesCollection = await this.ctx.getMessagesCollection();
      const rawMessages: ReadonlyArray<{ id?: unknown; type?: unknown } | null | undefined> =
        await messagesCollection.find(
          { chatId } as QueryFilter,
          { sort: { createdAt: 1 } as SortSpec }
        );

      // Validate each message individually - skip corrupted messages rather than
      // failing the entire chat load
      const validMessages: ChatEvent[] = [];
      for (const msg of rawMessages) {
        const result = ChatEventSchema.safeParse(msg);
        if (result.success) {
          validMessages.push(result.data);
        } else {
          logger.warn('Skipping corrupted chat message', {
            chatId,
            messageId: msg?.id || 'unknown',
            messageType: msg?.type || 'unknown',
            errors: result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`),
          });
        }
      }

      return validMessages;
    }, 'Failed to get messages for chat', { chatId }, []);
  }

  /**
   * One message of a chat, or null when it is not there.
   *
   * @throws when it cannot be read, or its row does not validate: "not there"
   *   is only ever said of a message that is not there
   */
  async findMessage(chatId: string, messageId: string): Promise<ChatEvent | null> {
    return safeQuery(async () => {
      const messagesCollection = await this.ctx.getMessagesCollection();
      const row = await messagesCollection.findOne({ id: messageId, chatId } as QueryFilter);
      logger.debug('Chat message read', { chatId, messageId, found: row !== null });
      return row ? ChatEventSchema.parse(row) : null;
    }, 'Failed to read a chat message', { chatId, messageId });
  }

  /**
   * The whisper targets of some of a chat's messages, read without loading or
   * decoding any message text: one row per listed message that carries a
   * `targetParticipantIds` value, parsed. Whether a row is a whisper is the
   * caller's to decide with `hasWhisperTargets` (an empty array is the room);
   * this only spares it the transcript. A listed message absent from the
   * result has no targets. The chunk embedder asks it once per chunk (#698).
   */
  async findWhisperTargets(
    chatId: string,
    messageIds: readonly string[],
  ): Promise<Array<{ id: string; targetParticipantIds: string[] | null }>> {
    if (messageIds.length === 0) return [];
    return safeQuery(async () => {
      const list = sqlInList(messageIds);
      const rows = await rawQuery<Array<{ id: string; targetParticipantIds: string | null }>>(
        `SELECT "id" AS id, "targetParticipantIds" AS targetParticipantIds
           FROM "chat_messages"
          WHERE "chatId" = ?
            AND "targetParticipantIds" IS NOT NULL
            AND "id" IN ${list.sql}`,
        [chatId, ...list.params],
      );
      const parsed = rows.map((row) => {
        let targets: string[] | null = null;
        try {
          const value: unknown = row.targetParticipantIds ? JSON.parse(row.targetParticipantIds) : null;
          targets = Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : null;
        } catch {
          // Fail closed: a non-empty list reads as a whisper, so the caller
          // keeps the row out of anything the room is shown. (The transcript
          // read rejects such a row too, so no render includes it.)
          targets = [String(row.targetParticipantIds)];
          logger.warn('Unreadable whisper targets on a message; treated as a whisper', { chatId, messageId: row.id });
        }
        return { id: row.id, targetParticipantIds: targets };
      });
      logger.debug('Whisper targets read', { chatId, asked: messageIds.length, withTargets: parsed.length });
      return parsed;
    }, 'Failed to read whisper targets', { chatId, asked: messageIds.length });
  }

  /**
   * Resolve which chat a message belongs to via a direct indexed lookup on the
   * message id — without loading, scanning, or validating any other chat. Used
   * by the per-message API endpoints so locating a message is O(1) instead of
   * loading and Zod-validating every message in every chat in the account.
   */
  async findChatIdForMessage(messageId: string): Promise<string | null> {
    return safeQuery(async () => {
      const messagesCollection = await this.ctx.getMessagesCollection();
      const row = await messagesCollection.findOne({ id: messageId } as QueryFilter);
      return row ? ((row as { chatId?: string }).chatId ?? null) : null;
    }, 'Failed to resolve chat for message', { messageId }, null);
  }

  /**
   * Add a message to a chat
   */
  async addMessage(chatId: string, message: ChatEvent): Promise<ChatEvent> {
    return safeQuery(async () => {
      const validated = ChatEventSchema.parse(message);
      const now = this.ctx.getCurrentTimestamp();

      const messagesCollection = await this.ctx.getMessagesCollection();
      await messagesCollection.insertOne({ ...validated, chatId });

      // Update chat metadata. `lastMessageAt` moves only when a *character*
      // posted — see `isCharacterAuthoredMessage`. A Staff announcement is a
      // message row but not conversational activity, and must not resurrect a
      // quiet chat at the top of the list.
      //
      // Only a message row moves any of it. A system event changes neither the
      // visible count nor whose turn it is, so the chat is not read and its
      // lines are not counted for one: a restore or an import adds events one
      // at a time (#989).
      const isActualMessage = validated.type === 'message';
      const chat = isActualMessage ? await this.ctx.findById(chatId) : null;
      const updateData: Record<string, unknown> = {};
      if (chat) {
        Object.assign(updateData, await this.counterUpdate(chatId, 'messageCount', () => this.countVisibleMessages(chatId)));
        if (isCharacterAuthoredMessage(validated)) {
          updateData.lastMessageAt = now;
        }
        updateData.updatedAt = now;
        const cycleUpdate = computeSpokenThisCycleAfterMessage(
          validated,
          chat.participants,
          chat.spokenThisCycleParticipantIds,
        );
        if (cycleUpdate !== null) {
          updateData.spokenThisCycleParticipantIds = cycleUpdate;
        }
        // Strike this speaker from the cycle's drawn rotation. Pure bookkeeping:
        // drawing the next rotation needs talkativeness and happens lazily at
        // the following selection (`resolveCycleOrder`), for which an emptied
        // list is the signal.
        const orderUpdate = computeCycleOrderAfterMessage(
          validated,
          chat.cycleOrderParticipantIds,
        );
        if (orderUpdate !== null) {
          updateData.cycleOrderParticipantIds = orderUpdate;
        }
        const queueUpdate = computeTurnQueueAfterMessage(validated, chat.turnQueue);
        if (queueUpdate !== null) {
          updateData.turnQueue = queueUpdate;
          logger.debug('A queued seat has spoken and leaves the turn queue', { chatId, turnQueue: queueUpdate });
        }
      }
      await this.commitTranscriptChange(chatId, chat, updateData);
      return validated;
    }, 'Failed to add message to chat', { chatId });
  }

  /**
   * Update a specific message in a chat
   */
  async updateMessage(chatId: string, messageId: string, updates: Partial<ChatEvent>): Promise<ChatEvent | null> {
    return safeQuery(async () => {
      const messagesCollection = await this.ctx.getMessagesCollection();
      const existingMessage = await messagesCollection.findOne({ id: messageId, chatId } as QueryFilter);
      if (!existingMessage) {
        return null;
      }

      const updatedMessage = { ...existingMessage, ...updates };
      const validated = ChatEventSchema.parse(updatedMessage);

      await messagesCollection.updateOne(
        { id: messageId } as QueryFilter,
        { $set: validated }
      );
      // An edited row is a transcript change: swipes, regenerate, a typo fix
      // and a danger reclassification all land here, and an open tab must be
      // told to look again.
      await this.announceTranscriptChange(chatId);
      return validated;
    }, 'Failed to update message in chat', { chatId, messageId }, null);
  }

  /**
   * How many message rows a chat holds (every event type). A COUNT on the
   * indexed `chatId` column — no row is read or decoded.
   */
  async getMessageCount(chatId: string): Promise<number> {
    return safeQuery(async () => {
      const messagesCollection = await this.ctx.getMessagesCollection();
      const count = await messagesCollection.countDocuments({ chatId } as QueryFilter);
      logger.debug('Chat message count', { chatId, count });
      return count;
    }, 'Failed to get message count for chat', { chatId }, 0);
  }

  /**
   * {@link getMessageCount} for many chats in one grouped query — the chat
   * list's batch. Chats with no rows are absent from the map (read them as 0).
   */
  async countByChatIds(chatIds: readonly string[]): Promise<Map<string, number>> {
    if (chatIds.length === 0) return new Map();
    return safeQuery(async () => {
      const list = sqlInList(chatIds);
      const rows = await rawQuery<Array<{ chatId: string; total: number | bigint }>>(
        `SELECT "chatId" AS chatId, COUNT(*) AS total
           FROM "chat_messages"
          WHERE "chatId" IN ${list.sql}
          GROUP BY "chatId"`,
        list.params,
      );
      logger.debug('Chat message counts', { chats: chatIds.length, withMessages: rows.length });
      return new Map(rows.map((r) => [r.chatId, Number(r.total)]));
    }, 'Failed to count messages for chats', { chatCount: chatIds.length }, new Map<string, number>());
  }

  /**
   * Which of these file ids any message, in any chat, names in its
   * `attachments`. Read straight from the column, so a message whose row or
   * list will not parse still counts as naming the file.
   *
   * @throws when the messages cannot be read: the caller deletes the files
   *   nothing names, and must not take a failed read for "named by none"
   */
  async findNamedAttachmentIds(ids: readonly string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    return safeQuery(async () => {
      // CROSS JOIN keeps `chat_messages` outermost: one pass over it however many ids.
      const rows = await rawQuery<Array<{ id: string }>>(
        `SELECT DISTINCT wanted.value AS id
           FROM "chat_messages" AS m
          CROSS JOIN json_each(?) AS wanted
          WHERE m."attachments" IS NOT NULL
            AND m."attachments" NOT IN ('', '[]', 'null')
            AND instr(m."attachments", wanted.value) > 0`,
        [JSON.stringify([...new Set(ids)])],
      );
      logger.debug('Attachments named by messages', { asked: ids.length, named: rows.length });
      return new Set(rows.map((r) => r.id));
    }, 'Failed to find which attachments messages name', { count: ids.length });
  }

  /**
   * Which messages use these files: every message, in any chat, whose
   * `attachments` name one, oldest first and each pair once. This is the rule
   * for what a use is. What a file is filed for (its link's subjects) says who
   * owns it, and is no answer to this question.
   *
   * The column is read alone, in one pass however many ids there are. So a
   * message whose row does not validate still uses its files, and one whose
   * list is damaged uses every file its text names: a doubt keeps the file.
   *
   * @throws when the messages cannot be read: a file nothing uses is deleted
   *   without a question
   */
  async findAttachmentUses(ids: readonly string[]): Promise<AttachmentUse[]> {
    const wanted = [...new Set(ids.filter(Boolean))];
    if (wanted.length === 0) return [];
    return safeQuery(async () => {
      const list = JSON.stringify(wanted);
      // A sound list is unpacked and its ids looked up among the wanted ones. A
      // damaged one cannot be, so the wanted ids are looked for in its text.
      // The CASE keeps `json_type` and `json_each` off text that is not JSON.
      const uses = await rawQuery<AttachmentUse[]>(
        `SELECT DISTINCT named.value AS "fileId", m."chatId" AS "chatId", m."id" AS "messageId"
           FROM "chat_messages" AS m
          CROSS JOIN json_each(
            CASE WHEN CASE WHEN json_valid(m."attachments") THEN json_type(m."attachments") END = 'array'
                 THEN m."attachments" ELSE ? END
          ) AS named
          WHERE m."type" = 'message'
            AND m."attachments" IS NOT NULL
            AND m."attachments" NOT IN ('', '[]', 'null')
            AND named.value IN (SELECT value FROM json_each(?))
            AND instr(m."attachments", named.value) > 0
          ORDER BY m."createdAt", m."id"`,
        [list, list],
      );
      logger.debug('Messages using some files', { asked: wanted.length, uses: uses.length });
      return uses;
    }, 'Failed to find which messages use some files', { count: wanted.length, firstId: wanted[0] });
  }

  /**
   * Timestamp of the most recent *played* message in a chat — one a character
   * posted as content, per `isCharacterAuthoredMessage`
   * (`@/lib/chat/chat-activity`), which is THE definition of chat activity and
   * the thing to change if this needs to move. In short: `type === 'message'`,
   * role `USER`/`ASSISTANT`, no `systemSender`, no `customAnnouncer`. Whispers
   * count; Staff announcements, announcement bubbles, and raw tool rows don't.
   *
   * Returns the ISO `createdAt` of that message, or null when the chat has no
   * played messages at all. This is the value mirrored into the chat's
   * `lastMessageAt` column (which every list and sort reads), and the value the
   * stale-chat maintenance sweep uses to decide whether a chat has gone quiet.
   */
  async getLastPlayedMessageAt(chatId: string): Promise<string | null> {
    return safeQuery(async () => {
      const messagesCollection = await this.ctx.getMessagesCollection();
      // Indexed single-row lookup — avoids loading and Zod-validating the
      // whole transcript of every chat during the daily maintenance sweep.
      const rows = await messagesCollection.find(
        { chatId, ...(CHARACTER_AUTHORED_MESSAGE_FILTER as object) } as QueryFilter,
        { sort: { createdAt: -1 } as SortSpec, limit: 1 },
      );
      const createdAt = (rows[0] as { createdAt?: unknown } | undefined)?.createdAt;
      return typeof createdAt === 'string' ? createdAt : null;
    }, 'Failed to get last played message timestamp', { chatId }, null);
  }

  /**
   * Delete a specific set of messages from a chat by ID. Returns the number
   * of messages actually removed. Used by the per-character Librarian
   * summary pipeline to sweep prior summary whispers when a fresh one is
   * about to be posted.
   *
   * A memory extraction cursor on one of them steps back to an earlier message
   * that stays, or is cleared, in the same transaction (#1122;
   * {@link moveCursorsOffDoomedMessages}). A waiting extraction job of a turn
   * that loses its opener is told where the turn's lines went (#1130;
   * {@link noteTurnsJoinedByDeletion}).
   */
  async deleteMessagesByIds(chatId: string, messageIds: string[]): Promise<number> {
    if (messageIds.length === 0) return 0;

    return safeQuery(async () => {
      // Ensures the table exists before the raw write.
      await this.ctx.getMessagesCollection();
      const list = sqlInList(messageIds);
      // The rows that went: an id that was not there counts for nothing, and a
      // delete that removed nothing must not announce a transcript change.
      const removed = runAtomicallyOnMainDb('Message delete', (db) => {
        moveCursorsOffDoomedMessages(db, chatId, messageIds);
        noteTurnsJoinedByDeletion(db, chatId, messageIds);
        return db.prepare(`DELETE FROM "chat_messages" WHERE "chatId" = ? AND "id" IN ${list.sql}`)
          .run(chatId, ...list.params).changes;
      });

      if (removed > 0) {
        const chat = await this.ctx.findById(chatId);
        const updateData: Record<string, unknown> = {};
        if (chat) {
          // Deleting the newest character-authored message must walk
          // `lastMessageAt` *backwards*, not leave it pointing at a row that no
          // longer exists — recompute from what survives.
          Object.assign(
            updateData,
            await this.counterUpdate(chatId, 'messageCount', () => this.countVisibleMessages(chatId)),
            await this.counterUpdate(chatId, 'lastMessageAt', () =>
              withStrictRepositoryFailures(() => this.getLastPlayedMessageAt(chatId))),
          );
        }
        // A swept Commonplace whisper is a transcript change too — the reason
        // the version counter beats a `since=<timestamp>` cursor, which cannot
        // see a deletion at all.
        await this.commitTranscriptChange(chatId, chat, updateData);
        logger.info('Messages deleted from chat', { chatId, removed, requested: messageIds.length });
      }

      return removed;
    }, 'Failed to delete messages from chat', { chatId, count: messageIds.length }, 0);
  }
}
