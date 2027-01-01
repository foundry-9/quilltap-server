/**
 * Request body and query schemas for the `/api/v1/chats` routes (the Salon).
 * The routes parse with these objects and the registry
 * (`../resources/chats.ts`) declares them, so the two never disagree. The
 * `…Query` objects that no route parses with describe the parameters a handler
 * reads one by one. Data layer: imports only `zod` and `lib/schemas/**`.
 */
import { z } from 'zod';
import { DisguiseRefSchema, DisguiseSelectionSchema } from '@/lib/schemas/disguise.types';
import { ConciergeModeSchema, ScenarioRefSchema } from '@/lib/schemas/chat.types';
import { EquippedSlotsSchema, OutfitSelectionSchema, WardrobeItemTypeEnum } from '@/lib/schemas/wardrobe.types';
import { ChatTurnModeSchema } from '@/lib/schemas/storyteller.types';

// ============================================================================
// /api/v1/chats/[id] — PUT, PATCH and the actions' bodies
// ============================================================================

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

/**
 * In an autonomous room, taking a character (impersonating one, adding one the
 * operator plays, or handing one to the operator) turns the room into an
 * ordinary chat for good. `true` confirms it; without it the action is refused
 * with 409 `AUTONOMOUS_ROOM_CONVERSION_REQUIRED` and nothing changes (#671).
 */
const convertToSalonField = z.boolean().optional();

export const updateParticipantSchema = z.object({
  participantId: z.uuid(),
  connectionProfileId: z.uuid().optional(),
  imageProfileId: z.uuid().nullish(),
  selectedSystemPromptId: z.uuid().nullish(),
  /** Replace the set of subprompts in play for this seat (ids: each file's frontmatter `id`, else its name sans `.md`). */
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
  convertToSalon: convertToSalonField,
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
  convertToSalon: convertToSalonField,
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
 *
 * Seats are added and edited only through `?action=add-participant` and
 * `?action=update-participant`, which hold the room-conversion gate and
 * `seatArrival`; the PUT body has no `addParticipant` / `updateParticipant`
 * (#687), and strictness turns either into a 400.
 */
export const chatUpdateRequestSchema = z.strictObject({
  chat: updateChatSchema.optional(),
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
   * Turn mode: 'rotation', 'turns' or 'storyteller'. Written through
   * `ChatsRepository.setTurnMode`; leaving storyteller mode closes any open round.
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
  convertToSalon: convertToSalonField,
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

/**
 * `POST /api/v1/chats/[id]?action=keep-generated-images` (#593): the pictures
 * the user chose in the Generate Image dialog, filed for the chat and entered
 * in the transcript as the user's `generate_image` result.
 */
export const keepGeneratedImagesSchema = z.object({
  /** The prompt the pictures were made from (the crafted one, when there was one). */
  prompt: z.string().max(20000).optional(),
  images: z.array(z.object({
    /** The stored picture's link id, as the generate action answered it. */
    id: z.string().min(1),
    filename: z.string(),
  })).min(1).max(40),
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

// `actions/disguise.ts`

const AnnounceSchema = z.enum(['swap', 'reveal', 'none']);

const KnownToSchema = z.union([z.literal('everyone'), z.array(z.string().min(1)).max(100)]);

export const disguiseActionSchema = z
  .object({
    participantId: z.string().min(1),
    op: z.enum(['put-on', 'take-off', 'change', 'refresh', 'set-audience']),
    disguise: DisguiseRefSchema.optional(),
    announce: AnnounceSchema.optional(),
    knownTo: KnownToSchema.optional(),
    dress: z.boolean().optional(),
    changeBack: z.boolean().optional(),
  })
  .strict();

// `actions/tools.ts`

/**
 * Schema for updating tool settings
 */
export const updateToolSettingsSchema = z.object({
  disabledTools: z.array(z.string()).default([]),
  disabledToolGroups: z.array(z.string()).default([]),
});

// `actions/agent-mode.ts`

/**
 * Schema for toggle agent mode request
 */
export const toggleAgentModeSchema = z.object({
  enabled: z.boolean().nullable().optional(),
});

// `actions/toggle-avatar-generation.ts`

/**
 * The value the avatar switch is to have. Left out, the stored value is turned
 * over. Strict, so that a misspelled `enabled` is not taken for that.
 */
export const toggleAvatarGenerationSchema = z.strictObject({
  enabled: z.boolean().optional(),
});

// `actions/rng.ts`

/**
 * Schema for RNG request
 */
export const rngRequestSchema = z.object({
  type: z.union([
    z.number().int().min(2).max(1000),
    z.enum(['flip_coin', 'spin_the_bottle']),
  ]),
  rolls: z.number().int().min(1).max(100).default(1),
  /** Preview mode returns result without creating a message */
  preview: z.boolean().optional().default(false),
});

// `actions/run-tool.ts`

/**
 * Schema for run-tool request
 */
export const runToolRequestSchema = z.object({
  toolName: z.string().min(1, 'Tool name is required'),
  arguments: z.record(z.string(), z.unknown()).default({}),
  characterId: z.string().optional(),
  /** When true, the run is whispered: hidden from the salon UI by default
   *  (only visible when "show all whispers" is on) and excluded from every
   *  character's LLM context. */
  private: z.boolean().default(false),
});

// `actions/run-tool-choices.ts`

/** The query of `?action=run-tool-choices`. `args` is the form's current values, as JSON. */
export const runToolChoicesQuerySchema = z.object({
  tool: z.string().min(1).max(200),
  characterId: z.string().min(1).max(200).optional(),
  args: z.string().max(20_000).optional(),
});

// `actions/regenerate-avatar.ts`

export const regenerateAvatarSchema = z.object({
  characterId: z.string().min(1, 'characterId is required'),
  /** One-shot image profile override; does not mutate the chat's default. */
  imageProfileId: z.string().min(1).optional(),
  /**
   * One-shot equipped-slots override (the dialog's "fitting room"). When
   * provided, the avatar is generated against these slots instead of the
   * chat's stored `equippedOutfit`. The chat's stored outfit is unchanged.
   */
  equippedSlots: EquippedSlotsSchema.optional(),
});

// `actions/storyteller.ts`

export const StorytellerLieRequestSchema = z.object({ roundId: z.string() });

// `actions/retry-image-uncensored.ts`

export const retryImageSchema = z.union([
  z.object({ toolMessageId: z.string().min(1) }),
  z.object({ kind: z.literal('background'), refusalMessageId: z.string().min(1).optional() }),
]);

// `actions/outfit.ts`

export const equipBodySchema = z
  .object({
    characterId: z.string().min(1, 'characterId is required'),
    // `wear` honors the item's `replace` flag; `replace` force-swaps the slots
    // it covers. `equip` is a deprecated alias for `wear`.
    mode: z.enum(['wear', 'replace', 'equip', 'add_to_slot', 'remove_from_slot', 'clear_slot', 'set_all']),
    slot: WardrobeItemTypeEnum.optional(),
    itemId: z.string().nullable().optional(),
    /** Required when mode === 'set_all'. Replaces every slot atomically. */
    slots: EquippedSlotsSchema.optional(),
    /**
     * `set_all` only: bundles the client dissolved into `slots` (the dialog
     * stages bundles as their leaves). A claim, not a fact — the server
     * validates each against the character's reachable tiers, expands it to
     * its leaves, and the wear ledger credits it only if one of those leaves
     * was newly put on.
     */
    wornBundleIds: z.array(z.string().min(1)).optional(),
  })
  .superRefine((value, ctx) => {
    if (
      (value.mode === 'add_to_slot' ||
        value.mode === 'remove_from_slot' ||
        value.mode === 'clear_slot') &&
      !value.slot
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['slot'],
        message: `slot is required for mode "${value.mode}"`,
      });
    }
    if (
      (value.mode === 'wear' ||
        value.mode === 'replace' ||
        value.mode === 'equip' ||
        value.mode === 'add_to_slot') &&
      !value.itemId
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['itemId'],
        message: `itemId is required for mode "${value.mode}"`,
      });
    }
    if (value.mode === 'set_all' && !value.slots) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['slots'],
        message: 'slots is required for mode "set_all"',
      });
    }
  });

export const rollbackBodySchema = z.object({
  characterId: z.string().min(1, 'characterId is required'),
  index: z.number().int().nonnegative(),
});

// `actions/documents.ts`

export const renameDocumentSchema = z.strictObject({
  newTitle: z.string().min(1),
  /** Row id of the specific open document to rename. Omitted by the legacy
   * single-pane route, which renames the earliest-opened active document. */
  chatDocumentId: z.string().optional(),
});

/** Strict, as `renameDocumentSchema` is: a misspelled `chatDocumentId` must not fall back to another document. */
export const closeDocumentSchema = z.strictObject({
  /** Row id of the specific open document to close. Omitted by the legacy
   * single-pane route, which closes the earliest-opened active document. */
  chatDocumentId: z.string().optional(),
});

// ============================================================================
// /api/v1/chats/[id]/messages/[messageId]
// ============================================================================

export const resolveExternalTurnSchema = z.object({
  replyContent: z.string().min(1, 'Reply content is required'),
});

// ============================================================================
// /api/v1/chats/[id]/custom-tools
// ============================================================================

export const customToolRunSchema = z.object({
  tool: z.string().min(1, 'A tool name is required'),
  parameters: z.record(z.string(), z.unknown()).nullish(),
  /** Whisper the run: the operator alone sees it, no character does. */
  private: z.boolean().optional(),
  /** Whose perspective to resolve from — required only when a tool has variants. */
  asCharacterId: z.string().nullish(),
});

// ============================================================================
// /api/v1/chats/[id]/autonomous-room
// ============================================================================

/**
 * Editable room settings. Mirrors the autonomous block of `createChatSchema`
 * (server/routes/v1/chats/route.ts) for field names/types/ranges, but every cap and
 * the cron/visibility are `.nullish()` so the Edit Enclave modal can *clear* a
 * previously-set value (null), not just set or omit it. Values are in the same
 * units as the DB (milliseconds for the windows/caps); the modal converts
 * hours/minutes → ms before posting.
 */
export const autonomousRoomSettingsSchema = z.object({
  title: z.string().max(300).optional(),
  scheduleCron: z.string().max(120).nullish(),
  scheduleFreshnessWindowMs: z.number().int().positive().nullish(),
  budgetMaxTurns: z.number().int().positive().nullish(),
  budgetMaxTokens: z.number().int().positive().nullish(),
  budgetMaxWallClockMs: z.number().int().positive().nullish(),
  budgetEstimatedSpendCapUSD: z.number().positive().nullish(),
  runVisibility: z.enum(['owner_only', 'household', 'open']).nullish(),
  runDestructiveToolsAllowed: z.boolean().optional(),
  budgetExcludeCacheHits: z.boolean().optional(),
});

// ============================================================================
// /api/v1/chats/[id]/files
// ============================================================================

/** `?action=attach-mount-file` body: a file in a document store. A malformed body is the middleware's 400. */
export const AttachMountFileSchema = z.object({
  mountPointId: z.string({ error: 'mountPointId is required' }).min(1, 'mountPointId is required'),
  relativePath: z.string({ error: 'relativePath is required' }).min(1, 'relativePath is required'),
});

// ============================================================================
// /api/v1/chats/[id]/qtap-target
// ============================================================================

export const qtapTargetQuerySchema = z.object({
  filePath: z.string().min(1),
  scope: z.enum(['project', 'document_store', 'general']).default('project'),
  mountPoint: z.string().optional(),
});

// ============================================================================
// Query parameters the handlers read one by one (descriptions only)
// ============================================================================

/** Describes what `GET /api/v1/chats` reads (`limit` and `offset` through `readPagination`); the handler does not parse with it. */
export const listChatsQuery = z.object({
  excludeTagIds: z.string().optional(),
  includeAutonomous: z.string().optional(),
  q: z.string().optional(),
  limit: z.string().optional(),
  offset: z.string().optional(),
});

/**
 * Describes what `GET /api/v1/chats?action=casting-defaults` reads. The handler
 * parses the whole query with `castingDefaultsQuerySchema`
 * (`lib/chat/opening/schema.ts`), which sits above the data layer.
 */
export const castingDefaultsQuery = z.object({
  characterIds: z.string().optional(),
  userCharacterIds: z.string().optional(),
  projectId: z.string().optional(),
  continuationFromChatId: z.string().optional(),
  chatType: z.string().optional(),
});

/** `GET /api/v1/chats?action=existing`: which of these chat ids (comma-separated, at most 200) exist (#663), and their titles (#995). */
export const existingChatsQuery = z.object({
  ids: z.string(),
});

/** Describes what `GET /api/v1/chats/[id]?action=cost` reads; the handler does not parse with it. */
export const chatCostQuery = z.object({
  detailed: z.string().optional(),
});

/** Describes what `GET /api/v1/chats/[id]?action=wardrobe-history` reads; the handler does not parse with it. */
export const wardrobeHistoryQuery = z.object({
  characterId: z.string().optional(),
});

/** Describes what `GET /api/v1/chats/[id]?action=mailbox` reads; the handler does not parse with it. */
export const mailboxQuery = z.object({
  characterId: z.string().optional(),
});

/** Describes what `GET /api/v1/chats/[id]?action=accessible-stores` reads; the handler does not parse with it. */
export const accessibleStoresQuery = z.object({
  all: z.string().optional(),
});

/** Describes what `POST /api/v1/chats/[id]?action=extract-memories-dry-run` reads; the handler does not parse with it. */
export const extractMemoriesDryRunQuery = z.object({
  concurrency: z.string().optional(),
});

/** Describes what `POST /api/v1/chats/[id]/messages/[messageId]?action=retry-uncensored` reads, the same as the swipe action's (`swipeQuery`); the handler does not parse with it. */
export const retryUncensoredQuery = z.object({
  memoryAction: z.string().optional(),
  skipConfirmation: z.string().optional(),
  warnedOf: z.string().optional(),
  stream: z.string().optional(),
});

/** Describes what `GET /api/v1/chats/[id]/custom-tools?action=presets` reads; the handler does not parse with it. */
export const customToolPresetsQuery = z.object({
  tool: z.string().optional(),
  asCharacterId: z.string().optional(),
});

/**
 * What `GET /api/v1/chats/[id]/qtap-target` reads: the three names the route
 * parses with `qtapTargetQuerySchema`, and `download`, which `dispositionFor`
 * reads. The route does not parse with this object.
 */
export const qtapTargetQuery = qtapTargetQuerySchema.extend({
  download: z.string().optional(),
});
