import { Injectable, computed, inject, signal } from '@angular/core';

import { notifyQueueChange } from '@/lib/background-jobs/queue-status';
import type { ResponseStatus } from '@/lib/chat/stream-frame-schema';
import { getErrorMessage } from '@/lib/error-utils';
import { describeRetryFailure } from '@/lib/ui/salon/concierge-retry';
import { ENDED_WITHOUT_REASON_WARNING } from '@/lib/ui/salon/stream-helpers';

import { readFrameStream } from '../../data/frame-stream';
import { postSwipe } from '../../data/salon-turn';
import { RunStop, SALON_API, type StopAnswer } from '../../data/stop-turn';
import { ToastService } from '../../ui/toast.service';
import { SalonChatData } from './chat-data';
import { frameBuffer } from './streaming-buffers';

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

  /** Re-roll a line; does nothing while another is being re-rolled. `url` sends it to another desk. */
  async regenerate(messageId: string, url?: string): Promise<void> {
    if (this.started()) return;
    this.prose.reset();
    this.finished.set(null);
    this.started.set({ messageId, reasoning: '' });
    this.status.set({ stage: 'regenerating', message: 'Regenerating...' });
    const stopOf = new RunStop(SALON_API, this.data.chatId);
    this.stopOf = stopOf;
    try {
      const res = await postSwipe(messageId, url);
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
