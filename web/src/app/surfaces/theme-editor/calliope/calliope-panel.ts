import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, input, output, signal, untracked } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { expectedFromRoute, isPictureRefusal, type PictureRefusal } from '@/lib/console-engine/picture-consent';
import { apiErrorMessage } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import {
  CALLIOPE_API,
  createCalliopeChat,
  deleteCalliopeChat,
  discardProposal,
  setCalliopeModel,
  type CalliopeChatSummary,
  type CalliopeMessages as CalliopeMessagesRead,
  type ProposalView,
} from '@/lib/ui/theme-editor/calliope-client';
import { askAgainText } from '@/lib/ui/theme-editor/calliope-transcript';
import { pictureLine } from '@/lib/ui/theme-editor/picture-line';

import { injectConsoleAttachments } from '../../../data/console-attachments';
import { consoleStream } from '../../../data/console-stream';
import { injectConnectionProfiles } from '../../../data/profiles';
import { foundRun } from '../../../data/stop-turn';
import { ConsoleModelPicker, type ConsoleModelChoice } from '../../../ui/console-model-picker';
import { DestructiveActions } from '../../../ui/destructive-actions';
import { ErrorAlert } from '../../../ui/error-alert';
import { HelpChatComposer, type ComposerSeed, type ComposerSend } from '../../../ui/help-chat-composer';
import { Icon } from '../../../ui/icon';
import { injectLoadFailure } from '../../../ui/load-failure';
import { Modal, ModalFooter } from '../../../ui/modal';
import { ToastService } from '../../../ui/toast.service';
import { mintId, valueOf } from '../dom';
import { SelectValue } from '../select-value';
import { CalliopeAvatar } from './calliope-avatar';
import { injectCalliopeChats, injectCalliopeMessages, injectCalliopePictureRoute } from './calliope-data';
import { CalliopeMessages } from './calliope-messages';
import type { ProposalActions } from './proposal-actions';
import { ProposalCard } from './proposal-card';

/** The describers tried on the composer's pictures, and the one that failed last. */
interface PictureAttempts {
  /** The pictures these attempts belong to (their ids, joined); another set starts over. */
  setKey: string;
  tried: string[];
  failedName: string | null;
}

/** She works only through her tools; the server refuses a profile without them. */
function toolProfiles(rows: Record<string, unknown>[]): ConsoleModelChoice[] {
  const text = (value: unknown): string => (typeof value === 'string' ? value : '');
  return rows
    .filter((row) => row['allowToolUse'] !== false)
    .map((row) => ({ id: text(row['id']), name: text(row['name']), provider: text(row['provider']), modelName: text(row['modelName']) }));
}

/**
 * Calliope's panel in the theme editor: her conversations about this draft, the
 * model picker, the messages with a card for each proposal, and a composer with
 * attachments. Try and Keep are the editor's (they touch the preview and the
 * edit path), passed in; Discard and the conversation itself are the panel's.
 *
 * A picture her model cannot read (#657): the composer shows, beside it, the
 * describer the server would send it to; Send echoes what was shown, and a
 * stale name or a failed description comes back refused with nothing sent,
 * the message and the picture kept, and the next describer named. Removing or
 * adding a picture starts the order over.
 */
@Component({
  selector: 'qt-calliope-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CalliopeAvatar, CalliopeMessages, ConsoleModelPicker, DestructiveActions, ErrorAlert, HelpChatComposer, Icon, Modal, ModalFooter, ProposalCard, SelectValue],
  host: { class: 'contents' },
  template: `
    <section [attr.aria-labelledby]="headingId" class="qt-card flex flex-col min-h-0 h-[calc(100cqh-6rem)] @4xl:sticky @4xl:top-20">
      <header class="flex items-center gap-2 p-3 border-b qt-border-default">
        <qt-calliope-avatar class="w-9 h-9" />
        <div class="min-w-0 flex-1">
          <h2 [id]="headingId" class="qt-heading-4 leading-tight">Calliope</h2>
          <p class="qt-text-xs qt-text-secondary truncate">On “{{ draftName() }}”</p>
        </div>
        @if (chat(); as current) {
          <qt-console-model-picker
            icon="themes"
            [profiles]="profiles.data() ?? []"
            [activeId]="current.consoleConnectionProfileId"
            [disabled]="answering()"
            (selected)="selectModel($event)"
          />
        }
        <button type="button" class="qt-button qt-button-ghost qt-button-sm" aria-label="Close Calliope's panel" (click)="closed.emit()">
          <qt-icon name="close" class="w-4 h-4" />
        </button>
      </header>

      <div class="flex items-center gap-2 px-3 py-2 border-b qt-border-default">
        <label [attr.for]="conversationId" class="sr-only">Conversation</label>
        <select
          [id]="conversationId"
          class="qt-select qt-select-sm min-w-0 flex-1"
          [qtSelectValue]="chatId() ?? ''"
          [disabled]="stream.isStreaming()"
          (change)="choose(valueOf($event) || null)"
        >
          <option value="">A new conversation</option>
          @for (item of chatList(); track item.id) {
            <option [value]="item.id">{{ item.title }} ({{ item.messageCount }})</option>
          }
        </select>
        <button type="button" class="qt-button qt-button-ghost qt-button-sm" aria-label="Start a new conversation" [disabled]="stream.isStreaming() || !chatId()" (click)="choose(null)">
          <qt-icon name="plus" class="w-4 h-4" />
        </button>
        @if (chat(); as current) {
          <button type="button" class="qt-button qt-button-ghost qt-button-sm" [attr.aria-label]="'Delete ' + current.title" [disabled]="answering()" (click)="pendingDelete.set(current)">
            <qt-icon name="trash" class="w-4 h-4" />
          </button>
        }
      </div>

      @if (chatsFailure(); as failure) {
        <qt-error-alert rootClass="mx-3 mt-3" retryable [message]="failure" (retried)="chats.refetch()" />
      }
      @if (stream.error() ?? foundRun.error(); as error) {
        <div class="qt-help-error" role="alert">{{ error }}</div>
      }
      @if (messages.data()?.draftMissing) {
        <div class="qt-help-error" role="alert">This draft is no longer there.</div>
      }

      <ng-template #card let-proposal>
        <qt-proposal-card
          [proposal]="proposal"
          [trying]="actions().tried()?.proposalId === proposal.id"
          [busy]="busyId() === proposal.id || answering()"
          (tried)="tryIt(proposal)"
          (tryingStopped)="actions().stopTrying()"
          (kept)="keep(proposal)"
          (discarded)="discard(proposal)"
          (askedAgain)="askAgain(proposal)"
        />
      </ng-template>
      <qt-calliope-messages [messages]="messages.data()?.messages ?? []" [proposals]="messages.data()?.proposals ?? []" [stream]="stream" [answering]="answering()" [proposalCard]="card" />

      <qt-help-chat-composer
        placeholder="Describe the look you are after…"
        [send]="send"
        [attachmentNote]="attachmentNote()"
        [disabled]="answering() || (messages.isFetching() && !messages.data())"
        [attachments]="attachments"
        [seed]="composerSeed()"
        [running]="answering()"
        [stopping]="stopping()"
        (stopped)="stop()"
      />
    </section>

    <qt-modal
      [open]="pendingDelete() !== null"
      role="alertdialog"
      title="Delete this conversation?"
      maxWidth="md"
      [busy]="deleting()"
      [dirty]="false"
      (closed)="pendingDelete.set(null)"
    >
      <p class="qt-text-small">“{{ pendingDelete()?.title }}” and its proposals will go, with any pictures attached to it that still sit in the Calliope folder of Quilltap General. What you have kept stays in the draft.</p>
      <ng-container qtModalFooter>
        <qt-destructive-actions confirmLabel="Delete conversation" busyLabel="Deleting…" [busy]="deleting()" (confirmed)="confirmDelete()" (cancelled)="pendingDelete.set(null)" />
      </ng-container>
    </qt-modal>
  `,
})
export class CalliopePanel {
  readonly draftId = input.required<string>();
  readonly draftName = input.required<string>();
  /** Text handed over from elsewhere in the Atelier, for the composer. */
  readonly seed = input<ComposerSeed | null>(null);
  readonly actions = input.required<ProposalActions>();
  readonly closed = output<void>();

  private readonly queryClient = inject(QueryClient);
  private readonly toast = inject(ToastService);
  protected readonly headingId = mintId('calliope');
  protected readonly conversationId = mintId('conversation');
  protected readonly valueOf = valueOf;

  protected readonly profiles = injectConnectionProfiles<Record<string, unknown>, ConsoleModelChoice[]>({ select: toolProfiles, staleTime: Infinity });
  protected readonly chats = injectCalliopeChats(() => this.draftId());
  protected readonly chatsFailure = injectLoadFailure(this.chats, 'The list of conversations with Calliope', 'The past conversations could not be read.');
  protected readonly chatList = computed(() => this.chats.data() ?? []);
  protected readonly chatId = signal<string | null>(null);
  /** The author has said which conversation they want. */
  private chosen = false;
  protected readonly chat = computed(() => this.chatList().find((chat) => chat.id === this.chatId()) ?? null);
  protected readonly messages = injectCalliopeMessages(() => this.chatId());

  protected readonly attachments = injectConsoleAttachments(CALLIOPE_API);
  protected readonly stream = consoleStream({
    apiBase: CALLIOPE_API,
    onMessageComplete: () => this.refresh(this.chatId()),
    onWarning: (message) => void this.toast.warning(message),
  });

  /** The server is writing a reply this panel holds no stream of: the page was read again mid-reply, or another page asked. */
  private readonly found = computed(() => !this.stream.isStreaming() && (this.messages.data()?.runOpen ?? false));
  protected readonly foundRun = foundRun(CALLIOPE_API, () => this.chatId(), (id) => this.queryClient.invalidateQueries({ queryKey: queryKeys.calliope.messages(id) }));
  protected readonly answering = computed(() => this.stream.isStreaming() || this.found());
  protected readonly stopping = computed(() => this.stream.isStopping() || this.foundRun.stopping());

  private readonly localSeed = signal<ComposerSeed | null>(null);
  protected readonly composerSeed = computed(() => {
    const seed = this.seed();
    const local = this.localSeed();
    if (!seed || !local) return seed ?? local;
    return seed.nonce > local.nonce ? seed : local;
  });
  protected readonly busyId = signal<string | null>(null);
  protected readonly pendingDelete = signal<CalliopeChatSummary | null>(null);
  protected readonly deleting = signal(false);

  // The pictures waiting in the composer, and what has been tried on them.
  private readonly pictureIds = computed(() =>
    this.attachments.pending().flatMap((chip) => (chip.status === 'ready' && chip.id && chip.mimeType.startsWith('image/') ? [chip.id] : [])),
  );
  private readonly attempts = signal<PictureAttempts>({ setKey: '', tried: [], failedName: null });
  private readonly currentAttempts = computed<PictureAttempts>(() => {
    const setKey = this.pictureIds().join(',');
    const attempts = this.attempts();
    return attempts.setKey === setKey ? attempts : { setKey, tried: [], failedName: null };
  });
  private readonly pictureRoute = injectCalliopePictureRoute(() => ({
    chatId: this.chatId(),
    tried: this.currentAttempts().tried,
    enabled: this.pictureIds().length > 0,
  }));
  private readonly shownRoute = computed(() => (this.pictureIds().length > 0 ? this.pictureRoute.data() : undefined));
  protected readonly attachmentNote = computed(() => pictureLine(this.shownRoute(), this.currentAttempts().failedName));

  constructor() {
    // Open on the most recent conversation, once, unless the author chose otherwise.
    effect(() => {
      const [latest] = this.chatList();
      if (latest && !this.chosen && untracked(this.chatId) === null) this.chatId.set(latest.id);
    });
    // The transcript reloads when a turn closes, however it closed.
    let wasStreaming = false;
    effect(() => {
      const streaming = this.stream.isStreaming();
      if (wasStreaming && !streaming) {
        const id = untracked(this.chatId);
        // Read during the run, it says the run is open; the reading that follows knows.
        this.queryClient.setQueryData<CalliopeMessagesRead>(queryKeys.calliope.messages(id ?? ''), (read) => read && { ...read, runOpen: false });
        this.refresh(id);
      }
      wasStreaming = streaming;
    });
    // Leaving the panel lets the preview wear the draft again.
    inject(DestroyRef).onDestroy(() => this.actions().stopTrying());
  }

  protected stop(): void {
    void (this.found() ? this.foundRun.stop() : this.stream.stop());
  }

  protected choose(id: string | null): void {
    this.chosen = true;
    this.chatId.set(id);
  }

  /** Resolves true when the message went (the composer clears), false when it stays. */
  protected readonly send: ComposerSend = async (content, fileIds) => {
    let id = this.chatId();
    if (!id) {
      try {
        id = (await createCalliopeChat(this.draftId())).chat.id;
        this.choose(id);
        this.refresh(null);
      } catch (error) {
        this.toast.error(apiErrorMessage(error, 'Calliope could not be summoned.'));
        return false;
      }
    }
    const chatId = id;
    // Pictures go with what the composer showed, so the server can refuse a name the author never saw.
    const attempts = this.currentAttempts();
    const route = this.shownRoute();
    const withPictures = this.pictureIds().some((picture) => fileIds?.includes(picture));
    const body = withPictures ? { pictureRoute: { tried: attempts.tried, ...(route ? { expected: expectedFromRoute(route) } : {}) } } : undefined;
    return new Promise<boolean>((resolve) => {
      void this.stream
        .send(chatId, content, fileIds, {
          body,
          onAccepted: () => resolve(true),
          onRefused: (status, refusal) => {
            const details = (refusal as { details?: unknown } | null)?.details;
            if (status !== 409 || !isPictureRefusal(details)) return false;
            this.showRefusal(chatId, attempts, details);
            resolve(false);
            return true;
          },
        })
        .finally(() => resolve(true));
    });
  };

  protected async selectModel(profileId: string): Promise<void> {
    const chatId = this.chatId();
    if (!chatId) return;
    try {
      await setCalliopeModel(chatId, profileId);
      this.refresh(null);
      // Whether a waiting picture is read or described depends on the model.
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.calliope.pictureRoutes });
    } catch (error) {
      this.toast.error(apiErrorMessage(error, 'The engine could not be changed.'));
    }
  }

  protected async confirmDelete(): Promise<void> {
    const chat = this.pendingDelete();
    if (!chat) return;
    this.deleting.set(true);
    try {
      await deleteCalliopeChat(chat.id);
      if (chat.id === this.chatId()) this.choose(null);
      this.refresh(null);
      this.pendingDelete.set(null);
    } catch (error) {
      this.toast.error(apiErrorMessage(error, 'The conversation could not be deleted.'));
    } finally {
      this.deleting.set(false);
    }
  }

  protected tryIt(proposal: ProposalView): void {
    void this.decide(proposal, (chatId) => this.actions().try(chatId, proposal));
  }

  protected keep(proposal: ProposalView): void {
    void this.decide(proposal, (chatId) => this.actions().keep(chatId, proposal));
  }

  protected discard(proposal: ProposalView): void {
    void this.decide(proposal, async (chatId) => {
      if (this.actions().tried()?.proposalId === proposal.id) this.actions().stopTrying();
      try {
        await discardProposal(chatId, proposal.id);
      } catch (error) {
        this.toast.error(apiErrorMessage(error, 'The proposal could not be discarded.'));
      }
    });
  }

  protected askAgain(proposal: ProposalView): void {
    this.localSeed.set({ text: askAgainText(proposal), nonce: Date.now() });
  }

  private async decide(proposal: ProposalView, task: (chatId: string) => Promise<void>): Promise<void> {
    const chatId = this.chatId();
    if (!chatId) return;
    this.busyId.set(proposal.id);
    try {
      await task(chatId);
    } finally {
      this.busyId.set(null);
      this.refresh(chatId);
    }
  }

  /** A refused Send: show what the server offers next, and keep the message. */
  private showRefusal(chatId: string, previous: PictureAttempts, refusal: PictureRefusal): void {
    this.queryClient.setQueryData(queryKeys.calliope.pictureRoute(chatId, refusal.tried), refusal.route);
    this.attempts.set({
      setKey: previous.setKey,
      tried: refusal.tried,
      failedName: refusal.reason === 'not-described' ? (refusal.failed?.name ?? null) : previous.failedName,
    });
  }

  private refresh(chatId: string | null): void {
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.calliope.byDraft(this.draftId()) });
    if (chatId) void this.queryClient.invalidateQueries({ queryKey: queryKeys.calliope.messages(chatId) });
  }
}
