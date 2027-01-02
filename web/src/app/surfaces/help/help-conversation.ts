import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { ApiFetchError, apiErrorMessage } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { RealtimeService } from '../../data/realtime.service';
import { RUN_POLL_MS, foundRun } from '../../data/stop-turn';
import type { ComposerSeed } from '../../ui/help-chat-composer';
import { ToastService } from '../../ui/toast.service';
import { HelpState } from './help-state';
import {
  createHelpChat,
  fetchHelpMessages,
  fetchHelpParticipants,
  type HelpMessage,
  type HelpParticipant,
  type HelpSpeaker,
} from './help-data';
import { helpStream } from './help-stream';

const HELP_API = '/api/v1/help-chats';

const COULD_NOT_START = 'Could not start the conversation. Please try again.';

export const isUserMessage = (message: HelpMessage): boolean => message.role.toUpperCase() === 'USER';

/** Each participant's name and face, by participant id. */
function speakersOf(participants: readonly HelpParticipant[]): ReadonlyMap<string, HelpSpeaker> {
  return new Map(
    participants.flatMap((one): Array<[string, HelpSpeaker]> => {
      const name = one.character?.name || one.name;
      if (!name || !(one.character?.id || one.characterId)) return [];
      return [[one.id, { name, avatarUrl: one.character?.avatarUrl ?? one.avatarUrl ?? null }]];
    }),
  );
}

/**
 * The conversation in Help's Ask tab: starting one, sending, and reading it
 * back. The part of Help that is not drawing. Provided by the dialog, which
 * stays while Help is closed.
 *
 * A question the server never took comes back to the composer, above anything
 * typed since; one it has stays in the conversation.
 */
@Injectable()
export class HelpConversation {
  private readonly help = inject(HelpState);
  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);

  readonly messages = signal<readonly HelpMessage[]>([]);
  readonly speakers = signal<ReadonlyMap<string, HelpSpeaker>>(new Map());
  readonly stream = helpStream((chatId) => void this.load(chatId), (message) => void this.toasts.warning(message));
  /** Why a conversation could not be started. */
  readonly createError = signal<string | null>(null);
  /** Why the conversation on show could not be read. */
  readonly loadError = signal<string | null>(null);
  /** Text for the composer to take up. */
  readonly seed = signal<ComposerSeed | null>(null);

  /** How many turns have ended here, however they ended; one left for another conversation is not counted. */
  readonly turnsEnded = signal(0);

  private readonly loading = signal(false);
  /** The server has a run open here, as the last reading said. */
  private readonly runOpen = signal(false);
  /** The server is writing a reply no stream here carries: the page was read again mid-reply, or another page asked. */
  readonly found = computed(() => !this.stream.isStreaming() && this.runOpen());
  private readonly foundRun = foundRun(HELP_API, this.help.currentChatId, (chatId) => this.load(chatId));
  readonly answering = computed(() => this.stream.isStreaming() || this.found());
  readonly stopping = computed(() => this.stream.isStopping() || this.foundRun.stopping());
  /** Why the last question, or the last Stop, came to nothing. */
  readonly runError = computed(() => this.stream.error() ?? this.foundRun.error());
  readonly busy = computed(() => this.answering() || this.loading());

  /** The newest reading; an older one that answers late is dropped. */
  private reading = 0;
  private count = 0;

  constructor() {
    effect(() => {
      const chatId = this.help.currentChatId();
      untracked(() => {
        this.reading++;
        this.loading.set(false);
        this.messages.set([]);
        this.loadError.set(null);
        this.runOpen.set(false);
        if (chatId) void this.load(chatId);
      });
    });
    // A run found open has ended. One still being read counts: the reading may say it is open.
    const readAgain = (): void => {
      const chatId = this.help.currentChatId();
      if (chatId && !this.stream.isStreaming() && (this.runOpen() || this.loading())) void this.load(chatId);
    };
    const realtime = inject(RealtimeService);
    realtime.onTopic('chatRuns', readAgain, this.help.currentChatId);
    // A restore, an import or a wipe: the conversation may say something else now, or be gone.
    realtime.onTopic('all', () => {
      const chatId = this.help.currentChatId();
      if (chatId && !this.stream.isStreaming()) void this.load(chatId);
    });
    realtime.fallbackPoll(RUN_POLL_MS, readAgain, this.found);
    // The draft has the text by now; a composer drawn afresh starts from it.
    effect(() => {
      if (!this.help.isOpen()) this.seed.set(null);
    });
  }

  ask(question: string): void {
    this.createError.set(null);
    this.seed.set(null);
    const chatId = this.help.currentChatId();
    if (!chatId) {
      void this.start(question);
      return;
    }
    this.messages.update((messages) => [...messages, { id: `optimistic-${++this.count}`, role: 'USER', content: question }]);
    void this.send(chatId, question);
  }

  /** End the reply being written, one asked for here or one found open. */
  stop(): void {
    void (this.found() ? this.foundRun.stop() : this.stream.stop());
  }

  /** Show a past conversation, or the launcher. A reply still being written in the one being left ends (#303). */
  goTo(chatId: string | null): void {
    if (this.found()) void this.foundRun.stop();
    this.stream.leave();
    this.createError.set(null);
    this.seed.set(null);
    this.help.currentChatId.set(chatId);
  }

  private async start(question: string): Promise<void> {
    const eligible = this.help.eligibleCharacters();
    const chosen = this.help.selectedCharacterIds().filter((id) => eligible.some((one) => one.id === id));
    const characterIds = chosen.length > 0 ? chosen : eligible.slice(0, 1).map((one) => one.id);
    if (characterIds.length === 0) {
      this.createError.set('No character with a tool-capable connection profile is available to answer.');
      // The composer clears itself once this send has returned.
      queueMicrotask(() => this.giveBack(question));
      return;
    }
    let chat: { id: string; participants: HelpParticipant[] };
    try {
      chat = await createHelpChat(characterIds, this.help.currentPageUrl());
    } catch (error) {
      console.error('[HelpChat] Failed to start a conversation', { error: getErrorMessage(error) });
      this.createError.set(error instanceof ApiFetchError ? apiErrorMessage(error, COULD_NOT_START) : COULD_NOT_START);
      this.giveBack(question);
      return;
    }
    this.speakers.set(speakersOf(chat.participants));
    this.help.currentChatId.set(chat.id);
    this.listAgain();
    await this.send(chat.id, question);
  }

  private async send(chatId: string, question: string): Promise<void> {
    const before = new Set(this.messages().map((message) => message.id));
    const outcome = await this.stream.send(chatId, question);
    // A reading made during the run says it is open.
    if (outcome !== 'left') this.runOpen.set(false);
    this.listAgain();
    if (outcome !== 'left') this.turnsEnded.update((turns) => turns + 1);
    if (outcome !== 'failed') return;

    // Whether the server has the question decides where its words belong.
    let saved: readonly HelpMessage[] | null = null;
    try {
      const read = await fetchHelpMessages(chatId);
      saved = read.messages;
      if (this.help.currentChatId() === chatId) this.runOpen.set(read.runOpen);
    } catch (error) {
      console.error('[HelpChat] Failed to read the conversation after a failed turn', { error: getErrorMessage(error) });
    }
    const taken = saved?.some((message) => isUserMessage(message) && message.content === question && !before.has(message.id)) ?? false;
    if (this.help.currentChatId() === chatId) {
      this.messages.update((shown) => saved ?? shown.filter((message) => !message.id.startsWith('optimistic-')));
    }
    if (!taken) this.giveBack(question);
  }

  /** Read a conversation, if it is still the one on show. */
  private async load(chatId: string): Promise<void> {
    if (this.help.currentChatId() !== chatId) return;
    const own = ++this.reading;
    const current = () => own === this.reading;
    this.loading.set(true);
    try {
      const { messages, runOpen } = await fetchHelpMessages(chatId);
      if (!current()) return;
      this.runOpen.set(runOpen);
      this.messages.set(messages);
      this.loadError.set(null);
      const participants = await fetchHelpParticipants(chatId);
      if (current()) this.speakers.set(speakersOf(participants));
    } catch (error) {
      console.error('[HelpChat] Failed to read a conversation', { error: getErrorMessage(error) });
      if (current()) this.loadError.set(apiErrorMessage(error, 'Failed to load help chat messages'));
    } finally {
      if (current()) this.loading.set(false);
    }
  }

  private giveBack(question: string): void {
    const since = this.help.askDraft();
    const text = since.trim() ? `${question}\n${since}` : question;
    this.help.askDraft.set(text);
    this.seed.set({ text, nonce: ++this.count });
  }

  /** The list of past conversations is out of date. */
  private listAgain(): void {
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.helpChat.pastChats });
  }
}
