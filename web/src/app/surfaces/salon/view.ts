import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  effect,
  inject,
  signal,
  untracked,
  viewChild,
} from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';
import { truncateText } from '@/lib/utils/truncate-text';
import { salonOwnsKeyboard } from '@/lib/ui/salon/salon-keyboard';
import type { SalonTabPayload } from '@/lib/workspace/types';
import { entityTabTitle } from '@/lib/workspace/tab-meta';
import { tabIdentity } from '@/lib/workspace/workspace-reducer';

import { QuickHideState } from '../../data/quick-hide';
import { IMAGES_HIDDEN } from '../../ui/avatar';
import { DialogPaneForTab } from '../../ui/dialog-layer';
import { ToastService } from '../../ui/toast.service';
import { shortcut } from '../../workspace/shortcut';
import { TabToolbarLeft, TabToolbarRight } from '../../workspace/tab-toolbar';
import { injectWorkspaceNavigate } from '../../workspace/workspace-navigate';
import { reportWorkspaceBackdrop } from '../../workspace/workspace-backdrop';
import { WorkspacePortals, WorkspaceTabRef, portalKey, tabTitle } from '../../workspace/workspace-tab';
import { WorkspaceService } from '../../workspace/workspace.service';
import { DISGUISE_OVERLAY } from '../disguises/disguise-overlay';
import { ChatSidebar } from '../salon-room/chat-sidebar';
import { SALON_ROOM_PROVIDERS, connectSalonRoom } from '../salon-room/providers';
import { ChatDocuments } from '../document/chat-documents';
import { SalonDocuments } from '../document/salon-documents';
import { TerminalMode } from '../terminal/terminal-mode';
import { TerminalPane } from '../terminal/terminal-pane';
import { TerminalSessionPicker } from '../terminal/terminal-session-picker';
import { AutoScroll } from './auto-scroll';
import { ChatBreadcrumb } from './chat-breadcrumb';
import { ChatComposer } from './composer';
import { MessageReveal } from './message-reveal';
import { SalonOwnDialogs } from './own-dialogs';
import { PortalPane } from './portal-pane';
import { RoomControls } from './room-controls';
import { SalonDialogsOutlet } from './salon-dialogs';
import { SALON_PIECE_PROVIDERS } from './salon-pieces';
import { SALON_PROVIDERS, SalonSession } from './salon-session';
import { SalonSlot } from './salon-slot';
import { SkipBanner } from './skip-banner';
import { injectStoryBackground } from './story-background';
import { Transcript } from './transcript';

/** The most of a reply that is read out as it lands. */
const MAX_SPOKEN_CHARS = 300;

/**
 * One chat, in its tab. The state is {@link SalonSession}'s; this places the
 * parts and joins them to the workspace: the toolbar, the title, the backdrop,
 * the keyboard, and the terminal, which is drawn into a tab of its own while it
 * stays this view's.
 *
 * The workspace keeps the view alive while another tab is in front, so a reply
 * goes on arriving there. Nothing here navigates.
 */
@Component({
  selector: 'qt-salon-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ChatBreadcrumb,
    ChatComposer,
    ChatSidebar,
    DialogPaneForTab,
    PortalPane,
    SalonDialogsOutlet,
    SalonDocuments,
    SalonOwnDialogs,
    SalonSlot,
    SkipBanner,
    TabToolbarLeft,
    TabToolbarRight,
    TerminalPane,
    TerminalSessionPicker,
    Transcript,
  ],
  providers: [
    ...SALON_PROVIDERS,
    ...SALON_ROOM_PROVIDERS,
    ...SALON_PIECE_PROVIDERS,
    // Quick-hide's "Salon Images" holds for everything drawn in the chat, its dialogs too.
    { provide: IMAGES_HIDDEN, useFactory: () => inject(QuickHideState, { optional: true })?.hideSalonImages ?? signal(false) },
    // The room's disguises, for the drawer's cards and Compose Mail (L16's token).
    { provide: DISGUISE_OVERLAY, useFactory: () => inject(SalonSession).disguises },
    ChatDocuments,
    MessageReveal,
    RoomControls,
    TerminalMode,
  ],
  host: { class: 'contents' },
  template: `
    @if (session.chat(); as chat) {
      <ng-template qtTabToolbarLeft><qt-chat-breadcrumb /></ng-template>
      <ng-template qtTabToolbarRight>
        <div class="flex items-center gap-2">
          <qt-salon-slot piece="participants-toggle" />
          <qt-salon-slot piece="inspector-toggle" />
          <qt-salon-slot piece="cost-summary" />
        </div>
      </ng-template>
      <div class="qt-chat-layout" [style.--story-background-url]="backdropImage()">
        <div class="qt-chat-main">
          <h1 class="sr-only">{{ chat.title || 'The Salon' }}</h1>
          <div class="sr-only" role="status" aria-live="polite" aria-atomic="true">{{ spoken() }}</div>
          <div class="qt-doc-split-layout">
            <div class="qt-doc-chat-pane flex-1 min-w-0">
              @if (session.pinnedGreenRoom(); as room) {
                <qt-salon-slot piece="green-room" [with]="{ room }" />
              }
              <qt-transcript />
              @if (session.controlledCharacters().length >= 2) {
                <qt-salon-slot piece="speaker-selector" />
              }
              <qt-skip-banner />
              @if (chat.turnMode === 'storyteller') {
                <qt-salon-slot piece="storyteller-board" />
              }
              <qt-salon-slot piece="agent-run-log" />
              @if (session.isAutonomousRoom()) {
                <qt-salon-slot piece="autonomous-notice" />
              } @else if (session.seatless()) {
                <qt-salon-slot piece="seatless-notice" />
              } @else {
                <qt-chat-composer />
              }
            </div>
          </div>
          <qt-salon-documents />
          @if (terminalPane(); as pane) {
            <qt-portal-pane [target]="pane.target" [qtDialogPaneForTab]="pane.tabId">
              <qt-terminal-pane
                [sessionId]="pane.sessionId"
                [mode]="terminal.terminalMode()"
                (toggleFocusMode)="terminal.toggleFocusMode()"
                (hidePane)="terminal.hidePane()"
                (kill)="terminal.killTerminal()"
              />
            </qt-portal-pane>
          }
          <qt-terminal-session-picker
            [open]="terminal.showTerminalPicker()"
            [sessions]="terminal.pickerSessions()"
            (attach)="terminal.attachExistingSession($event)"
            (spawnNew)="terminal.spawnNewSession()"
            (closed)="terminal.closeTerminalPicker()"
          />
          <qt-salon-own-dialogs (messageWanted)="toMessage($event)" />
          <qt-salon-dialogs />
          <qt-salon-slot piece="held-rolls" />
        </div>
        <qt-salon-slot piece="llm-inspector" />
        <!-- Drawn with the chat, and not in a slot: loaded after it, it would push the lines aside as it came. -->
        <qt-chat-sidebar />
      </div>
    } @else if (session.data.loading()) {
      <div class="flex items-center justify-center min-h-screen"><p class="text-lg">Loading chat...</p></div>
    } @else {
      <!-- Only for a chat that never loaded: one on screen keeps showing when a refresh fails (#173). -->
      <div class="flex items-center justify-center min-h-screen">
        <p class="text-lg qt-text-destructive">Error: {{ session.data.error() || 'Chat not found' }}</p>
      </div>
    }
  `,
})
export class SalonView {
  protected readonly session = inject(SalonSession);
  protected readonly terminal = inject(TerminalMode);
  private readonly scroll = inject(AutoScroll);
  private readonly toasts = inject(ToastService);
  private readonly workspace = inject(WorkspaceService);
  private readonly portals = inject(WorkspacePortals);
  private readonly tab = inject(WorkspaceTabRef);
  private readonly transcript = viewChild(Transcript);
  private readonly chatId = (this.tab.tab().payload as SalonTabPayload).chatId;

  protected readonly spoken = signal('');

  constructor() {
    const { session, chatId } = this;
    const imagesHidden = inject(IMAGES_HIDDEN);

    session.connect(chatId, {
      scrollOnUserMessage: () => this.scroll.onUserMessage(),
      scrollOnStreamComplete: () => this.scroll.onStreamComplete(),
      scrollAfterDelete: (next) => (next ? this.toMessage(next) : this.transcript()?.scrollToEnd()),
    });
    connectSalonRoom();
    inject(MessageReveal).connect({
      element: () => this.transcript()?.element() ?? null,
      scrollToMessage: (messageId) => this.transcript()?.scrollToMessage(messageId) ?? false,
    });
    this.terminal.connect({ chatId: () => chatId, chat: session.chat, fetchChat: () => session.data.fetchChat(), changing: (write) => session.data.changing(write) });

    tabTitle(() => {
      const chat = session.chat();
      return chat ? entityTabTitle('salon', chat.title) : null;
    });

    const background = injectStoryBackground(
      chatId,
      () => session.settings()?.storyBackgroundsSettings?.enabled ?? false,
      () => void session.data.fetchChat(),
    );
    session.watchBackground = background.watch;
    effect(() => {
      const url = imagesHidden() ? null : background.url();
      session.backdrop.set(url ? { url, fileId: background.fileId(), filename: background.filename() } : null);
    });
    reportWorkspaceBackdrop(
      () => session.backdrop()?.url,
      () => true,
    );

    // #173: a refresh that fails with the chat on screen is said once, not shown in its place.
    effect(() => {
      const error = session.data.error();
      if (error && untracked(session.chat)) this.toasts.error(`The chat could not be refreshed: ${error}`);
    });

    this.speakReplies();
    this.followOtherWindows();
    this.answerKeys();
    this.keepTerminalTab();

    // The cost is read again whenever the transcript grows or shrinks.
    const queryClient = inject(QueryClient);
    const lines = computed(() => session.messages().length);
    effect(() => {
      lines();
      void queryClient.invalidateQueries({ queryKey: queryKeys.chats.cost(chatId) });
    });

    // A character may send the operator to a page of the help.
    const navigate = injectWorkspaceNavigate();
    session.tools.onResult((name, success, result) => {
      const url = (result as { navigationUrl?: unknown } | null)?.navigationUrl;
      if (name === 'help_navigate' && success && typeof url === 'string' && url) navigate(url);
    });

    const focus = setTimeout(() => {
      // #1027: somebody typing elsewhere by now keeps both the caret and their place.
      if (session.focusComposerIfFree()) session.composer.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 100);
    inject(DestroyRef).onDestroy(() => clearTimeout(focus));
  }

  protected readonly backdropImage = computed(() => {
    const backdrop = this.session.backdrop();
    return backdrop ? `url('${backdrop.url}')` : null;
  });

  /** The terminal's pane, once its tab has somewhere to put it. */
  protected readonly terminalPane = computed(() => {
    const sessionId = this.terminal.activeTerminalSessionId();
    const target = this.portals.nodes()[portalKey('terminal', this.chatId)];
    if (!sessionId || !target || this.terminal.terminalMode() === 'normal') return null;
    return { sessionId, target, tabId: this.terminalTabId() };
  });

  private readonly terminalTabId = computed(() => {
    const identity = tabIdentity({ kind: 'terminal', payload: { chatId: this.chatId } });
    return Object.values(this.workspace.tabs()).find((tab) => tabIdentity(tab) === identity)?.id ?? null;
  });

  protected toMessage(messageId: string): void {
    this.scroll.leaveFor();
    this.transcript()
      ?.element()
      .querySelector(`[data-message-id="${CSS.escape(messageId)}"]`)
      ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /** Read each new reply out to a screen reader; never the history that is there when the chat opens. */
  private speakReplies(): void {
    const latest = computed(() => this.session.renderMessages().filter((m) => m.role === 'ASSISTANT' && !m.systemSender).at(-1));
    let seen: string | null | undefined;
    effect(() => {
      if (this.session.data.loading()) return;
      const reply = latest();
      const id = reply?.id ?? null;
      const first = seen === undefined;
      if (id === seen) return;
      seen = id;
      if (first || !reply) return;
      const name = (reply.participantId && this.session.participantNames()[reply.participantId]) || 'A character';
      this.spoken.set(`${name} replied: ${truncateText(reply.content.replace(/\s+/g, ' ').trim(), MAX_SPOKEN_CHARS)}`);
    });
  }

  /** A terminal's announcements reach the chat outside any turn. */
  private followOtherWindows(): void {
    const refresh = (event: Event) => {
      const detail = (event as CustomEvent<{ chatId?: string } | null>).detail;
      if (detail?.chatId === this.chatId) void this.session.data.refreshTranscript();
    };
    const names = ['quilltap:terminal-exited', 'quilltap:chat-update'];
    for (const name of names) window.addEventListener(name, refresh);
    inject(DestroyRef).onDestroy(() => names.forEach((name) => window.removeEventListener(name, refresh)));
  }

  /** Only the Salon in front (or whose terminal is) answers its chords; the others are kept alive behind it (#263). */
  private answerKeys(): void {
    const enabled = () => salonOwnsKeyboard(this.workspace.state(), this.tab.id);
    shortcut(
      'salon.toggle-terminal',
      () => {
        if (this.terminal.terminalMode() === 'normal') void this.terminal.requestOpen();
        else void this.terminal.hidePane();
      },
      { enabled },
    );
    shortcut(
      'salon.exit-focus',
      () => {
        if (this.terminal.terminalMode() !== 'focus') return false;
        void this.terminal.toggleFocusMode();
        return undefined;
      },
      { enabled },
    );
  }

  /** Keep the terminal's tab in step with Terminal Mode, both ways: closing the tab hides the pane. */
  private keepTerminalTab(): void {
    let opened: string | null = null;
    // Named only when the name or the tab changes: the workspace can learn of a
    // rename before this view does (`keepChatTabTitles`), and the old name must
    // not go back over it whenever any tab changes.
    let named: { tabId: string; name: string } | null = null;
    const terminalTitle = computed(() => {
      const chat = this.session.chat();
      return chat ? entityTabTitle('terminal', chat.title) : null;
    });
    effect(() => {
      const active = !!this.terminal.activeTerminalSessionId() && this.terminal.terminalMode() !== 'normal';
      const tabs = this.workspace.tabs();
      const name = terminalTitle();
      untracked(() => {
        if (!active) {
          if (opened && tabs[opened]) this.workspace.closeTab(opened);
          opened = null;
          return;
        }
        if (opened && !tabs[opened]) {
          opened = null;
          void this.terminal.hidePane();
          return;
        }
        // A tab the restored layout already holds is adopted where it is.
        opened ??=
          this.terminalTabId() ?? this.workspace.openTab('terminal', { chatId: this.chatId }, { parentTabId: this.tab.id });
        if (!name || (named?.tabId === opened && named.name === name)) return;
        named = { tabId: opened, name };
        this.workspace.setTabTitle(opened, name);
      });
    });
  }
}
