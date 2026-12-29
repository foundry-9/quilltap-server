/**
 * Tool-call message threading — the single source of truth for how a native
 * tool-use turn is re-threaded into the outgoing message slate so a provider
 * can pair its function-calling blocks on the follow-up stream.
 *
 * Both the Salon's `runNativeToolLoop` and the Brahma Console orchestrator build
 * their per-iteration "assistant turn + tool results" the same way through these
 * helpers, so the two agent loops cannot drift apart. The pairing rule:
 *
 *   - When ANY call in the batch carries a provider call ID, attach the full
 *     `toolCalls` array to the assistant turn and emit each result as a native
 *     `tool`-role message keyed by `toolCallId` (OpenAI / Z.AI / Anthropic).
 *   - Otherwise the assistant turn is content-only and each result is framed as
 *     a `[Tool Result: <name>]` user message, so providers that don't thread by
 *     id still see the output inline.
 *
 * Getting this wrong is what made the Brahma Console loop: empty assistant turns
 * plus `tool` messages bound to no call left the model unable to tell it had
 * already run a query, so it re-ran the same one until it burned its turn cap.
 *
 * **No empty turns.** A turn with no words and no call that has an id is left
 * out of the request. Everything a loop adds in the model's own voice is built
 * here, a turn of text alone through {@link buildAssistantTextMessages}; a
 * grep-test fails on an assistant message written anywhere else
 * (`__tests__/unit/lib/services/chat-message/assistant-turn-chokepoint.test.ts`).
 *
 * **Thinking blocks (#548).** A provider that must have its thinking blocks
 * back on the assistant tool-call turn (Anthropic, with thinking on) returns
 * them, opaque, as the response's `thinkingBlocks`. Every tool loop hands
 * the blocks of the response that made the calls to
 * {@link buildAssistantToolCallMessages}, which is the only place the field is
 * put on a message; that message lives only in the loop's in-memory slate, so
 * the field reaches the following requests of the same loop and nothing else.
 * The field is never stored, shown, exported or logged, and a later turn —
 * built from stored rows — never carries it. (The provider's raw response,
 * saved with the reply as before, is separate and may contain the same
 * blocks.) A grep-test fences the field's name
 * (`__tests__/unit/lib/services/chat-message/thinking-blocks-chokepoint.test.ts`).
 */

import { createServiceLogger } from '@/lib/logging/create-logger'
import type { ToolMessage } from './types'

const logger = createServiceLogger('ToolCallThreading')

/**
 * A provider-agnostic outgoing chat message. Structurally a subset of
 * `StreamOptions['messages']` element, so instances are assignable into either
 * loop's message slate.
 */
export interface ThreadedMessage {
  role: string
  content: string
  name?: string
  thoughtSignature?: string
  reasoningContent?: string
  /** The provider's opaque thinking blocks; set only by {@link buildAssistantToolCallMessages}. */
  thinkingBlocks?: unknown[]
  toolCallId?: string
  toolCalls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>
}

/** A tool call as surfaced by `detectToolCallsInResponse`. */
export interface DetectedToolCall {
  name: string
  arguments: Record<string, unknown>
  callId?: string
}

/** What goes back to the provider with an assistant turn, for the requests of one loop only. */
interface TurnContinuationState {
  reasoningContent?: string
  thoughtSignature?: string
}

/**
 * An assistant turn as the messages of a request: one, or none when it has
 * neither words nor calls. A provider may refuse the whole request for an empty
 * message (Gemini, for a turn with no parts), and there is nothing to tell the
 * model in it. Every assistant message a loop adds is written here.
 */
function assistantMessages(
  content: string,
  toolCalls: ThreadedMessage['toolCalls'],
  opts: TurnContinuationState & { thinkingBlocks?: unknown[] } = {},
): ThreadedMessage[] {
  const hasWords = content.trim().length > 0
  if (!hasWords && !toolCalls) {
    logger.debug('Left an assistant turn with no words and no paired call out of the request')
    return []
  }
  return [{
    role: 'assistant',
    content: hasWords ? content : '',
    thoughtSignature: opts.thoughtSignature,
    reasoningContent: opts.reasoningContent,
    // Only beside the calls they belong to: a content-only turn (no call ids)
    // has no tool_use block for them to lead.
    ...(toolCalls && opts.thinkingBlocks && opts.thinkingBlocks.length > 0
      ? { thinkingBlocks: opts.thinkingBlocks }
      : {}),
    name: undefined,
    toolCalls,
  }]
}

/**
 * Build the assistant turn that carries a batch of native tool calls. Attaches
 * the `toolCalls` array only when at least one call has a provider call ID;
 * otherwise the turn is content-only (the results are framed as text by
 * {@link buildToolResultMessages}), and with no prose either there is no
 * message at all. Empty/whitespace prose beside calls collapses to `''`.
 *
 * `reasoningContent`/`thoughtSignature` are forwarded for providers that require
 * them on the tool-use turn (DeepSeek's `reasoning_content`, Google's thought
 * signature). They are request-local continuation state, not durable history —
 * historical turns drop them.
 *
 * `thinkingBlocks` are the provider's opaque thinking blocks from the response
 * that made these calls (Anthropic's signed and redacted blocks), handed back
 * unchanged so the provider can lead the turn with them. Pass the blocks of
 * that response only — never another response's — and only within the loop:
 * the message carrying them is never stored.
 */
export function buildAssistantToolCallMessages(
  toolCalls: DetectedToolCall[],
  currentResponse: string,
  opts?: TurnContinuationState & { thinkingBlocks?: unknown[] },
): ThreadedMessage[] {
  const paired = toolCalls
    .filter((tc) => tc.callId)
    .map((tc) => ({
      id: tc.callId!,
      type: 'function' as const,
      function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
    }))
  return assistantMessages(currentResponse, paired.length > 0 ? paired : undefined, opts)
}

/**
 * Build an assistant turn that is text alone: a reply whose calls are written
 * in it, or one whose calls are not run. No message when it has no words.
 */
export function buildAssistantTextMessages(content: string, opts?: TurnContinuationState): ThreadedMessage[] {
  return assistantMessages(content, undefined, opts)
}

/**
 * Build the per-result messages that follow the assistant tool-call turn. A
 * result with a call ID becomes a native `tool`-role message paired by
 * `toolCallId`; without one it falls back to a `[Tool Result: <name>]` user
 * message. Order is preserved so each result sits right after the turn that
 * requested it.
 */
export function buildToolResultMessages(toolMessages: ToolMessage[]): ThreadedMessage[] {
  return toolMessages.map((tm) =>
    tm.callId
      ? {
          role: 'tool',
          content: tm.content,
          toolCallId: tm.callId,
          name: tm.toolName,
          thoughtSignature: undefined,
          reasoningContent: undefined,
        }
      : {
          role: 'user',
          content: `[Tool Result: ${tm.toolName}]\n${tm.content}`,
          thoughtSignature: undefined,
          reasoningContent: undefined,
          name: undefined,
        },
  )
}
