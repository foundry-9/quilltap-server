import { Injectable, inject, signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { ApiFetchError } from '@/lib/query/fetcher';
import { isProvisionalMessage, reconcileTranscript } from '@/lib/ui/salon/transcript-reconcile';
import type { Chat, Message, SwipeState } from '@/lib/ui/salon/types';

import { RealtimeService } from '../../data/realtime.service';
import { readChatMemoryCount, readSalonChat, readTranscript } from '../../data/salon-turn';

/**
 * A chat and its transcript, as one Salon tab holds them. The chat is read
 * whole once, after each turn, and when everything may have changed (the topic
 * `all`, or a socket that came back); every other realtime hint re-reads the transcript
 * alone, conditionally, and is folded in by `reconcileTranscript`, so a reply
 * whose stream was dropped, or a line written by a background job, still lands.
 * That read brings the chat's title too, so a rename made elsewhere shows.
 *
 * The Salon's view provides it and calls {@link connect} once.
 */
@Injectable()
export class SalonChatData {
  private readonly realtime = inject(RealtimeService);

  readonly chat = signal<Chat | null>(null);
  readonly messages = signal<Message[]>([]);
  /** The server has a run open for this chat, as the last read said: this page's own, or one it holds no stream of. */
  readonly runOpen = signal(false);
  readonly loading = signal(true);
  readonly error = signal<string | null>(null);
  readonly swipeStates = signal<Record<string, SwipeState>>({});
  readonly chatMemoryCount = signal(0);

  chatId = '';
  /** The transcript counter of the last read applied; null asks for everything. */
  private version: number | null = null;
  /** The last read whose transcript may be from before the version was forgotten, in the numbering of `reads`. */
  private forgotten = 0;
  /** The read of the whole chat that `all` began; a hinted read waits for it, and then asks only for what is newer. */
  private whole: Promise<void> | null = null;
  /** The first read is `fetchChat`'s; a socket that opens before it settles reads nothing. */
  private firstReadSettled = false;
  private reading = false;
  private readAgain = false;
  /** Whether the last authoritative read came back: only then may an optimistic bubble be swept. */
  private lastReadOk = false;
  private sweepPending = false;
  /** The changes being written, and how many have begun or ended: see {@link changing}. */
  private readonly writes = new Set<Promise<unknown>>();
  private changes = 0;
  /** A read has come back while a change was being written, and only its transcript was shown. */
  private fieldsOwed = false;
  /** Reads of the chat, numbered as they set out, and the last whose fields were shown: an older one that comes late brings none. */
  private reads = 0;
  private shown = 0;
  /** The last transcript read, in the same numbering, whose title was shown. */
  private titleRead = 0;
  /** A title came back while a change was being written, and was not shown. */
  private titleOwed = false;

  /** Ties the data to its chat and its realtime topics. Called once, in an injection context. */
  connect(chatId: string): void {
    this.chatId = chatId;
    // First, so that the listeners below, which `all` runs too, wait for its read.
    this.realtime.onTopic('all', () => void this.readAllAgain());
    this.realtime.onTopic('chats', () => void this.refreshTranscript(), () => chatId);
    this.realtime.onTopic('chatRuns', () => void this.refreshTranscript(), () => chatId);
    // A rename publishes this topic alone, and it names no chat (#1040).
    this.realtime.onTopic('chatLists', () => void this.refreshTranscript());
    this.realtime.onTopic('memories', () => void this.fetchChatMemoryCount(), () => chatId);
  }

  setMessages(update: (previous: Message[]) => Message[]): void {
    this.messages.update(update);
  }

  /** Change one line, where it stands on screen and among its swipes, which a swipe away and back draws from. */
  patchMessage(messageId: string, patch: Partial<Message>): void {
    const patched = (rows: Message[]) => rows.map((m) => (m.id === messageId ? { ...m, ...patch } : m));
    this.messages.update(patched);
    this.swipeStates.update((all) => {
      const held = Object.entries(all).find(([, state]) => state.messages.some((m) => m.id === messageId));
      return held ? { ...all, [held[0]]: { ...held[1], messages: patched(held[1].messages) } } : all;
    });
  }

  /**
   * Write a change of the chat. A read of the chat that overlaps it may hold
   * the chat as it was before, so its fields are not shown: one that ends after
   * the write is made again at once, and one that ends before it brings the
   * transcript alone, the fields following when the write is over. No read, and
   * so no turn, waits for a write.
   */
  async changing<T>(write: Promise<T>): Promise<T> {
    this.changes += 1;
    this.writes.add(write);
    try {
      return await write;
    } finally {
      this.writes.delete(write);
      this.changes += 1;
      if (this.writes.size === 0) {
        if (this.fieldsOwed) void this.fetchChat();
        if (this.titleOwed) void this.refreshTranscript();
      }
    }
  }

  /**
   * A restore, an import or a wipe has ended, or the socket is back after an
   * absence in which one may have. Any field may have changed, files may have
   * come after the lines that carry them with no new version, and the chat may
   * have come back under its id with a lower one: so nothing held is a reason
   * to drop what this read brings.
   */
  private async readAllAgain(): Promise<void> {
    if (!this.firstReadSettled) return;
    this.forgetVersion(this.reads);
    const whole = this.fetchChat().finally(() => {
      if (this.whole === whole) this.whole = null;
    });
    this.whole = whole;
    await whole;
  }

  async fetchChat(): Promise<void> {
    let read = 0;
    try {
      let chat: Chat;
      let changes: number;
      do {
        read = ++this.reads;
        changes = this.changes;
        chat = await readSalonChat(this.chatId);
      } while (changes !== this.changes && this.writes.size === 0);
      this.fieldsOwed = this.writes.size > 0 && this.chat() !== null;
      if (!this.fieldsOwed && read > this.shown) {
        this.shown = read;
        const title = this.chat()?.title;
        this.chat.set(read < this.titleRead && title !== undefined ? { ...chat, title } : chat);
      }
      this.lastReadOk = true;
      this.runOpen.set(chat?.runOpen ?? false);
      this.error.set(null);
      // The transcript may be older than the one on screen, when a hinted read
      // applied a higher version meanwhile.
      if (!this.isStale(chat?.transcriptVersion, read)) {
        this.version = typeof chat?.transcriptVersion === 'number' ? chat.transcriptVersion : null;
        this.apply(chat?.messages ?? []);
      }
      this.runPendingSweep();
    } catch (err) {
      this.lastReadOk = false;
      if (err instanceof ApiFetchError && err.status === 404) this.forgetVersion(read);
      this.error.set(getErrorMessage(err, 'An error occurred'));
    } finally {
      this.loading.set(false);
      // Open either way: after a failed first read, the next hint is the only recovery.
      this.firstReadSettled = true;
    }
  }

  /**
   * Re-read the transcript, handing back the version last seen. One read at a
   * time, with a trailing pass for a hint that arrived meanwhile, so rows are
   * never applied out of order.
   */
  async refreshTranscript(): Promise<void> {
    if (!this.firstReadSettled) return;
    if (this.reading) {
      this.readAgain = true;
      return;
    }
    this.reading = true;
    try {
      do {
        this.readAgain = false;
        while (this.whole) await this.whole;
        await this.readTranscriptOnce();
      } while (this.readAgain);
    } finally {
      this.reading = false;
    }
  }

  async fetchChatMemoryCount(): Promise<void> {
    try {
      this.chatMemoryCount.set(await readChatMemoryCount(this.chatId));
    } catch (err) {
      console.error('Failed to fetch chat memory count:', { error: getErrorMessage(err) });
    }
  }

  /**
   * Drop the optimistic bubbles at a turn's end: what is left is a send that
   * never reached the server. Held over to the next read that comes back when
   * the last one failed, since the line may well have been saved.
   */
  clearProvisionalMessages(): void {
    if (!this.lastReadOk) {
      this.sweepPending = true;
      return;
    }
    this.sweep();
  }

  /** Show the variant with this id: a re-roll's new line, which reconciliation would leave a swipe away. */
  selectSwipeVariant(messageId: string): void {
    for (const [groupId, state] of Object.entries(this.swipeStates())) {
      const index = state.messages.findIndex((m) => m.id === messageId);
      if (index < 0) continue;
      this.showVariant(groupId, index);
      return;
    }
  }

  /** Swipe a group one variant left or right. */
  stepSwipe(groupId: string, direction: 'prev' | 'next'): void {
    const state = this.swipeStates()[groupId];
    if (!state) return;
    this.showVariant(
      groupId,
      direction === 'next' ? Math.min(state.current + 1, state.total - 1) : Math.max(state.current - 1, 0),
    );
  }

  private showVariant(groupId: string, index: number): void {
    const state = this.swipeStates()[groupId];
    if (index === state.current) return;
    const variant = state.messages[index];
    this.swipeStates.update((all) => ({ ...all, [groupId]: { ...state, current: index } }));
    this.messages.update((rows) => rows.map((m) => (m.swipeGroupId === groupId ? variant : m)));
  }

  private apply(rows: Message[]): void {
    const next = reconcileTranscript(rows, this.messages(), this.swipeStates());
    this.messages.set(next.messages);
    this.swipeStates.set(next.swipeStates);
  }

  /** Whether a read brings a transcript from before the one on screen. */
  private isStale(version: unknown, read: number): boolean {
    if (read <= this.forgotten) return true;
    return typeof version === 'number' && this.version !== null && version < this.version;
  }

  /**
   * The chat is gone, or may have been. A restore can bring it back under the
   * same id with a transcript that counts from a lower number, so the next read
   * is applied whole, whatever its version. `read` is the last that may have
   * been answered from before: what it or an earlier one brings is dropped.
   */
  private forgetVersion(read: number): void {
    this.version = null;
    this.forgotten = Math.max(this.forgotten, read);
  }

  private sweep(): void {
    this.sweepPending = false;
    this.messages.update((rows) => (rows.some(isProvisionalMessage) ? rows.filter((m) => !isProvisionalMessage(m)) : rows));
  }

  private runPendingSweep(): void {
    if (this.sweepPending) this.sweep();
  }

  /**
   * Show the title a transcript read brought, unless a later read has brought
   * one. A read that overlapped a change may hold the title from before it (the
   * Rename dialog's own write), so it is read again once the change is over.
   */
  private showTitle(title: string | undefined, read: number, changes: number): void {
    if (title === undefined || read < this.shown || read < this.titleRead) return;
    if (changes !== this.changes || this.writes.size > 0) {
      if (this.writes.size > 0) this.titleOwed = true;
      else this.readAgain = true;
      return;
    }
    this.titleRead = read;
    this.chat.update((chat) => (chat && chat.title !== title ? { ...chat, title } : chat));
  }

  private async readTranscriptOnce(): Promise<void> {
    this.titleOwed = false;
    const read = ++this.reads;
    const changes = this.changes;
    try {
      const data = await readTranscript(this.chatId, this.version);
      if (!data) return;
      if (data === 'gone') {
        this.forgetVersion(read);
        return;
      }
      this.lastReadOk = true;
      if (data.runOpen !== undefined) this.runOpen.set(data.runOpen);
      this.showTitle(data.title, read, changes);
      if (data.unchanged) {
        this.runPendingSweep();
        return;
      }
      if (this.isStale(data.version, read)) return;
      this.version = typeof data.version === 'number' ? data.version : null;
      this.apply(data.messages ?? []);
      this.runPendingSweep();
      const offSceneCharacters = data.offSceneCharacters;
      if (offSceneCharacters) this.chat.update((chat) => (chat ? { ...chat, offSceneCharacters } : chat));
    } catch (err) {
      // The next hint, or the socket's reconnect, tries again.
      this.lastReadOk = false;
      console.error('Failed to refresh chat transcript:', { error: getErrorMessage(err) });
    }
  }
}
