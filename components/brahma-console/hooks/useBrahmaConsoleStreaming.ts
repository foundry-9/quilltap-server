'use client'

/**
 * useBrahmaConsoleStreaming
 *
 * Server-Sent Events streaming for Brahma Console (and Calliope) messages. A
 * single, character-less frame stream (`lib/chat/stream-frames.ts`): content
 * chunks, live reasoning ("thinking") chunks, tool calls, a tool-execution
 * status indicator, a `done` frame, and errors. No turn/chain/navigation
 * frames (those belong to the multi-character Help Chat loop).
 */

import { useState, useCallback, useRef, useEffect } from 'react'
import {
  applyToolCallFrame,
  EMPTY_AGENT_TOOL_CALL_STATE,
  readFrameStream,
  type AgentStreamToolCall,
  type AgentToolCallState,
} from '@/components/agent-stream/parse-agent-stream'
import { errorSentence } from '@/lib/api/contract/errors'
import { getErrorMessage } from '@/lib/error-utils'

/**
 * A tool call observed live on the stream this turn. Accumulates across the
 * whole agent run (not reset per turn) so the operator watches each query land;
 * cleared when the turn settles and the persisted transcript reloads.
 */
export type StreamingToolCall = AgentStreamToolCall

/**
 * Where a tool batch landed in the run: how much of the cumulative reasoning
 * chain had streamed when it was detected, and the index of its first call in
 * `streamingToolCalls`. Lets the transcript interleave thinking with the SQL
 * cards it led to instead of stacking all thinking above all cards.
 */
export interface StreamingToolBatchMark {
  reasoningLength: number
  toolIndex: number
}

interface StreamingState {
  isStreaming: boolean
  isExecutingTools: boolean
  streamingContent: string
  /** Cumulative reasoning ("thinking") so far this turn — DISPLAY ONLY. The
   *  server sends the full chain on each chunk, so this is replaced, not
   *  appended. */
  streamingReasoning: string
  /** Tool calls observed live this turn (chiefly run_sql), in emission order. */
  streamingToolCalls: StreamingToolCall[]
  /** One mark per tool batch, in order (see StreamingToolBatchMark). */
  streamingToolBatchMarks: StreamingToolBatchMark[]
  error: string | null
}

interface UseBrahmaConsoleStreamingOptions {
  chatId: string | null
  onMessageComplete?: (messageId: string) => void
  /**
   * The console's collection route; messages are posted to
   * `${apiBase}/${chatId}/messages` (default: the Brahma Console's). Calliope
   * passes `/api/v1/calliope` — the same engine, the same frames.
   */
  apiBase?: string
}

/** Extras for one Send (Calliope's picture gate, #657). */
export interface ConsoleSendExtras {
  /** More fields for the request body. */
  body?: Record<string, unknown>
  /** Heard once the server has taken the message (the stream has opened). */
  onAccepted?: () => void
  /**
   * Heard when the server refuses the message. Return true to take the
   * refusal as handled: no error is shown and the hook goes idle.
   */
  onRefused?: (status: number, body: unknown) => boolean
}

export function useBrahmaConsoleStreaming({ chatId, onMessageComplete, apiBase = '/api/v1/brahma-console' }: UseBrahmaConsoleStreamingOptions) {
  const [state, setState] = useState<StreamingState>({
    isStreaming: false,
    isExecutingTools: false,
    streamingContent: '',
    streamingReasoning: '',
    streamingToolCalls: [],
    streamingToolBatchMarks: [],
    error: null,
  })
  const abortRef = useRef<AbortController | null>(null)
  // Live tool-call accumulator (calls + the current batch's base offset; see
  // parse-agent-stream). A ref avoids stale-closure races as frames arrive
  // faster than React can flush state.
  const toolStateRef = useRef<AgentToolCallState>(EMPTY_AGENT_TOOL_CALL_STATE)
  // Latest cumulative reasoning, read when a tool batch arrives to mark it.
  const reasoningRef = useRef('')

  const onMessageCompleteRef = useRef(onMessageComplete)
  useEffect(() => { onMessageCompleteRef.current = onMessageComplete }, [onMessageComplete])

  const sendMessage = useCallback(async (content: string, fileIds?: string[], overrideChatId?: string, extras?: ConsoleSendExtras) => {
    const effectiveChatId = overrideChatId || chatId
    if (!effectiveChatId) return

    abortRef.current?.abort()
    const abortController = new AbortController()
    abortRef.current = abortController

    toolStateRef.current = EMPTY_AGENT_TOOL_CALL_STATE
    reasoningRef.current = ''

    setState({
      isStreaming: true,
      isExecutingTools: false,
      streamingContent: '',
      streamingReasoning: '',
      streamingToolCalls: [],
      streamingToolBatchMarks: [],
      error: null,
    })

    try {
      const res = await fetch(`${apiBase}/${effectiveChatId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(extras?.body ?? {}), content, fileIds }),
        signal: abortController.signal,
      })

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({ error: 'Failed to send message' }))
        if (extras?.onRefused?.(res.status, errorData)) {
          setState(prev => ({ ...prev, isStreaming: false }))
          return
        }
        throw new Error(errorSentence(errorData) ?? `HTTP ${res.status}`)
      }
      extras?.onAccepted?.()

      let currentContent = ''

      const outcome = await readFrameStream(res, (frame) => {
        // Tool batch detected / tool result — pending entries appear so the
        // operator sees the query before its rows land, then settle.
        const nextToolState = applyToolCallFrame(toolStateRef.current, frame)
        if (nextToolState !== toolStateRef.current) {
          const isNewBatch = frame.kind === 'toolsDetected'
          const mark: StreamingToolBatchMark = {
            reasoningLength: reasoningRef.current.length,
            toolIndex: nextToolState.batchBase,
          }
          toolStateRef.current = nextToolState
          setState(prev => ({
            ...prev,
            streamingToolCalls: nextToolState.toolCalls,
            streamingToolBatchMarks: isNewBatch
              ? [...prev.streamingToolBatchMarks, mark]
              : prev.streamingToolBatchMarks,
          }))
        }

        switch (frame.kind) {
          case 'content': {
            if (!frame.text) return
            currentContent += frame.text
            setState(prev => ({
              ...prev,
              isExecutingTools: false,
              streamingContent: currentContent,
            }))
            return
          }

          // Reasoning ("thinking") — cumulative chain so far; replace, not
          // append. Left intact across tool-execution status so the chain
          // stays visible between turns. DISPLAY ONLY.
          case 'reasoning': {
            const reasoning = frame.text
            reasoningRef.current = reasoning
            setState(prev => ({ ...prev, streamingReasoning: reasoning }))
            return
          }

          // Tool execution status — clear stale streamed text, show "working"
          case 'status':
            currentContent = ''
            setState(prev => ({
              ...prev,
              isExecutingTools: true,
              streamingContent: '',
            }))
            return

          // Done — persisted message ready; reload the transcript. The
          // reloaded transcript carries the settled tool cards, so the live
          // ones clear.
          case 'done': {
            const messageId = frame.messageId
            currentContent = ''
            toolStateRef.current = EMPTY_AGENT_TOOL_CALL_STATE
            setState(prev => ({ ...prev, streamingContent: '', streamingReasoning: '', streamingToolCalls: [], streamingToolBatchMarks: [] }))
            if (messageId) {
              onMessageCompleteRef.current?.(messageId)
            }
            return
          }

          case 'error': {
            const message = frame.message
            setState(prev => ({ ...prev, error: message, isStreaming: false, streamingReasoning: '', streamingToolCalls: [], streamingToolBatchMarks: [] }))
            return true
          }

          default:
            return
        }
      })
      if (outcome === 'stopped') return

      // Stream closed
      setState(prev => ({ ...prev, isStreaming: false, streamingContent: '', streamingReasoning: '', streamingToolCalls: [], streamingToolBatchMarks: [] }))
    } catch (error) {
      if ((error as Error).name === 'AbortError') return
      setState(prev => ({
        ...prev,
        isStreaming: false,
        streamingToolCalls: [],
        streamingToolBatchMarks: [],
        error: getErrorMessage(error, 'Failed to send message'),
      }))
    }
  }, [chatId, apiBase])

  const stopStreaming = useCallback(() => {
    abortRef.current?.abort()
    toolStateRef.current = EMPTY_AGENT_TOOL_CALL_STATE
    setState(prev => ({ ...prev, isStreaming: false, streamingContent: '', streamingReasoning: '', streamingToolCalls: [], streamingToolBatchMarks: [] }))
  }, [])

  return {
    ...state,
    sendMessage,
    stopStreaming,
  }
}
