/**
 * Settings Type Definitions
 *
 * Contains schemas for the instance-wide settings, cheap LLM configuration,
 * timestamp configuration, and general settings.
 *
 * @module schemas/settings.types
 */

import { z } from 'zod';
import {
  UUIDSchema,
  TimestampSchema,
  AvatarDisplayModeEnum,
  TagStyleMapSchema,
  ThemePreferenceSchema,
} from './common.types';
import { UserSchema } from './auth.types';

// ============================================================================
// CONTEXT COMPRESSION SETTINGS
// ============================================================================

export const ContextCompressionSettingsSchema = z.object({
  /** Whether context compression is enabled (default: true) */
  enabled: z.boolean().default(true),
  /** Number of messages to keep in full context (sliding window size) */
  windowSize: z.number().min(3).max(10).default(5),
  /** Target token count for compressed history (500-1200 tokens) */
  compressionTargetTokens: z.number().min(300).max(2000).default(800),
  /** Target token count for compressed system prompt */
  systemPromptTargetTokens: z.number().min(500).max(3000).default(1500),
  /** How often to re-inject project context into the system prompt (0 = never after initial, matches windowSize by default) */
  projectContextReinjectInterval: z.number().min(0).max(20).default(5),
});

export type ContextCompressionSettings = z.infer<typeof ContextCompressionSettingsSchema>;

// ============================================================================
// CHEAP LLM SETTINGS
// ============================================================================

export const CheapLLMStrategyEnum = z.enum(['USER_DEFINED', 'PROVIDER_CHEAPEST', 'LOCAL_FIRST']);
export type CheapLLMStrategy = z.infer<typeof CheapLLMStrategyEnum>;


export const CheapLLMSettingsSchema = z.object({
  /** Strategy for selecting the cheap LLM provider */
  strategy: CheapLLMStrategyEnum.default('PROVIDER_CHEAPEST'),
  /** If USER_DEFINED, which connection profile to use */
  userDefinedProfileId: UUIDSchema.nullable().optional(),
  /** Global default cheap LLM profile - always use this if set */
  defaultCheapProfileId: UUIDSchema.nullable().optional(),
  /** Whether to fall back to local models if available */
  fallbackToLocal: z.boolean().default(true),
  /**
   * Whether a cheap-LLM route with no connection profile behind it — a
   * pure-local Ollama pick, or a provider-cheapest synthesis — may have a
   * stand-in drafted when it fails.
   *
   * Fallback normally hangs off the profile (`fallbackProfileId` /
   * `allowTierFallback`), and these selections have no profile to hang it on.
   * This is the one place the setting lives off-profile, and the stand-in is
   * drawn from the user's `isCheap` profiles. Off by default, like every other
   * automatic provider choice.
   */
  allowCheapFallback: z.boolean().default(false),
  /**
   * The Green Room's own connection profile for choosing opening outfits
   * ("Let Character Choose"). Any profile, not only cheap ones: matching a
   * wardrobe to a scenario, a personality and a run of recent openings is
   * more than a flash model does well. null/undefined = the cheap LLM; a stale
   * id falls back the same way. Resolved by `selectGreenRoomLLM`
   * (`lib/chat/opening/green-room/model.ts`).
   */
  outfitSelectionProfileId: UUIDSchema.nullable().optional(),
});

export type CheapLLMSettings = z.infer<typeof CheapLLMSettingsSchema>;

// ============================================================================
// TIMESTAMP CONFIGURATION
// ============================================================================

export const TimestampModeEnum = z.enum(['NONE', 'START_ONLY', 'EVERY_MESSAGE', 'EVERY_N_MINUTES']);
export type TimestampMode = z.infer<typeof TimestampModeEnum>;

export const TimestampFormatEnum = z.enum(['ISO8601', 'FRIENDLY', 'DATE_ONLY', 'TIME_ONLY', 'CUSTOM']);
export type TimestampFormat = z.infer<typeof TimestampFormatEnum>;

export const TimestampConfigSchema = z.object({
  /** Whether to inject timestamps and how */
  mode: TimestampModeEnum.default('NONE'),
  /** How to format the timestamp */
  format: TimestampFormatEnum.default('FRIENDLY'),
  /** Custom format string (when format is CUSTOM) - uses date-fns format tokens */
  customFormat: z.string().nullable().optional(),
  /** Whether to use fictional/arbitrary timestamp instead of real time */
  useFictionalTime: z.boolean().default(false),
  /** Base fictional timestamp (ISO-8601 format) */
  fictionalBaseTimestamp: z.string().nullable().optional(),
  /** Real timestamp when the fictional base was set (for auto-increment calculation) */
  fictionalBaseRealTime: z.string().nullable().optional(),
  /** Whether to auto-prepend "Current time: [timestamp]" or use {{timestamp}} template variable */
  autoPrepend: z.boolean().default(true),
  /** IANA timezone name override for this chat (e.g., "America/New_York") */
  timezone: z.string().nullable().optional(),
  /** Minimum minutes between Host timestamp announcements when mode is EVERY_N_MINUTES (default 15) */
  intervalMinutes: z.number().int().min(1).default(15),
});

export type TimestampConfig = z.infer<typeof TimestampConfigSchema>;

// ============================================================================
// MEMORY CASCADE PREFERENCES
// ============================================================================

export const MemoryCascadeActionEnum = z.enum([
  'DELETE_MEMORIES',      // Delete associated memories
  'KEEP_MEMORIES',        // Keep memories (orphan them)
  'REGENERATE_MEMORIES',  // Delete old, regenerate new
  'ASK_EVERY_TIME',       // Always show confirmation dialog
]);
export type MemoryCascadeAction = z.infer<typeof MemoryCascadeActionEnum>;

export const MemoryCascadePreferencesSchema = z.object({
  /** What to do when deleting a message with associated memories */
  onMessageDelete: MemoryCascadeActionEnum.default('ASK_EVERY_TIME'),
  /** What to do when generating a new swipe (regenerating response); `DELETE_MEMORIES` does what `REGENERATE_MEMORIES` does */
  onSwipeRegenerate: MemoryCascadeActionEnum.default('ASK_EVERY_TIME'),
  /**
   * Whether the person who saved `onMessageDelete` was told that it takes the
   * memories of the whole turn, and is followed without asking. A choice saved
   * before 5.1 has no mark, and is asked about once more
   * (`lib/settings/memory-cascade.ts`).
   */
  onMessageDeleteCoversTurn: z.boolean().default(false),
  /** The same for `onSwipeRegenerate`. */
  onSwipeRegenerateCoversTurn: z.boolean().default(false),
});

export type MemoryCascadePreferences = z.infer<typeof MemoryCascadePreferencesSchema>;

// ============================================================================
// MEMORY MAINTENANCE SETTINGS (Commonplace Book — instance_settings.memoryMaintenance)
// ============================================================================

/** Smallest and largest per-character cap the maintenance settings accept. */
export const MEMORY_MAINTENANCE_CAP_MIN = 100;
export const MEMORY_MAINTENANCE_CAP_MAX = 100_000;

/** One per-character cap: an integer in [{@link MEMORY_MAINTENANCE_CAP_MIN}, {@link MEMORY_MAINTENANCE_CAP_MAX}]. */
export const MemoryMaintenanceCapSchema = z
  .number()
  .int()
  .min(MEMORY_MAINTENANCE_CAP_MIN)
  .max(MEMORY_MAINTENANCE_CAP_MAX);

/**
 * Per-character cap overrides keyed by characterId. When a character appears
 * here, its cap replaces the global `perCharacterCap` for that character only.
 */
export const MemoryMaintenanceCapOverridesSchema = z.record(z.string(), MemoryMaintenanceCapSchema);
export type MemoryMaintenanceCapOverrides = z.infer<typeof MemoryMaintenanceCapOverridesSchema>;

/** Per-phase switches for the memory maintenance job. */
export const MemoryMaintenancePhaseTogglesSchema = z.object({
  /** Fold near-duplicate AUTO rows into one survivor (LLM-free). */
  foldNearDuplicates: z.boolean().default(true),
  /** Send the lowest-protection demotable rows cold when over the cap. */
  demote: z.boolean().default(true),
  /** Delete superseded cold rows past `coldRetentionDays`. */
  retire: z.boolean().default(true),
});
export type MemoryMaintenancePhaseToggles = z.infer<typeof MemoryMaintenancePhaseTogglesSchema>;

/**
 * Memory maintenance (formerly per-user `chat_settings.autoHousekeepingSettings`,
 * moved by `move-memory-maintenance-settings-v1`). Stored under
 * `instance_settings.memoryMaintenance`; read through `resolveMemorySettings`
 * (`lib/memory/settings.ts`), whose `capFor` is the one cap resolver.
 * Every default lives here, once.
 */
export const MemoryMaintenanceSettingsSchema = z.object({
  /** When true, maintenance runs automatically (post-write watermark + scheduled sweep). Default off. */
  enabled: z.boolean().default(false),
  /** Global per-character cap on demotable memories. Maintenance engages at 90% of it. */
  perCharacterCap: MemoryMaintenanceCapSchema.default(2000),
  /** Per-character cap overrides keyed by characterId. */
  perCharacterCapOverrides: MemoryMaintenanceCapOverridesSchema.default({}),
  /**
   * Which of the maintenance job's own phases run when nobody asked for them
   * by hand: every phase of a scheduled or watermark request (named or not).
   * A phase a manual request asks for runs regardless. Consolidation has its own
   * switch (`memoryConsolidation.enabled`); the Commonplace mirror always
   * follows consolidation; retirement also needs `coldRetentionDays`.
   */
  phases: MemoryMaintenancePhaseTogglesSchema.prefault({}),
});

export type MemoryMaintenanceSettings = z.infer<typeof MemoryMaintenanceSettingsSchema>;

// ============================================================================
// MEMORY RECALL SETTINGS (Commonplace Book — recall/read path)
// ============================================================================

/**
 * Recall-time relevance controls for the Commonplace Book. These shape which
 * stored memories surface in a chat by reading the targeting tags the extractor
 * already writes into each memory's `keywords` (see lib/memory/recall/tags.ts).
 *
 * Stored instance-wide in `instance_settings['memoryRecall']` (single-user
 * model — same class as `memoryExtractionLimits`), NOT on the column-per-field
 * `chat_settings` table, so adding it needs no migration. Accessors:
 * `getMemoryRecallSettings` / `setMemoryRecallSettings` in `lib/instance-settings`.
 */
export const MemoryRecallSettingsSchema = z.object({
  /**
   * What to do with a `scope: narrow` memory whose project differs from the
   * current chat's project (the cross-project-leakage case). `down-weight`
   * (default) applies a strong multiplicative penalty but never fully hides the
   * memory; `exclude` filters it out of recall entirely.
   */
  scopePolicy: z.enum(['down-weight', 'exclude']).default('down-weight'),
  /**
   * When true, recall pulls each top hit's strongly-linked related memories in
   * as extra candidates (one hop, capped) and re-ranks the union — catching the
   * memory relevant by association that didn't clear the embedding threshold
   * directly. Costs one extra batched lookup per turn; off by default.
   */
  expandRelated: z.boolean().default(false),
  /**
   * When true, EVERY turn's consolidated Commonplace Book whisper also carries
   * a freshly-searched "Relevant Past Conversations" list drawn from the
   * responding character's vault `Conversation Summaries/` folder. The search
   * reuses the vector already embedded for that turn's memory search, so it
   * costs no extra embedding call — only the chunk scan and the frontmatter
   * reads.
   *
   * Off by default, in which case the list refreshes on its three original
   * cadences only: the chat-start / character-join recap, each summary fold
   * (the standing `relevant-conversations` whisper), and retrospective turns
   * (the `retrospective-recall` mini-recap).
   *
   * Instance-wide by design — no chat, project, or character override.
   */
  perTurnConversationSummaries: z.boolean().default(false),
});

export type MemoryRecallSettings = z.infer<typeof MemoryRecallSettingsSchema>;

// ============================================================================
// MEMORY CONSOLIDATION (Commonplace Book — digests and tiers)
// ============================================================================

/**
 * Controls for the consolidation job, which folds clusters of hot memories
 * into digest rows and sends the members cold (see
 * docs/developer/features/complete/memory-consolidation-and-tiers.md, §4).
 *
 * Stored instance-wide in `instance_settings['memoryConsolidation']` (same
 * class as `memoryRecall`), so adding it needs no migration. Accessors:
 * `getMemoryConsolidationSettings` / `setMemoryConsolidationSettings` in
 * `lib/instance-settings`.
 */
export const MemoryConsolidationSettingsSchema = z.object({
  /** Master switch for the scheduled sweep and the watermark trigger. Manual runs ignore it. */
  enabled: z.boolean().default(false),
  /** Connection profile for the consolidation call. Null → the cheap LLM. */
  connectionProfileId: z.string().nullable().default(null),
  /** Cosine similarity at which two memories join a cluster (neural embedding profiles). */
  clusterThreshold: z.number().min(0).max(1).default(0.72),
  /**
   * The same, when the default embedding profile is the Built-in (TF-IDF) one,
   * whose cosines run far lower (builtin-tfidf-memory-tuning §5).
   */
  tfidfClusterThreshold: z.number().min(0).max(1).default(0.30),
  /** Smallest cluster worth a digest (drops to 2 when any member is older than `matureAfterDays`). */
  minClusterSize: z.number().int().min(2).default(3),
  /** Largest cluster handed to one consolidation call. */
  maxClusterSize: z.number().int().min(2).default(30),
  /** Rows younger than this many days are left alone. */
  matureAfterDays: z.number().min(0).default(7),
  /** Upper bound on consolidation calls per run; the backlog drains over runs. */
  maxClustersPerRun: z.number().int().positive().default(40),
  /** Enqueue a run for a character once this many hot rows have never been considered. */
  watermark: z.number().int().positive().default(150),
  /** Delete superseded cold AUTO rows older than this many days. Null → never delete. */
  coldRetentionDays: z.number().int().positive().nullable().default(null),
});

export type MemoryConsolidationSettings = z.infer<typeof MemoryConsolidationSettingsSchema>;

// ============================================================================
// MEMORY EXTRACTION MODE (Commonplace Book — grain of the OTHER pass)
// ============================================================================

/**
 * Where the extractor's OTHER pass (observations of other characters) runs:
 *  - 'turn': every turn, as before.
 *  - 'fold': only at context-summary folds (and the idle-chat catch-up sweep).
 *  - 'hybrid' (default): at folds, plus per turn for candidates at or above
 *    `perTurnOtherFloor` (commitments, agreements, new standing facts).
 *
 * Stored instance-wide in `instance_settings['memoryExtractionMode']`. Accessors:
 * `getMemoryExtractionModeSettings` / `setMemoryExtractionModeSettings`.
 */
export const MemoryExtractionModeSettingsSchema = z.object({
  otherPass: z.enum(['turn', 'fold', 'hybrid']).default('hybrid'),
  /** Per-turn OTHER candidates below this importance are dropped in 'hybrid'. */
  perTurnOtherFloor: z.number().min(0).max(1).default(0.75),
  /** Fold-grain OTHER pass: candidates kept per (observer, subject). */
  foldCandidatesPerSubject: z.number().int().positive().default(3),
});

export type MemoryExtractionModeSettings = z.infer<typeof MemoryExtractionModeSettingsSchema>;

// ============================================================================
// MEMORY EXTRACTION RATE LIMITS (Commonplace Book)
// ============================================================================

/**
 * Graduated importance floor is applied when a character's recent extraction
 * volume approaches or exceeds the configured per-hour cap:
 *   - Below `softStartFraction` of the cap: no filter (all significant candidates pass)
 *   - Between `softStartFraction` and 1.0: only candidates with importance >= `softFloor` pass
 *   - At or above 1.0: extraction is skipped entirely for this exchange
 */
export const MemoryExtractionLimitsSchema = z.object({
  /** When true, the rate limiter is active. Off by default. */
  enabled: z.boolean().default(false),
  /** Maximum memories a single character may accrue per hour before the limiter engages. */
  maxPerHour: z.number().int().positive().max(10_000).default(20),
  /** Fraction of maxPerHour at which the graduated floor begins to apply (0–1). */
  softStartFraction: z.number().min(0).max(1).default(0.7),
  /** Importance floor applied to new candidates while in the graduated band. */
  softFloor: z.number().min(0).max(1).default(0.7),
});

export type MemoryExtractionLimits = z.infer<typeof MemoryExtractionLimitsSchema>;

// ============================================================================
// DATA RETENTION (stale-chat maintenance window)
// ============================================================================

/**
 * How long a chat must sit with no *played* message (participant character or
 * the human user — feature whispers don't count) before the daily maintenance
 * sweep treats it as stale. Governs every stale-gated sweep: generated-image
 * collapse and regenerable-cache collapse. Conversation-chunk embeddings are
 * NOT stale-gated — they are never cold-tiered.
 *
 * Stored instance-wide in `instance_settings['dataRetention']` (single-user
 * model — same class as `memoryRecall`), NOT on the column-per-field
 * `chat_settings` table, so adding it needs no migration. Accessors:
 * `getDataRetentionSettings` / `setDataRetentionSettings` in
 * `lib/instance-settings`.
 */
export const DataRetentionSettingsSchema = z.object({
  /**
   * A chat is "stale" after this many days with no played message. Governs
   * the maintenance sweep (image collapse + cache collapse).
   */
  staleChatDays: z.number().int().min(1).max(3650).default(30),
});

export type DataRetentionSettings = z.infer<typeof DataRetentionSettingsSchema>;

// ============================================================================
// THE LOG (characters' ledger retention)
// ============================================================================

/**
 * How long the characters' Log (`log_entries`, written by `log_create_entry`
 * and a custom tool's `log` effect) keeps its lines. The Log is story content,
 * so it has its own retention, apart from the LLM logs', and is pruned whether
 * or not LLM logging is on. `retentionDays: 0` (the default) keeps every line.
 *
 * Stored instance-wide in `instance_settings['characterLog']`. Accessors:
 * `getCharacterLogSettings` / `setCharacterLogSettings` in
 * `lib/instance-settings`. The daily cleanup scheduler
 * (`runScheduledCleanup`) reads it to decide whether a job is needed, and the
 * `LLM_LOG_CLEANUP` job reads it again when it runs.
 */
export const CharacterLogSettingsSchema = z.object({
  /** Days a Log line is kept; 0 = keep every line. */
  retentionDays: z.number().int().min(0).max(3650).default(0),
});

export type CharacterLogSettings = z.infer<typeof CharacterLogSettingsSchema>;

// ============================================================================
// CHARACTER GENERATION (parallel model calls)
// ============================================================================

/**
 * How many model calls the character generators make at once. The AI Wizard,
 * Refine from Memories and Instructions (the Character Optimizer) and Summon
 * From Lore (the AI import) each make a run of calls that do not read one
 * another's answers; this caps how many of them are in flight together. 1 runs them one
 * after another, as before 4.16.
 *
 * Stored instance-wide in `instance_settings['characterGeneration']`.
 * Accessors: `getCharacterGenerationSettings` /
 * `setCharacterGenerationSettings` in `lib/instance-settings`.
 */
export const CharacterGenerationSettingsSchema = z.object({
  maxParallelCalls: z.number().int().min(1).max(16).default(4),
});

export type CharacterGenerationSettings = z.infer<typeof CharacterGenerationSettingsSchema>;

// ============================================================================
// CHAT PARALLEL CALLS (calls made at once during a chat)
// ============================================================================

/**
 * How many calls a chat makes at once where the calls do not read one
 * another's answers: the read-only tool calls of one model response (the
 * Salon, an autonomous room, the consoles and every one-shot tool loop), the
 * model calls of per-turn memory extraction, and the memory passes and title
 * that follow a context-summary fold. Characters still take turns; this never
 * runs two replies together. 1 makes every call one after another, as before
 * this setting existed (4.16).
 *
 * Separate from `characterGeneration.maxParallelCalls`, which paces one long
 * batch the operator is waiting on; this one paces work inside a live chat.
 *
 * Stored instance-wide in `instance_settings['chatParallelCalls']`.
 * Accessors: `getChatParallelCallsSettings` / `setChatParallelCallsSettings`
 * in `lib/instance-settings`.
 */
export const ChatParallelCallsSettingsSchema = z.object({
  maxParallelCalls: z.number().int().min(1).max(16).default(4),
});

export type ChatParallelCallsSettings = z.infer<typeof ChatParallelCallsSettingsSchema>;

// ============================================================================
// WEB SEARCH (which search provider the `search_web` tool runs on)
// ============================================================================

/**
 * A search provider plugin's `metadata.providerName` (`SERPER`, `BRAVE`, …) —
 * the same name its API keys are stored under. Used by the instance-wide
 * choice below, a project's `webSearchProviderName` and a chat's.
 */
export const WebSearchProviderNameSchema = z.string().trim().min(1).max(100);

/**
 * The instance-wide choice of search provider for the `search_web` tool,
 * stored in `instance_settings['webSearch']` (no migration). null/undefined =
 * automatic: the first registered provider that can run. A project's and a
 * chat's `webSearchProviderName` override it, the narrower winning; a choice
 * that cannot run, or whose search fails, falls through to the next. Resolved
 * only by `resolveSearchProvider` (`lib/tools/handlers/web-search-handler.ts`).
 * Covers the `search_web` tool only, never a profile's native web search.
 */
export const WebSearchSettingsSchema = z.object({
  providerName: WebSearchProviderNameSchema.nullable().optional(),
});

export type WebSearchSettings = z.infer<typeof WebSearchSettingsSchema>;

// ============================================================================
// BRAHMA CONSOLE (agentic tool-use loop budget)
// ============================================================================

/**
 * How many agent turns the Brahma Console (and its one-shot Salon `@Brahma`
 * cousin) may take before it is forced to answer with what it has. Each turn is
 * one round of the tool-use loop — a search, a `run_sql` query, a document read.
 * The operator sets it with no upper bound (default 10). A generous budget lets
 * the Console chase something deep in the ledgers; the
 * duplicate/stale-query guard still short-circuits a genuinely stuck loop long
 * before this cap, so raising it costs nothing when the model is making real
 * progress.
 *
 * Stored instance-wide in `instance_settings['brahmaConsole']` (single-user
 * model — same class as `dataRetention`), NOT on the column-per-field
 * `chat_settings` table, so adding it needs no migration. Accessors:
 * `getBrahmaConsoleSettings` / `setBrahmaConsoleSettings` in
 * `lib/instance-settings`; resolved for the services by
 * `resolveBrahmaMaxAgentTurns` in
 * `lib/services/brahma-console/turn-budget.ts`.
 */
/**
 * The Console's agent-turn budget when the operator hasn't set one. The one
 * copy: the schema default, the server fallback (`turn-budget.ts`) and the
 * settings dial all read it.
 */
export const DEFAULT_BRAHMA_MAX_AGENT_TURNS = 10;

export const BrahmaConsoleSettingsSchema = z.object({
  /**
   * Maximum tool-use turns per query before the Console is made to give its
   * final answer. The operator's figure is the only ceiling — there is no
   * upper bound. Independent of the duplicate/stale-query guard, which still
   * stops a loop that repeats itself regardless of this number.
   */
  maxAgentTurns: z.number().int().min(1).default(DEFAULT_BRAHMA_MAX_AGENT_TURNS),
  /**
   * Connection profile the inline Brahma (the `@Brahma:` / `@Brahma?` Carina
   * answerer in a Salon chat) answers with. null/undefined = the user's
   * default connection profile. A project's `brahmaConnectionProfileId`
   * overrides it; a stale id falls through. Resolved only by
   * `resolveInlineBrahmaConnectionProfile`
   * (`lib/services/brahma-console/inline-profile.ts`). The standalone Console
   * keeps its own per-chat picker and ignores this.
   */
  inlineConnectionProfileId: UUIDSchema.nullable().optional(),
});

export type BrahmaConsoleSettings = z.infer<typeof BrahmaConsoleSettingsSchema>;

// ============================================================================
// CALLIOPE (the theme editor's assistant)
// ============================================================================

/** Calliope's agent-turn budget when the operator hasn't set one. */
export const DEFAULT_CALLIOPE_MAX_AGENT_TURNS = 25;

/**
 * Calliope's settings (Calliope Live, Spec J decision 10), stored
 * instance-wide in `instance_settings['calliope']` like the Brahma Console's.
 * Accessors `getCalliopeSettings` / `setCalliopeSettings` in
 * `lib/instance-settings`; resolved for her turns by
 * `resolveCalliopeConnectionProfile` / `resolveCalliopeMaxAgentTurns`
 * (`lib/services/calliope/settings.ts`).
 */
export const CalliopeSettingsSchema = z.object({
  /**
   * The engine a new conversation with Calliope starts on (and the one a
   * conversation falls back to when the profile it pinned is gone).
   * null/undefined = the user's default connection profile; a stale id falls
   * through. A conversation's own picker overrides it for that conversation.
   */
  connectionProfileId: UUIDSchema.nullable().optional(),
  /** Tool-use rounds per question before she must answer with what she has. */
  maxAgentTurns: z.number().int().min(1).default(DEFAULT_CALLIOPE_MAX_AGENT_TURNS),
});

export type CalliopeSettings = z.infer<typeof CalliopeSettingsSchema>;

/** Default soft cap on a history's standing facts, in words. */
export const DEFAULT_STANDING_FACTS_CAP_WORDS = 1000;
/** Default number of entries in an opening recap's Recent History list. */
export const DEFAULT_RECENT_HISTORY_ENTRIES = 5;

/**
 * The running history's instance-wide settings
 * (docs/developer/features/complete/scene-closing-and-history.md). Whether a history is
 * swept, and from which projects, is set on the history's own card.
 */
export const HistorySettingsSchema = z.object({
  /** The connection profile that drafts sweeps, closes and standing facts. Null: each chat's own main profile. */
  profileId: UUIDSchema.nullable().optional(),
  /** Soft cap on each history's standing facts, in words. */
  standingFactsCapWords: z.number().int().min(100).max(10000).default(DEFAULT_STANDING_FACTS_CAP_WORDS),
  /** Entries in an opening recap's Recent History list; 0 turns it off. */
  recentEntries: z.number().int().min(0).max(10).default(DEFAULT_RECENT_HISTORY_ENTRIES),
});

export type HistorySettings = z.infer<typeof HistorySettingsSchema>;

// ============================================================================
// TABOO (instance-wide forbidden phrases)
// ============================================================================

/**
 * Phrases no character may utter — the stock LLM-isms of the day ("that's not
 * nothing", "weight-bearing"). One list per instance, rendered as a universal,
 * character-independent section of the system prompt on every conversational
 * character response.
 *
 * Stored instance-wide in `instance_settings['taboo']` (single-user model —
 * same class as `dataRetention`), NOT on the column-per-field `chat_settings`
 * table, so adding it needs no migration. Accessors: `getTabooSettings` /
 * `setTabooSettings` in `lib/instance-settings`; the setter normalizes
 * (trim, drop empties, case-insensitive dedupe) while preserving user order.
 * Rendered by `renderTabooSection` in
 * `lib/chat/context/system-prompt-builder.ts`.
 */
export const TabooSettingsSchema = z.object({
  /**
   * The forbidden phrases, in the order the user arranged them. Order is
   * user-controlled on purpose: it is part of the cacheable prompt prefix, so
   * it only shifts when the user edits the list.
   */
  phrases: z
    .array(z.string().trim().min(1).max(200))
    .max(500)
    .default([]),
});

export type TabooSettings = z.infer<typeof TabooSettingsSchema>;

// ============================================================================
// IMPERSONATED-LINE VOICE (In Their Own Words)
// ============================================================================

/**
 * What happens to a line typed while impersonating a character (the Salon's
 * Impersonate button — the `chat.impersonatingParticipantIds` overlay):
 *
 * - `off`    — it posts as typed; no dialog.
 * - `ask`    — the review dialog opens with the draft and no model call; the
 *              operator chooses to send it as written or have it restated.
 * - `always` — the review dialog opens and the restatement starts at once.
 *
 * Never applies to a `controlledBy: 'user'` seat.
 */
export const ImpersonationVoiceModeEnum = z.enum(['off', 'ask', 'always']);
export type ImpersonationVoiceMode = z.infer<typeof ImpersonationVoiceModeEnum>;

// ============================================================================
// AUTONOMOUS ROOM SETTINGS (4.6 Private Character Rooms)
// ============================================================================

export const AutonomousRoomVisibilityDefaultEnum = z.enum(['owner_only', 'household', 'open']);
export type AutonomousRoomVisibilityDefault = z.infer<typeof AutonomousRoomVisibilityDefaultEnum>;

export const AutonomousRoomDestructiveToolPolicyEnum = z.enum(['always_refuse', 'opt_in_per_room']);
export type AutonomousRoomDestructiveToolPolicy = z.infer<typeof AutonomousRoomDestructiveToolPolicyEnum>;

/**
 * User-level defaults that govern every autonomous room owned by the user.
 *  - dailyTokenBudget: daily cap on cumulative tokens spent by autonomous-room
 *    turns for this user, evaluated at instance-local midnight. Defaults to null
 *    (no daily cap until the user sets one). Cache-read (prompt-cache hit) tokens
 *    are excluded by the provider plugins, so cached input does not count toward
 *    this cap.
 *  - defaultFreshnessWindowMs: per-room override falls back to this. 12h default.
 *  - visibilityDefault: applied at room creation; per-room override on chats.runVisibility.
 *  - destructiveToolPolicy: 'always_refuse' is a ceiling — overrides any permissive
 *    per-room runDestructiveToolsAllowed flag. 'opt_in_per_room' honors the per-room flag.
 */
export const AutonomousRoomSettingsSchema = z.object({
  dailyTokenBudget: z.number().int().positive().nullable().default(null),
  defaultFreshnessWindowMs: z.number().int().positive().default(12 * 60 * 60 * 1000),
  visibilityDefault: AutonomousRoomVisibilityDefaultEnum.default('owner_only'),
  destructiveToolPolicy: AutonomousRoomDestructiveToolPolicyEnum.default('opt_in_per_room'),
});

export type AutonomousRoomSettings = z.infer<typeof AutonomousRoomSettingsSchema>;

// ============================================================================
// TOKEN DISPLAY SETTINGS
// ============================================================================

export const TokenDisplaySettingsSchema = z.object({
  /** Show per-message token counts in chat */
  showPerMessageTokens: z.boolean().default(false),
  /** Show estimated cost per message */
  showPerMessageCost: z.boolean().default(false),
  /** Show chat-level token aggregation and cost */
  showChatTotals: z.boolean().default(false),
});

export type TokenDisplaySettings = z.infer<typeof TokenDisplaySettingsSchema>;

// ============================================================================
// LLM LOGGING SETTINGS
// ============================================================================

export const LLMLoggingSettingsSchema = z.object({
  /** Whether LLM request/response logging is enabled (default: true) */
  enabled: z.boolean().default(true),
  /** Number of days to retain logs, 0 = forever (default: 30) */
  retentionDays: z.number().min(0).max(365).default(30),
});

export type LLMLoggingSettings = z.infer<typeof LLMLoggingSettingsSchema>;

// ============================================================================
// CONCIERGE SETTINGS
// ============================================================================

export const DangerousContentDisplayModeEnum = z.enum(['SHOW', 'BLUR', 'COLLAPSE']);
export type DangerousContentDisplayMode = z.infer<typeof DangerousContentDisplayModeEnum>;

/** What a new chat's Concierge state is when the request names none. */
export const ConciergeNewChatStateEnum = z.enum(['moderated', 'unmoderated']);
export type ConciergeNewChatState = z.infer<typeof ConciergeNewChatStateEnum>;

export const ConciergeDisplaySettingsSchema = z.object({
  /** How flagged or Unmoderated content is shown in the Salon */
  mode: DangerousContentDisplayModeEnum.default('SHOW'),
  /** Whether to show warning badges on flagged messages */
  showWarningBadges: z.boolean().default(true),
});

export type ConciergeDisplaySettings = z.infer<typeof ConciergeDisplaySettingsSchema>;

export const ConciergePreScreenSettingsSchema = z.object({
  /** Run the classifier on messages and image prompts before sending. */
  enabled: z.boolean().default(false),
  /** Classification threshold (0-1): content scoring above this is flagged as dangerous */
  threshold: z.number().min(0).max(1).default(0.7),
  /** Whether to scan user text messages */
  scanTextChat: z.boolean().default(true),
  /** Whether to scan user image prompts */
  scanImagePrompts: z.boolean().default(true),
  /** Whether to scan expanded prompts before image generation */
  scanImageGeneration: z.boolean().default(false),
  /** Custom classification prompt appended to the default classification system prompt */
  customClassificationPrompt: z.string().nullable().optional(),
  /** Read each chat's summary in the background and switch it when it reads as dangerous (the 10-minute sweep). */
  summaryClassification: z.boolean().default(false),
});

export type ConciergePreScreenSettings = z.infer<typeof ConciergePreScreenSettingsSchema>;

/**
 * The Concierge's settings (Concierge overhaul phase 4), replacing the retired
 * `dangerousContentSettings` and absorbing the uncensored vision fallback and
 * the image-prompt crafter. Read the *effective* policy through
 * `resolveConciergeSettings` (`lib/concierge/resolver.ts`),
 * never these raw fields.
 */
export const ConciergeSettingsSchema = z.object({
  /** Master switch. Off: no failover, no announcements, no auto-switch, no pre-screen. */
  enabled: z.boolean().default(true),

  /** The uncensored desk. Null = auto-detect (first isDangerousCompatible profile). */
  uncensoredTextProfileId: UUIDSchema.nullable().optional(),
  uncensoredImageProfileId: UUIDSchema.nullable().optional(),
  /** Candid vision fallback when the image-description profile refuses. Was ChatSettings.uncensoredImageDescriptionProfileId. */
  uncensoredVisionProfileId: UUIDSchema.nullable().optional(),
  /** Any connection profile; crafts image prompts for the uncensored desk. Was cheapLLMSettings.imagePromptProfileId. */
  imagePromptProfileId: UUIDSchema.nullable().optional(),

  /** After this many stated refusals on a Moderated chat the Concierge switches it. 0 = never. */
  autoSwitchAfterRefusals: z.number().int().min(0).max(10).default(2),
  /** The state a new chat starts in when the request names none. */
  newChatsStartAs: ConciergeNewChatStateEnum.default('moderated'),

  display: ConciergeDisplaySettingsSchema.default({
    mode: 'SHOW',
    showWarningBadges: true,
  }),

  preScreen: ConciergePreScreenSettingsSchema.default({
    enabled: false,
    threshold: 0.7,
    scanTextChat: true,
    scanImagePrompts: true,
    scanImageGeneration: false,
    summaryClassification: false,
  }),
});

export type ConciergeSettings = z.infer<typeof ConciergeSettingsSchema>;

/**
 * Stated moderation refusals on a Moderated chat before the Concierge switches
 * it to Unmoderated, when the setting is absent. Mirrors the schema default.
 * Re-exported by the Concierge resolver (`lib/concierge/resolver.ts`).
 */
export const DEFAULT_AUTO_SWITCH_AFTER_REFUSALS = 2;

/**
 * Global Concierge settings when none are stored. Mirrors the schema defaults.
 * Kept here, beside the schema, so the instance-settings key registry
 * (`lib/instance-settings/keys.ts`) can take it as the key's default; the
 * Concierge resolver re-exports it.
 */
export const DEFAULT_CONCIERGE_SETTINGS: ConciergeSettings = {
  enabled: true,
  uncensoredTextProfileId: null,
  uncensoredImageProfileId: null,
  uncensoredVisionProfileId: null,
  imagePromptProfileId: null,
  autoSwitchAfterRefusals: DEFAULT_AUTO_SWITCH_AFTER_REFUSALS,
  newChatsStartAs: 'moderated',
  display: {
    mode: 'SHOW',
    showWarningBadges: true,
  },
  preScreen: {
    enabled: false,
    threshold: 0.7,
    scanTextChat: true,
    scanImagePrompts: true,
    scanImageGeneration: false,
    customClassificationPrompt: null,
    summaryClassification: false,
  },
};

// ============================================================================
// AUTO-LOCK SETTINGS
// ============================================================================

export const AutoLockSettingsSchema = z.object({
  /** Whether auto-lock is enabled (default: false) */
  enabled: z.boolean().default(false),
  /** Number of minutes of inactivity before auto-locking (default: 15, min: 1) */
  idleMinutes: z.number().int().min(1).default(15),
});

export type AutoLockSettings = z.infer<typeof AutoLockSettingsSchema>;

// ============================================================================
// AGENT MODE SETTINGS
// ============================================================================

export const AgentModeSettingsSchema = z.object({
  /** Maximum number of agent turns (iterations) before forcing final response (1-50, default: 10) */
  maxTurns: z.number().min(1).max(50).default(10),
  /** Whether agent mode is enabled by default for new chats (default: false) */
  defaultEnabled: z.boolean().default(false),
});

export type AgentModeSettings = z.infer<typeof AgentModeSettingsSchema>;

// ============================================================================
// CORE WHISPER SETTINGS (Aurora)
// ============================================================================

/**
 * Aurora's Core whisper — global defaults for the periodic re-offering of each
 * character's own `Core/` vault folder. Per-chat and per-character overrides
 * live on the `chats` and `characters` tables respectively; resolution
 * precedence is chat → character → global.
 */
export const CoreWhisperSettingsSchema = z.object({
  /** Master switch. When false, no Core whispers fire anywhere. Default: true. */
  enabled: z.boolean().default(true),
  /** Assistant turns between periodic whispers for the same character. Default: 12. */
  interval: z.number().int().min(3).max(50).default(12),
  /** Whisper fires when this many consecutive visible turns by others precede the character's next turn. Default: 3. */
  silenceThreshold: z.number().int().min(1).max(20).default(3),
  /** Soft warning threshold (token estimate) on assembled Core packets. No truncation; an oversized packet logs a refactoring hint. Default: 4096. */
  packetTokenBudget: z.number().int().positive().default(4096),
  /** Fire the whisper after major context transitions (rolling-summary fold, transparency-affecting setting change). Default: true. */
  fireOnContextTransition: z.boolean().default(true),
});

export type CoreWhisperSettings = z.infer<typeof CoreWhisperSettingsSchema>;

// ============================================================================
// THINKING / REASONING DISPLAY SETTINGS
// ============================================================================

/**
 * Global defaults for displaying reasoning models' chain-of-thought ("thinking")
 * in the Salon. Per-chat overrides live on the `chats` table as the tri-state
 * `showThinking` (NULL = inherit `defaultVisible`). DISPLAY ONLY — these settings
 * never affect whether reasoning is captured or stored, only whether it is shown.
 */
export const ThinkingDisplaySettingsSchema = z.object({
  /** Whether new chats show captured thinking by default. Default: true. */
  defaultVisible: z.boolean().default(true),
  /** Whether the thinking block starts collapsed when shown. Default: true. */
  defaultCollapsed: z.boolean().default(true),
});

export type ThinkingDisplaySettings = z.infer<typeof ThinkingDisplaySettingsSchema>;

/**
 * Answer confirmation — global defaults for the Salon consistency check that
 * vets a character's tool-using reply against what it was told (Commonplace
 * Book whisper) and looked up (read tools) this turn. Off by default; a
 * per-project or per-chat override can flip it on. See
 * `isAnswerConfirmationActive`.
 */
export const AnswerConfirmationSettingsSchema = z.object({
  /** Whether the consistency check runs by default (global). Default: false. */
  enabled: z.boolean().default(false),
});

export type AnswerConfirmationSettings = z.infer<typeof AnswerConfirmationSettingsSchema>;

/**
 * Smart typography — two mechanisms, deliberately split by confidence.
 *
 * `displayQuotes` is a *rendering* opinion: the message renderer curls quotes on
 * the way to the screen and the stored bytes are never touched, so the model,
 * the embeddings and every export still see exactly what the writer typed, and
 * flipping the toggle off puts all of history back.
 *
 * `dashes` and `ellipsis` are *content*: a writer typing `--` means a dash, so
 * the real character is written into the text at the keystroke, one Backspace
 * (or one Cmd/Ctrl+Z) away from being undone.
 *
 * Dashes are deliberately absent from the render-time half and always will be —
 * `run it with --verbose` must survive being written in prose.
 */
export const SmartTypographySettingsSchema = z.object({
  /** Part A — curl quotes when rendering messages. Stored text is never modified. Default: false. */
  displayQuotes: z.boolean().default(false),
  /** Part B — `--` and `---` become real dashes as you type. Default: true. */
  dashes: z.boolean().default(true),
  /** Part B — `...` becomes an ellipsis as you type. Default: true. */
  ellipsis: z.boolean().default(true),
  /** Paint a warning over quotes, asterisks and `((`/`))` that look wrong while typing. Never rewrites. Default: true. */
  punctuationWarnings: z.boolean().default(true),
});

export type SmartTypographySettings = z.infer<typeof SmartTypographySettingsSchema>;

// ============================================================================
// STORY BACKGROUNDS SETTINGS
// ============================================================================

export const StoryBackgroundsSettingsSchema = z.object({
  /** Whether story background generation is enabled (default: false) */
  enabled: z.boolean().default(false),
  /** Default image profile ID to use for background generation */
  defaultImageProfileId: UUIDSchema.nullable().optional(),
});

export type StoryBackgroundsSettings = z.infer<typeof StoryBackgroundsSettingsSchema>;

// ============================================================================
// WARDROBE IMAGE SETTINGS
// ============================================================================

/**
 * Which image profile draws wardrobe items' pictures (Settings → Images →
 * Wardrobe Images). Deliberately separate from the Lantern's backdrop desk:
 * a profile chosen for landscapes may balk at a garment. Resolved by
 * `resolveWardrobeImageProfile` (`lib/image-gen/profile-resolution.ts`).
 */
export const WardrobeImageSettingsSchema = z.object({
  /** The designated profile; null = the user's default image profile. */
  imageProfileId: UUIDSchema.nullable().default(null),
  /**
   * Let the wardrobe tools (`wardrobe_create` / `wardrobe_update`) queue a
   * picture of the item they touched. Off by default: every picture is a paid
   * provider call the operator did not click for. Read through
   * `wardrobeToolImagesEnabled` (`lib/wardrobe/tool-image-generation.ts`).
   */
  generateFromTools: z.boolean().default(false),
});

export type WardrobeImageSettings = z.infer<typeof WardrobeImageSettingsSchema>;

// ============================================================================
// DYNAMIC BACKGROUNDS
// ============================================================================

/** Bounds and default for `DynamicBackgroundsSettings.refreshMinutes`. */
export const DYNAMIC_BACKGROUND_REFRESH_MIN = 1;
export const DYNAMIC_BACKGROUND_REFRESH_MAX = 120;
export const DYNAMIC_BACKGROUND_REFRESH_DEFAULT = 3;

/**
 * Dynamic backgrounds (Settings → Appearance → Dynamic Backgrounds): a
 * server-composed collage of generated pictures behind the home, project and
 * character pages. Instance-wide and independent of the theme. Read on the
 * server only through `resolveDynamicBackgroundSettings`
 * (`lib/dynamic-backgrounds/settings.ts`).
 */
export const DynamicBackgroundsSettingsSchema = z.object({
  /** Master switch. Off: no page asks for a collage. */
  enabled: z.boolean().default(false),
  /** Let pictures drawn by an uncensored profile into collages. */
  allowUncensored: z.boolean().default(false),
  /** Minutes a collage stays up before a new one is drawn. */
  refreshMinutes: z
    .number()
    .int()
    .min(DYNAMIC_BACKGROUND_REFRESH_MIN)
    .max(DYNAMIC_BACKGROUND_REFRESH_MAX)
    .default(DYNAMIC_BACKGROUND_REFRESH_DEFAULT),
});

export type DynamicBackgroundsSettings = z.infer<typeof DynamicBackgroundsSettingsSchema>;

/** A fresh instance's dynamic-backgrounds settings. */
export const DEFAULT_DYNAMIC_BACKGROUNDS_SETTINGS: DynamicBackgroundsSettings = {
  enabled: false,
  allowUncensored: false,
  refreshMinutes: DYNAMIC_BACKGROUND_REFRESH_DEFAULT,
};

// ============================================================================
// INSTANCE SETTINGS (the instance-wide preferences)
// ============================================================================

/**
 * Every instance-wide preference as one flat object: what
 * `getInstanceSettings()` returns and `updateInstanceSettings()` patches
 * (`lib/instance-settings/`). Each field keeps the name and default of the
 * `chat_settings` column it was until 4.17; the registry
 * (`lib/instance-settings/keys.ts`) stores each one-column field under a key
 * of its name and the three switch families under the group keys below. The
 * one copy of each field's schema and default.
 */
export const InstanceSettingsSchema = z.object({
  avatarDisplayMode: AvatarDisplayModeEnum.default('ALWAYS'),
  avatarDisplayStyle: z.string().default('CIRCULAR'),
  tagStyles: TagStyleMapSchema,
  /** Cheap LLM settings for memory extraction and summarization */
  cheapLLMSettings: CheapLLMSettingsSchema.default({
    strategy: 'PROVIDER_CHEAPEST',
    fallbackToLocal: true,
    allowCheapFallback: false,
  }),
  /** Profile ID to use for image description fallback (when provider doesn't support images) */
  imageDescriptionProfileId: UUIDSchema.nullable().optional(),
  /** Default roleplay template ID for all new chats */
  defaultRoleplayTemplateId: UUIDSchema.nullable().optional(),
  /** Theme preference settings */
  themePreference: ThemePreferenceSchema.default({
    activeThemeId: null,
    colorMode: 'system',
  }),
  /** Dynamic backgrounds: the changing collage behind the home, project and character pages. */
  dynamicBackgrounds: DynamicBackgroundsSettingsSchema.default({
    enabled: false,
    allowUncensored: false,
    refreshMinutes: DYNAMIC_BACKGROUND_REFRESH_DEFAULT,
  }),
  /** Default timestamp configuration for new chats */
  defaultTimestampConfig: TimestampConfigSchema.default({
    mode: 'NONE',
    format: 'FRIENDLY',
    useFictionalTime: false,
    autoPrepend: true,
    intervalMinutes: 15,
  }),
  /** Memory cascade preferences for message deletion/regeneration */
  memoryCascadePreferences: MemoryCascadePreferencesSchema.default({
    onMessageDelete: 'ASK_EVERY_TIME',
    onSwipeRegenerate: 'ASK_EVERY_TIME',
    onMessageDeleteCoversTurn: false,
    onSwipeRegenerateCoversTurn: false,
  }),
  /** 4.6 Private Character Rooms — user-level defaults for autonomous rooms */
  autonomousRoomSettings: AutonomousRoomSettingsSchema.default({
    dailyTokenBudget: null,
    defaultFreshnessWindowMs: 12 * 60 * 60 * 1000,
    visibilityDefault: 'owner_only',
    destructiveToolPolicy: 'opt_in_per_room',
  }),
  /** Token display settings for showing usage and costs */
  tokenDisplaySettings: TokenDisplaySettingsSchema.default({
    showPerMessageTokens: false,
    showPerMessageCost: false,
    showChatTotals: false,
  }),
  /** Context compression settings for long conversations */
  contextCompressionSettings: ContextCompressionSettingsSchema.default({
    enabled: true,
    windowSize: 5,
    compressionTargetTokens: 800,
    systemPromptTargetTokens: 1500,
    projectContextReinjectInterval: 5,
  }),
  /** LLM logging settings for tracking API calls */
  llmLoggingSettings: LLMLoggingSettingsSchema.default({
    enabled: true,
    retentionDays: 30,
  }),
  /** Auto-detect RNG patterns (dice rolls, coin flips) in user messages and execute them automatically (default: true) */
  autoDetectRng: z.boolean().default(true),
  /** Offer Pascal's custom pseudo-tools (`run_custom`) to models and show the composer gutter button (default: true) */
  customTools: z.boolean().default(true),
  /**
   * Run a custom tool automatically, with its defaults, when a message from
   * anyone in a chat contains one of its declared `triggers` phrases (default:
   * false). Dead while `customTools` is off.
   */
  customToolTriggers: z.boolean().default(false),
  /**
   * Hold a custom tool marked intervenable for the operator, in a dialog,
   * before Pascal announces its roll (default: true). Off means every run goes
   * ahead as rolled. A held roll waits indefinitely, so this is the switch for
   * letting a chat run unattended. Dead while `customTools` is off.
   */
  customToolIntervention: z.boolean().default(true),
  /** Whether new chats start in composition mode (Enter = newline, Ctrl/Cmd+Enter = submit) by default */
  compositionModeDefault: z.boolean().default(false),
  /** Whether browser spellcheck is enabled in the Salon composer and Document Mode rich editor (default: true) */
  composerSpellcheck: z.boolean().default(true),
  /** Whether the `:` emoji typeahead fires in the Salon composer and Document Mode editor (default: true). The formatting toolbar's emoji picker is NOT gated by this — an explicit button press is never a surprise. */
  composerEmoji: z.boolean().default(true),
  /** Whether the `\` Unicode typeahead fires in the Salon composer and Document Mode editor (default: true). The formatting toolbar's symbol picker is NOT gated by this — an explicit button press is never a surprise. */
  composerUnicode: z.boolean().default(true),
  /** Whether `/` at the start of a word opens the slash-command menu in the Salon composer (default: true). Document Mode never has it. The gutter buttons and the sidebar's Run Tool are NOT gated by this — an explicit button press is never a surprise. */
  composerSlashCommands: z.boolean().default(true),
  /** Whether `#` followed by part of a file name opens the document menu in the Salon composer and the Document Mode rich editor (default: true). Only the typed trigger is gated: a reference already in the text still shows as a chip, and still reaches the model when sent. */
  composerDocReferences: z.boolean().default(true),
  /** What happens to a line typed while impersonating a character — see `ImpersonationVoiceModeEnum` (default: 'off'). Replaced the 4.10-dev boolean `impersonationVoiceRewrite`. */
  impersonationVoiceMode: ImpersonationVoiceModeEnum.default('off'),
  /** Master switch for user-defined word-boundary text replacements in the Salon composer and Document Mode rich editor (default: true). Rule list lives in the text_replacement_rules table. */
  textReplacementsEnabled: z.boolean().default(true),
  /** Whether the Salon scrolls to the newest message when an assistant reply finishes streaming or a new message arrives. Only scrolls when the reader is already near the bottom. Default off so long replies don't yank the reader away from where they're reading. */
  autoScrollOnResponseComplete: z.boolean().default(false),
  /** Agent mode settings for iterative tool use with self-correction */
  agentModeSettings: AgentModeSettingsSchema.default({
    maxTurns: 10,
    defaultEnabled: false,
  }),
  /** Aurora's Core whisper — global defaults for re-offering each character's own `Core/` vault folder before their next turn. */
  coreWhisper: CoreWhisperSettingsSchema.default({
    enabled: true,
    interval: 12,
    silenceThreshold: 3,
    packetTokenBudget: 4096,
    fireOnContextTransition: true,
  }),
  /** Thinking / reasoning display — global defaults for showing thinking models' chain-of-thought in the Salon. */
  thinkingDisplay: ThinkingDisplaySettingsSchema.default({
    defaultVisible: true,
    defaultCollapsed: true,
  }),
  /** Answer confirmation — global default for the Salon consistency check (off by default) */
  answerConfirmationSettings: AnswerConfirmationSettingsSchema.default({
    enabled: false,
  }),
  /** Smart typography — render-time curly quotes, plus type-time dashes and ellipsis. */
  smartTypographySettings: SmartTypographySettingsSchema.default({
    displayQuotes: false,
    dashes: true,
    ellipsis: true,
    punctuationWarnings: true,
  }),
  /** Story backgrounds settings for AI-generated chat backgrounds */
  storyBackgroundsSettings: StoryBackgroundsSettingsSchema.default({
    enabled: false,
    defaultImageProfileId: null,
  }),
  /** The designated image profile for wardrobe item pictures */
  wardrobeImageSettings: WardrobeImageSettingsSchema.optional(),
  /** The Concierge: failover to the uncensored desk, display of flagged content, the optional pre-screen */
  conciergeSettings: ConciergeSettingsSchema.default({
    enabled: true,
    autoSwitchAfterRefusals: 2,
    newChatsStartAs: 'moderated',
    display: { mode: 'SHOW', showWarningBadges: true },
    preScreen: {
      enabled: false,
      threshold: 0.7,
      scanTextChat: true,
      scanImagePrompts: true,
      scanImageGeneration: false,
      summaryClassification: false,
    },
  }),
  /** Auto-lock settings for automatic idle timeout locking */
  autoLockSettings: AutoLockSettingsSchema.default({
    enabled: false,
    idleMinutes: 15,
  }),
  /** Default IANA timezone for timestamp formatting (e.g., "America/New_York"). Falls back to QUILLTAP_TIMEZONE env var or system default. */
  timezone: z.string().nullable().optional(),
});

export type InstanceSettings = z.infer<typeof InstanceSettingsSchema>;

// ============================================================================
// INSTANCE-SETTING GROUP KEYS
// ============================================================================
//
// Three switch families of the old `chat_settings` row are one instance-setting
// key each (`display`, `composer`, `pascal`; refactor 4.17 spec 6 §5.1). Each
// field keeps its column name, its schema and its default, taken from
// `InstanceSettingsSchema` so there is one copy of each.

/** Key `display`: how avatars are drawn and whether the Salon follows a finished reply. */
export const DisplaySettingsSchema = InstanceSettingsSchema.pick({
  avatarDisplayMode: true,
  avatarDisplayStyle: true,
  autoScrollOnResponseComplete: true,
});

export type DisplaySettings = z.infer<typeof DisplaySettingsSchema>;

/** Key `composer`: the Salon composer's and Document Mode editor's switches. */
export const ComposerSettingsSchema = InstanceSettingsSchema.pick({
  compositionModeDefault: true,
  composerSpellcheck: true,
  composerEmoji: true,
  composerUnicode: true,
  composerSlashCommands: true,
  composerDocReferences: true,
  textReplacementsEnabled: true,
  impersonationVoiceMode: true,
});

export type ComposerSettings = z.infer<typeof ComposerSettingsSchema>;

/** Key `pascal`: Pascal the Croupier's dice detection and custom tools. */
export const PascalSettingsSchema = InstanceSettingsSchema.pick({
  autoDetectRng: true,
  customTools: true,
  customToolTriggers: true,
  customToolIntervention: true,
});

export type PascalSettings = z.infer<typeof PascalSettingsSchema>;

// ============================================================================
// GENERAL SETTINGS (COMPOUND)
// ============================================================================

export const GeneralSettingsSchema = z.object({
  version: z.number().default(1),
  user: UserSchema,
  chatSettings: InstanceSettingsSchema,
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type GeneralSettings = z.infer<typeof GeneralSettingsSchema>;
