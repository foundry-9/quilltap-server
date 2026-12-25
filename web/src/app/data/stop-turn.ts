/**
 * Stop: asking the server to end a run it is writing.
 *
 * A run does not depend on the request that opened it. Aborting that request
 * only stops the reading; the run goes on to its end on the server, and is paid
 * for. So every Stop asks the server (`?action=stop-turn`), in the Salon, the
 * consoles and Help alike: {@link RunStop} for a run this page opened,
 * {@link foundRun} for one it found open when it read the conversation.
 */

import { linkedSignal, type Signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { apiFetch } from '@/lib/query/fetcher';

/** Where the Salon's runs are stopped. */
export const SALON_API = '/api/v1/chats';

/** Ask the server to stop a conversation's run. Says whether it had one to stop; throws when it could not be told. */
export async function requestStopTurn(apiBase: string, chatId: string): Promise<boolean> {
  return ((await apiFetch<{ stopped?: number }>(`${apiBase}/${chatId}?action=stop-turn`, { method: 'POST' })).stopped ?? 0) > 0;
}

/** What came of a Stop: the run is stopped, there was none, or it is not open yet and is asked again as it opens. */
export type StopAnswer = 'stopped' | 'none' | 'waiting';

/**
 * The Stop of one message's run. A message has no run to stop until the server
 * has opened it, so a Stop that came sooner is asked again as it opens.
 */
export class RunStop {
  private isOpen = false;
  private wanted = false;

  constructor(
    private readonly apiBase: string,
    private readonly chatId: string,
  ) {}

  /** Stop the run, now or as soon as it opens. Throws when the server could not be told. */
  async ask(): Promise<StopAnswer> {
    this.wanted = true;
    const openWhenAsked = this.isOpen;
    try {
      if (await requestStopTurn(this.apiBase, this.chatId)) {
        this.wanted = false;
        return 'stopped';
      }
    } catch (error) {
      this.wanted = false;
      throw error;
    }
    // `opened` asks again, even when it came while this was on its way.
    if (!openWhenAsked) return 'waiting';
    this.wanted = false;
    return 'none';
  }

  /** The server has answered the message with its stream: the run is open. Null when no Stop was waiting for it. */
  async opened(): Promise<StopAnswer | null> {
    this.isOpen = true;
    return this.wanted ? this.ask() : null;
  }
}

/** How often a run found open is asked after, while the realtime socket is down. */
export const RUN_POLL_MS = 5000;

/** Said when a Stop could not be delivered to a console or to Help. */
export const STOP_NOT_TOLD = 'Word of your Stop never reached the server, and the reply goes on. Do press it again.';

export interface FoundRun {
  readonly stopping: Signal<boolean>;
  /** Why the last Stop came to nothing. */
  readonly error: Signal<string | null>;
  stop(): Promise<void>;
}

/**
 * The Stop of a run this page holds no stream of: one that was open when the
 * conversation was read. `reread` reads the conversation again, which says
 * whether the run has ended.
 */
export function foundRun(apiBase: string, chatId: () => string | null, reread: (chatId: string) => Promise<unknown>): FoundRun {
  const stopping = linkedSignal({ source: chatId, computation: () => false });
  const error = linkedSignal<string | null, string | null>({ source: chatId, computation: () => null });
  return {
    stopping: stopping.asReadonly(),
    error: error.asReadonly(),
    stop: async () => {
      const id = chatId();
      if (!id || stopping()) return;
      stopping.set(true);
      error.set(null);
      try {
        await requestStopTurn(apiBase, id);
        await reread(id);
      } catch (caught) {
        console.error('[StopTurn] The run could not be stopped', getErrorMessage(caught));
        if (chatId() === id) error.set(STOP_NOT_TOLD);
      } finally {
        if (chatId() === id) stopping.set(false);
      }
    },
  };
}
