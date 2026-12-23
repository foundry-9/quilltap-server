import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { ApiFetchError, apiErrorMessage } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import type { ComposerSeed } from '../../ui/help-chat-composer';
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
 * back. The part of `HelpChatDialog` (`components/help-chat/HelpChatDialog.tsx`)
 * that is not drawing. Provided by the dialog, which stays while Help is
 * closed.
 *
 * A question the server never took comes back to the composer, above anything
 * typed since; one it has stays in the conversation.
 */
@Injectable()
export class HelpConversation {
  private readonly help = inject(HelpState);
  private readonly queryClient = inject(QueryClient);

  readonly messages = signal<readonly HelpMessage[]>([]);
  readonly speakers = signal<ReadonlyMap<string, HelpSpeaker>>(new Map());
  readonly stream = helpStream((chatId) => void this.load(chatId));
  /** Why a conversation could not be started. */
  readonly createError = signal<string | null>(null);
  /** Why the conversation on show could not be read. */
  readonly loadError = signal<string | null>(null);
  /** Text for the composer to take up. */
  readonly seed = signal<ComposerSeed | null>(null);

  /** How many turns have ended here, however they ended; one left for another conversation is not counted. */
  readonly turnsEnded = signal(0);

  private readonly loading = signal(false);
  readonly busy = computed(() => this.stream.isStreaming() || this.loading());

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
        if (chatId) void this.load(chatId);
      });
    });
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

  /** Show a past conversation, or the launcher. A reply still arriving in the one being left ends (#303). */
  goTo(chatId: string | null): void {
    this.stream.stop();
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
    this.listAgain();
    if (outcome !== 'left') this.turnsEnded.update((turns) => turns + 1);
    if (outcome !== 'failed') return;

    // Whether the server has the question decides where its words belong.
    let saved: HelpMessage[] | null = null;
    try {
      saved = await fetchHelpMessages(chatId);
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
      const messages = await fetchHelpMessages(chatId);
      if (!current()) return;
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
