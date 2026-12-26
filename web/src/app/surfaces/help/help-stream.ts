import { signal, type Signal } from '@angular/core';

import { labelFromUrl, type NavigationLink } from '@/lib/help-guide/help-links';
import { getErrorMessage } from '@/lib/error-utils';
import { apiErrorMessage } from '@/lib/query/fetcher';
import { ENDED_WITHOUT_REASON_ASK_AGAIN_WARNING } from '@/lib/ui/salon/stream-helpers';

import { requestFrameStream, type FrameOf, type StreamFrame } from '../../data/frame-stream';
import { RunStop, STOP_NOT_TOLD } from '../../data/stop-turn';

/** How a question's turn came out: whole, with an error shown, or left for another conversation. */
export type HelpTurnOutcome = 'finished' | 'failed' | 'left';

export interface HelpStream {
  readonly isStreaming: Signal<boolean>;
  /** Stop has been asked for, and the reply has not yet ended. */
  readonly isStopping: Signal<boolean>;
  readonly isExecutingTools: Signal<boolean>;
  readonly content: Signal<string>;
  /** Who is speaking, once a second character has taken the floor. */
  readonly participantId: Signal<string | null>;
  /** The pages a character offered with `help_navigate`. */
  readonly navigationLinks: Signal<readonly NavigationLink[]>;
  /** The pages its searches of the help found. */
  readonly suggestedLinks: Signal<readonly NavigationLink[]>;
  readonly error: Signal<string | null>;
  send(chatId: string, content: string): Promise<HelpTurnOutcome>;
  /** Ask the server to end the reply. What had streamed is kept; the stream then closes by itself. */
  stop(): Promise<void>;
  /** End the reply on the server, and forget what it showed: it belongs to the conversation being left. */
  leave(): void;
}

/** A tool result's payload, which the server may have sent as JSON text. */
function payloadOf(frame: FrameOf<'toolResult'>): unknown {
  if (typeof frame.result !== 'string') return frame.result;
  try {
    return JSON.parse(frame.result);
  } catch {
    return null;
  }
}

/** A question under way. */
interface Run {
  readonly stop: RunStop;
  /** Its conversation has been left: nothing it says is shown. */
  left: boolean;
}

/**
 * One turn of a help chat, over the frame reader every stream uses. The turn is
 * the server's: it goes on without its request, and only a stop ends it early.
 * `onWarning` hears when a reply that was kept may be missing its ending.
 */
export function helpStream(onMessageComplete: (chatId: string) => void, onWarning: (message: string) => void): HelpStream {
  const isStreaming = signal(false);
  const isStopping = signal(false);
  const isExecutingTools = signal(false);
  const content = signal('');
  const participantId = signal<string | null>(null);
  const navigationLinks = signal<readonly NavigationLink[]>([]);
  const suggestedLinks = signal<readonly NavigationLink[]>([]);
  const error = signal<string | null>(null);
  let running: Run | null = null;

  const reset = (): void => {
    isStopping.set(false);
    isExecutingTools.set(false);
    content.set('');
    participantId.set(null);
    navigationLinks.set([]);
    suggestedLinks.set([]);
    error.set(null);
  };

  const collectLinks = (frame: FrameOf<'toolResult'>): void => {
    if (!frame.success) return;
    const payload = payloadOf(frame);
    const offered = (url: string) => navigationLinks().some((link) => link.url === url);
    if (frame.name === 'help_navigate') {
      const result = payload as { url?: string; navigationUrl?: string } | null;
      const url = result?.url || result?.navigationUrl;
      if (url && !offered(url)) navigationLinks.update((links) => [...links, { url, label: labelFromUrl(url) }]);
    }
    if (frame.name === 'help_search') {
      const results = Array.isArray(payload) ? payload : (payload as { results?: unknown } | null)?.results;
      if (!Array.isArray(results)) return;
      for (const item of results as Array<{ url?: unknown; title?: string } | null>) {
        const url = item?.url;
        if (typeof url !== 'string' || !url.startsWith('/')) continue;
        if (offered(url) || suggestedLinks().some((link) => link.url === url)) continue;
        suggestedLinks.update((links) => [...links, { url, label: item?.title || labelFromUrl(url) }]);
      }
    }
  };

  const couldNotStop = (run: Run, caught: unknown): void => {
    console.error('[HelpStream] The run could not be stopped', getErrorMessage(caught));
    if (run !== running) return;
    isStopping.set(false);
    error.set(STOP_NOT_TOLD);
  };

  const leave = (run: Run): void => {
    run.left = true;
    running = null;
    run.stop.ask().catch((caught) => couldNotStop(run, caught));
  };

  const send = async (chatId: string, text: string): Promise<HelpTurnOutcome> => {
    if (running) leave(running);
    const own: Run = { stop: new RunStop('/api/v1/help-chats', chatId), left: false };
    running = own;
    reset();
    isStreaming.set(true);

    /** Take one frame; true ends the reading. */
    const take = (frame: StreamFrame): boolean | void => {
      if (own.left) return true;
      switch (frame.kind) {
        case 'content':
          if (!frame.text) return;
          isExecutingTools.set(false);
          content.update((so) => so + frame.text);
          return;
        case 'turnStart':
          content.set('');
          participantId.set(frame.participantId);
          return;
        case 'done':
          content.set('');
          if (frame.endedWithoutReason) onWarning(ENDED_WITHOUT_REASON_ASK_AGAIN_WARNING);
          if (frame.messageId) onMessageComplete(chatId);
          return;
        case 'toolResult':
          collectLinks(frame);
          return;
        case 'status':
          // Tools at work: what was streamed is stale.
          content.set('');
          isExecutingTools.set(true);
          return;
        case 'error':
          error.set(frame.message);
          return true;
        case 'chainComplete':
          return true;
        default:
          return;
      }
    };

    try {
      await requestFrameStream(
        `/api/v1/help-chats/${chatId}/messages`,
        { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ content: text }) },
        take,
        () => void own.stop.opened().catch((caught) => couldNotStop(own, caught)),
      );
    } catch (caught) {
      if (!own.left) error.set(apiErrorMessage(caught, 'Failed to send message'));
    }
    if (own.left) return 'left';
    running = null;
    isStreaming.set(false);
    isStopping.set(false);
    content.set('');
    return error() === null ? 'finished' : 'failed';
  };

  return {
    isStreaming: isStreaming.asReadonly(),
    isStopping: isStopping.asReadonly(),
    isExecutingTools: isExecutingTools.asReadonly(),
    content: content.asReadonly(),
    participantId: participantId.asReadonly(),
    navigationLinks: navigationLinks.asReadonly(),
    suggestedLinks: suggestedLinks.asReadonly(),
    error: error.asReadonly(),
    send,
    stop: async () => {
      const run = running;
      if (!run || isStopping()) return;
      isStopping.set(true);
      error.set(null);
      try {
        await run.stop.ask();
      } catch (caught) {
        couldNotStop(run, caught);
      }
    },
    leave: () => {
      if (running) leave(running);
      isStreaming.set(false);
      reset();
    },
  };
}
