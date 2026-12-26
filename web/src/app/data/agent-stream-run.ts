/**
 * One run of a one-shot agent surface (the Atlas's lore draft, the Scenario
 * Builder, the wardrobe designer).
 *
 * `run` POSTs a body to `url`, folds the frame stream (tool calls, reasoning,
 * the terminal `agentResult` or `error`) into signals and resolves with the
 * result; `stop` aborts the request, which the server sees and ends the loop.
 * `readDone` picks the surface's result out of the `agentResult` frame, or
 * returns null when the frame does not carry a readable one. A result that may
 * be missing its ending is still the result: `onWarning` hears the notice, and
 * `endedWithoutReason` says so until the next run. Destroying the
 * caller aborts a run under way, so a closed dialog leaves none going.
 *
 * Nothing is cached: a run is a stream, not a query.
 */

import { DestroyRef, inject, signal, type Signal } from '@angular/core';

import { errorSentence } from '@/lib/api/contract/errors';
import type { AgentResultFrame } from '@/lib/chat/stream-frame-schema';
import { getErrorMessage } from '@/lib/error-utils';
import { ENDED_WITHOUT_REASON_DRAFT_WARNING } from '@/lib/ui/salon/stream-helpers';

import {
  applyToolCallFrame,
  EMPTY_AGENT_TOOL_CALL_STATE,
  readFrameStream,
  type AgentStreamToolCall,
  type AgentToolCallState,
} from './frame-stream';

export type AgentStreamPhase = 'idle' | 'running' | 'done' | 'error';

export interface AgentStreamRunOptions<T> {
  url: string;
  /** The result an `agentResult` frame carries, or null when it carries none. */
  readDone: (frame: AgentResultFrame) => T | null;
  /** The surface's words for its failures. */
  messages: {
    cannotBegin: (status: number) => string;
    noBody: string;
    wentQuiet: string;
    failed: string;
    /** The notice for a result that may be missing its ending, where the shared one does not fit the surface. */
    mayBeCutShort?: string;
  };
  /** Heard when there is something to warn about a result that was kept: that it may be missing its ending. */
  onWarning: (message: string) => void;
}

export interface AgentStreamRun<TInput, T> {
  readonly phase: Signal<AgentStreamPhase>;
  readonly toolCalls: Signal<AgentStreamToolCall[]>;
  /** Cumulative reasoning for the current turn. DISPLAY ONLY. */
  readonly reasoning: Signal<string>;
  readonly error: Signal<string | null>;
  /** The result just returned may be missing its ending. */
  readonly endedWithoutReason: Signal<boolean>;
  /** Resolves with the result, or null when the run failed or was stopped. */
  run(input: TInput): Promise<T | null>;
  stop(): void;
  reset(): void;
}

/** Call it in an injection context. */
export function injectAgentStreamRun<TInput, T>({
  url,
  readDone,
  messages,
  onWarning,
}: AgentStreamRunOptions<T>): AgentStreamRun<TInput, T> {
  const phase = signal<AgentStreamPhase>('idle');
  const toolCalls = signal<AgentStreamToolCall[]>([]);
  const reasoning = signal('');
  const error = signal<string | null>(null);
  const endedWithoutReason = signal(false);
  let controller: AbortController | null = null;

  inject(DestroyRef).onDestroy(() => controller?.abort());

  const clear = (next: AgentStreamPhase): void => {
    phase.set(next);
    toolCalls.set([]);
    reasoning.set('');
    error.set(null);
    endedWithoutReason.set(false);
  };

  const run = async (input: TInput): Promise<T | null> => {
    controller?.abort();
    const own = new AbortController();
    controller = own;
    let toolState: AgentToolCallState = EMPTY_AGENT_TOOL_CALL_STATE;
    clear('running');

    const fail = (message: string): null => {
      phase.set('error');
      error.set(message);
      return null;
    };

    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        signal: own.signal,
      });
      if (!res.ok) {
        const body: unknown = await res.json().catch(() => null);
        return fail(errorSentence(body) ?? messages.cannotBegin(res.status));
      }
      if (!res.body) return fail(messages.noBody);

      let outcome: T | null = null;
      const end = await readFrameStream(res, (frame) => {
        const next = applyToolCallFrame(toolState, frame);
        if (next !== toolState) {
          toolState = next;
          toolCalls.set(next.toolCalls);
        }
        if (frame.kind === 'reasoning') {
          // Cumulative per turn: replace, not append.
          reasoning.set(frame.text);
        } else if (frame.kind === 'error') {
          fail(frame.message);
          return true;
        } else if (frame.kind === 'agentResult') {
          outcome = readDone(frame);
          if (outcome === null) return;
          phase.set('done');
          error.set(null);
          if (frame.endedWithoutReason) {
            endedWithoutReason.set(true);
            onWarning(messages.mayBeCutShort ?? ENDED_WITHOUT_REASON_DRAFT_WARNING);
          }
          return true;
        }
        return;
      });
      return end === 'stopped' ? outcome : fail(messages.wentQuiet);
    } catch (caught) {
      if ((caught as Error).name === 'AbortError') {
        // A run started since then owns the signals now.
        if (controller === own || controller === null) clear('idle');
        return null;
      }
      return fail(getErrorMessage(caught, messages.failed));
    } finally {
      if (controller === own) controller = null;
    }
  };

  return {
    phase: phase.asReadonly(),
    toolCalls: toolCalls.asReadonly(),
    reasoning: reasoning.asReadonly(),
    error: error.asReadonly(),
    endedWithoutReason: endedWithoutReason.asReadonly(),
    run,
    stop: () => {
      controller?.abort();
      controller = null;
      clear('idle');
    },
    reset: () => clear('idle'),
  };
}
