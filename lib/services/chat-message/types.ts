/**
 * Chat Message Service Types
 *
 * Shared interfaces for the chat message service layer.
 */

import type { StorytellerBidCallOutcome, StorytellerBidRequest, StorytellerTurnContext } from '@/lib/storyteller/types'
import type { Character, ConnectionProfile } from '@/lib/schemas/types'
import type { BuiltContext } from '@/lib/chat/context-manager'
import type { FallbackResult } from '@/lib/chat/file-attachment-fallback'
import type { ToolExecutionContext } from '@/lib/chat/tool-executor'
import type { CheapLLMSelection } from '@/lib/llm/cheap-llm'
import type { ContextCompressionSettings } from '@/lib/schemas/settings.types'
import type { ResolvedConciergePolicy } from '@/lib/concierge/resolver'
import type { SeatConversation } from './context-builder.service'
import type { RouteAttempt, RouteAttemptVia } from '@/lib/schemas/chat.types'
import type { InstanceSettings } from '@/lib/instance-settings'

/**
 * Pending tool result from user-initiated tool calls (shown in composer before sending)
 */
export interface PendingToolResultInput {
  tool: string
  success: boolean
  result: string
  prompt: string
  arguments: Record<string, unknown>
  createdAt: string
}

/**
 * Options for sending a message
 */
export interface SendMessageOptions {
  /** User message content (undefined in continue mode) */
  content?: string
  /** File IDs attached to the message */
  fileIds?: string[]
  /** Continue mode (nudge) - trigger character response without user message */
  continueMode?: boolean
  /** Specific participant to respond (for multi-character continue mode) */
  respondingParticipantId?: string
  /**
   * Nudge flag: the human explicitly summoned this specific character to speak
   * (Nudge button / queue). Distinct from an algorithm-picked chained turn.
   * When true, the "nothing to add" skip option is withheld — you don't offer
   * a pass to a voice the operator just called on.
   */
  nudge?: boolean
  /**
   * Open the chat (continue mode only): run its opening — the Green Room's
   * dressing and packing, the staff's posts — narrated on this stream with
   * `greenRoom` frames, ending with the greeting as a turn. A chat already
   * opened gets an empty, closed stream. See `lib/chat/opening/run.ts`.
   */
  opening?: boolean
  /**
   * What this turn is for. `'opening'`: the chat's first line — the Core
   * whisper is offered (as it is not on a plain continue), the skip option is
   * withheld, an ephemeral opening note trails the context, and a character
   * with a scripted `firstMessage` posts it instead of calling the model. Set
   * only by the opening; never on the wire.
   */
  purpose?: 'opening'
  /**
   * How a chained turn's speaker was chosen: `queue` (popped from the manual
   * turn queue — treated as summoned) or `algorithm` (weighted rotation — the
   * skip option is offered). Threaded from the turn orchestrator into chained
   * `processMessage` calls; undefined on the initial (non-chained) turn.
   */
  chainSelectionReason?: 'queue' | 'algorithm'
  /**
   * The user-controlled participant the human is "Speaking As" for this turn.
   * When several characters are user-controlled, this decides who a typed
   * message is attributed to (storage + LLM context). Falls back to the
   * persisted `chat.activeTypingParticipantId`, then the first user participant.
   */
  speakingAsParticipantId?: string | null
  /** Pending tool results to be saved as TOOL messages before the user message */
  pendingToolResults?: PendingToolResultInput[]
  /** Target participant IDs for whisper messages (null = visible to all) */
  targetParticipantIds?: string[] | null
  /** Post the operator's line as established fact (Deus Ex Machina); public only. */
  isEstablishedFact?: boolean
  /** Browser User-Agent string from the originating request (scrubbed of Electron/Quilltap tokens) */
  browserUserAgent?: string
  /**
   * Autonomous-room turn flag: when true, the turn-chain pause threshold for
   * all-LLM chats (shouldPauseForAllLLM) is bypassed so the loop continues
   * indefinitely until budget caps or stop conditions fire. Set by the
   * autonomous-room turn handler in `lib/background-jobs/handlers/autonomous-room-turn.ts`.
   */
  neverPauseForUser?: boolean
  /**
   * Autonomous-room turn flag: when true, automatic image pipelines (the
   * Lantern story-background trigger and the wardrobe-driven avatar refresh)
   * are skipped for this turn. Character-invoked image-generation tool calls
   * are unaffected. Set by the autonomous-room turn handler.
   */
  suppressAutomaticImages?: boolean
  /**
   * Autonomous-room turn flag: when true, `executeTurnChain` returns
   * immediately after the initial turn instead of looping to depth-20. The
   * caller (currently the autonomous-room handler) is responsible for
   * enqueueing the next turn as a separate job — that's what gives us:
   *
   *   1. Per-turn flush of buffered writes from the forked job child, so the
   *      next turn's speaker selection sees the messages just written. Without
   *      this, `shouldChainNext` re-reads stale chat history (writes are
   *      buffered in AsyncLocalStorage until job end) and re-picks the same
   *      character every iteration — producing 20× "Friday → Friday → Friday"
   *      chains where Amy is never seen as having spoken.
   *   2. Per-turn budget enforcement. The autonomous-room handler's pre-turn
   *      budget check only fires between jobs, so a 20-deep chain can blow
   *      through caps before anyone notices.
   *
   * Set by `lib/background-jobs/handlers/autonomous-room-turn.ts`. An
   * operator whisper also runs single-turn, decided inside `handleSendMessage`
   * (`isOperatorWhisperSend`) rather than through this field (bug 258).
   */
  singleTurn?: boolean
  /**
   * Autonomous-room turn budget cap (tokens): the maximum context budget this
   * turn may consume, derived from the room's per-run token budget sliced
   * across the turns it should still span (`remaining / turnsLeft`). When set,
   * the context-manager clamps its model-derived `maxAvailable` down to this
   * value before computing the history/memory fold targets, so a token-budgeted
   * room paces itself across a run instead of spending most of the budget on a
   * single oversized turn. Undefined for non-autonomous turns and for rooms
   * without a token budget (`budgetMaxTokens == null`) → unchanged behavior.
   * Set by the autonomous-room turn handler.
   */
  autonomousContextCap?: number
  /**
   * Storyteller: build a BID for `respondingParticipantId` instead of a turn —
   * the same context a turn would see, the bid section appended, one call with
   * tools offered but none callable, and nothing saved or streamed. Always run
   * inside a dry scope (`runStorytellerBid`). Continue mode only.
   */
  storytellerBid?: StorytellerBidRequest
  /**
   * Storyteller: this continue-mode turn carries out a chosen bid — its tier
   * is the turn's effect ceiling, its plan rides as a trailing section, and
   * the bid is stored on the reply.
   */
  storyteller?: StorytellerTurnContext
}

/**
 * File attachment with loaded data
 */
export interface AttachedFile {
  id: string
  filepath: string
  filename: string
  mimeType: string
  size: number
}

/**
 * Why a reply's calls cannot be trusted: it reached the output-token limit, the
 * provider's content filter ended it, or it ended partway through a call and
 * the provider never said why (#1091).
 */
export type ToolCallCutOff = 'output-limit' | 'refused' | 'no-finish-reason'

/**
 * Tool message saved to the chat
 */
export interface ToolMessage {
  toolName: string
  success: boolean
  content: string
  arguments?: Record<string, unknown>
  /** Provider-assigned call ID for native tool result formatting */
  callId?: string
  /**
   * Why the call was answered without being run: its reply was cut off, its
   * arguments were not valid JSON, or a Stop came before it began. Read by
   * `dropRejectionsOfSilentTurn` and `stopLeftCallsUnrun`; not saved.
   */
  rejected?: ToolCallCutOff | 'unreadable' | 'stopped'
  /**
   * Character offset into the assistant turn's prose at which this tool call
   * fired — i.e. the length of the accumulated response text emitted before
   * the model paused to call the tool. Lets the Salon UI splice the tool block
   * back into the prose at the point it was invoked instead of dumping every
   * call at the bottom of the bubble. Captured in the tool loops against the
   * running `streaming.fullResponse`, then re-based into final stored-content
   * coordinates by the finalizer. Undefined when the position can't be tracked
   * (e.g. agent-mode `submit_final_response` overwrites the whole response).
   */
  anchorOffset?: number
  /**
   * Turn-monotonic sequence number, shared with reasoning segments, that
   * disambiguates ordering when a tool call and a reasoning block land at the
   * same `anchorOffset` (e.g. Anthropic interleaved thinking: thinking → tool →
   * thinking, all before the first prose). The renderer sorts anchored items by
   * `(anchorOffset, seq)` so they appear in true emission order. Undefined on
   * legacy rows, in which case the renderer falls back to array order.
   */
  seq?: number
  /**
   * The pictures this one call made or attached. Its saved row carries these,
   * and only these, as attachments, and each picture is filed under that row.
   * Absent when the call brought none. `saveToolMessages` has no other way to
   * tell whose a picture is, so whoever builds a picture call's message must
   * set it.
   */
  imageIds?: string[]
  metadata?: {
    provider?: string
    model?: string
    expandedPrompt?: string
    /** generate_image: the Concierge's call sheet when a provider refused on the way. */
    routeTrail?: RouteAttempt[]
    /** generate_image: how many of the call's pictures were lost; `content` says so. */
    failedPictures?: number
  }
}

/**
 * One captured reasoning / chain-of-thought block, positioned in the assistant
 * turn's prose the same way tool calls are (see `ToolMessage.anchorOffset`).
 * `content` is the raw reasoning text for this block; `anchorOffset` is the
 * length of the accumulated prose emitted before the block fired; `seq` is the
 * turn-monotonic counter shared with tool anchors for stable interleaving.
 *
 * IMPORTANT: reasoning segments are DISPLAY-ONLY. They are persisted solely so
 * the Salon can show the model's thinking; they are never re-fed to any model
 * as history, summary, or memory. The only place reasoning re-enters a provider
 * request is the in-turn tool round-trip, which uses the in-memory flat
 * `reasoningContent`, never these stored segments.
 */
export interface ReasoningSegment {
  anchorOffset: number
  content: string
  seq: number
}

/**
 * Generated image metadata
 */
export interface GeneratedImage {
  id: string
  filename: string
  filepath: string
  mimeType: string
  size: number
  width?: number
  height?: number
  sha256?: string
}

/**
 * Result of processing tool calls
 */
export interface ToolProcessingResult {
  toolMessages: ToolMessage[]
  generatedImagePaths: GeneratedImage[]
}

/**
 * Streaming result data
 */
export interface StreamingResult {
  fullResponse: string
  usage: { promptTokens?: number; completionTokens?: number; totalTokens?: number } | null
  cacheUsage: { cacheCreationInputTokens?: number; cacheReadInputTokens?: number } | null
  attachmentResults: { sent: string[]; failed: { id: string; error: string }[] } | null
  rawResponse: unknown
  thoughtSignature?: string
  /**
   * Reasoning / chain-of-thought content captured from the stream (DeepSeek
   * `reasoning_content`, etc.). Carried through the in-turn native-tool loop
   * so providers that require it on tool-call round-trips don't 400 on the
   * next request.
   */
  reasoningContent?: string
  /**
   * Positioned reasoning blocks for DISPLAY ONLY (see {@link ReasoningSegment}).
   * Persisted on the assistant message so the Salon can splice thinking into
   * the prose; never re-fed to any model.
   */
  reasoningSegments?: ReasoningSegment[]
}

/**
 * Next speaker information for multi-character chats
 */
export interface NextSpeakerInfo {
  nextSpeakerId: string | null
  reason: string
  cycleComplete: boolean
  isUsersTurn: boolean
}

/**
 * Result returned by the core message processor for chain orchestration
 */
export interface ProcessMessageResult {
  /** Whether the chat has multiple characters */
  isMultiCharacter: boolean
  /** Whether the response had content (non-empty) */
  hasContent: boolean
  /** The assistant message ID (if content was generated) */
  messageId: string | null
  /** User participant ID for turn calculations */
  userParticipantId: string | null
  /** Whether the chat is paused. A turn that ran asks it as it closes (`readPauseNow`). */
  isPaused: boolean
  /**
   * "Nothing to add" turn-skipping: the character passed this turn (posted a
   * Host turn-pass record, persisted no reply). The chain continuation treats
   * this like a content turn — it advances the rotation rather than stopping.
   */
  skipped?: boolean
  /** Participant ID of the character who passed (set when `skipped` is true). */
  skippedParticipantId?: string | null
  /**
   * Raised hand: the character yielded the floor to the operator (a Host
   * turn-yield record was posted, with or without a reply of its own). The
   * chain stops here so the operator speaks next; the chat is not paused.
   */
  yielded?: boolean
  /**
   * This character's turn (a spoken line or a pass) completed the cycle: every
   * present seat has now spoken or passed once. Turns mode ends its chain here
   * (`executeTurnChain`). Judged before the turn was recorded, because a wrap
   * resets the persisted cycle list.
   */
  closedCycle?: boolean
  /**
   * Storyteller: an operator post was recorded and a round should open (or,
   * with `carina`, the post was an `@Name:` query and no round opens).
   */
  storytellerHold?: { triggerMessageId: string | null; carina: boolean }
  /** Storyteller: the outcome of a bid build (`options.storytellerBid`). */
  bid?: StorytellerBidCallOutcome
  /** The turn's memory extraction was queued when this line was saved: it closed the turn. */
  memoryExtractionQueued?: boolean
  /** Scene tracking context for the orchestrator to trigger after chain completion */
  sceneTrackingContext?: {
    connectionProfile: ConnectionProfile
    memoryChatSettings: import('./memory-trigger.service').MemoryChatSettings
    characterIds: string[]
  }
}

/**
 * Resolved Concierge policy and danger flags for a message send.
 */
export interface DangerResolutionResult {
  conciergePolicy: ResolvedConciergePolicy
  dangerFlags?: import('@/lib/schemas/chat.types').DangerFlag[]
  /**
   * The turn went the Unmoderated chat's direct route to the uncensored desk.
   * Such a turn carries no per-message flags, but its content is treated as
   * dangerous by the failover service exactly as flagged content is.
   */
  routedDirect: boolean
  effectiveProfile: ConnectionProfile
  effectiveApiKey: string
}

/**
 * Mutable streaming state threaded through the message processing pipeline.
 * Passed by reference to sub-services (failover, finalizer) which mutate it directly,
 * eliminating large destructure/reassign patterns.
 */
/** How a turn's tools travel for one profile: natively, or as a text protocol. */
export type TurnToolMode = 'native' | 'simple-json' | 'text-block'

/**
 * The tool half of a call, formatted for one connection profile. A substitute
 * is often on another provider, so the primary's provider-formatted array is
 * wrong for it (#181); `TurnToolSlate.formatToolsFor` builds this per profile.
 */
export interface ProfileToolFormat {
  /** Tools sent natively beside the messages (empty under a text protocol). */
  actualTools: unknown[]
  resolvedToolMode: TurnToolMode
  /** The model calls tools through a text protocol rather than natively. */
  useTextBlockTools: boolean
  useNativeWebSearch: boolean
  /** Provider stop sequences (simple-json only). */
  stopSequences: string[] | undefined
}

/** Formats the turn's tools for one profile. */
export type FormatToolsFor = (profile: ConnectionProfile) => Promise<ProfileToolFormat>

/** One message in a provider call, as the turn assembles it. */
export interface TurnCallMessage {
  role: string
  content: string
  attachments?: unknown[]
  name?: string
  thoughtSignature?: string
  reasoningContent?: string
  toolCallId?: string
  toolCalls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>
  cacheControl?: { type: 'ephemeral' }
}

/**
 * Everything about a call that depends on which profile is being called.
 * Written onto `StreamingState.effectiveCall` by `callSubstitute` when a
 * stand-in answers, so the tool loops continue on the stand-in's own shape.
 */
export interface EffectiveCall {
  /** The message array, image-budgeted for this profile. */
  messages: TurnCallMessage[]
  tools: unknown[]
  toolMode: TurnToolMode
  useNativeWebSearch: boolean
  modelParams: Record<string, unknown>
  stop?: string[]
}

export interface StreamingState {
  fullResponse: string
  effectiveProfile: ConnectionProfile
  effectiveApiKey: string
  /** Summed over every model call of the turn; written only by `addCallUsage`, as is `cacheUsage`. */
  usage: { promptTokens?: number; completionTokens?: number; totalTokens?: number } | null
  cacheUsage: { cacheCreationInputTokens?: number; cacheReadInputTokens?: number } | null
  attachmentResults: { sent: string[]; failed: { id: string; error: string }[] } | null
  rawResponse: unknown
  thoughtSignature?: string
  /** Reasoning / chain-of-thought content (DeepSeek thinking mode, etc.). */
  reasoningContent?: string
  /**
   * The thinking blocks of the response in `rawResponse`, opaque (Anthropic's
   * signed and redacted blocks, #548). Written beside `rawResponse` from every
   * final chunk — never carried over from an earlier response — and read only
   * by the native tool loop, which hands them back on the assistant tool-call
   * turn through `buildAssistantToolCallMessages`. Never persisted: the
   * finalizer and the partial preserver do not read it.
   */
  thinkingBlocks?: unknown[]
  /**
   * Positioned reasoning blocks accumulated during the turn, for DISPLAY ONLY
   * (see {@link ReasoningSegment}). Built by the streaming helper as reasoning
   * runs close at prose-resume / tool-call / done boundaries.
   */
  reasoningSegments?: ReasoningSegment[]
  /**
   * How many characters of the cumulative `reasoningContent` have already been
   * flushed into a `reasoningSegments` entry. The un-flushed buffer for the next
   * segment is `reasoningContent.slice(reasoningFlushedLen)`.
   */
  reasoningFlushedLen?: number
  /**
   * Turn-monotonic counter handed out to both reasoning segments and tool
   * anchors so same-offset items keep their true emission order.
   */
  nextTurnSeq?: number
  hasStartedStreaming: boolean
  /**
   * Every attempt for this turn that did NOT answer, in the order tried.
   * Written only by `route-trail.ts` — never push here directly.
   */
  routeFailures: RouteAttempt[]
  /**
   * How `effectiveProfile` came to hold the turn. Set beside every
   * `effectiveProfile` swap (via `setRouteVia`) so the composed trail labels
   * the answering row honestly. Initialised to 'primary' — or 'concierge' when
   * the Concierge's pre-call reroute installed the profile before anything was
   * tried.
   */
  routeVia: RouteAttemptVia
  /**
   * The call shape of the profile now holding the turn, when a substitute
   * answered (`callSubstitute`). Absent means the turn is still on its
   * primary's shape. The tool loops read their tools, messages and params
   * from here before the slate.
   */
  effectiveCall?: EffectiveCall
}

/**
 * Compression-related context for message finalization.
 */
export interface CompressionContext {
  /** The conversation as the responding seat reads it, before this turn (`buildMessageContext`). */
  seatConversation: SeatConversation
  content: string
  builtContext: BuiltContext
  compressionEnabled: boolean
  cheapLLMSelection: CheapLLMSelection | null
  contextCompressionSettings: ContextCompressionSettings
  allProfiles: ConnectionProfile[]
}

/**
 * Background trigger context for memory, danger classification, and scene tracking.
 */
export interface TriggerContext {
  conciergePolicy: ResolvedConciergePolicy
  chatSettings: InstanceSettings | null
  participantCharacters: Map<string, Character>
  resolvedIdentity: { name: string; description: string; characterId?: string | null }
  userCharacterId?: string
}

/**
 * SSE event: A chained turn is starting for a new character
 */
export interface TurnStartEvent {
  turnStart: true
  participantId: string
  characterName: string
  chainDepth: number
}

/**
 * SSE event: A chained turn completed for a character
 */
export interface TurnCompleteEvent {
  turnComplete: true
  participantId: string
  messageId: string
  chainDepth: number
}

/**
 * SSE event: The chain of turns has finished
 */
export interface ChainCompleteEvent {
  chainComplete: true
  reason: 'user_turn' | 'paused' | 'max_depth' | 'max_time' | 'error' | 'no_next_speaker' | 'cycle_complete'
  nextSpeakerId: string | null
  chainDepth: number
}

/**
 * Data sent to the client via SSE stream
 */
export interface StreamChunkData {
  content?: string
  /**
   * Cumulative reasoning / chain-of-thought text so far this turn (DISPLAY
   * ONLY). Sent live so the Salon can show the model thinking before/while it
   * answers. The client replaces (not appends) its buffer with each value.
   */
  reasoning?: string
  done?: boolean
  messageId?: string | null
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number } | null
  cacheUsage?: { cacheCreationInputTokens?: number; cacheReadInputTokens?: number } | null
  attachmentResults?: { sent: string[]; failed: { id: string; error: string }[] } | null
  toolsExecuted?: boolean
  toolsDetected?: number
  toolNames?: string[]
  toolArguments?: Record<string, unknown>[]
  toolResult?: {
    index: number
    name: string
    success: boolean
    result: unknown
  }
  turn?: NextSpeakerInfo
  emptyResponse?: boolean
  emptyResponseReason?: string
  error?: string
  errorType?: string
  details?: string
  fileProcessing?: Array<{
    filename: string
    type: string
    usedImageDescriptionLLM: boolean
    error?: string
  }>
  turnStart?: TurnStartEvent
  turnComplete?: TurnCompleteEvent
  chainComplete?: ChainCompleteEvent
}

/**
 * Context for tool execution within a message
 */
export type { ToolExecutionContext }

/**
 * Built context from context manager
 */
export type { BuiltContext }

/**
 * Fallback result from file attachment processing
 */
export type { FallbackResult }

/**
 * Recovery context and result types
 */
export type { RecoveryContext, RecoveryResult } from './recovery.service'
