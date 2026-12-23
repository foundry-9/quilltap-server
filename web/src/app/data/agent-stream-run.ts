/**
 * One run of a one-shot agent surface (the Scenario Builder, the Atlas's lore
 * draft, the wardrobe designer): the port of `useAgentStreamRun`
 * (`components/agent-stream/useAgentStreamRun.ts`).
 *
 * It POSTs a body, folds the frame stream (tool calls, reasoning, the
 * terminal `agentResult` or `error`) into signals, and `stop()` aborts the
 * request: the server sees it closed and ends the loop. `readDone` picks the
 * surface's result out of the `agentResult` frame, or answers null when the
 * frame carries none that can be read. Nothing is cached: a run is a stream,
 * not a query.
 */

import { DestroyRef, computed, inject, signal, type Signal } from '@angular/core';

import { errorSentence } from '@/lib/api/contract/errors';
import { getErrorMessage } from '@/lib/error-utils';
import { ApiFetchError } from '@/lib/query/fetcher';

import {
  EMPTY_AGENT_TOOL_CALL_STATE,
  applyToolCallFrame,
  requestFrameStream,
  type AgentStreamToolCall,
  type FrameOf,
} from './frame-stream';

export type AgentStreamPhase = 'idle' | 'running' | 'done' | 'error';

interface AgentStreamRunState<T> {
  phase: AgentStreamPhase;
  toolCalls: AgentStreamToolCall[];
  reasoning: string;
  result: T | null;
  error: string | null;
}

export interface AgentStreamRunOptions<T> {
  url: string;
  /** The result an `agentResult` frame carries, or null when it carries none. */
  readDone: (frame: FrameOf<'agentResult'>) => T | null;
  /** The surface's words for its failures. */
  messages: {
    cannotBegin: (status: number) => string;
    noBody: string;
    wentQuiet: string;
    failed: string;
  };
}

export interface AgentStreamRun<TInput, T> {
  readonly phase: Signal<AgentStreamPhase>;
  readonly toolCalls: Signal<AgentStreamToolCall[]>;
  /** Cumulative reasoning for the current turn: DISPLAY ONLY. */
  readonly reasoning: Signal<string>;
  /** The finished result, once `agentResult` arrives. */
  readonly result: Signal<T | null>;
  readonly error: Signal<string | null>;
  /** Start a run (ending any under way); resolves with its result, or null when there is none. */
  run: (input: TInput) => Promise<T | null>;
  stop: () => void;
  reset: () => void;
}

/** Call it in an injection context: a run ends with whatever asked for it. */
export function agentStreamRun<TInput, T>({ url, readDone, messages }: AgentStreamRunOptions<T>): AgentStreamRun<TInput, T> {
  const initial = (): AgentStreamRunState<T> => ({ phase: 'idle', toolCalls: [], reasoning: '', result: null, error: null });
  const state = signal(initial());
  const patch = (next: Partial<AgentStreamRunState<T>>) => state.update((previous) => ({ ...previous, ...next }));
  let current: AbortController | null = null;

  // A closed dialog must not leave a run going.
  inject(DestroyRef).onDestroy(() => current?.abort());

  const fail = (message: string): null => {
    patch({ phase: 'error', error: message });
    return null;
  };

  const run = async (body: TInput): Promise<T | null> => {
    current?.abort();
    const controller = new AbortController();
    current = controller;
    state.set({ ...initial(), phase: 'running' });

    let tools = EMPTY_AGENT_TOOL_CALL_STATE;
    let answered = false;
    let finished = false;
    let outcome: T | null = null;
    try {
      await requestFrameStream(
        url,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        },
        (frame) => {
          answered = true;
          const folded = applyToolCallFrame(tools, frame);
          if (folded !== tools) {
            tools = folded;
            patch({ toolCalls: folded.toolCalls });
          }
          switch (frame.kind) {
            case 'reasoning':
              // Cumulative per turn: replace, not append.
              patch({ reasoning: frame.text });
              return;
            case 'error':
              fail(frame.message);
              finished = true;
              return true;
            case 'agentResult': {
              const result = readDone(frame);
              if (result === null) return;
              patch({ phase: 'done', result, error: null });
              outcome = result;
              finished = true;
              return true;
            }
            default:
              return;
          }
        },
      );
      return finished ? outcome : fail(messages.wentQuiet);
    } catch (error) {
      if ((error as Error).name === 'AbortError') {
        // A newer run may have taken this one's place.
        if (current === controller || current === null) state.set(initial());
        return null;
      }
      if (error instanceof ApiFetchError) return fail(errorSentence(error.info) ?? messages.cannotBegin(error.status));
      const message = getErrorMessage(error, messages.failed);
      return fail(!answered && message === 'No response body' ? messages.noBody : message);
    } finally {
      if (current === controller) current = null;
    }
  };

  return {
    phase: computed(() => state().phase),
    toolCalls: computed(() => state().toolCalls),
    reasoning: computed(() => state().reasoning),
    result: computed(() => state().result),
    error: computed(() => state().error),
    run,
    stop: () => {
      current?.abort();
      current = null;
      state.set(initial());
    },
    reset: () => state.set(initial()),
  };
}
