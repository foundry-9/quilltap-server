import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import { notifyQueueChange } from '@/lib/background-jobs/queue-status';
import { generateTemplateRenderingPatterns } from '@/lib/chat/annotations';
import { patchChat, type ChatPatch } from '@/lib/chat/patch-chat';
import { indexAvatarTimeline, type SalonAvatarSegment } from '@/lib/chat/salon-avatar';
import {
  calculateTurnStateFromHistory,
  createInitialTurnState,
  parseTurnQueue,
  findActiveUserParticipant,
  findUserParticipant,
  isAllLLMChat,
  isGroupChat,
  isMultiCharacterChat,
  isUserDrivenSeat,
  selectNextSpeaker,
  type TurnSelectionResult,
  type TurnState,
} from '@/lib/chat/turn-manager/client';
import { getConciergeState, shouldShowDangerStyling } from '@/lib/concierge/chat-override';
import { resolveConciergeSettings } from '@/lib/concierge/resolver';
import { ApiFetchError, apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { RoleplayTemplate } from '@/lib/schemas/template.types';
import { resolveChatSetting } from '@/lib/settings/chat-ladder';
import { greenRoomReducer, NO_GREEN_ROOMS } from '@/lib/ui/salon/green-room';
import { groupToolMessagesIntoAssistants } from '@/lib/ui/salon/group-tool-messages';
import { buildBoardRenderItems, buildRenderItems, insertGreenRoomItems, isNotice } from '@/lib/ui/salon/announcement-render-items';
import { postChatAction } from '@/lib/ui/salon/chat-actions';
import { describeRetryRefusal, retryUncensoredTurnUrl } from '@/lib/ui/salon/concierge-retry';
import { resolveMessageAvatar } from '@/lib/ui/salon/message-avatar';
import type { MessageAvatarInfo } from '@/lib/ui/salon/message-row';
import {
  isAllLLMRoom,
  toCharactersMap,
  toControlledCharacters,
  toLlmCharacters,
  toLlmParticipants,
  toParticipantData,
  toParticipantsAsBase,
} from '@/lib/ui/salon/participants';
import { isMessageVisibleToOperator, isOperatorAuthoredAnnouncement, isOperatorPartyToWhisper } from '@/lib/ui/salon/whisper-visibility';
import { isProvisionalMessage } from '@/lib/ui/salon/transcript-reconcile';
import type { CharacterData, Message } from '@/lib/ui/salon/types';
import type { ScenarioSelection } from '@/lib/ui/scenario/scenario-selection';
import { withDisguisedFace } from '@/lib/ui/disguises/ledger-overlay';
import { withBid, type StorytellerRoundResponse } from '@/lib/ui/salon/storyteller-board';
import { toTurnEvents } from '@/lib/ui/salon/turn-events';
import { isOffSceneMentionIntroduction } from '@/lib/services/host-notifications/off-scene-kinds';

import { injectChatSettings } from '../../data/chat-settings';
import { retryPictureUncensored } from '../../data/salon-staff';
import { injectRoleplayTemplates } from '../../data/profiles';
import { RealtimeService } from '../../data/realtime.service';
import { ToastService } from '../../ui/toast.service';
import { injectDisguiseLedger } from '../disguises/wearing-data';
import { SalonChatData } from './chat-data';
import { AutoScroll } from './auto-scroll';
import { injectChatMentions } from './chat-mentions';
import { ComposerState } from './composer-state';
import { LiveTools } from './live-tools';
import { MessageActions } from './message-actions';
import { Regeneration } from './regeneration';
import { SalonDialogs } from './salon-dialogs';
import { SalonPictures } from './salon-pictures';
import { TurnStreams, type Submission, type TurnStreamHost } from './turn-streams';
import { CallBoard } from '../salon-staff/call-board-state';

/** What a person may be in the middle of using: a field, a dialog, or a control worked with the arrow keys. */
const OCCUPYING = [
  'input, textarea, select, [contenteditable="true"]',
  '[role="dialog"], [role="alertdialog"]',
  '[role="separator"][tabindex], [role="slider"], [role="menu"], [role="listbox"], [role="radiogroup"]',
].join(', ');

/**
 * Whether the keyboard is in use somewhere already. A chat opening and the
 * end of a reply give the composer the focus; taken from a line being edited, a
 * dialog, or the edge of a drawer being widened (#988), the next keys would go in
 * the wrong place. A plain button does not count: after Send, Nudge or Skip the
 * caret goes to the composer.
 */
function isOccupiedElsewhere(): boolean {
  return !!document.activeElement?.closest(OCCUPYING);
}

/**
 * One open chat, and everything drawn from it: its state, without its markup.
 * The Salon's view provides it (with the services it is made of,
 * `SALON_PROVIDERS`) and calls {@link connect} once; every piece inside the
 * Salon, this lane's and the others', reads it.
 *
 * What the server owns is not decided here: who speaks next, what a turn
 * holds, and what the room contains are read, never worked out a second way.
 * The turn state is the shared `turn-manager`'s own calculation, for display.
 */
@Injectable()
export class SalonSession {
  readonly data = inject(SalonChatData);
  readonly streams = inject(TurnStreams);
  readonly tools = inject(LiveTools);
  readonly composer = inject(ComposerState);
  readonly regeneration = inject(Regeneration);
  readonly actions = inject(MessageActions);
  /** Staff announcements beside the lines, where the chat is wide enough (L5). */
  readonly callBoard = inject(CallBoard);
  private readonly toasts = inject(ToastService);
  private readonly queryClient = inject(QueryClient);
  private readonly realtime = inject(RealtimeService);
  private readonly settingsQuery = injectChatSettings();

  private readonly chatIdState = signal('');
  readonly chatId = this.chatIdState.asReadonly();
  /** The names and faces the seats go by, now and when each line was written (L16). The view gives it to everything drawn in the chat. */
  readonly disguises = injectDisguiseLedger(this.chatId).overlay;
  readonly chat = this.data.chat;
  readonly messages = this.data.messages;
  readonly settings = computed(() => this.settingsQuery.data());

  // --- who is in the room --------------------------------------------------------

  private readonly participants = computed(() => this.chat()?.participants ?? null);
  readonly participantsAsBase = computed(() => toParticipantsAsBase(this.participants()));
  readonly participantData = computed(() => toParticipantData(this.participants()));
  readonly llmCharacters = computed(() => toLlmCharacters(this.participants()));
  readonly charactersMap = computed(() => toCharactersMap(this.participants()));
  readonly userParticipantId = computed(() => findUserParticipant(this.participantsAsBase())?.id ?? null);
  readonly isMultiChar = computed(() => this.participantsAsBase().length > 0 && isMultiCharacterChat(this.participantsAsBase()));
  readonly isGroupChat = computed(() => isGroupChat(this.participantsAsBase()));
  private readonly activeCount = computed(() => this.participantsAsBase().filter((p) => p.isActive).length);
  readonly hasActiveCharacters = computed(() => this.activeCount() > 0);
  readonly isSingleCharacterChat = computed(() => this.activeCount() === 1);
  readonly isAllLLM = computed(() => isAllLLMRoom(this.participantsAsBase(), this.messages()));

  /**
   * Seats the operator has taken over this session, and the one they speak as:
   * an overlay, never the seat's own `controlledBy`. L4's actions write them.
   */
  readonly impersonatingParticipantIds = signal<string[]>([]);
  readonly activeTypingParticipantId = signal<string | null>(null);
  readonly controlledCharacters = computed(() =>
    toControlledCharacters(this.participantData(), this.impersonatingParticipantIds()),
  );
  readonly llmParticipants = computed(() => toLlmParticipants(this.participantData(), this.impersonatingParticipantIds()));

  readonly isAutonomousRoom = computed(() => this.chat()?.chatType === 'autonomous');
  /** An ordinary chat where the operator plays nobody: the server refuses a post in their voice (#671). */
  readonly seatless = computed(() => {
    const chat = this.chat();
    return !!chat && (chat.chatType ?? 'salon') === 'salon' && this.controlledCharacters().length === 0;
  });

  /** The seat a typed line is filed under, resolved as the server resolves it. */
  readonly speakingSeat = computed(() => {
    const active = this.activeTypingParticipantId();
    const seat = findActiveUserParticipant(this.participantsAsBase(), active, this.impersonatingParticipantIds());
    const id = seat?.id ?? active;
    return id ? (this.participantData().find((p) => p.id === id) ?? null) : null;
  });

  // --- whose turn it is, for display ------------------------------------------------

  readonly isPaused = signal(false);
  readonly turnState = signal<TurnState>(createInitialTurnState());
  readonly turnSelection = signal<TurnSelectionResult | null>(null);
  private turnRestored = false;
  /** A seat taken over by hand, and the last line spoken when it was: it keeps the floor until the next. */
  private floor: { participantId: string; since: Spoken } | null = null;

  // --- the transcript ------------------------------------------------------------------

  /** Whispers between others are shown too. */
  readonly showAllWhispers = signal(false);
  /** Staff announcements a person has opened. */
  readonly expandedAnnouncements = signal<ReadonlySet<string>>(new Set());
  /** The seats the operator owns. Those only taken over are {@link impersonatingParticipantIds}. */
  readonly userParticipantIds = computed(
    () => new Set((this.participants() ?? []).filter((p) => p.controlledBy === 'user').map((p) => p.id)),
  );
  /** The seats the operator hears whispers through: their own, and those they hold for now. */
  private readonly operatorSeats = computed(() => ({
    userParticipantIds: this.userParticipantIds(),
    takenOverParticipantIds: new Set(this.impersonatingParticipantIds()),
  }));
  /** The transcript as it is drawn: whispers filtered, and each character's tool calls folded into its line. */
  readonly renderMessages = computed(() =>
    groupToolMessagesIntoAssistants(
      this.messages().filter(
        (message) =>
          !isOffSceneMentionIntroduction(message) &&
          isMessageVisibleToOperator(message, {
            showAllWhispers: this.showAllWhispers(),
            ...this.operatorSeats(),
          }),
      ),
    ),
  );

  private readonly greenRooms = signal(NO_GREEN_ROOMS);
  /** The opening (or a watched arrival) being narrated above the transcript. */
  readonly pinnedGreenRoom = computed(() => {
    const last = this.greenRooms().rooms.at(-1);
    return last && !last.docked ? last : null;
  });
  readonly renderItems = computed(() =>
    insertGreenRoomItems(
      this.callBoard.on()
        ? buildBoardRenderItems(this.renderMessages())
        : buildRenderItems(this.renderMessages(), this.expandedAnnouncements() as Set<string>),
      this.greenRooms().rooms.filter((room) => room.docked),
    ),
  );

  /** Seat to the name it goes by now. */
  readonly participantNames = computed<Record<string, string>>(() => {
    const names: Record<string, string> = {};
    for (const p of this.participants() ?? []) {
      if (p.character?.name) names[p.id] = this.disguises().shownName(p.id, p.character.name);
    }
    return names;
  });
  /** Character to name, for an announcement a character makes: the seated first, then the off-scene cards. */
  readonly announcerNames = computed<Record<string, string>>(() => {
    const names: Record<string, string> = {};
    for (const c of this.chat()?.offSceneCharacters ?? []) if (c.name) names[c.id] = c.name;
    for (const p of this.participants() ?? []) if (p.character?.name) names[p.character.id] = p.character.name;
    return names;
  });

  // --- how it is drawn --------------------------------------------------------------------

  readonly showAvatars = computed(() => {
    const mode = this.settings()?.avatarDisplayMode;
    if (!mode) return true;
    return mode === 'GROUP_ONLY' ? this.isGroupChat() : mode === 'ALWAYS';
  });
  readonly showThinking = computed(
    () => resolveChatSetting('showThinking', { chat: this.chat(), instance: this.settings() }).value,
  );
  readonly thinkingCollapsed = computed(() => this.settings()?.thinkingDisplay?.defaultCollapsed ?? true);
  readonly conciergeDisplay = computed(() => resolveConciergeSettings(this.settings(), this.chat()).display);
  readonly isDangerousChat = computed(() => shouldShowDangerStyling(this.chat()));
  /** "Try uncensored" is offered everywhere but in a Locked chat. */
  readonly canTryUncensored = computed(() => this.chat() !== null && getConciergeState(this.chat()) !== 'locked');

  private readonly templates = injectRoleplayTemplates<RoleplayTemplate>(() => ({
    enabled: !!this.chat()?.roleplayTemplateId,
  }));
  /** The chat's roleplay template, with its patterns derived when it carries none. */
  readonly template = computed<RoleplayTemplate | null>(() => {
    const id = this.chat()?.roleplayTemplateId;
    const template = id ? this.templates.data()?.find((row) => row.id === id) : undefined;
    if (!template) return null;
    return template.renderingPatterns?.length
      ? template
      : { ...template, renderingPatterns: generateTemplateRenderingPatterns(template) };
  });

  private readonly timeline = injectQuery(() => ({
    queryKey: queryKeys.chats.avatarTimeline(this.chatId()),
    queryFn: ({ signal }: { signal: AbortSignal }) =>
      apiFetch<{ data: SalonAvatarSegment[] }>(`/api/v1/chats/${this.chatId()}?action=avatar-timeline`, { signal }),
    enabled: !!this.chatId(),
    refetchInterval: this.realtime.refetchInterval(30_000),
  }));
  private readonly timelineIndex = computed(() => indexAvatarTimeline(this.timeline.data()?.data ?? []));

  /** Who a line is drawn as: the name and face in force when it was written. */
  avatarOf(message: Message): MessageAvatarInfo | null {
    const chat = this.chat();
    return resolveMessageAvatar(
      {
        participants: chat?.participants,
        offSceneCharacters: chat?.offSceneCharacters,
        user: chat?.user,
        timeline: this.timelineIndex(),
        nameAt: this.disguises().nameAt,
      },
      message,
    );
  }

  /** A seat's character as the room sees them now, for a reply still arriving. */
  shownCharacter(participantId: string | null | undefined): CharacterData | undefined {
    const character = this.participants()?.find((p) => p.id === participantId)?.character;
    return character ? (withDisguisedFace(character, this.disguises().disguiseAt(participantId)) as CharacterData) : undefined;
  }

  readonly respondingCharacter = computed(() => {
    // Whose reply it is that another page asked for is not known here, unless there is only one to give it.
    if (this.streams.runElsewhere() && this.isGroupChat()) return undefined;
    return (
      this.shownCharacter(this.streams.respondingParticipantId()) ??
      this.participants()?.find((p) => p.type === 'CHARACTER' && p.isActive)?.character ??
      undefined
    );
  });

  /** The scene being chosen or written in the drawer (`ChatScenarioControl`): kept here, so folding the drawer or opening another section does not lose it. */
  readonly scenarioDraft = signal<{ selection: ScenarioSelection; text: string } | null>(null);
  /** The line whose speaker is being changed, while that dialog is open. */
  readonly reattributing = signal<string | null>(null);
  /** This lane's own dialogs. */
  readonly libraryPickerOpen = signal(false);
  readonly generateImageOpen = signal(false);
  /** An autonomous room's settings, opened from its notice and its drawer (L4). */
  readonly editingEnclave = signal(false);
  /** The chat's name chips, by the message each belongs to. */
  readonly mentions = injectChatMentions(this.chatId);

  /** Whether a whisper is shown only because all whispers are: the operator is not party to it. */
  isOverheard(message: Message): boolean {
    const targets = message.targetParticipantIds;
    if (!targets?.length || message.systemSender || isOperatorAuthoredAnnouncement(message)) return false;
    return !isOperatorPartyToWhisper(message, this.operatorSeats());
  }

  // --- the wiring ----------------------------------------------------------------------------

  /** Ties the session to its chat. Called once by the view, in an injection context. */
  connect(chatId: string, page: { scrollOnUserMessage: () => void; scrollOnStreamComplete: () => void; scrollAfterDelete: (next: string | null) => void }): void {
    this.chatIdState.set(chatId);
    this.data.connect(chatId);
    this.composer.connect(chatId);
    this.streams.connect({
      chatId,
      isMultiChar: this.isMultiChar,
      hasActiveCharacters: this.hasActiveCharacters,
      participantsAsBase: this.participantsAsBase,
      isPaused: this.isPaused,
      activeTypingParticipantId: this.activeTypingParticipantId,
      impersonatingParticipantIds: this.impersonatingParticipantIds,
      firstCharacterParticipantId: () => this.participants()?.find((p) => p.type === 'CHARACTER' && p.isActive)?.id ?? null,
      setPauseState: (paused) => void this.setPauseState(paused),
      scrollOnUserMessage: page.scrollOnUserMessage,
      scrollOnStreamComplete: page.scrollOnStreamComplete,
      focusComposer: () => void this.focusComposerIfFree({ preventScroll: true }),
      clearComposer: () => this.composer.clear(),
      restoreToComposer: (unsaved) => this.composer.restore(unsaved),
      onStorytellerEvent: (event) => this.storyteller(event),
      onGreenRoom: (event) => this.greenRooms.update((rooms) => greenRoomReducer(rooms, { type: 'event', event })),
    });
    this.actions.connect({
      returnToComposer: (line) => void this.composer.restore(line),
      focusComposer: () => this.composer.focus(),
      scrollAfterDelete: page.scrollAfterDelete,
    });
    this.followServer();
    this.followTurn();

    void this.data.fetchChat().then(() => this.openIfCast());
    void this.data.fetchChatMemoryCount();
  }

  /**
   * Give the composer the caret when nobody asked for it (a chat opens, a turn
   * ends): only if the keyboard is not in use elsewhere. Answers whether it was free.
   */
  focusComposerIfFree(options?: FocusOptions): boolean {
    if (isOccupiedElsewhere()) return false;
    this.composer.focus(options);
    return true;
  }

  /** Open or fold away an announcement: on the Call Board its entry there, else its chip in the column. */
  toggleAnnouncement(messageId: string): void {
    const message = this.callBoard.on() ? this.messages().find((m) => m.id === messageId) : undefined;
    if (message && isNotice(message)) {
      this.callBoard.toggleNotice(messageId, document.getElementById(`message-${messageId}`));
      return;
    }
    this.expandedAnnouncements.update((open) => {
      const next = new Set(open);
      if (!next.delete(messageId)) next.add(messageId);
      return next;
    });
  }

  beginGreenRoom(title: string): void {
    const priorMessageIds = this.messages().map((m) => m.id);
    this.greenRooms.update((rooms) => greenRoomReducer(rooms, { type: 'begin', title, priorMessageIds }));
  }

  dockGreenRoom(id: string): void {
    this.greenRooms.update((rooms) => greenRoomReducer(rooms, { type: 'dock', id }));
  }

  toggleGreenRoom(id: string): void {
    this.greenRooms.update((rooms) => greenRoomReducer(rooms, { type: 'toggle', id }));
  }

  /** Re-roll a line on the Concierge's uncensored desk. */
  tryUncensored(messageId: string): void {
    void this.regeneration.regenerate(messageId, retryUncensoredTurnUrl(this.chatId(), messageId));
  }

  /**
   * In Their Own Words (L4) takes a line over before it is sent, when the seat
   * is one the operator has taken over and the setting is on. It answers true
   * when it has; the words are then still in the composer.
   */
  interceptSend: ((submission: Submission) => boolean) | null = null;
  /** What Send says it will do, where that is not simply to send (L4: In Their Own Words); else null. */
  readonly sendCue = signal<string | null>(null);

  /**
   * Send what the composer holds, as established fact when it is armed or
   * `asFact` says so. False when nothing was sent. While a file is on its way
   * up nothing is: the line would leave without it, and the file join the next.
   */
  sendComposer(asFact: boolean): boolean {
    if (this.composer.uploading()) {
      this.toasts.info('One moment — your attachment is still in transit. Send again once it arrives.');
      if (asFact && this.composer.text().trim()) this.composer.factArmed.set(true);
      return false;
    }
    const establishedFact = asFact || this.composer.factArmed();
    const submission: Submission = {
      text: this.composer.text(),
      attachedFiles: this.composer.attachedFiles(),
      pendingToolResults: this.composer.pendingToolResults(),
      establishedFact,
    };
    if (establishedFact) {
      if (!submission.text.trim()) {
        this.toasts.info('A fact must be written down — attachments alone cannot be established.');
        return false;
      }
      // Armed until the words have left, so a line that stays or comes back is still a fact.
      this.composer.factArmed.set(true);
    } else if (!submission.text.trim() && submission.attachedFiles.length === 0 && submission.pendingToolResults.length === 0) {
      return this.interceptSend?.(submission) ?? false;
    }
    if (this.streams.closing()) {
      // The words stay in the composer, shut, until the floor is free, and are read again then.
      void this.streams.whenFree().then((free) => {
        if (free) this.sendComposer(false);
      });
      return true;
    }
    if (!establishedFact && this.interceptSend?.(submission)) {
      return true;
    }
    void this.streams.send(submission);
    return true;
  }

  /** One action that changes the chat, or a seat in it: a read that overlaps it does not undo it. */
  change<T = unknown>(action: string, body?: unknown, method: 'POST' | 'DELETE' = 'POST'): Promise<T> {
    return this.data.changing(postChatAction<T>(this.chatId(), action, body, method));
  }

  /** A turn has been asked for, and waits for the floor or for the server's word: another press does nothing. Set by the room (L4). */
  readonly turnAsked = signal(false);

  /** The chat's story background, or null (none, or the Salon's images are hidden). Set by the view. */
  readonly backdrop = signal<{ url: string; fileId: string | null; filename: string | null } | null>(null);
  /** Set by the view: watches for a backdrop that has been asked for. */
  watchBackground: () => void = () => {};

  /** Send a refused backdrop to the uncensored desk; the refusal's own painters are not asked again. */
  async retryBackground(refusalMessageId: string): Promise<void> {
    try {
      await postChatAction(this.chatId(), 'retry-image-uncensored', { kind: 'background', refusalMessageId });
      this.toasts.success('Backdrop commissioned from the uncensored desk');
      notifyQueueChange();
      this.watchBackground();
    } catch (err) {
      this.toasts.error(this.retryRefusal(err, 'Failed to queue the backdrop'));
    }
  }

  /** Pictures being painted again: a second press on one is let go. */
  private readonly repainting = new Set<string>();

  /** Have a refused picture painted at the uncensored desk: "Try uncensored" on a tool's row (L6). */
  async retryPicture(toolMessageId: string): Promise<void> {
    if (this.repainting.has(toolMessageId)) return;
    this.repainting.add(toolMessageId);
    this.toasts.info('The Concierge has taken the commission across the street…');
    try {
      await retryPictureUncensored(this.chatId(), toolMessageId);
      await this.data.fetchChat();
      this.toasts.success('The uncensored desk has delivered the picture');
    } catch (err) {
      this.toasts.error(this.retryRefusal(err, 'The uncensored desk could not produce the picture'));
    } finally {
      this.repainting.delete(toolMessageId);
    }
  }

  /** Why the Concierge would not take a picture elsewhere, in his words where he gave a reason. */
  private retryRefusal(err: unknown, fallback: string): string {
    const code = err instanceof ApiFetchError && err.status === 409 ? (err.info as { error?: unknown } | null)?.error : null;
    return describeRetryRefusal(code) ?? apiErrorMessage(err, fallback);
  }

  async resend(message: Message): Promise<void> {
    this.streams.turnError.set(null);
    await this.actions.resend(message);
  }

  async overrideDangerFlag(messageId: string): Promise<void> {
    try {
      await this.data.changing(apiFetch(`/api/v1/chats/${this.chatId()}/messages/${messageId}?action=override-danger-flag`, { method: 'POST' }));
      await this.data.fetchChat();
    } catch (err) {
      if (!(err instanceof ApiFetchError)) console.error('Failed to override danger flag', err);
      this.toasts.error(apiErrorMessage(err, 'Could not clear the danger flag on that message.'));
    }
  }

  /** Pause or resume, here and on the chat. A failed write is logged, and the next read settles it. */
  async setPauseState(paused: boolean): Promise<void> {
    this.isPaused.set(paused);
    this.data.chat.update((chat) => (chat ? { ...chat, isPaused: paused } : chat));
    await this.persist({ isPaused: paused }, 'pause state');
  }

  readonly documentEditingMode = computed(() => this.chat()?.documentEditingMode ?? false);

  async toggleDocumentEditingMode(): Promise<void> {
    const documentEditingMode = !this.documentEditingMode();
    this.data.chat.update((chat) => (chat ? { ...chat, documentEditingMode } : chat));
    await this.persist({ documentEditingMode }, 'document editing mode');
  }

  private async persist(patch: ChatPatch, what: string): Promise<void> {
    try {
      await this.data.changing(patchChat(this.chatId(), patch));
    } catch (error) {
      console.error(`[Chat] Failed to persist ${what}`, error instanceof ApiFetchError ? error.status : error);
    }
  }

  /** A chat that was cast but not opened is opened here, once, and narrated in the Green Room. */
  private async openIfCast(): Promise<void> {
    const state = this.chat()?.openingState;
    if (!state || state === 'done') return;
    this.beginGreenRoom('The Green Room');
    await this.streams.open();
    this.greenRooms.update((rooms) => greenRoomReducer(rooms, { type: 'end' }));
  }

  private storyteller(event: Parameters<TurnStreamHost['onStorytellerEvent']>[0]): void {
    const key = queryKeys.chats.storytellerRound(this.chatId());
    if (event.kind === 'round') {
      this.queryClient.setQueryData<StorytellerRoundResponse>(key, { round: event.round });
    } else if (event.kind === 'bid') {
      this.queryClient.setQueryData<StorytellerRoundResponse>(key, (previous) =>
        previous?.round && previous.round.id === event.roundId ? { round: withBid(previous.round, event.bid) } : previous,
      );
    } else {
      void this.queryClient.invalidateQueries({ queryKey: key });
    }
  }

  /** Take the pause, the seats taken over and who speaks from each read of the chat. */
  private followServer(): void {
    effect(() => {
      const paused = this.chat()?.isPaused;
      if (paused === undefined) return;
      this.isPaused.set(paused);
      if (!paused) this.streams.pauseLifted();
    });

    // Each read brings a new list, and each is applied, even one with the same
    // seats as the last: a seat taken over here since is only in the local list (#313).
    const ids = computed(() => this.chat()?.impersonatingParticipantIds);
    const speaking = computed(() => this.chat()?.activeTypingParticipantId);
    effect(() => {
      const taken = ids();
      const active = speaking();
      if (!taken) return;
      untracked(() => {
        // Seats the server has just let go of (another window, a profile chosen).
        const dropped = this.impersonatingParticipantIds().filter((id) => !taken.includes(id));
        this.impersonatingParticipantIds.set(taken);
        // The stored speaker is only where a visit starts: applied on every read
        // it would undo the turn's own choice and the operator's.
        this.activeTypingParticipantId.update((current) => {
          if (current && dropped.includes(current)) return active && !dropped.includes(active) ? active : null;
          return taken.length === 0 ? current : (current ?? active ?? null);
        });
      });
    });
  }

  /** Give the floor to a seat the operator has just taken. Reading the chat again does not take it from them; the next line does. */
  takeFloor(participantId: string): void {
    this.floor = { participantId, since: spokenSince(this.messages()) };
    this.turnSelection.set({ nextSpeakerId: participantId, reason: 'queue', cycleComplete: false });
  }

  /** The server has said whose turn it is, which outranks the seat taken by hand: a pass, a queue, a new round. */
  releaseFloor(): void {
    this.floor = null;
  }

  /** The turn queue, as the server holds it or is about to: kept with the chat too, so the turn worked out again keeps it. */
  setTurnQueue(queue: readonly string[]): void {
    this.data.chat.update((chat) => (chat ? { ...chat, turnQueue: JSON.stringify(queue) } : chat));
    this.turnState.update((state) => ({ ...state, queue: [...queue] }));
  }

  private followTurn(): void {
    const recorded = computed(() => ({
      spoken: this.chat()?.spokenThisCycleParticipantIds,
      order: this.chat()?.cycleOrderParticipantIds,
      last: this.chat()?.lastTurnParticipantId,
    }), { equal: (a, b) => a.spoken === b.spoken && a.order === b.order && a.last === b.last });

    effect(() => {
      const participants = this.participantsAsBase();
      const messages = this.messages();
      const { spoken, order, last } = recorded();
      if (participants.length === 0 || messages.length === 0) return;
      const userParticipantId = this.userParticipantId();
      const state = calculateTurnStateFromHistory({
        messages: toTurnEvents(messages) as Parameters<typeof calculateTurnStateFromHistory>[0]['messages'],
        participants,
        userParticipantId,
        spokenThisCycleParticipantIds: spoken,
        cycleOrderParticipantIds: order,
        turnQueue: untracked(this.chat)?.turnQueue,
      });
      let selection = selectNextSpeaker(participants, this.charactersMap(), state, userParticipantId);
      // The first time, the turn stands where the chat left it.
      if (!this.turnRestored && last !== undefined) {
        this.turnRestored = true;
        if (last === null) {
          if (selection.nextSpeakerId !== null && !isAllLLMChat(participants)) {
            selection = { ...selection, nextSpeakerId: null, reason: 'user_turn' };
          }
        } else if (selection.nextSpeakerId !== last && participants.some((p) => p.id === last && p.isActive)) {
          selection = { ...selection, nextSpeakerId: last, reason: 'queue' };
        }
      }
      if (this.floor) {
        const { participantId, since } = this.floor;
        const held = untracked(this.impersonatingParticipantIds).includes(participantId) && nobodySpoke(messages, since);
        if (held) selection = { nextSpeakerId: participantId, reason: 'queue', cycleComplete: false };
        else this.floor = null;
      }
      this.turnState.set(state);
      this.turnSelection.set(selection);
    });

    // A queue changed elsewhere (another window) moves the badges and nothing else.
    const queued = computed(() => this.chat()?.turnQueue);
    effect(() => {
      const queue = parseTurnQueue(queued(), untracked(this.participantsAsBase));
      this.turnState.update((state) => (state.queue.join() === queue.join() ? state : { ...state, queue }));
    });

    // Bug 49: when the turn comes to a seat the operator plays, the composer
    // speaks as it. Only when the seat changes, so a speaker chosen by hand on
    // the same turn stays chosen.
    let followed: string | null = null;
    effect(() => {
      const next = this.turnSelection()?.nextSpeakerId;
      const seat = next ? this.participantsAsBase().find((p) => p.id === next) : undefined;
      if (!seat || !isUserDrivenSeat(seat, this.impersonatingParticipantIds())) {
        followed = null;
        return;
      }
      if (followed === seat.id) return;
      followed = seat.id;
      this.activeTypingParticipantId.set(seat.id);
    });
  }
}

/** Where the talk stood: the last line the server had, and how many optimistic bubbles stood after it. */
interface Spoken {
  saved: string | undefined;
  unsaved: number;
}

/** What the company said; what the Staff say moves no turn. */
function spoken(messages: readonly Message[]): Message[] {
  return messages.filter((m) => (m.role === 'USER' || m.role === 'ASSISTANT') && !m.systemSender);
}

function spokenSince(messages: readonly Message[]): Spoken {
  const lines = spoken(messages);
  const saved = lines.filter((m) => !isProvisionalMessage(m)).at(-1);
  return { saved: saved?.id, unsaved: saved ? lines.length - 1 - lines.indexOf(saved) : lines.length };
}

/** Whether nothing has been said since. A bubble the server has saved under an id of its own is no new line. */
function nobodySpoke(messages: readonly Message[], { saved, unsaved }: Spoken): boolean {
  const lines = spoken(messages);
  const at = saved === undefined ? -1 : lines.findIndex((m) => m.id === saved);
  if (saved !== undefined && at < 0) return false;
  return lines.length - 1 - at <= unsaved;
}

/** The services one open chat is made of. The Salon's view lists them in its `providers`. */
export const SALON_PROVIDERS = [
  SalonChatData,
  LiveTools,
  TurnStreams,
  Regeneration,
  MessageActions,
  ComposerState,
  SalonDialogs,
  SalonPictures,
  AutoScroll,
  CallBoard,
  SalonSession,
];
