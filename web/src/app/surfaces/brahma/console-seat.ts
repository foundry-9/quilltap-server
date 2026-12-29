import { computed, effect, inject, linkedSignal, signal, untracked } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { pickProfileId } from '@/lib/profiles/pick';
import { ApiFetchError, apiErrorMessage } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { ConsoleContextRef } from '@/lib/schemas/chat.types';
import { chipsFromPending, chipsFromResolved, contextItemKey, type ContextChip, type PendingContextItem } from '@/lib/ui/brahma-console/context-chips';

import { injectConsoleAttachments } from '../../data/console-attachments';
import { consoleStream, type ConsoleStream } from '../../data/console-stream';
import { RealtimeService } from '../../data/realtime.service';
import { foundRun } from '../../data/stop-turn';
import type { ComposerSend } from '../../ui/help-chat-composer';
import { persistentState, type PersistentStateCodec } from '../../ui/persistent-state';
import { ToastService } from '../../ui/toast.service';
import {
  BRAHMA_CONSOLE_API,
  createConsoleChat,
  injectConsoleChat,
  injectConsoleMessages,
  setConsoleContext,
  setConsoleModel,
  type ConsoleChatDetail,
  type ConsoleMessage,
  type ConsoleTranscript,
} from './console-data';
import { ConsoleEngines } from './console-engines';
import { isQuestion } from './transcript';

/** The id of the conversation last looked at; empty for none. */
const CHAT_ID: PersistentStateCodec<string | null> = { parse: (raw) => raw || null, serialize: (id) => id ?? '' };

/** A question on its way: shown until the transcript has it. */
interface SentQuestion {
  chatId: string;
  message: ConsoleMessage;
  /** The messages that were there before it. */
  before: ReadonlySet<string>;
}

/** The questions the server has not shown it has yet. One stored message answers for one question. */
function stillWaiting(sent: readonly SentQuestion[], stored: readonly ConsoleMessage[]): ConsoleMessage[] {
  const taken = new Set<string>();
  return sent.flatMap(({ message, before }) => {
    const found = stored.find((one) => isQuestion(one) && one.content === message.content && !before.has(one.id) && !taken.has(one.id));
    if (!found) return [message];
    taken.add(found.id);
    return [];
  });
}

/**
 * One place at the Brahma Console: which conversation it is on, the engine, the
 * Writing Assistant's switch and sources, what is being asked and what is being
 * answered. The tab and the floating dialog each have their own, so they can be
 * on different conversations. Its state, apart from the drawing.
 */
export class ConsoleSeat {
  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);
  private readonly engines = inject(ConsoleEngines);
  private readonly realtime = inject(RealtimeService);
  private readonly remembered: ReturnType<typeof persistentState<string | null>>;

  /** The conversation on show, or null for the launcher. */
  readonly chatId;
  private readonly launcherEngine = signal<string | null>(null);
  readonly pendingWriting = signal(false);
  private readonly pendingContext = signal<readonly PendingContextItem[]>([]);

  readonly attachments = injectConsoleAttachments(BRAHMA_CONSOLE_API);
  readonly messages = injectConsoleMessages(
    () => this.chatId(),
    (chatId, error) => {
      // Deleted elsewhere: back to the launcher.
      if (error instanceof ApiFetchError && error.status === 404 && this.chatId() === chatId) this.showLauncher();
    },
  );
  readonly detail = injectConsoleChat(() => this.chatId());

  /** A reply belongs to the conversation it was asked in, whichever is on show. */
  private readonly streams = signal<ReadonlyMap<string, ConsoleStream>>(new Map());
  readonly stream = computed(() => this.streams().get(this.chatId() ?? '') ?? null);
  private readonly underWay = signal<ReadonlySet<string>>(new Set());
  /** The server is writing a reply this seat holds no stream of: the page was read again mid-reply, or another page asked. */
  readonly found = computed(() => !this.underWay().has(this.chatId() ?? '') && (this.messages.data()?.runOpen ?? false));
  private readonly foundRun = foundRun(BRAHMA_CONSOLE_API, () => this.chatId(), (chatId) => this.readAgain(chatId));
  /** A question is being answered here, or its answer is being read back. */
  readonly busy = computed(() => this.underWay().has(this.chatId() ?? '') || this.found());
  /** Something Stop would end. */
  readonly running = computed(() => (this.stream()?.isStreaming() ?? false) || this.found());
  readonly stopping = computed(() => (this.stream()?.isStopping() ?? false) || this.foundRun.stopping());
  /** Why the last question, or the last Stop, came to nothing. */
  readonly runError = computed(() => this.stream()?.error() ?? this.foundRun.error());
  private readonly sent = signal<readonly SentQuestion[]>([]);
  readonly transcript = computed<readonly ConsoleMessage[]>(() => {
    const chatId = this.chatId();
    const stored = this.messages.data()?.messages ?? [];
    return [...stored, ...stillWaiting(this.sent().filter((one) => one.chatId === chatId), stored)];
  });

  /** Why a conversation could not be opened. */
  readonly openError = linkedSignal<string | null, string | null>({ source: () => this.chatId(), computation: () => null });
  readonly contextError = linkedSignal<string | null, string | null>({ source: () => this.chatId(), computation: () => null });
  private readonly savingContext = signal(false);

  readonly writing = computed(() => (this.chatId() ? this.detail.data()?.consoleMode === 'writing' : this.pendingWriting()));
  readonly contextLocked = computed(() => this.savingContext() || this.busy());
  readonly chips = computed<ContextChip[]>(() => {
    if (!this.writing()) return [];
    if (!this.chatId()) return chipsFromPending(this.pendingContext());
    const detail = this.detail.data();
    return chipsFromResolved(detail?.contextRefs ?? [], detail?.context ?? null);
  });
  /** On the launcher, until one is chosen, the engine the server would choose. */
  readonly engineId = computed(() =>
    this.chatId() ? (this.detail.data()?.consoleConnectionProfileId ?? null) : (this.launcherEngine() ?? pickProfileId(this.engines.all(), { lastResort: 'first' })),
  );

  private count = 0;

  /** Call it in an injection context. `storageKey` remembers this seat's conversation. */
  constructor(storageKey: string) {
    this.remembered = persistentState<string | null>(storageKey, null, CHAT_ID);
    // Its own signal: another browser window choosing a conversation must not change this one's.
    this.chatId = signal(untracked(this.remembered));
    // A run found open has ended: read the conversation again, its title included. The hint that says so does it while there is a socket.
    let was: string | null = null;
    effect(() => {
      const now = this.found() ? this.chatId() : null;
      const ended = was !== null && now === null && was === untracked(this.chatId) ? was : null;
      was = now;
      if (ended) untracked(() => void this.realtime.refreshUnlessConnected([queryKeys.brahmaConsole.messages(ended), queryKeys.brahmaConsole.chat(ended)]));
    });
  }

  /** End the reply being written, this seat's own or one found open. */
  stop(): void {
    void (this.found() ? this.foundRun.stop() : this.stream()?.stop());
  }

  open(chatId: string | null): void {
    this.chatId.set(chatId);
    this.remembered.set(chatId);
  }

  /** Back to past conversations and a fresh start. */
  showLauncher(): void {
    this.open(null);
    this.launcherEngine.set(null);
    this.clearPending();
    this.contextError.set(null);
    this.listAgain();
  }

  listAgain(): void {
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.brahmaConsole.pastChats });
  }

  /** Ask from here. Answers whether the server took the question; one it did not stays in the composer. */
  readonly send: ComposerSend = async (content, fileIds) => {
    let chatId = this.chatId();
    if (!chatId) {
      this.openError.set(null);
      const engine = this.launcherEngine();
      try {
        chatId = await createConsoleChat({
          ...(engine ? { connectionProfileId: engine } : {}),
          ...(this.pendingWriting() ? { mode: 'writing' as const, context: this.pendingContext().map((item) => item.ref) } : {}),
        });
      } catch (error) {
        console.error('[BrahmaConsole] Failed to open a conversation', { error: getErrorMessage(error) });
        this.openError.set(apiErrorMessage(error, 'The Console could not open a conversation.'));
        return false;
      }
      this.listAgain();
      // Unless they have gone to another meanwhile.
      if (this.chatId() === null) {
        this.open(chatId);
        this.launcherEngine.set(null);
        this.clearPending();
      }
    }
    const askedIn = chatId;
    return new Promise<boolean>((resolve) => void this.ask(askedIn, content, fileIds, resolve));
  };

  private async ask(chatId: string, content: string, fileIds: string[] | undefined, settled: (taken: boolean) => void): Promise<void> {
    const question = this.questionOf(chatId, content, fileIds);
    this.sent.update((all) => [...all, question]);
    this.underWay.update((all) => new Set(all).add(chatId));
    let taken = false;
    await this.streamFor(chatId).send(chatId, content, fileIds, {
      onAccepted: () => {
        taken = true;
        settled(true);
      },
    });
    if (!taken) {
      this.sent.update((all) => all.filter((one) => one !== question));
      settled(false);
    }
    // However it ended, the transcript has what was kept.
    await this.readAgain(chatId);
    this.sent.update((all) => {
      const stored = this.queryClient.getQueryData<ConsoleTranscript>(queryKeys.brahmaConsole.messages(chatId))?.messages ?? [];
      const waiting = new Set(stillWaiting(all.filter((one) => one.chatId === chatId), stored));
      return all.filter((one) => one.chatId !== chatId || waiting.has(one.message));
    });
    this.underWay.update((all) => new Set([...all].filter((one) => one !== chatId)));
  }

  private questionOf(chatId: string, content: string, fileIds: string[] | undefined): SentQuestion {
    const attachments = this.attachments
      .pending()
      .flatMap(({ id, filename, mimeType, status }) =>
        status === 'ready' && id && fileIds?.includes(id) ? [{ id, filename, mimeType, isImage: false, path: null, mountPointId: null, missing: false }] : [],
      );
    const stored = this.queryClient.getQueryData<ConsoleTranscript>(queryKeys.brahmaConsole.messages(chatId))?.messages ?? [];
    return {
      chatId,
      message: { id: `optimistic-${++this.count}`, role: 'USER', content, attachments },
      before: new Set(stored.map((message) => message.id)),
    };
  }

  private streamFor(chatId: string): ConsoleStream {
    const known = this.streams().get(chatId);
    if (known) return known;
    const stream = consoleStream({
      apiBase: BRAHMA_CONSOLE_API,
      onMessageComplete: () => void this.readAgain(chatId),
      onWarning: (message) => void this.toasts.warning(message),
    });
    this.streams.update((all) => new Map(all).set(chatId, stream));
    return stream;
  }

  private async readAgain(chatId: string): Promise<void> {
    this.listAgain();
    await Promise.all([
      this.queryClient.invalidateQueries({ queryKey: queryKeys.brahmaConsole.messages(chatId) }),
      this.queryClient.invalidateQueries({ queryKey: queryKeys.brahmaConsole.chat(chatId) }),
    ]);
  }

  private clearPending(): void {
    this.pendingWriting.set(false);
    this.pendingContext.set([]);
  }

  /** With a conversation open it goes on with the new engine; on the launcher the next one starts on it. */
  async chooseEngine(id: string): Promise<void> {
    const chatId = this.chatId();
    if (!chatId) {
      this.launcherEngine.set(id);
      return;
    }
    await this.change(
      chatId,
      { consoleConnectionProfileId: id },
      async () => void (await setConsoleModel(chatId, id)),
      (error) => this.toasts.error(apiErrorMessage(error, 'The engine could not be changed.')),
    );
  }

  addContext(items: readonly PendingContextItem[]): void {
    if (!this.chatId()) {
      const have = new Set(this.pendingContext().map((item) => contextItemKey(item.ref)));
      this.pendingContext.update((all) => [...all, ...items.filter((item) => !have.has(contextItemKey(item.ref)))]);
      return;
    }
    const refs = this.detail.data()?.contextRefs ?? [];
    const have = new Set(refs.map(contextItemKey));
    void this.saveContext([...refs, ...items.map((item) => item.ref).filter((ref) => !have.has(contextItemKey(ref)))]);
  }

  removeContext(chip: ContextChip): void {
    const kept = (ref: ConsoleContextRef): boolean => contextItemKey(ref) !== chip.key;
    if (!this.chatId()) this.pendingContext.update((all) => all.filter((item) => kept(item.ref)));
    else void this.saveContext((this.detail.data()?.contextRefs ?? []).filter(kept));
  }

  private async saveContext(contextRefs: ConsoleContextRef[]): Promise<void> {
    const chatId = this.chatId();
    if (!chatId || !this.detail.data()) return;
    this.savingContext.set(true);
    this.contextError.set(null);
    await this.change(
      chatId,
      { contextRefs },
      () => setConsoleContext(chatId, contextRefs),
      (error) => {
        if (this.chatId() === chatId) this.contextError.set(apiErrorMessage(error, 'The context could not be changed.'));
      },
    );
    this.savingContext.set(false);
  }

  /**
   * Show a change to a conversation at once and save it. A reading already on
   * its way would put the old value back, so it is dropped; the conversation is
   * read again when the save has ended, which also undoes one that failed.
   */
  private async change(
    chatId: string,
    part: Partial<ConsoleChatDetail>,
    save: () => Promise<Partial<ConsoleChatDetail> | void>,
    failed: (error: unknown) => void,
  ): Promise<void> {
    const key = queryKeys.brahmaConsole.chat(chatId);
    const show = (changed: Partial<ConsoleChatDetail>): void => {
      this.queryClient.setQueryData<ConsoleChatDetail>(key, (detail) => (detail ? { ...detail, ...changed } : detail));
    };
    const before = this.queryClient.getQueryData<ConsoleChatDetail>(key);
    await this.queryClient.cancelQueries({ queryKey: key });
    show(part);
    try {
      const saved = await save();
      if (saved) show({ contextRefs: saved.contextRefs, context: saved.context });
    } catch (error) {
      if (before) show(Object.fromEntries(Object.keys(part).map((name) => [name, before[name as keyof ConsoleChatDetail]])));
      failed(error);
    }
    await this.queryClient.invalidateQueries({ queryKey: key });
  }
}
