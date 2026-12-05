/**
 * Chats API v1 - Zod Schemas
 *
 * Validation schemas for chat route requests
 */

import { DisguiseSelectionSchema } from '@/lib/schemas/disguise.types';
import { ScenarioRefSchema } from '@/lib/schemas/chat.types';
import { z } from 'zod';
import { OutfitSelectionSchema } from '@/lib/schemas/wardrobe.types';
import { ConciergeModeSchema } from '@/lib/schemas/chat.types';
import { ChatTurnModeSchema } from '@/lib/schemas/storyteller.types';

/**
 * `PUT` `{ chat }`. `contextSummary` is not here: a summary
 * written straight through skipped its anchor and turn bookkeeping — rebuild
 * one with `?action=rebuild-summary`. A `title` sent without
 * `isManuallyRenamed` is taken as a manual rename (`withManualRenameFlag`).
 */
export const updateChatSchema = z.object({
  title: z.string().optional(),
  roleplayTemplateId: z.string().nullish(),
  isPaused: z.boolean().optional(),
  storytellerInviteFilter: z.boolean().optional(), // Storyteller: weight bid invitations by talkativeness
  isManuallyRenamed: z.boolean().optional(),
  documentEditingMode: z.boolean().optional(),
  projectId: z.uuid().nullish(),
  imageProfileId: z.uuid().nullish(), // Chat-level image profile (shared by all participants)
  alertCharactersOfLanternImages: z.boolean().nullish(),
  allowCrossCharacterVaultReads: z.boolean().optional(),
  coreWhisperEnabled: z.boolean().nullish(),
  coreWhisperInterval: z.number().int().min(1).nullish(),
  turnSkippingEnabled: z.boolean().nullish(), // "Nothing to add" turn-skipping toggle. null = enabled (default); false = disabled.
  showThinking: z.boolean().nullish(), // Per-chat thinking visibility (tri-state). DISPLAY ONLY.
  timelineMode: z.enum(['realtime', 'narrative']).nullish(), // Which clock the chat's story keeps (episodic memory). null = realtime default.
  answerConfirmationOverride: z.enum(['ON', 'OFF']).nullish(), // Per-chat answer-confirmation override (tri-state; null = inherit project/global)
  webSearchProviderName: z.string().trim().min(1).max(100).nullish(), // Per-chat search_web provider (a search plugin's providerName; null = inherit project/global/automatic)
  // Layout state for the salon split panes
  documentMode: z.enum(['normal', 'split', 'focus']).optional(),
  dividerPosition: z.number().min(20).max(80).optional(),
  terminalMode: z.enum(['normal', 'split', 'focus']).optional(),
  activeTerminalSessionId: z.uuid().nullish(),
  rightPaneVerticalSplit: z.number().min(20).max(80).optional(),
});

/**
 * A rename from the operator pins the title against the automatic retitle
 * (`applyAutoTitle` refuses a manually renamed chat). The rename dialog says
 * so explicitly, and may turn automatic titles back on with `false`; any other
 * caller that sends only a title is renaming by hand.
 */
export function withManualRenameFlag<T extends { title?: string; isManuallyRenamed?: boolean }>(patch: T): T {
  if (patch.title !== undefined && patch.isManuallyRenamed === undefined) {
    return { ...patch, isManuallyRenamed: true };
  }
  return patch;
}

/**
 * `POST ?action=scenario` — change the scene mid-conversation.
 *
 * Field names mirror the New Chat dialog's create payload one-for-one so both
 * surfaces feed the same resolver: at most one preset pointer plus optional
 * free text, resolved by the precedence chain in `lib/chat/scenario-selection`.
 * An entirely empty payload clears the scenario.
 */
export const setScenarioSchema = z.object({
  scenario: z.string().nullish(),
  /** A scenario anywhere (the browser's pick, or "Reload from source"). Most specific, so first. */
  scenarioRef: ScenarioRefSchema.nullish(),
  /**
   * Re-read the source file even when it is the chat's own source and its
   * text has changed since it was picked ("Reload from source"). Without it,
   * re-saving the chat's own source keeps the scene the chat already has.
   */
  reload: z.boolean().optional(),
  scenarioId: z.uuid().nullish(),
  projectScenarioPath: z.string().max(500).nullish(),
  groupScenarioPath: z.string().max(500).nullish(),
  groupScenarioGroupId: z.uuid().nullish(),
  generalScenarioPath: z.string().max(500).nullish(),
});

export const updateParticipantSchema = z.object({
  participantId: z.uuid(),
  connectionProfileId: z.uuid().optional(),
  imageProfileId: z.uuid().nullish(),
  selectedSystemPromptId: z.uuid().nullish(),
  /** Replace the set of subprompts in play for this seat (ids = vault file names sans `.md`). */
  selectedSubpromptIds: z.array(z.string().min(1).max(120)).max(100).optional(),
  displayOrder: z.number().optional(),
  isActive: z.boolean().optional(),  // Keep for backward compat
  status: z.enum(['active', 'silent', 'absent', 'removed']).optional(),  // New preferred field
  controlledBy: z.enum(['llm', 'user']).optional(),
  hasHistoryAccess: z.boolean().optional(),
  joinScenario: z.string().nullish(),
  /**
   * Per-chat talkativeness override (0.1–1.0). Pass `null` to clear the
   * override and inherit from the character record again.
   */
  talkativeness: z.number().min(0.1).max(1.0).nullish(),
});

export const addParticipantSchema = z.object({
  type: z.literal('CHARACTER'),
  characterId: z.uuid(),
  connectionProfileId: z.uuid().optional(),
  imageProfileId: z.uuid().nullish(),
  displayOrder: z.number().optional(),
  hasHistoryAccess: z.boolean().optional(),
  joinScenario: z.string().nullish(),
  controlledBy: z.enum(['llm', 'user']).optional(),
  /**
   * Starting outfit selection for the added character. When omitted, the seat
   * arrives in the one default mode (`defaultOutfitMode`,
   * `lib/chat/opening/arrival.ts`).
   */
  outfitSelection: OutfitSelectionSchema.optional(),
  /**
   * How the added character arrives disguised. When omitted, the seat arrives
   * in the one default mode (`defaultDisguiseMode`): as it left, for a
   * returning seat; otherwise as itself.
   */
  disguiseSelection: DisguiseSelectionSchema.optional(),
  /**
   * Narrate the arrival: the seat is created at once and the response is an
   * SSE stream of the Green Room's `greenRoom` frames while the character is
   * dressed, packed and announced, ending with `done`. Without it the action
   * answers with JSON once the arrival is complete.
   */
  narrate: z.boolean().optional(),
});

export const removeParticipantSchema = z.object({
  participantId: z.uuid(),
});

/**
 * Merge another conversation's characters + summary into this chat. The source
 * chat's present characters that aren't already here are added as LLM-driven
 * participants; `outfitSelections` mirrors the new-chat/add-participant outfit
 * options (defaulting to "Same as last conversation" per character when
 * omitted). Validated server-side — the source chat is re-resolved, never
 * trusted from the client.
 */
export const mergeConversationSchema = z.object({
  sourceChatId: z.uuid(),
  /**
   * Optional allowlist of source character IDs to bring across. When provided,
   * only these characters merge in (still minus any already present); when
   * omitted, every eligible source character merges. Lets the operator gate the
   * merge, not just rely on de-duplication.
   */
  characterIds: z.array(z.uuid()).optional(),
  outfitSelections: z.array(OutfitSelectionSchema).optional(),
  /** Per-character disguises; default `previous_chat` when the source chat has them in one. */
  disguiseSelections: z.array(DisguiseSelectionSchema).optional(),
});

/**
 * The whole `PUT` body. Strict: a chat field sent at the top level instead of
 * under `chat` is a 400, not a silent strip — that is how "Announce Generated
 * Images" never saved (#176). Clients write through `lib/chat/patch-chat.ts`.
 */
export const chatUpdateRequestSchema = z.strictObject({
  chat: updateChatSchema.optional(),
  updateParticipant: updateParticipantSchema.optional(),
  addParticipant: addParticipantSchema.optional(),
  removeParticipantId: z.uuid().optional(),
  roleplayTemplateId: z.string().nullish(),
  imageProfileId: z.uuid().nullish(), // Chat-level image profile (shortcut, same as chat.imageProfileId)
  /**
   * Per-chat Concierge state set from the sidebar:
   *   - 'moderated'   : ordinary providers first, uncensored on refusal; the
   *                     Concierge may move the chat to 'unmoderated' himself
   *   - 'unmoderated' : the uncensored desk only, candid prompts
   *   - 'locked'      : ordinary providers only; a refusal stands
   * Applied through `applyConciergeFlip`. The retired four-state values
   * ('monitored', 'flagged', 'vouched', 'uncensored') are rejected with 400.
   */
  conciergeState: ConciergeModeSchema.optional(),
  /**
   * Turn mode: 'rotation', 'turns' or 'storyteller'. Patch-only on the chat row, so it
   * is written through `ChatsRepository.setTurnMode`, never the whole-row
   * update; leaving storyteller mode closes any open round.
   */
  turnMode: ChatTurnModeSchema.optional(),
});

export const addTagSchema = z.object({
  tagId: z.uuid(),
});

export const removeTagSchema = z.object({
  tagId: z.uuid(),
});

export const impersonateSchema = z.object({
  participantId: z.uuid(),
});

export const stopImpersonateSchema = z.object({
  participantId: z.uuid(),
  newConnectionProfileId: z.uuid().optional(),
});

export const setActiveSpeakerSchema = z.object({
  participantId: z.uuid(),
});

export const turnActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('nudge'), participantId: z.uuid() }),
  z.object({ action: z.literal('queue'), participantId: z.uuid() }),
  z.object({ action: z.literal('dequeue'), participantId: z.uuid() }),
  z.object({ action: z.literal('query') }),
  z.object({ action: z.literal('skipUserTurn'), participantId: z.uuid() }),
]);

/** Soft interrupt: raise (default) or lower the operator's hand. */
export const raiseHandSchema = z.object({
  raised: z.boolean().prefault(true),
});

export const persistTurnSchema = z.object({
  lastTurnParticipantId: z.uuid().nullable(),
});

export const bulkReattributeSchema = z.object({
  sourceParticipantId: z.uuid().nullable(),
  targetParticipantId: z.uuid(),
  roleFilter: z.enum(['ASSISTANT', 'USER', 'both']).prefault('both'),
});

export const avatarOverrideSchema = z.object({
  characterId: z.string(),
  imageId: z.string(),
});

export const removeAvatarSchema = z.object({
  characterId: z.string(),
});

export const toolResultSchema = z.object({
  tool: z.string(),
  initiatedBy: z.enum(['user', 'character']).prefault('user'),
  prompt: z.string().optional(),
  result: z.any().optional(),
  images: z.array(z.object({
    id: z.string(),
    filename: z.string(),
  })).optional(),
});

const STAFF_SENDER_ENUM = z.enum([
  'lantern',
  'aurora',
  'librarian',
  'concierge',
  'prospero',
  'host',
  'commonplaceBook',
  'ariel',
  'suparna',
  'pascal',
]);

export const insertAnnouncementSchema = z.object({
  contentMarkdown: z.string().min(1),
  sender: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('staff'), staffId: STAFF_SENDER_ENUM }),
    z.object({ kind: z.literal('character'), characterId: z.uuid() }),
    z.object({ kind: z.literal('custom'), displayName: z.string().min(1).max(120) }),
    // An established fact (the Salon's "Deus Ex Machina" tab): no speaker,
    // always public. Posted as a Host row by `postEstablishedFact`.
    z.object({ kind: z.literal('fact') }),
  ]),
  /**
   * Whisper audience: CHAT PARTICIPANT ids (not character ids). Omitted / null
   * posts the announcement publicly, as it always has. Every id is re-verified
   * against the chat's current participants server-side. Refused with a
   * `fact` sender — an established fact is known to everyone.
   */
  targetParticipantIds: z.array(z.uuid()).nullable().optional(),
}).superRefine((data, ctx) => {
  if (data.sender.kind === 'fact' && data.targetParticipantIds != null) {
    ctx.addIssue({
      code: 'custom',
      message: 'An established fact is public; it cannot be whispered',
      path: ['targetParticipantIds'],
    });
  }
});

export const insertAnnouncementPreviewSchema = z.object({
  seedMarkdown: z.string().min(1),
  characterId: z.uuid(),
  connectionProfileId: z.uuid(),
  systemPromptId: z.uuid().optional(),
  /**
   * The audience the operator has chosen for the eventual post, so the
   * character's rewrite can be addressed to the right people (and told the
   * remark is private). Same shape as the post action's field.
   */
  targetParticipantIds: z.array(z.uuid()).nullable().optional(),
});

/**
 * Impersonated-line voice rewrite (the IN-SCENE rehearsal). `participantId` is
 * the seat the operator is impersonating; the server re-derives the
 * impersonation from the chat row and never trusts the client's claim. Both
 * ids are operator overrides from the dialog's pickers — omitted, the seat's
 * own selections are used.
 */
export const impersonationVoicePreviewSchema = z.object({
  participantId: z.uuid(),
  seedMarkdown: z.string().min(1),
  connectionProfileId: z.uuid().optional(),
  systemPromptId: z.uuid().optional(),
});

/**
 * `POST ?action=inform` — an out-of-character passage handed to one or more
 * LLM-controlled seats, delivered verbatim as its own system block on each
 * target's next generation.
 */
export const informSchema = z.object({
  contentMarkdown: z.string().min(1),
  /** Chat PARTICIPANT ids. null = every eligible seat at post time. */
  targetParticipantIds: z.array(z.uuid()).min(1).nullable(),
  /**
   * A standing inform: delivered on every generation the targets make in this
   * chat until withdrawn, rather than once. Scoped to this chat alone.
   */
  permanent: z.boolean().optional().default(false),
});

/**
 * `POST ?action=cancel-inform` — drop a batch's still-pending targets, or
 * withdraw a standing inform outright.
 */
export const cancelInformSchema = z.object({
  batchId: z.uuid(),
});

/**
 * Compose Mail composer action: the operator posts a letter as one of their
 * player-characters. `fromCharacterId` must be a `controlledBy:'user'` CHARACTER
 * participant of this chat (re-verified server-side — never trust the client).
 * `inReplyToPath` is a `Mail/…` path in the FROM character's own mailbox.
 */
export const sendMailActionSchema = z.object({
  fromCharacterId: z.uuid(),
  /** A character; or, with `toDisguiseId`, omitted. */
  toCharacterId: z.uuid().optional(),
  /** A disguise worn in this chat (Compose Mail offers them as recipients). */
  toDisguiseId: z.uuid().optional(),
  bodyMarkdown: z.string().min(1),
  inReplyToPath: z.string().min(1).nullable().optional(),
}).refine((b) => !!b.toCharacterId !== !!b.toDisguiseId, {
  message: 'A letter wants exactly one recipient: a character or a disguise',
});
