/**
 * Profile Type Definitions
 *
 * Contains schemas for API keys, connection profiles, image profiles,
 * and embedding profiles.
 *
 * @module schemas/profile.types
 */

import { z } from 'zod';
import {
  UUIDSchema,
  TimestampSchema,
  JsonSchema,
  ProviderEnum,
  ImageProviderEnum,
  EmbeddingProfileProviderEnum,
} from './common.types';

// ============================================================================
// API KEYS
// ============================================================================

export const ApiKeySchema = z.object({
  id: UUIDSchema,
  label: z.string(),
  provider: ProviderEnum,
  key_value: z.string(),
  isActive: z.boolean().default(true),
  lastUsed: TimestampSchema.nullable().optional(),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type ApiKey = z.infer<typeof ApiKeySchema>;

// ============================================================================
// CONNECTION PROFILES
// ============================================================================

/** Images sent to a vision profile in one request when it names no cap of its own. */
export const DEFAULT_MAX_IMAGES_PER_REQUEST = 4;
/** The highest per-request image cap a profile may store. */
export const MAX_IMAGES_PER_REQUEST_CEILING = 50;

/**
 * Turns a tool result is sent to a profile in full before its body is
 * replaced by a short stub, when the profile names no figure of its own.
 */
export const DEFAULT_TOOL_RESULT_VERBATIM_TURNS = 3;
/** The highest tool-result verbatim window a profile may store. */
export const TOOL_RESULT_VERBATIM_TURNS_CEILING = 1000;
/** The stored `toolResultVerbatimTurns` value meaning "never elide". */
export const TOOL_RESULT_VERBATIM_TURNS_NEVER_ELIDE = 0;

/**
 * How capable a model is, as the operator (or Auto-Configure) states it:
 * `light` (small, fast, inexpensive), `workhorse` (the dependable middle) or
 * `flagship` (the maker's strongest line). It says nothing about the window:
 * that is `modelClass`. Ranks and labels are in `lib/llm/model-capability.ts`,
 * the only reader of this field for a comparison.
 */
export const ModelCapabilityEnum = z.enum(['light', 'workhorse', 'flagship']);
export type ModelCapability = z.infer<typeof ModelCapabilityEnum>;

/**
 * Where a profile's `modelClass` came from: `derived` from the model's limits
 * (Auto-Configure, or a migration's re-derivation) or `chosen` by the operator.
 * Only a derived class may be re-derived when the class table changes.
 */
export const ModelClassSourceEnum = z.enum(['derived', 'chosen']);
export type ModelClassSource = z.infer<typeof ModelClassSourceEnum>;

export const ConnectionProfileSchema = z.object({
  id: UUIDSchema,
  name: z.string(),
  provider: ProviderEnum,
  /**
   * How requests for this profile are delivered.
   * - 'api': the normal plugin-dispatched API path (default for all
   *   pre-existing profiles).
   * - 'courier': the manual / clipboard transport. Quilltap renders the
   *   assembled request as Markdown for the human user to carry by hand to
   *   an external LLM and paste the reply back in. No API key, base URL, or
   *   tools are used; `provider` is informational only ("OpenAI",
   *   "Anthropic in claude.ai", etc.).
   */
  transport: z.enum(['api', 'courier']).default('api'),
  /**
   * The Courier — delta mode. When true (default), after a character's first
   * successful Courier turn in a given chat, subsequent placeholders render
   * only the delta since the last paste. Desktop LLM clients (Claude desktop,
   * ChatGPT web, etc.) hold the prior conversation themselves, so the full
   * system prompt and earlier history needn't be re-established every turn.
   * The Salon bubble still keeps a full-context fallback alongside the delta
   * for when the user has switched clients or cleared their conversation.
   * Ignored when `transport === 'api'`.
   */
  courierDeltaMode: z.boolean().default(true),
  apiKeyId: UUIDSchema.nullable().optional(),
  baseUrl: z.string().nullable().optional(),
  modelName: z.string(),
  parameters: JsonSchema.default({}),
  isDefault: z.boolean().default(false),
  /** Whether this profile is suitable for use as a "cheap" LLM (low-cost tasks) */
  isCheap: z.boolean().default(false),
  /** Whether the search_web tool is enabled for this profile */
  allowWebSearch: z.boolean().default(false),
  /** Whether to use the provider's native web search integration (if supported) */
  useNativeWebSearch: z.boolean().default(false),
  /** Whether tool use is allowed for this profile (master override — when false, no tools are sent regardless of chat/project settings) */
  allowToolUse: z.boolean().default(true),
  /**
   * How tool calls are framed on the wire when this profile is in play.
   * - 'auto'        — pick automatically based on model capability. Native
   *                   function-calling models use the native protocol; models
   *                   without native support fall back to the simple-json
   *                   `<tool_call>` pseudo-tool format.
   * - 'native'      — force the provider's native function calling.
   * - 'simple-json' — force the `<tool_call>{...}</tool_call>` JSON-in-XML
   *                   pseudo-tool format with stop-sequence enforcement.
   * - 'text-block'  — legacy `[[TOOL ...]]content[[/TOOL]]` pseudo-tool
   *                   format. Kept for compatibility while users migrate.
   */
  pseudoToolMode: z.enum(['auto', 'native', 'simple-json', 'text-block']).default('auto'),
  /**
   * How a multi-character chat anchors a reply to the character whose turn it
   * is.
   *
   * - `true` (default) — append an assistant message containing
   *   `[Character Name]`, so the model structurally continues only that
   *   character's line. The tag is stripped downstream.
   * - `false` — append a prose instruction to the system prompt instead,
   *   leaving the conversation ending on a user message.
   *
   * Turn it off for models that cannot take an assistant prefill (Anthropic
   * 4.6+ rejects the request outright), that lose a capability to it (Ollama's
   * thinking channel is opened by the chat template at the start of the
   * assistant turn, so a prefill suppresses reasoning entirely), or that
   * visibly spend their reply deciding whether `[Name]` was an instruction or
   * a previous speaker's slip. Single-character chats never use either anchor.
   *
   * `null`/absent means "not chosen yet" — rows written before
   * `add-profile-multi-character-prefill-field-v1` and profiles imported from
   * a pre-4.9 bundle. Never read this field directly: resolve it through
   * `profileUsesNamePrefill()` in `lib/llm/multi-character-prefill.ts`, which
   * falls back to `DEFAULT_MULTI_CHARACTER_PREFILL` (off).
   */
  multiCharacterPrefill: z.boolean().nullable().optional(),
  /**
   * Optional model class name (e.g., 'Compact', 'Standard', 'Extended',
   * 'Expansive', 'Deep'). A class measures the model's SIZE: its context
   * window and output limit. It is not a measure of how capable the model is;
   * that is `capability`.
   */
  modelClass: z.string().nullable().optional(),
  /**
   * Where `modelClass` came from. `null`/absent means unknown: a class with no
   * record of its origin (set before 4.21 on a profile whose limits are not
   * stored), or no class at all. Written through `settleModelClassSource()`
   * (`lib/llm/model-classes.ts`); a profile with no class never has a source.
   */
  modelClassSource: ModelClassSourceEnum.nullable().optional(),
  /**
   * How capable the model is. `null`/absent means not stated. Fallback's
   * stand-in pick compares this, not the class (`lib/llm/model-capability.ts`).
   */
  capability: ModelCapabilityEnum.nullable().optional(),
  /**
   * The understudy: another connection profile to try when a call through this
   * one fails outright (auth, rate limit, network, missing model, 5xx, empty
   * response, moderation refusal).
   *
   * Chains do NOT recurse — when A falls back to B, B's own
   * `fallbackProfileId` is not followed. That keeps a cycle (A->B, B->A)
   * harmless and caps any call at three attempts. The only config-time rules
   * are "not yourself" and "not a Courier profile" (a Courier transport needs
   * a human to carry the request by hand, which is no kind of failover).
   *
   * Never read this field directly to build a chain: go through
   * `buildFallbackChain()` in `lib/llm/fallback/engine.ts`, which drops a
   * target that has since been deleted or switched to Courier.
   */
  fallbackProfileId: UUIDSchema.nullable().optional(),
  /**
   * Whether, after both this profile and its named understudy have failed,
   * Quilltap may draft ONE more candidate from the rest of the company —
   * a profile at least as capable (`capability`; the `modelClass` only when a
   * capability is missing on either side), never one marked cheap for a
   * profile that is not, preferring a different provider than the one that
   * just failed.
   *
   * Off by default: an auto-picked replacement spends money at a provider the
   * user did not choose for this call.
   */
  allowTierFallback: z.boolean().default(false),
  /** Optional override for the context window size in tokens (caps how much input the model accepts) */
  maxContext: z.number().int().positive().nullable().optional(),
  /** Optional override for the maximum output/completion tokens the model can generate */
  maxTokens: z.number().int().positive().nullable().optional(),
  /** Whether this profile is suitable for uncensored/dangerous content (user must explicitly opt in) */
  isDangerousCompatible: z.boolean().default(false),
  /** Whether this profile accepts image attachments (vision input). Set per-profile so users can enable it on OpenRouter/Ollama models that proxy vision-capable LLMs. */
  supportsImageUpload: z.boolean().default(false),
  /**
   * The most images this profile is sent in one request. Some vision models
   * refuse a request carrying more than four, and a Salon turn can gather
   * more (uploads, unseen uploads re-sent, Lantern images). Ignored when
   * `supportsImageUpload` is false. Never read this field directly: resolve
   * it through `resolveMaxImagesPerRequest()` in
   * `lib/llm/connection-profile-utils.ts`, which supplies the default for a
   * missing or junk value.
   */
  maxImagesPerRequest: z.number().int().min(1).max(MAX_IMAGES_PER_REQUEST_CEILING).default(DEFAULT_MAX_IMAGES_PER_REQUEST),
  /**
   * How many turns a tool result is sent to this profile in full before its
   * body is replaced with a short stub in the history. `0` keeps every result
   * in full. Eliding trims the context, but each elision rewrites the history
   * part-way up, which re-writes any provider prompt cache from that point —
   * so a cached profile may prefer a long window or none. Never read this
   * field directly: resolve it through `resolveToolResultVerbatimTurns()` in
   * `lib/llm/connection-profile-utils.ts`.
   */
  toolResultVerbatimTurns: z.number().int().min(0).max(TOOL_RESULT_VERBATIM_TURNS_CEILING).default(DEFAULT_TOOL_RESULT_VERBATIM_TURNS),
  tags: z.array(UUIDSchema).default([]),

  /** Custom sort order for display (lower numbers appear first) */
  sortIndex: z.number().default(0),

  // Usage counters — two ledgers, split by `usageCategoryOf` (chat answers vs
  // automatic work). One call is one provider request. Prompt tokens are the
  // uncached input; cache reads and cache writes are counted on their own.
  // Written only by `accountLLMCall` (lib/services/usage-accounting.service.ts)
  // through `ConnectionProfilesRepository.incrementUsage`, and patch-only, so
  // a whole-row update can never carry a stale copy back. The field list is
  // `PROFILE_USAGE_COUNTER_FIELDS` (lib/llm/profile-usage.ts).
  chatCallCount: z.number().int().nonnegative().default(0),
  chatPromptTokens: z.number().int().nonnegative().default(0),
  chatCompletionTokens: z.number().int().nonnegative().default(0),
  chatCacheReadTokens: z.number().int().nonnegative().default(0),
  chatCacheWriteTokens: z.number().int().nonnegative().default(0),
  automaticCallCount: z.number().int().nonnegative().default(0),
  automaticPromptTokens: z.number().int().nonnegative().default(0),
  automaticCompletionTokens: z.number().int().nonnegative().default(0),
  automaticCacheReadTokens: z.number().int().nonnegative().default(0),
  automaticCacheWriteTokens: z.number().int().nonnegative().default(0),

  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type ConnectionProfile = z.infer<typeof ConnectionProfileSchema>;

export const ConnectionProfilesFileSchema = z.object({
  version: z.number().default(1),
  apiKeys: z.array(ApiKeySchema).default([]),
  llmProfiles: z.array(ConnectionProfileSchema).default([]),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type ConnectionProfilesFile = z.infer<typeof ConnectionProfilesFileSchema>;

// ============================================================================
// IMAGE PROFILES
// ============================================================================

/**
 * One LoRA adapter stored on an image profile, under the reserved
 * `parameters.loras` key.
 *
 * Deliberately permissive about `scale`: per-model bounds are the editor's
 * and the plugin's business, and a profile may legitimately be edited before
 * a model is chosen. Storage only refuses what no provider could mean — an
 * empty source, or a scale that is not a finite number in a sane global range.
 */
export const ImageLoraSpecSchema = z.object({
  source: z.string().trim().min(1, 'LoRA source is required'),
  scale: z
    .number()
    .finite('LoRA scale must be a finite number')
    .min(0, 'LoRA scale cannot be negative')
    .max(10, 'LoRA scale cannot exceed 10')
    .optional(),
  triggerPhrase: z.string().optional(),
  label: z.string().optional(),
});

export type ImageLoraSpecStored = z.infer<typeof ImageLoraSpecSchema>;

export const ImageProfileSchema = z.object({
  id: UUIDSchema,
  name: z.string(),
  provider: ImageProviderEnum,
  apiKeyId: UUIDSchema.nullable().optional(),
  baseUrl: z.string().nullable().optional(),
  modelName: z.string(),
  parameters: JsonSchema.default({}),
  isDefault: z.boolean().default(false),
  /** Whether this profile is suitable for uncensored/dangerous image content (user must explicitly opt in) */
  isDangerousCompatible: z.boolean().default(false),
  tags: z.array(UUIDSchema).default([]),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type ImageProfile = z.infer<typeof ImageProfileSchema>;

export const ImageProfilesFileSchema = z.object({
  version: z.number().default(1),
  profiles: z.array(ImageProfileSchema).default([]),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type ImageProfilesFile = z.infer<typeof ImageProfilesFileSchema>;

// ============================================================================
// EMBEDDING PROFILES
// ============================================================================

export const EmbeddingProfileSchema = z.object({
  id: UUIDSchema,
  name: z.string(),
  provider: EmbeddingProfileProviderEnum,
  apiKeyId: UUIDSchema.nullable().optional(),
  baseUrl: z.string().nullable().optional(),
  modelName: z.string(),
  /** Embedding dimension size requested from the provider (provider-specific) */
  dimensions: z.number().nullable().optional(),
  /**
   * If set, the raw vector returned by the provider is sliced to this length
   * before normalization. Intended for Matryoshka-trained models (e.g. Qwen3-
   * Embedding) whose first N components are themselves a valid embedding at
   * dimension N. When null, the vector is stored at whatever length the
   * provider returned.
   */
  truncateToDimensions: z.number().int().positive().nullable().optional(),
  /**
   * When true (default), every embedding is L2-normalised before storage so
   * cosine similarity reduces to a dot product. False is reserved for niche
   * cases where downstream code wants raw magnitudes.
   */
  normalizeL2: z.boolean().default(true),
  isDefault: z.boolean().default(false),
  tags: z.array(UUIDSchema).default([]),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type EmbeddingProfile = z.infer<typeof EmbeddingProfileSchema>;

export const EmbeddingProfilesFileSchema = z.object({
  version: z.number().default(1),
  profiles: z.array(EmbeddingProfileSchema).default([]),
  createdAt: TimestampSchema,
  updatedAt: TimestampSchema,
});

export type EmbeddingProfilesFile = z.infer<typeof EmbeddingProfilesFileSchema>;
