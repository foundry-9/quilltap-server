import { Injectable, computed, inject, signal } from '@angular/core';

import { notifyQueueChange } from '@/lib/background-jobs/queue-status';
import type { ResponseStatus } from '@/lib/chat/stream-frame-schema';
import { getErrorMessage } from '@/lib/error-utils';
import { describeRetryFailure } from '@/lib/ui/salon/concierge-retry';
import { ENDED_WITHOUT_REASON_WARNING } from '@/lib/ui/salon/stream-helpers';

import { readFrameStream } from '../../data/frame-stream';
import { postSwipe, type LineMemoryAnswer } from '../../data/salon-turn';
import { RunStop, SALON_API, type StopAnswer } from '../../data/stop-turn';
import { ToastService } from '../../ui/toast.service';
import { SalonChatData } from './chat-data';
import { MessageActions, questionAbout, type MemoryCascadeQuestion } from './message-actions';
import { frameBuffer } from './streaming-buffers';

/** Which half of the memories' part failed, once the new line is filed. */
const MEMORY_TROUBLE = {
  'not-removed': 'The new reply stands, but the old memories would not go quietly: the Commonplace Book may still hold them.',
  'not-reread': 'The new reply stands, but the turn could not be read afresh: no new memories are on their way, and the old ones may still stand.',
} as const;

/** What the row being re-rolled shows. */
export interface RegenerationState {
  messageId: string;
  /** `preparing` until the first token: the old line shows dimmed. Then `streaming`: the new one replaces it. */
  stage: 'preparing' | 'streaming';
  content: string;
  /** Display only. */
  reasoning: string;
}

/**
 * The live re-roll of a line already spoken. It holds the composer shut,
 * narrates on the row and on the strip above the composer, and shows the new
 * variant when the transcript carries it.
 */
@Injectable()
export class Regeneration {
  private readonly data = inject(SalonChatData);
  private readonly toasts = inject(ToastService);
  private readonly actions = inject(MessageActions);

  private readonly started = signal<Omit<RegenerationState, 'stage' | 'content'> | null>(null);
  /** The finished line, shown in place of the last frame drawn. */
  private readonly finished = signal<string | null>(null);
  private readonly prose = frameBuffer();
  private stopOf: RunStop | null = null;

  /** The re-roll in flight, or null. */
  readonly state = computed<RegenerationState | null>(() => {
    const started = this.started();
    if (!started) return null;
    const finished = this.finished();
    const content = finished ?? this.prose.text();
    return { ...started, content, stage: finished !== null || content ? 'streaming' : 'preparing' };
  });
  /** The stage line for the strip above the composer. */
  readonly status = signal<ResponseStatus | null>(null);
  readonly running = computed(() => this.started() !== null);

  /** Ask the server to stop the re-roll. It files nothing then, and the old line stands. */
  async stop(): Promise<StopAnswer> {
    return this.stopOf ? this.stopOf.ask() : 'none';
  }

  /**
   * Re-roll a line; does nothing while another is being re-rolled. `url` sends it
   * to another desk. When the server must ask about the turn's memories first,
   * the question is put as a delete's is, and its answer starts the re-roll.
   */
  async regenerate(messageId: string, url?: string): Promise<void> {
    if (this.started()) return;
    await this.roll(messageId, url, { saved: this.actions.savedChoice('regenerate') }, (question) => {
      if (question) this.actions.askAboutMemories(question);
    });
  }

  /** The person's answer: resolves as soon as the re-roll is under way, which the row then narrates, and not at its end. */
  private byAnswer(url: string | undefined): MemoryCascadeQuestion['carryOut'] {
    return (question, answer) => {
      if (this.started()) {
        this.toasts.error('Another line is being said afresh. Pray let it finish, and then ask for this one again.');
        return Promise.resolve(null);
      }
      return new Promise((resolve) => {
        const said = { answer, warnedOf: question.memoryCountBeyondLine };
        void this.roll(question.messageId, url, said, (again) => resolve(again && { ...again, savedAction: question.savedAction }));
      });
    };
  }

  /** `begun` is called once, when the server has answered: with its question, or with null when there is none. */
  private async roll(
    messageId: string,
    url: string | undefined,
    said: LineMemoryAnswer,
    begun: (question: MemoryCascadeQuestion | null) => void,
  ): Promise<void> {
    this.prose.reset();
    this.finished.set(null);
    this.started.set({ messageId, reasoning: '' });
    this.status.set({ stage: 'regenerating', message: 'Regenerating...' });
    const stopOf = new RunStop(SALON_API, this.data.chatId);
    this.stopOf = stopOf;
    try {
      const answer = await postSwipe(messageId, url, said);
      if (answer.question) {
        begun(questionAbout('regenerate', messageId, answer.question, this.byAnswer(url)));
        return;
      }
      begun(null);
      const { res } = answer;
      // The stream never opened: the body is an ordinary error, or the Concierge declining.
      // On a 409 a run may be open that this page has not heard of: the read says so.
      if (res.status === 409) void this.data.refreshTranscript();
      if (!res.ok) throw new Error(await describeRetryFailure(res, 'Failed to generate alternative response'));
      if (!res.body) throw new Error('Failed to generate alternative response');

      // A Stop pressed before the server had opened the run is asked again now.
      void stopOf.opened().catch((err: unknown) => {
        console.error('[Salon] Stop request failed', getErrorMessage(err));
        this.toasts.error('Word of your Stop never reached the server. The new version will be finished there.');
      });

      let content = '';
      let stopped = false;
      let failure: string | null = null;
      let variantId: string | null = null;
      await readFrameStream(res, (frame) => {
        switch (frame.kind) {
          case 'status':
            this.status.set(frame.status);
            break;
          case 'content':
            if (!frame.text) break;
            content += frame.text;
            this.prose.schedule(content);
            break;
          case 'reasoning':
            this.started.update((state) => state && { ...state, reasoning: frame.text });
            break;
          case 'error':
            if (frame.errorType === 'stopped') stopped = true;
            else failure = frame.details ? `${frame.message}: ${frame.details}` : frame.message;
            break;
          case 'swipeDone':
            variantId = frame.message.id;
            this.finished.set(frame.message.content ?? content);
            if (frame.endedWithoutReason) this.toasts.warning(ENDED_WITHOUT_REASON_WARNING);
            if (frame.memoryTrouble) this.toasts.error(MEMORY_TROUBLE[frame.memoryTrouble]);
            break;
          default:
            break;
        }
      });
      // Read to its end: the run is over, whatever a read made during it said.
      this.data.runOpen.set(false);
      if (failure) throw new Error(failure);
      if (stopped) return;

      // The live text stays until the transcript has the line, so nothing flashes.
      await this.data.fetchChat();
      if (variantId) this.data.selectSwipeVariant(variantId);
      notifyQueueChange();
    } catch (err) {
      // The request itself may have failed: a question that waits on it is let go.
      begun(null);
      this.toasts.error(getErrorMessage(err, 'Failed to generate alternative response'));
    } finally {
      this.stopOf = null;
      this.started.set(null);
      this.finished.set(null);
      this.prose.reset();
      this.status.set(null);
    }
  }
}
