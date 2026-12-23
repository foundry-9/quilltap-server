import { Injectable, computed, effect, signal, untracked } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';

import { persistentState, type PersistentStateCodec } from '../../ui/persistent-state';
import { injectHelpCharacters, updateHelpChatPage } from './help-data';

/** A help page asked for by {@link HelpState.openHelpTopic}. */
export interface HelpTopicRequest {
  slug: string;
  /** New for every request; a reader of it acts when it changes. */
  nonce: number;
}

const SELECTED_KEY = 'quilltap:help-chat-selected-characters';

const IDS: PersistentStateCodec<string[]> = {
  parse: (raw) => {
    try {
      const ids: unknown = JSON.parse(raw);
      return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : undefined;
    } catch {
      return undefined;
    }
  },
  serialize: (ids) => JSON.stringify(ids),
};

/**
 * What outlives the Help dialog: whether it is open, the conversation, the
 * chosen characters, the page asked for and the unsent question. The state of
 * `HelpChatProvider` (`components/providers/help-chat-provider.tsx`). What is
 * drawn in Help reads it here; everything else opens Help through `HelpChat`.
 */
@Injectable({ providedIn: 'root' })
export class HelpState {
  private readonly characters = injectHelpCharacters();

  private readonly open = signal(false);
  readonly isOpen = this.open.asReadonly();
  /** The conversation on show in Ask, or null for the launcher. */
  readonly currentChatId = signal<string | null>(null);
  private readonly request = signal<HelpTopicRequest | null>(null);
  /** The page last asked for; null once the dialog closes or opens without one. */
  readonly topicRequest = this.request.asReadonly();
  /** The unsent text in Ask, so closing Help does not throw it away (#616). */
  readonly askDraft = signal('');

  /** The help characters with a model to answer on. */
  readonly eligibleCharacters = computed(() => (this.characters.data()?.characters ?? []).filter((one) => one.hasToolCapableProfile));
  readonly isEligible = computed(() => this.eligibleCharacters().length > 0);
  readonly eligibilityLoading = computed(() => this.characters.isPending());
  private readonly selected = persistentState<string[]>(SELECTED_KEY, [], IDS);
  readonly selectedCharacterIds = this.selected.asReadonly();

  private readonly workspacePageUrl = signal<string | null>(null);
  /** The page the person is on: the focused tab's address (#247). */
  readonly currentPageUrl = computed(() => this.workspacePageUrl() ?? window.location.pathname);

  private nonce = 0;

  constructor() {
    // Somebody is always chosen to answer, where anybody can.
    effect(() => {
      const [first] = this.eligibleCharacters();
      if (first && this.selected().length === 0) this.selected.set([first.id]);
    });
    // An open conversation is told when its reader changes page.
    let previous = untracked(this.currentPageUrl);
    effect(() => {
      const pageUrl = this.currentPageUrl();
      if (pageUrl === previous) return;
      previous = pageUrl;
      const chatId = untracked(this.currentChatId);
      if (!untracked(this.open) || !chatId) return;
      updateHelpChatPage(chatId, pageUrl).catch((error: unknown) =>
        console.error('[HelpChat] Failed to update the conversation’s page', { error: getErrorMessage(error) }),
      );
    });
  }

  /** Open Help on its launcher, where past conversations are listed. */
  openHelpChat(): void {
    this.currentChatId.set(null);
    this.request.set(null);
    this.open.set(true);
  }

  /**
   * Open Help's Guide on the page `slug`. A dialog that is already open keeps
   * its conversation, so nothing typed in it is lost.
   */
  openHelpTopic(slug: string): void {
    if (!this.open()) this.currentChatId.set(null);
    this.request.set({ slug, nonce: ++this.nonce });
    this.open.set(true);
  }

  close(): void {
    this.open.set(false);
    this.request.set(null);
  }

  toggleCharacter(id: string): void {
    this.selected.update((ids) => (ids.includes(id) ? ids.filter((one) => one !== id) : [...ids, id]));
  }

  reportWorkspacePageUrl(href: string | null): void {
    this.workspacePageUrl.set(href);
  }
}
