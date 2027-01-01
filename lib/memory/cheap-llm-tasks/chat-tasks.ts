/**
 * Chat summarization, title generation, and conversation utility tasks.
 */

import { isOffSceneMentionIntroduction } from '@/lib/services/host-notifications/off-scene-kinds'
import { ESTABLISHED_FACT_TRANSCRIPT_RULE, framedEstablishedFactBody } from '@/lib/chat/established-fact'
import { renderLabelledTranscript, type SpeakerNames } from '@/lib/chat/speaker-names'
import type { LLMMessage } from '@/lib/llm/base'
import { logger } from '@/lib/logger'
import { isLeftOutOfRoomText } from '@/lib/schemas/chat.types'
import { memoryDateStamp } from '@/lib/memory/time'
import { refreshMemoryTimeZone } from '@/lib/memory/time/calendar-refresh'
import type { CheapLLMSelection } from '@/lib/llm/cheap-llm'
import { withoutSupersededSwipes } from '@/lib/chat/swipe-variants'
import { executeCheapLLMTask } from './core-execution'
import { cleanTitle, parseTitleVerdict, type TitleVerdict } from './title-verdict'
import type { ChatMessage, CheapLLMTaskResult } from './types'

/**
 * Help chat title prompt template — practical, descriptive titles for support conversations
 */
const HELP_CHAT_TITLE_PROMPT = `Generate a short, practical title for this help/support conversation.
The title should:
- Be 3-10 words maximum
- Clearly describe what question was asked or what topic was discussed
- Be specific enough that someone scanning a list can find it later (e.g., "Setting up Anthropic API connection" not "Getting started")
- Focus on the user's actual question or problem, not the assistant's personality or style
- Use plain, descriptive language — no literary flair, no metaphors, no poetic phrasing
- If technical, mention the specific feature, setting, or area involved

Respond with only the title, no quotes or additional text.`

/**
 * Help chat title consideration prompt — practical evaluation for help conversations
 */
const HELP_CHAT_TITLE_CONSIDERATION_PROMPT = `You are a help chat title evaluator. You will be given:
1. The current chat title
2. A previous summary or title (if available)
3. Recent messages from the chat

Determine if the chat needs a new title. Consider:
- If the current title is generic (like "Help: [Name]" or "New Chat"), it SHOULD be replaced with a descriptive title about what the user actually asked
- If the title is already descriptive of the question/topic, only suggest a change if the main topic has shifted significantly
- A good help chat title clearly describes the question or topic so someone can find it in a list later
- Titles should be plain and practical — no literary flair, metaphors, or poetic phrasing

Respond with a JSON object:
{
  "needsNewTitle": true/false,
  "reason": "brief explanation",
  "suggestedTitle": "new title if needsNewTitle is true, otherwise null"
}

Keep suggested titles 3-10 words, under 60 characters, plain and descriptive.`

/**
 * Help chat title from summary prompt
 */
const HELP_CHAT_TITLE_FROM_SUMMARY_PROMPT = `Generate a short, practical title for this help/support conversation based on the summary provided.
The title should:
- Be 3-10 words maximum and under 60 characters
- Clearly describe what question was asked or what topic was discussed
- Be specific enough that someone scanning a list can find it later
- Use plain, descriptive language — no literary flair, no metaphors, no poetic phrasing

Respond with only the title, no quotes or additional text.`

/**
 * Chat title prompt template
 */
const CHAT_TITLE_PROMPT = `Generate a literary title for this conversation, like titling a short story.
The title should:
- Be 3-8 words maximum
- Reflect where the conversation ultimately went, not just how it started — weight the later messages more heavily
- Focus on the unique narrative flair, quirky elements, or evocative mood
- Be poetic and distinctive — unless the conversation is really about technical details, in which case mention the kind of technical work being discussed
- Avoid moralistic, ethical, or sterile phrasing — no mentions of consent, boundaries, or lessons
- Unless the conversation is really about one specific character, avoid titling it by character name

The conversation is shown with early messages truncated and recent messages in full. Title based on the overall arc, especially the recent discussion.

Respond with only the title, no quotes or additional text.`

/**
 * Chat title from summary prompt template
 */
const CHAT_TITLE_FROM_SUMMARY_PROMPT = `Generate a literary title for this conversation based on the summary provided, like titling a short story.
The title should:
- Be 3-8 words maximum and under 60 characters
- Focus on the unique narrative flair, quirky elements, or evocative mood
- Be poetic and distinctive — unless the conversation is really about technical details, in which case mention the kind of technical work being discussed
- Avoid moralistic, ethical, or sterile phrasing — no mentions of consent, boundaries, or lessons
- Unless the conversation is really about one specific character, avoid titling it by character name

Respond with only the title, no quotes or additional text.`

/**
 * Prompt for considering whether a chat title should be updated
 */
const CHAT_TITLE_CONSIDERATION_PROMPT = `You are a chat title evaluator. You will be given:
1. The current chat title
2. A previous summary or title (if available)
3. Recent messages from the chat

Determine if the chat needs a new title. Consider:
- If the current title is generic (like "Chat with [Name]" or "New Chat"), it SHOULD be replaced with a literary title based on what the conversation is actually about
- If the title is already descriptive, only suggest a change if the main topic has shifted significantly
- A good title is like titling a short story: it captures the unique narrative flair, quirky elements, or evocative mood in a few words
- Titles should be poetic and distinctive, not moralistic or sterile — avoid mentions of consent, boundaries, or lessons. Exception: if the conversation is really about technical details, the title should mention the kind of technical work being discussed
- Unless the conversation is really about one specific character, avoid titling it by character name

Respond with a JSON object:
{
  "needsNewTitle": true/false,
  "reason": "brief explanation",
  "suggestedTitle": "new title if needsNewTitle is true, otherwise null"
}

Keep suggested titles 3-8 words, under 60 characters, poetic and distinctive (or technically descriptive if the conversation is about technical work).`

/**
 * Strips tool call artifacts from assistant message content so that title
 * generation focuses on the actual conversation, not tool machinery.
 *
 * Handles patterns like:
 * - `[Tool call made]` markers
 * - `[Tool Result: toolName ...]` blocks with embedded JSON
 * - Leading/trailing raw JSON fragments from tool responses
 *
 * @returns Cleaned content, or null if no meaningful conversational text remains
 */
export function stripToolArtifacts(content: string): string | null {
  // Quick exit: if no tool markers or leading JSON, return as-is
  if (
    !content.includes('[Tool') &&
    !content.includes('"toolName"') &&
    !/^\s*[{[\],}]/.test(content)
  ) {
    return content
  }

  let cleaned = content

  // Remove [Tool call made] markers
  cleaned = cleaned.replace(/\[Tool call made\]/g, '')

  // Remove [Tool Result: ...] blocks (tool name + JSON content within brackets)
  cleaned = cleaned.replace(/\[Tool Result:[^\]]*\]/g, '')

  // Filter out lines that look like JSON rather than conversation
  const lines = cleaned.split('\n')
  const conversationalLines = lines.filter(line => {
    const t = line.trim()
    if (!t) return false
    // Skip lines that start with JSON structural characters
    if (/^[{}\[\],:]/.test(t)) return false
    // Skip lines that look like JSON key-value pairs
    if (/^"[^"]*"\s*:/.test(t)) return false
    return true
  })

  cleaned = conversationalLines.join('\n').trim()

  // If very little conversational text remains, skip this message entirely
  if (cleaned.length < 20) {
    return null
  }

  return cleaned
}

/**
 * Extracts only the visible conversational messages (what appears in chat bubbles)
 * from a message-like array. This is the standard filter for any cheap LLM task
 * that judges content (titles, summaries, backgrounds, compression, etc.).
 *
 * Filters:
 * - If `type` field present, skips non-'message' entries (system events, context-summaries)
 * - Skips any role that isn't USER or ASSISTANT (filters TOOL and SYSTEM messages)
 * - Skips the `inform` record (see below)
 * - Applies `stripToolArtifacts()` to assistant messages; skips if null returned
 * - Case-insensitive role matching (handles both 'USER' and 'user')
 *
 * The `inform` record is a Host message documenting an out-of-character passage
 * the operator handed a seat. The passage itself is delivered as its own system
 * block; the record is bookkeeping for the operator and **must never reach a
 * model**. It wears `role: 'ASSISTANT'`, so the role filter alone would let it
 * through — and every task this function feeds (titles, summaries, story
 * backgrounds, context compression) hands its output to a model. Compression is
 * the sharpest case: a folded record comes back as a system block, which is the
 * record reaching the model by the back door, in every turn thereafter.
 *
 * Of a regenerated reply only the newest version is kept.
 *
 * @param messages - Any message-like array (ChatEvents, MessageEvents, etc.)
 * @returns Clean ChatMessage[] with only user/assistant conversational text
 */
export function extractVisibleConversation(
  messages: Array<VisibleConversationCandidate>
): ChatMessage[] {
  const result: ChatMessage[] = []
  for (const m of withoutSupersededSwipes(messages)) {
    const visible = toVisibleConversationMessage(m)
    if (visible) result.push(visible)
  }
  return result
}

/**
 * The conversation as the whole room heard it: {@link extractVisibleConversation}
 * without what is left out of the room's text (`isLeftOutOfRoomText`). For readers
 * whose output every seat meets or that speak for the room (the title, the scene
 * state, the story background): a line meant for one seat — a whisper, a Staff note
 * to one character — is not the room's to know. A line that drew on a file closed to
 * embedding is left out as well, because what they make is embedded further on: the
 * title with the conversation, a kept picture's prompt with the picture.
 */
export function extractRoomConversation(
  messages: Array<VisibleConversationCandidate>
): ChatMessage[] {
  return extractVisibleConversation(
    messages.filter(m => !isLeftOutOfRoomText(m)),
  )
}

/** The fields `toVisibleConversationMessage` reads from any message-like row. */
export type VisibleConversationCandidate = {
  type?: string
  role?: string
  content?: string
  systemKind?: string | null
  systemSender?: string | null
  isEstablishedFact?: boolean | null
  /** Which versions of one line these are; see `lib/chat/swipe-variants.ts`. */
  swipeGroupId?: string | null
  swipeIndex?: number | null
  /** Carried onto the output line so the transcript can name the speaker. */
  participantId?: string | null
  /** Carried with the seat, so the speaker is named by the name in force when the line was spoken. */
  createdAt?: string | null
  /** A label already resolved, for a line no seat said. Carried onto the output line. */
  speaker?: string
  /** A whisper's recipients; read only by {@link extractRoomConversation}. */
  targetParticipantIds?: string[] | null
  /** The line drew on a file closed to embedding; read only by {@link extractRoomConversation}. */
  drewOnClosedFile?: boolean | null
}

/**
 * One row of `extractVisibleConversation`: the clean user/assistant line, or
 * null when the row is not part of the visible conversation. The one rule for
 * what counts — anything that must agree with that function's output row for
 * row (the compression window does) asks this rather than re-deriving it.
 */
export function toVisibleConversationMessage(m: VisibleConversationCandidate): ChatMessage | null {
  // Skip non-message entries (system events, context-summary events, etc.)
  if (m.type !== undefined && m.type !== 'message') return null

  // Record-only: documents a delivery, is not part of the conversation.
  if (m.systemKind === 'inform') return null
  // Record-only too: the Host's "spoken of" card. Folded into a compression
  // summary it would come back into every prompt as system block 3.
  if (isOffSceneMentionIntroduction(m)) return null

  // Skip entries without content (e.g., context-summary events)
  if (!m.content) return null

  // Established facts, framed in the plain voice — always, because this
  // output can return into an opaque character's prompt as system block 3.
  // A machine fact is an input to the scene, so it becomes a user line.
  const framedFact = framedEstablishedFactBody(m, 'plain')
  // A machine fact has no speaker (its participantId, if any, is the Host's
  // business), so it carries none; a seat line keeps its seat.
  if (framedFact !== null) {
    return m.systemSender ? { role: 'user', content: framedFact } : withSeat({ role: 'user', content: framedFact }, m)
  }

  // Only include USER and ASSISTANT roles
  const role = (m.role || '').toUpperCase()
  if (role === 'USER') return withSeat({ role: 'user', content: m.content }, m)
  if (role !== 'ASSISTANT') return null

  const cleaned = stripToolArtifacts(m.content)
  return cleaned ? withSeat({ role: 'assistant', content: cleaned }, m) : null
}

/**
 * Adds the source row's seat to a visible line, and when it was spoken (a line
 * carries the name it was spoken under) — only when it has a seat, so the
 * line's shape is otherwise unchanged. A label the row already has is kept.
 */
function withSeat(line: ChatMessage, m: VisibleConversationCandidate): ChatMessage {
  if (m.speaker) line = { ...line, speaker: m.speaker }
  if (!m.participantId) return line
  return m.createdAt ? { ...line, participantId: m.participantId, createdAt: m.createdAt } : { ...line, participantId: m.participantId }
}

/**
 * Generates or updates a chat title
 *
 * @param messages - Recent chat messages
 * @param existingTitle - Current title (if any)
 * @param selection - The cheap LLM provider selection
 * @param userId - The user ID for API key retrieval
 * @returns A new title for the chat
 */
export async function titleChat(
  messages: ChatMessage[],
  existingTitle: string | undefined,
  selection: CheapLLMSelection,
  userId: string,
  chatId?: string,
  speakerNames: SpeakerNames = new Map()
): Promise<CheapLLMTaskResult<string>> {
  // Use up to 100 messages, weighted toward the end of the conversation.
  // Older messages are truncated aggressively; recent messages get full text:
  // the last 10 get up to 500 chars, older ones 150.
  const capped = messages.slice(-100)
  const conversationText = renderLabelledTranscript(capped, speakerNames, {
    maxChars: (i, total) => (i >= Math.max(0, total - 10) ? 500 : 150),
  })
  logger.debug('[titleChat] Rendered labelled transcript', {
    chatId,
    lines: capped.length,
    namedSeats: speakerNames.size,
  })

  let prompt = CHAT_TITLE_PROMPT
  if (existingTitle) {
    prompt += `\n\nCurrent title: "${existingTitle}"\nUpdate only if the conversation has evolved significantly.`
  }

  const llmMessages: LLMMessage[] = [
    {
      role: 'system',
      content: prompt,
    },
    {
      role: 'user',
      content: conversationText,
    },
  ]

  return executeCheapLLMTask(
    selection,
    llmMessages,
    userId,
    (content: string): string => cleanTitle(content, 50),
    'title-chat',
    chatId
  )
}

/**
 * Generates a title for a help chat — practical, descriptive, not literary
 * Should be called after the first Q&A interchange
 */
export async function titleHelpChat(
  messages: ChatMessage[],
  existingTitle: string | undefined,
  selection: CheapLLMSelection,
  userId: string,
  chatId?: string,
  speakerNames: SpeakerNames = new Map()
): Promise<CheapLLMTaskResult<string>> {
  // For help chats, we use fewer messages since titles should fire early
  const capped = messages.slice(-20)
  const conversationText = renderLabelledTranscript(capped, speakerNames, { maxChars: 500 })
  logger.debug('[titleHelpChat] Rendered labelled transcript', {
    chatId,
    lines: capped.length,
    namedSeats: speakerNames.size,
  })

  let prompt = HELP_CHAT_TITLE_PROMPT
  if (existingTitle && !existingTitle.startsWith('Help:')) {
    prompt += `\n\nCurrent title: "${existingTitle}"\nUpdate only if the conversation topic has shifted significantly.`
  }

  const llmMessages: LLMMessage[] = [
    { role: 'system', content: prompt },
    { role: 'user', content: conversationText },
  ]

  return executeCheapLLMTask(
    selection,
    llmMessages,
    userId,
    (content: string): string => cleanTitle(content),
    'title-chat',
    chatId
  )
}

/**
 * Shared implementation for the two title-consideration tasks. The help-chat
 * and normal-chat twins differ only in the system prompt and the label passed
 * to `parseTitleVerdict` — the message formatting, task type, and verdict
 * parsing are identical.
 */
async function considerTitleUpdateWithPrompt(
  systemPrompt: string,
  parseLabel: string,
  currentTitle: string,
  recentMessages: ChatMessage[],
  existingSummaryOrTitle: string | null,
  selection: CheapLLMSelection,
  userId: string,
  chatId?: string,
  speakerNames: SpeakerNames = new Map()
): Promise<CheapLLMTaskResult<TitleVerdict>> {
  // Format recent messages, truncating long ones
  const conversationText = renderLabelledTranscript(recentMessages, speakerNames, { maxChars: 500 })
  logger.debug('[considerTitleUpdate] Rendered labelled transcript', {
    chatId,
    parseLabel,
    lines: recentMessages.length,
    namedSeats: speakerNames.size,
  })

  const contextInfo = existingSummaryOrTitle
    ? `Previous context: ${existingSummaryOrTitle}`
    : 'No previous context'

  const llmMessages: LLMMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: `Current Title: "${currentTitle}"\n\n${contextInfo}\n\nRecent Messages:\n${conversationText}` },
  ]

  return executeCheapLLMTask(
    selection,
    llmMessages,
    userId,
    (content: string): TitleVerdict => parseTitleVerdict(content, parseLabel, chatId),
    'consider-title-update',
    chatId
  )
}

/**
 * Evaluates whether a help chat needs a new title
 */
export async function considerHelpChatTitleUpdate(
  currentTitle: string,
  recentMessages: ChatMessage[],
  existingSummaryOrTitle: string | null,
  selection: CheapLLMSelection,
  userId: string,
  chatId?: string,
  speakerNames: SpeakerNames = new Map()
): Promise<CheapLLMTaskResult<TitleVerdict>> {
  return considerTitleUpdateWithPrompt(
    HELP_CHAT_TITLE_CONSIDERATION_PROMPT,
    'consider-help-chat-title-update',
    currentTitle,
    recentMessages,
    existingSummaryOrTitle,
    selection,
    userId,
    chatId,
    speakerNames
  )
}

/**
 * Shared implementation for the two title-from-summary tasks. The help-chat
 * and normal-chat twins differ only in the system prompt.
 */
async function generateTitleFromSummaryWithPrompt(
  systemPrompt: string,
  summary: string,
  selection: CheapLLMSelection,
  userId: string,
  chatId?: string
): Promise<CheapLLMTaskResult<string>> {
  const llmMessages: LLMMessage[] = [
    { role: 'system', content: systemPrompt },
    { role: 'user', content: `Summary:\n${summary}` },
  ]

  return executeCheapLLMTask(
    selection,
    llmMessages,
    userId,
    (content: string): string => cleanTitle(content),
    'title-from-summary',
    chatId
  )
}

/**
 * Generates a help chat title from a summary — practical, not literary
 */
export async function generateHelpChatTitleFromSummary(
  summary: string,
  selection: CheapLLMSelection,
  userId: string,
  chatId?: string
): Promise<CheapLLMTaskResult<string>> {
  return generateTitleFromSummaryWithPrompt(
    HELP_CHAT_TITLE_FROM_SUMMARY_PROMPT,
    summary,
    selection,
    userId,
    chatId
  )
}

/**
 * Generates a chat title from a summary
 *
 * @param summary - The conversation summary
 * @param selection - The cheap LLM provider selection
 * @param userId - The user ID for API key retrieval
 * @returns A new title for the chat
 */
export async function generateTitleFromSummary(
  summary: string,
  selection: CheapLLMSelection,
  userId: string,
  chatId?: string
): Promise<CheapLLMTaskResult<string>> {
  return generateTitleFromSummaryWithPrompt(
    CHAT_TITLE_FROM_SUMMARY_PROMPT,
    summary,
    selection,
    userId,
    chatId
  )
}

/**
 * Evaluates whether a chat needs a new title based on recent messages
 * This is a lighter-weight check than full summarization
 *
 * @param currentTitle - The current chat title
 * @param recentMessages - Recent messages (just the new ones since last check)
 * @param existingSummaryOrTitle - Previous summary or title for context
 * @param selection - The cheap LLM provider selection
 * @param userId - The user ID for API key retrieval
 * @returns Whether title needs updating and suggested new title
 */
export async function considerTitleUpdate(
  currentTitle: string,
  recentMessages: ChatMessage[],
  existingSummaryOrTitle: string | null,
  selection: CheapLLMSelection,
  userId: string,
  chatId?: string,
  speakerNames: SpeakerNames = new Map()
): Promise<CheapLLMTaskResult<TitleVerdict>> {
  return considerTitleUpdateWithPrompt(
    CHAT_TITLE_CONSIDERATION_PROMPT,
    'consider-title-update',
    currentTitle,
    recentMessages,
    existingSummaryOrTitle,
    selection,
    userId,
    chatId,
    speakerNames
  )
}

/**
 * Rolling-window fold prompt. The model is told it is *editing* a prior
 * summary by folding in the next batch of turns, with explicit
 * carry-forward / drop / add verbs per section. The carry-forward framing
 * conserves prior content and keeps drift bounded across many folds.
 */
const FOLD_SUMMARY_PROMPT = `You are updating an existing summary of an ongoing roleplay conversation.

The summary tracks five sections:

- Active threads: what is currently in motion. Carry forward anything still unresolved. Drop threads that have closed. Add new ones from the new turns.
- Resolved decisions: things now locked. Carry forward all prior entries — these don't unresolve. Add anything new the characters have committed to.
- Emotional state: where the room is right now, not the journey. Replace the prior Emotional state entirely with the current state.
- Open questions: unanswered things in the air. Drop any the new turns answered. Carry forward the rest. Add new ones.
- Timeline: dated one-liners of specific things that HAPPENED — visits, outings, arrivals, purchases, incidents. Format each line as "- YYYY-MM-DD (narrative: 'in-story time', only if the story runs on its own timeline): what happened, naming place and participants". Dates come from the timestamps on the new turns. APPEND-ONLY: carry forward every prior Timeline line unchanged and add new lines at the bottom. Cap at ~30 lines — when over, merge the OLDEST lines into coarser one-liners (never drop the dates). Standing facts, moods, and decisions do not belong here — only events.

Rewrite the five sections in plain prose (the Timeline as its dated list). Be concise. Don't transcribe — synthesize. Refer to each speaker by the name on their turns. If a turn is labelled only by a role, keep that label; never invent a name for anyone. ${ESTABLISHED_FACT_TRANSCRIPT_RULE} Output only the five sections under their labels; no preamble, no closing remarks.`

export interface FoldSummaryInput {
  /** The previous running summary, or null when this is the first fold. */
  priorSummary: string | null
  /**
   * New conversation turns to fold into the running summary. When a turn
   * carries `createdAt`, its date is rendered inline so the Timeline section
   * can date events from the transcript instead of guessing.
   *
   * `speaker` is the transcript label — a character name, or the `User` /
   * `Character` fallback for a seat that could not be resolved (see
   * `lib/chat/speaker-names.ts`). It is what the rendered transcript shows;
   * `role` stays on the shape for callers that want it, but a bare LLM role
   * never reaches the model, because a model told to summarize in names and
   * given only roles will invent one (bug 161).
   */
  newTurns: Array<ChatMessage & { speaker: string; createdAt?: string | null }>
}

/**
 * Fold a batch of new turns into the running summary. Frames the call as an
 * update task with a four-section structure (Active threads / Resolved
 * decisions / Emotional state / Open questions). Used by the rolling-window
 * summarization cadence in `lib/chat/context-summary.ts`.
 */
export async function foldChatSummary(
  input: FoldSummaryInput,
  selection: CheapLLMSelection,
  userId: string,
  chatId?: string,
): Promise<CheapLLMTaskResult<string>> {
  // Dates on the instance calendar, not the UTC day of the ISO string (#187).
  const timeZone = await refreshMemoryTimeZone()
  const newTurnsText = renderLabelledTranscript(input.newTurns, new Map(), {
    dateStamp: (iso) => memoryDateStamp(iso, { timeZone }),
  })
  logger.debug('[foldChatSummary] Rendered labelled transcript', {
    chatId,
    turns: input.newTurns.length,
    timeZone,
  })

  const priorSummaryBlock = input.priorSummary && input.priorSummary.trim().length > 0
    ? input.priorSummary.trim()
    : '(none — this is the first fold)'

  const userContent = `# Prior summary
${priorSummaryBlock}

# New turns to fold in
${newTurnsText}`

  const llmMessages: LLMMessage[] = [
    { role: 'system', content: FOLD_SUMMARY_PROMPT },
    { role: 'user', content: userContent },
  ]

  return executeCheapLLMTask(
    selection,
    llmMessages,
    userId,
    (content: string): string => content.trim(),
    'fold-chat-summary',
    chatId,
  )
}
