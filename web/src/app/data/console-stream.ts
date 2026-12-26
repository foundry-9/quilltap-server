/**
 * One turn of a console's conversation (Brahma, Calliope).
 *
 * `send` posts a message to `${apiBase}/${chatId}/messages` and folds the frame
 * stream it answers with into signals: the reply as it is written, the
 * reasoning (DISPLAY ONLY, never fed back to a model), the tool calls of the
 * whole run, whether tools are at work, and the failure. When the turn settles
 * the live signals clear and the persisted transcript is read again by the
 * caller. The run is the server's: destroying the caller, or losing the
 * connection, leaves it to finish. `stop` asks the server to end it, and what
 * had streamed is kept as the reply.
 */

import { signal, type Signal } from '@angular/core';

import { errorSentence } from '@/lib/api/contract/errors';
import { getErrorMessage } from '@/lib/error-utils';
import { ENDED_WITHOUT_REASON_ASK_AGAIN_WARNING } from '@/lib/ui/salon/stream-helpers';

import {
  EMPTY_AGENT_TOOL_CALL_STATE,
  applyToolCallFrame,
  readFrameStream,
  type AgentStreamToolCall,
  type AgentToolCallState,
  type StreamFrame,
} from './frame-stream';
import { RunStop, STOP_NOT_TOLD } from './stop-turn';

/**
 * Where a tool batch landed in the run: how much of the cumulative reasoning
 * had streamed when it was detected, and the index of its first call in
 * `toolCalls`. Lets a transcript interleave thinking with the calls it led to.
 */
export interface StreamingToolBatchMark {
  reasoningLength: number;
  toolIndex: number;
}

/** Extras for one Send (Calliope's picture gate, #657). */
export interface ConsoleSendExtras {
  /** More fields for the request body. */
  body?: Record<string, unknown>;
  /** Heard once the server has taken the message (the stream has opened). */
  onAccepted?: () => void;
  /**
   * Heard when the server refuses the message. Return true to take the
   * refusal as handled: no error is shown and the stream goes idle.
   */
  onRefused?: (status: number, body: unknown) => boolean;
}

export interface ConsoleStreamOptions {
  /** The console's collection route, such as `/api/v1/calliope`. */
  apiBase: string;
  /** Heard when a turn's message has been stored. */
  onMessageComplete?: (messageId: string) => void;
  /** Heard when there is something to warn about a reply that was kept: that it may be missing its ending. */
  onWarning: (message: string) => void;
}

export interface ConsoleStream {
  readonly isStreaming: Signal<boolean>;
  /** Stop has been asked for, and the run has not yet ended. */
  readonly isStopping: Signal<boolean>;
  readonly isExecutingTools: Signal<boolean>;
  readonly content: Signal<string>;
  /** Cumulative reasoning so far this turn. DISPLAY ONLY. */
  readonly reasoning: Signal<string>;
  /** Tool calls observed live this turn, in emission order. */
  readonly toolCalls: Signal<readonly AgentStreamToolCall[]>;
  /** One mark per tool batch, in order. */
  readonly toolBatchMarks: Signal<readonly StreamingToolBatchMark[]>;
  readonly error: Signal<string | null>;
  send(chatId: string, content: string, fileIds?: string[], extras?: ConsoleSendExtras): Promise<void>;
  /** Ask the server to end the reply. The stream then closes by itself. */
  stop(): Promise<void>;
}

export function consoleStream({ apiBase, onMessageComplete, onWarning }: ConsoleStreamOptions): ConsoleStream {
  const isStreaming = signal(false);
  const isStopping = signal(false);
  const isExecutingTools = signal(false);
  const content = signal('');
  const reasoning = signal('');
  const toolCalls = signal<readonly AgentStreamToolCall[]>([]);
  const toolBatchMarks = signal<readonly StreamingToolBatchMark[]>([]);
  const error = signal<string | null>(null);
  let controller: AbortController | null = null;
  let running: RunStop | null = null;
  let tools: AgentToolCallState = EMPTY_AGENT_TOOL_CALL_STATE;

  const clearTools = (): void => {
    tools = EMPTY_AGENT_TOOL_CALL_STATE;
    toolCalls.set([]);
    toolBatchMarks.set([]);
  };
  const clearLive = (): void => {
    content.set('');
    reasoning.set('');
    clearTools();
  };

  const foldTools = (frame: StreamFrame): void => {
    const next = applyToolCallFrame(tools, frame);
    if (next === tools) return;
    tools = next;
    toolCalls.set(next.toolCalls);
    if (frame.kind === 'toolsDetected') {
      const mark = { reasoningLength: reasoning().length, toolIndex: next.batchBase };
      toolBatchMarks.update((marks) => [...marks, mark]);
    }
  };

  /** Take one frame; true ends the reading. */
  const take = (frame: StreamFrame): boolean | void => {
    foldTools(frame);
    switch (frame.kind) {
      case 'content':
        if (!frame.text) return;
        isExecutingTools.set(false);
        content.update((text) => text + frame.text);
        return;
      case 'reasoning':
        // The chain so far: replaced, not appended.
        reasoning.set(frame.text);
        return;
      case 'status':
        // Tools at work: what was streamed is stale.
        isExecutingTools.set(true);
        content.set('');
        return;
      case 'done':
        // Stored: the transcript read again carries the settled tool rows, so the live ones clear.
        clearLive();
        if (frame.endedWithoutReason) onWarning(ENDED_WITHOUT_REASON_ASK_AGAIN_WARNING);
        if (frame.messageId) onMessageComplete?.(frame.messageId);
        return;
      case 'error':
        error.set(frame.message);
        isStreaming.set(false);
        reasoning.set('');
        clearTools();
        return true;
      default:
        return;
    }
  };

  const couldNotStop = (caught: unknown): void => {
    console.error('[ConsoleStream] The run could not be stopped', getErrorMessage(caught));
    isStopping.set(false);
    error.set(STOP_NOT_TOLD);
  };

  const send = async (chatId: string, text: string, fileIds?: string[], extras?: ConsoleSendExtras): Promise<void> => {
    controller?.abort();
    const own = new AbortController();
    controller = own;
    const run = new RunStop(apiBase, chatId);
    running = run;
    clearLive();
    isExecutingTools.set(false);
    isStopping.set(false);
    error.set(null);
    isStreaming.set(true);

    try {
      const res = await fetch(`${apiBase}/${chatId}/messages`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...(extras?.body ?? {}), content: text, fileIds }),
        signal: own.signal,
      });
      if (!res.ok) {
        const refusal: unknown = await res.json().catch(() => ({ error: 'Failed to send message' }));
        if (extras?.onRefused?.(res.status, refusal)) {
          isStreaming.set(false);
          return;
        }
        throw new Error(errorSentence(refusal) ?? `HTTP ${res.status}`);
      }
      extras?.onAccepted?.();
      void run.opened().catch(couldNotStop);
      if ((await readFrameStream(res, take)) === 'stopped') return;
      isStreaming.set(false);
      clearLive();
    } catch (caught) {
      if ((caught as Error).name === 'AbortError') return;
      isStreaming.set(false);
      clearTools();
      error.set(getErrorMessage(caught, 'Failed to send message'));
    } finally {
      if (running === run) {
        running = null;
        isStopping.set(false);
      }
    }
  };

  return {
    isStreaming: isStreaming.asReadonly(),
    isStopping: isStopping.asReadonly(),
    isExecutingTools: isExecutingTools.asReadonly(),
    content: content.asReadonly(),
    reasoning: reasoning.asReadonly(),
    toolCalls: toolCalls.asReadonly(),
    toolBatchMarks: toolBatchMarks.asReadonly(),
    error: error.asReadonly(),
    send,
    stop: async () => {
      if (!running || isStopping()) return;
      const run = running;
      isStopping.set(true);
      error.set(null);
      try {
        await run.ask();
      } catch (caught) {
        if (running === run) couldNotStop(caught);
      }
    },
  };
}
