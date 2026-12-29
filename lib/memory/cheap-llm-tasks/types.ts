/**
 * Shared types for cheap LLM task modules.
 */

import type { ResolvedConciergePolicy } from '@/lib/concierge/resolver'
import type { ConnectionProfile } from '@/lib/schemas/types'
import type { TargetingTags } from '../candidate'
import type { KnownThing } from '@/lib/atlas/image-reference'
import type { SpeakerNames } from '@/lib/chat/speaker-names'

/**
 * A memory as an extractor's parser yields it: the model's part of a
 * `MemoryCandidate` (`lib/memory/candidate.ts`), before the producer adds who
 * holds it, whom it is about and where it came from (`candidateFromDraft`).
 * Extractor prompts set the significance bar internally and only return
 * memories that meet it; there is no "significant: false" path any more.
 */
export interface MemoryDraft {
  /** Full memory content */
  content?: string
  /** Brief 1-sentence summary */
  summary?: string
  /** Free keywords for text-based search (targeting tags are not here) */
  keywords?: string[]
  /** Importance from 0.0 to 1.0 — clamped by the parser, 0.5 when absent (the only default) */
  importance: number
  /**
   * The targeting axes the model emitted, normalised against the closed
   * vocabularies (`normaliseTargeting`). The row stores them in `keywords`;
   * the draft and the candidate carry them apart.
   */
  targeting: TargetingTags
  // ── Episodic spine (validated by the parser; resolved by the processor) ────
  /** 'semantic' (default) or 'episodic' — an EVENT pick emits 'episodic'. */
  kind?: 'semantic' | 'episodic'
  /**
   * When the event happened, as the model phrased it — absolute ("2026-07-14",
   * "July 14th") or relative ("last week"). The processor resolves it against
   * the source turn's timestamp into `occurredAt` server-side; on fictional
   * timelines the phrase itself is preserved as `narrativeTime`.
   */
  when?: string
  /** Proper nouns of the episode: places, people, named things. */
  entities?: string[]
  /** An explicit in-story time stamp (the episode prompt asks for one on fictional timelines). */
  narrativeTime?: string
}

/**
 * Chat message format for summarization tasks
 */
export interface ChatMessage {
  role: 'user' | 'assistant' | 'system'
  content: string
  /**
   * The seat that wrote the line, when the source row had one. Resolved to a
   * name by `renderLabelledTranscript` (`lib/chat/speaker-names.ts`) against
   * the `SpeakerNames` the caller passes; absent, the line is labelled
   * `User` / `Character`.
   */
  participantId?: string | null
  /**
   * When the source row was written. A line carries the name it was spoken
   * under: `renderLabelledTranscript` names the seat by the name in force at
   * this time (a disguise since taken off still labels the lines spoken in
   * it). Absent, the seat's name now.
   */
  createdAt?: string | null
  /** A transcript label the caller already resolved; wins over `participantId`. */
  speaker?: string
}

/**
 * Attachment metadata for description task
 */
export interface Attachment {
  id: string
  filename: string
  mimeType: string
  /** Base64 encoded data */
  data?: string
}

/** What the executor knows of an answer beyond its text, handed to the task's parser. */
export interface AnswerNotes {
  /**
   * The body is empty and the provider said why: it refused. Without this an
   * empty body is no answer at all, which a parser may have to tell apart.
   */
  refused?: boolean
}

/**
 * Result of a cheap LLM task
 */
export interface CheapLLMTaskResult<T> {
  success: boolean
  result?: T
  error?: string
  /**
   * True when the failure was a timeout rather than an answer — our own
   * deadline, or the provider abandoning the socket on the budget we handed
   * it — and every retry the task had was spent.
   *
   * The distinction is what separates "the model produced a disappointing
   * answer" from "this pass never happened". A caller that swallows the second
   * reports a clean finish over work that is permanently lost, which is how
   * 81 timed-out passes in 60 hours left every background job in the window
   * marked COMPLETED (bug 107). Jobs whose whole purpose is the lost pass
   * should surface it — see `throwIfLostToTimeout`.
   */
  timedOut?: boolean
  /**
   * True when a route of the failed task (the first, the uncensored one after
   * it, or a stand-in) answered with an empty body, and none of them stated a
   * refusal: no answer was given, even when another route then failed with an
   * error. Never set beside `timedOut`. Memory extraction does not count such a
   * stretch as read.
   */
  unanswered?: boolean
  /** Token usage for cost tracking */
  usage?: {
    promptTokens: number
    completionTokens: number
    totalTokens: number
  }
}

/**
 * Options for uncensored provider fallback when empty responses are detected
 * Only used when the Concierge policy allows failover and an uncensored text profile is configured
 */
export interface UncensoredFallbackOptions {
  conciergePolicy: ResolvedConciergePolicy
  availableProfiles: ConnectionProfile[]
  isDangerousChat?: boolean
}

/**
 * Expansion context for image prompt crafting
 */
export interface ImagePromptExpansionContext {
  /** Original prompt with placeholders */
  originalPrompt: string
  /** Placeholder data with all available description tiers */
  placeholders: Array<{
    placeholder: string
    name: string
    /** Gender derived from pronouns: 'male', 'female', or undefined */
    gender?: string
    /**
     * True when the character has no humanoid body. The crafter then never
     * gives it a head, face, shoulders or limbs; `gender` is left unset.
     */
    nonHumanoid?: boolean
    tiers: {
      short?: string
      medium?: string
      long?: string
      complete?: string
    }
    clothing?: Array<{
      name: string
      usageContext?: string | null
      description?: string | null
    }>
  }>
  /** Target maximum length */
  targetLength: number
  /** Target provider (for context) */
  provider: string
  /**
   * Style trigger phrase to incorporate into the prompt.
   * When a style/LoRA is selected that has a trigger phrase,
   * the LLM should naturally incorporate this phrase into the prompt.
   */
  styleTriggerPhrase?: string
  /**
   * Name of the selected style (for context in the prompt crafting)
   */
  styleName?: string
  /** General/scene aesthetic (from `lantern-aesthetics.md`), resolved project-over-global. */
  sceneAesthetic?: string | null
  /** People/outfit aesthetic (from `aurora-aesthetics.md`), resolved project-over-global. */
  characterAesthetic?: string | null
  /** The Ariel Clause: mandatory per-character depiction guidelines (never dropped). */
  depictionGuidelines?: Array<{ characterName: string; content: string }> | null
  /**
   * Atlas things the prompt names, with what they look like
   * (`lib/atlas/image-reference.ts`). Absent or empty: the request is as it
   * always was.
   */
  knownThings?: KnownThing[] | null
}

/**
 * Input for scene context derivation
 */
export interface DeriveSceneContextInput {
  /** Chat title for basic context */
  chatTitle: string
  /** Existing context summary if available */
  contextSummary?: string | null
  /** Recent messages from the chat */
  recentMessages: ChatMessage[]
  /** Names of characters in the chat */
  characterNames: string[]
  /** participantId → name for labelling `recentMessages` (`loadSpeakerNames`); absent, lines read `User` / `Character`. */
  speakerNames?: SpeakerNames
}

/**
 * Input for scene state tracking
 */
export interface SceneStateInput {
  /** Previous scene state JSON (null for first turn) */
  previousSceneState: Record<string, unknown> | null
  /** Character baseline data (defaults only — conversation overrides these) */
  characters: Array<{
    characterId: string
    characterName: string
    physicalDescription: string
    clothingDescription: string
    scenario?: string
    /**
     * True when the character has no humanoid body. The tracker is told so
     * on its own line; the direction is never baked into `physicalDescription`
     * (the image side adds it once, from the character's own flag).
     */
    nonHumanoid?: boolean
  }>
  /** Messages since last scene state update (or all messages for first turn) */
  recentMessages: ChatMessage[]
  /** Current message count for tracking */
  messageCount: number
  /** Chat-level scenario/system prompt that establishes the opening scene */
  chatScenario?: string
  /** participantId → name for labelling `recentMessages` (`loadSpeakerNames`); absent, lines read `User` / `Character`. */
  speakerNames?: SpeakerNames
}

/**
 * Context for story background prompt crafting
 */
export interface StoryBackgroundPromptContext {
  /** Scene context from chat title or summary */
  sceneContext: string
  /** Characters to include in the scene */
  characters: Array<{
    name: string
    description: string
  }>
  /** Target image provider for length constraints */
  provider: string
  /** General/scene aesthetic (from `lantern-aesthetics.md`), resolved project-over-global. */
  sceneAesthetic?: string | null
  /** People/outfit aesthetic (from `aurora-aesthetics.md`), resolved project-over-global. */
  characterAesthetic?: string | null
  /** The Ariel Clause: mandatory per-character depiction guidelines (never dropped). */
  depictionGuidelines?: Array<{ characterName: string; content: string }> | null
  /**
   * True when the crafted prompt is bound for a Concierge uncensored image
   * provider — a dangerous-marked chat with one configured, or a post-hoc
   * moderation reroute onto one. Swaps the crafter's intimacy guidance from
   * cinematic concealment to a candid depiction. Defaults to false: a prompt
   * headed for a moderated provider still gets the concealment treatment.
   */
  uncensoredImageTarget?: boolean
  /**
   * Atlas things named in the scene, the scenario or the recent conversation,
   * with what they look like — a reference the crafter uses only if the thing
   * is in the picture (`lib/atlas/image-reference.ts`). Rides this object, so
   * a retry or re-craft carries it. Absent or empty: the request is unchanged.
   */
  knownThings?: KnownThing[] | null
  /**
   * The user's instructions for a scene picture (the Generate Image dialog's
   * "Use the scene", #594). Present: the crafter writes the picture the brief
   * asks for — its subject, framing and composition govern — and takes the
   * people, what they wear and the place from the scene. Absent: an
   * atmospheric story background, exactly as before.
   */
  brief?: string | null
  /** With `brief`: the figures it names by `{{placeholder}}`, each of whom must appear. */
  briefFigures?: string[] | null
}

/**
 * Result of compressing conversation context or system prompt
 */
export interface CompressionResult {
  /** The compressed text */
  compressedText: string
  /** Approximate token count of original */
  originalTokens: number
  /** Approximate token count of compressed output */
  compressedTokens: number
}

/**
 * Result of resolving a single character's appearance from context
 */
export interface AppearanceResolutionItem {
  characterId: string
  /** What the character is currently wearing */
  clothingDescription: string
  /** How clothing was determined */
  clothingSource: 'narrative' | 'stored' | 'default'
}

/**
 * Input describing a character's available appearances
 */
export interface CharacterAppearanceInput {
  characterId: string
  characterName: string
  /**
   * True when the character has no humanoid body; the resolver is told so
   * and must not write clothing onto body parts it lacks.
   */
  nonHumanoid?: boolean
  /** The character's one physical description, or null when they have none. */
  physicalDescription: {
    shortPrompt?: string | null
    mediumPrompt?: string | null
  } | null
  /** Equipped wardrobe items (from the wardrobe system) */
  equippedWardrobeItems?: Array<{
    slot: string        // 'top', 'bottom', 'footwear', 'accessories', 'hair'
    title: string
    description?: string | null
    /** Plain-text image cue; preferred over `title` in image prompts. */
    imagePrompt?: string | null
  }>
}

/**
 * How the Concierge's appearance pass treats an explicit appearance bound for a
 * moderated image provider. `redress` swaps explicit states for neutral
 * clothing — for callers with no concealment guidance downstream. `conceal`
 * keeps the character's state honest and flags an undressed one, for the
 * story-background crafter, whose concealed guidance drapes them instead.
 */
export type AppearanceSanitizeMode = 'redress' | 'conceal'

/**
 * One character's appearance after the Concierge's sanitization pass
 */
export interface SanitizedAppearance {
  characterId: string
  appearanceText: string
  /** `conceal` mode only: the character is undressed in this scene */
  undressed?: boolean
}
