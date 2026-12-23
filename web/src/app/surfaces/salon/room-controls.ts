import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';

import { JOB_TYPE_ACTIVITY } from '@/lib/background-jobs/activity-kinds';
import { notifyQueueChange } from '@/lib/background-jobs/queue-status';
import { patchChat, putChatUpdate, type ChatPatch } from '@/lib/chat/patch-chat';
import { getConciergeState } from '@/lib/concierge/chat-override';
import { orderProfilesByChatUse } from '@/lib/llm/profile-usage';
import { ApiFetchError, apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import type { BackgroundJobType } from '@/lib/schemas/job.types';
import type { ChatTurnMode, TurnPosition } from '@/lib/schemas/storyteller.types';
import { resolveChatSettingWithInherited } from '@/lib/settings/chat-ladder';
import { tasksQueueHref } from '@/lib/settings/hrefs';
import { postChatAction } from '@/lib/ui/salon/chat-actions';
import type { Chat } from '@/lib/ui/salon/types';

import { injectConnectionProfiles } from '../../data/profiles';
import { RealtimeService } from '../../data/realtime.service';
import { readSalonChat } from '../../data/salon-turn';
import { DialogService } from '../../ui/dialog.service';
import { ToastService } from '../../ui/toast.service';
import { injectWorkspaceNavigate } from '../../workspace/workspace-navigate';
import { injectNewChatDialog } from '../new-chat/new-chat-dialogs';
import { InventoryDialog } from '../inventory/inventory-dialog';
import { WardrobeDialog } from '../wardrobe/wardrobe-dialog';
import { SalonSession } from './salon-session';

const TALKATIVENESS_DEBOUNCE_MS = 400;
const AVATAR_POLL_MS = 5_000;
const AVATAR_WATCH_MS = 2 * 60_000;

/** The chat's own choices a drawer sets at once and puts back when the write fails, with what is then said. */
const CHOICES = {
  coreWhisperEnabled: 'Could not update Core whisper setting',
  coreWhisperInterval: 'Could not update Core whisper cadence',
  turnSkippingEnabled: 'Could not update turn-skipping setting',
  showThinking: 'Could not update Thinking visibility',
  answerConfirmationOverride: 'Could not update Answer Confirmation',
  webSearchProviderName: 'Could not update the web search provider',
} as const satisfies Partial<Record<keyof Chat & keyof ChatPatch, string>>;

type Choice = keyof typeof CHOICES;

interface ProfileRow {
  id: string;
  name: string;
  provider?: string;
  modelName?: string;
}

/**
 * What the room's drawer does to the chat and its seats: the port of
 * `useChatControls` and of `useSalonAvatars`' regenerate-avatar action. The
 * drawer (L4) draws them; this only writes, and says how it went.
 *
 * Each value is read from the chat itself (`session.chat()`), which every
 * write changes at once: there is no second copy to fall out of step (bug 123, #262).
 */
@Injectable()
export class RoomControls {
  private readonly session = inject(SalonSession);
  private readonly toasts = inject(ToastService);
  private readonly dialogs = inject(DialogService);
  private readonly realtime = inject(RealtimeService);
  private readonly navigate = injectWorkspaceNavigate();
  private readonly newChat = injectNewChatDialog();
  private readonly wardrobe = inject(WardrobeDialog);
  private readonly inventory = inject(InventoryDialog);
  private readonly talk = new Map<string, ReturnType<typeof setTimeout>>();
  /** The character whose repainted portrait is awaited; given up after two minutes. */
  private readonly avatarWatch = signal<{ characterId: string; before: string | null; until: number } | null>(null);

  /** The profiles a seat may be given, most used for chat first. */
  private readonly profiles = injectConnectionProfiles<ProfileRow>({ select: orderProfilesByChatUse });
  readonly connectionProfiles = computed(() =>
    (this.profiles.data() ?? []).map(({ id, name, provider, modelName }) => ({ id, name, provider, modelName })),
  );
  /** Agent mode as it applies: the chat's own choice, else what it inherits. */
  readonly agentMode = computed<boolean | null>(() => {
    const chat = this.session.chat();
    return chat ? (resolveChatSettingWithInherited('agentMode', chat, chat.inheritedSettings?.agentMode)?.value ?? null) : null;
  });

  constructor() {
    inject(DestroyRef).onDestroy(() => {
      for (const timer of this.talk.values()) clearTimeout(timer);
    });
    this.realtime.onTopic('chats', () => void this.checkAvatar(), () => this.chatId || null);
    this.realtime.fallbackPoll(AVATAR_POLL_MS, () => void this.checkAvatar(), () => this.avatarWatch() !== null);
  }

  private get chatId(): string {
    return this.session.chatId();
  }

  private show(patch: Partial<Chat>): void {
    this.session.data.chat.update((chat) => (chat ? { ...chat, ...patch } : chat));
  }

  /** Set one field at once and write it; put it back, and say so, when it is refused. */
  private async set<K extends keyof Chat & keyof ChatPatch>(field: K, value: Chat[K], failure: string): Promise<boolean> {
    const before = this.session.chat()?.[field];
    this.show({ [field]: value } as Partial<Chat>);
    try {
      await this.session.data.changing(patchChat(this.chatId, { [field]: value } as ChatPatch));
      return true;
    } catch (error) {
      console.error(`[Chat] Failed to persist ${field}`, error instanceof ApiFetchError ? error.status : error);
      this.show({ [field]: before } as Partial<Chat>);
      this.toasts.error(failure);
      return false;
    }
  }

  /** Set one of the chat's overrides; null goes back to what it inherits. */
  choose<K extends Choice>(field: K, value: Chat[K]): Promise<boolean> {
    return this.set(field, value, CHOICES[field]);
  }

  async togglePause(): Promise<void> {
    const paused = !this.session.isPaused();
    await this.session.setPauseState(paused);
    this.toasts.info(paused ? 'Auto-responses paused' : 'Auto-responses resumed');
  }

  /**
   * Normal, Manual, Turns or Storyteller. Manual is the pause, and keeps the
   * turn mode; the other three lift the pause and set the mode.
   */
  async setTurnPosition(position: TurnPosition): Promise<void> {
    if (position === 'manual') {
      await this.session.setPauseState(true);
      this.toasts.info('Manual: nobody answers until you nudge them');
      return;
    }
    const turnMode: ChatTurnMode = position === 'storyteller' || position === 'turns' ? position : 'rotation';
    this.show({ isPaused: false, turnMode });
    try {
      // `turnMode` goes beside `chat`, not in it: the server has a setter of its own for it.
      await this.session.data.changing(putChatUpdate(this.chatId, { chat: { isPaused: false }, turnMode }));
      this.toasts.info(
        turnMode === 'storyteller'
          ? 'Storyteller mode: each of your posts asks the company who wishes to answer'
          : turnMode === 'turns'
            ? 'Turns: everyone has their say once, then the room waits for you'
            : 'Auto-responses resumed',
      );
    } catch (error) {
      this.toasts.error('Could not change the turn mode');
      console.error('[RoomControls] turn mode change failed', error);
    }
    await this.session.data.fetchChat();
  }

  /** Storyteller: ask by talkativeness, or ask everyone every round. */
  async toggleStorytellerInviteFilter(): Promise<void> {
    const next = this.session.chat()?.storytellerInviteFilter !== true;
    await this.set('storytellerInviteFilter', next, 'Could not change the invitation setting');
  }

  async toggleCrossCharacterVaultReads(): Promise<void> {
    const next = !this.session.chat()?.allowCrossCharacterVaultReads;
    if (await this.set('allowCrossCharacterVaultReads', next, 'Could not update shared-vault setting')) {
      this.toasts.info(
        next
          ? 'Shared vault reads enabled — characters may peek at each other’s dossiers'
          : 'Shared vault reads disabled — each character is once more a closed book',
      );
    }
  }

  async toggleAgentMode(): Promise<void> {
    try {
      const data = await postChatAction<{ resolvedAgentModeEnabled?: boolean | null; agentModeEnabled?: boolean | null }>(
        this.chatId,
        'toggle-agent-mode',
        { enabled: !this.agentMode() },
      );
      if (data.agentModeEnabled !== undefined) this.show({ agentModeEnabled: data.agentModeEnabled });
      const now = data.resolvedAgentModeEnabled;
      this.toasts.success(`Agent mode ${now === true ? 'enabled' : now === false ? 'disabled' : 'set to inherit'}`);
    } catch (err) {
      this.toasts.error(apiErrorMessage(err, 'Failed to toggle agent mode'));
    }
  }

  /**
   * Continue Elsewhere: the New Chat dialog, filled from this chat. Every
   * present seat the operator plays goes along ticked, or, where there is none,
   * the seats they have taken over. A room is continued as a room.
   */
  continueElsewhere(): void {
    const chat = this.session.chat();
    if (!chat) return;
    const autonomous = this.session.isAutonomousRoom();
    const present = chat.participants.filter((p) => p.type === 'CHARACTER' && !p.removedAt && p.character?.id);
    const owned = present.filter((p) => p.controlledBy === 'user');
    const takenOver = present.filter((p) => this.session.impersonatingParticipantIds().includes(p.id));
    const played = autonomous ? [] : owned.length > 0 ? owned : takenOver;
    const others = present.filter((p) => !played.includes(p));
    this.newChat({
      characterId: others[0]?.character?.id,
      characterName: others[0]?.character?.name,
      projectId: chat.projectId ?? undefined,
      continuationFromChatId: chat.id,
      initialSelectedCharacterIds: others.map((p) => p.character!.id),
      initialUserCharacterIds: played.map((p) => p.character!.id),
      autonomous,
      initialImageProfileId: chat.imageProfileId ?? null,
      initialAvatarGenerationEnabled: chat.avatarGenerationEnabled ?? false,
      initialConciergeState: getConciergeState(chat),
    });
  }

  /** A seat's wardrobe, with this chat's live outfit. */
  openWardrobe(participantId: string): void {
    this.openBelongings(this.wardrobe, participantId);
  }

  /** What a seat carries, in this chat. */
  openInventory(participantId: string): void {
    this.openBelongings(this.inventory, participantId);
  }

  private openBelongings(dialog: WardrobeDialog | InventoryDialog, participantId: string): void {
    const character = this.seat(participantId)?.character;
    if (character) dialog.open({ characterId: character.id, chatId: this.chatId });
  }

  private openTasksQueue(queued: BackgroundJobType) {
    return {
      label: 'Open Tasks Queue',
      onClick: () => this.navigate(tasksQueueHref(JOB_TYPE_ACTIVITY[queued] ?? undefined)),
    };
  }

  async regenerateBackground(): Promise<void> {
    try {
      await postChatAction(this.chatId, 'regenerate-background');
      this.toasts.success('Story background regeneration queued', { action: this.openTasksQueue('STORY_BACKGROUND_GENERATION') });
      notifyQueueChange();
      this.session.watchBackground();
    } catch (err) {
      this.toasts.error(apiErrorMessage(err, 'Failed to regenerate background'));
    }
  }

  /** Paint a seat's portrait again, and read the chat again once it wears it. */
  async regenerateAvatar(participantId: string): Promise<void> {
    const character = this.seat(participantId)?.character;
    if (!character) return;
    try {
      await postChatAction(this.chatId, 'regenerate-avatar', { characterId: character.id });
      this.toasts.info(`Avatar regeneration queued for ${character.name || 'Unknown'}`, {
        action: this.openTasksQueue('CHARACTER_AVATAR_GENERATION'),
      });
      this.avatarWatch.set({ characterId: character.id, before: character.avatarUrl ?? null, until: Date.now() + AVATAR_WATCH_MS });
    } catch (err) {
      this.toasts.error(err instanceof ApiFetchError ? apiErrorMessage(err, 'Failed to regenerate avatar') : 'Failed to regenerate avatar');
    }
  }

  /** A repainted portrait is worn once its job's writes land: then the chat is read again. */
  private async checkAvatar(): Promise<void> {
    const watch = this.avatarWatch();
    if (!watch) return;
    if (Date.now() > watch.until) {
      this.avatarWatch.set(null);
      return;
    }
    try {
      const chat = await readSalonChat(this.chatId);
      const now = chat.participants.find((p) => p.character?.id === watch.characterId)?.character?.avatarUrl;
      if (!now || now === watch.before || this.avatarWatch() !== watch) return;
      this.avatarWatch.set(null);
      await this.session.data.fetchChat();
      this.toasts.info('Avatar updated');
    } catch {
      // The next hint tries again.
    }
  }

  private seat(participantId: string) {
    return this.session.chat()?.participants.find((p) => p.id === participantId);
  }

  async removeCharacter(participantId: string): Promise<void> {
    const name = this.seat(participantId)?.character?.name || 'This character';
    if (this.session.streams.responding() && this.session.streams.respondingParticipantId() === participantId) {
      this.toasts.error(`Cannot remove ${name} while they are generating a response. Please wait for them to finish.`);
      return;
    }
    const confirmed = await this.dialogs.confirm({
      body: `Remove ${name} from this chat? Their past messages will remain visible, but they will no longer participate in the conversation.`,
      confirmLabel: 'Remove from chat',
      tone: 'danger',
    });
    if (!confirmed) return;
    try {
      await postChatAction(this.chatId, 'remove-participant', { participantId });
      this.toasts.success(`${name} has been removed from the chat`);
      await this.session.data.fetchChat();
      if (!this.session.participantsAsBase().some((p) => p.type === 'CHARACTER' && p.isActive && p.id !== participantId)) {
        this.toasts.error('All characters have been removed. Add a character to continue the conversation.');
      }
    } catch (err) {
      this.toasts.error(apiErrorMessage(err, 'Failed to remove character'));
    }
  }

  /** One edit of a seat; the chat is read again after it. */
  async updateSeat(participantId: string, changes: Record<string, unknown>, failure: string, success?: string): Promise<void> {
    try {
      await postChatAction(this.chatId, 'update-participant', { updateParticipant: { participantId, ...changes } });
      if (success) this.toasts.success(success);
      await this.session.data.fetchChat();
    } catch (err) {
      this.toasts.error(apiErrorMessage(err, failure));
    }
  }

  /**
   * Hand a seat to a model, or to the operator. In an autonomous room the
   * second makes it an ordinary chat for good (#671): `confirmConversion`
   * (`confirmRoomConversion`, L4) asks first.
   */
  async setConnectionProfile(
    participantId: string,
    profileId: string | null,
    controlledBy: 'llm' | 'user',
    confirmConversion: (characterName: string) => Promise<boolean>,
  ): Promise<void> {
    const seat = this.seat(participantId);
    const converts = this.session.isAutonomousRoom() && controlledBy === 'user' && seat?.controlledBy !== 'user';
    if (converts && !(await confirmConversion(seat?.character?.name ?? 'this character'))) return;
    await this.updateSeat(
      participantId,
      {
        connectionProfileId: controlledBy === 'user' ? undefined : profileId,
        controlledBy,
        ...(converts ? { convertToSalon: true } : {}),
      },
      'Failed to update connection profile',
      'Connection profile updated',
    );
  }

  setSystemPrompt(participantId: string, selectedSystemPromptId: string | null): Promise<void> {
    return this.updateSeat(participantId, { selectedSystemPromptId }, 'Failed to update system prompt', 'System prompt updated');
  }

  setSubprompts(participantId: string, selectedSubpromptIds: string[]): Promise<void> {
    return this.updateSeat(participantId, { selectedSubpromptIds }, 'Failed to update subprompts', 'Subprompts updated');
  }

  setSeatStatus(participantId: string, changes: { isActive?: boolean; status?: 'active' | 'silent' | 'absent' | 'removed' }): Promise<void> {
    return this.updateSeat(participantId, changes, 'Failed to update participant settings');
  }

  /** Written when the slider comes to rest, once for each drag. */
  setTalkativeness(participantId: string, talkativeness: number): void {
    const waiting = this.talk.get(participantId);
    if (waiting) clearTimeout(waiting);
    this.talk.set(
      participantId,
      setTimeout(() => {
        this.talk.delete(participantId);
        void this.updateSeat(participantId, { talkativeness }, 'Failed to update talkativeness');
      }, TALKATIVENESS_DEBOUNCE_MS),
    );
  }

  /** Build a seat's cached system prompt again, from the character as it is now. */
  async rebuildSystemPrompt(participantId: string): Promise<void> {
    try {
      await postChatAction(this.chatId, 'rebuild-system-prompt', { participantId });
      this.toasts.success('System prompt rebuilt');
      await this.session.data.fetchChat();
    } catch (err) {
      this.toasts.error(apiErrorMessage(err, 'Failed to rebuild system prompt'));
    }
  }
}
