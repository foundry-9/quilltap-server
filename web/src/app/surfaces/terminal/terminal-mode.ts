import { DestroyRef, Injectable, Injector, computed, effect, inject, signal, untracked, type Signal } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import { apiErrorMessage } from '@/lib/query/fetcher';
import {
  getTerminalSession,
  isLiveSession,
  killTerminalSessionApi,
  listTerminalSessions,
  persistChatTerminalState,
  spawnTerminalSession,
  type TerminalMode as TerminalLayout,
  type TerminalSessionMeta,
} from '@/lib/ui/terminal/mode-api';

import { ToastService } from '../../ui/toast.service';

/** What Terminal Mode reads of a chat's row. */
export interface TerminalModeChat {
  terminalMode?: TerminalLayout | null;
  activeTerminalSessionId?: string | null;
  rightPaneVerticalSplit?: number | null;
}

export interface TerminalModeSource {
  /** Told of each write of the chat's row, so that a read which overlaps it does not undo it. */
  changing?: <T>(write: Promise<T>) => Promise<T>;
  chatId: () => string;
  /** The chat as last read, or null until it is. */
  chat: () => TerminalModeChat | null;
  /** Reads the chat again after a session is started, so that Ariel's announcement appears. */
  fetchChat?: () => Promise<void> | void;
}

/**
 * Terminal Mode in a Salon: whether the pane is shown, which session is in it,
 * and how a terminal is opened, hidden and ended. The port of `useTerminalMode`
 * and its context (`components/chat/hooks/useTerminalMode.ts`). The layout, the
 * session and the divider are kept on the chat's row.
 *
 * The Salon's view lists it in its `providers` and calls {@link connect} once;
 * the terminals shown in its transcript inject it, to know whether the pane
 * already has their session.
 */
@Injectable()
export class TerminalMode {
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);
  private readonly toast = inject(ToastService);

  private readonly layout = signal<TerminalLayout>('normal');
  private readonly session = signal<string | null>(null);
  private readonly split = signal(50);
  private readonly picking = signal(false);
  private readonly sessions = signal<TerminalSessionMeta[]>([]);

  readonly terminalMode: Signal<TerminalLayout> = this.layout.asReadonly();
  readonly activeTerminalSessionId: Signal<string | null> = this.session.asReadonly();
  readonly rightPaneVerticalSplit: Signal<number> = this.split.asReadonly();
  /** Whether the session picker is open, and the running sessions it offers. */
  readonly showTerminalPicker: Signal<boolean> = this.picking.asReadonly();
  readonly pickerSessions: Signal<TerminalSessionMeta[]> = this.sessions.asReadonly();

  private source: TerminalModeSource | null = null;

  /** Whether the pane is showing this session. */
  shows(sessionId: string): boolean {
    return this.layout() !== 'normal' && this.session() === sessionId;
  }

  /** Ties the mode to its chat. Called once, by the view that provides it. */
  connect(source: TerminalModeSource): void {
    this.source = source;

    // Taken from the chat when it is first read and whenever its terminal
    // fields change beneath us. Keyed on the fields, never the object: a new
    // chat object spread from a stale one would open again a pane the person
    // has just hidden (#262).
    const hasChat = computed(() => source.chat() !== null);
    const mode = computed(() => source.chat()?.terminalMode ?? 'normal');
    const sessionId = computed(() => source.chat()?.activeTerminalSessionId ?? null);
    const split = computed(() => source.chat()?.rightPaneVerticalSplit ?? 50);
    effect(
      (onCleanup) => {
        source.chatId();
        if (!hasChat()) return;
        const incoming = { mode: mode(), sessionId: sessionId(), split: split() };
        let cancelled = false;
        onCleanup(() => (cancelled = true));
        untracked(() => void this.adopt(incoming, () => cancelled));
      },
      { injector: this.injector },
    );

    // A session ended from its announcement empties the pane too.
    const onExited = (event: Event) => {
      const detail = (event as CustomEvent<{ chatId?: string; sessionId?: string } | null>).detail;
      if (!detail?.sessionId || detail.chatId !== source.chatId() || detail.sessionId !== this.session()) return;
      this.leave();
    };
    window.addEventListener('quilltap:terminal-exited', onExited);
    this.destroyRef.onDestroy(() => window.removeEventListener('quilltap:terminal-exited', onExited));
  }

  /**
   * Opens Terminal Mode: on the session it had when that is still running;
   * else with a choice, when the chat has other sessions running; else on a
   * new one.
   */
  async requestOpen(): Promise<void> {
    const bound = this.session();
    if (bound && isLiveSession(await getTerminalSession(bound).catch(() => null))) {
      await this.enter(bound);
      return;
    }

    // A list that cannot be read is an empty one: a new session is started.
    const running = (await listTerminalSessions(this.chatId()).catch(() => [])).filter(isLiveSession);
    if (running.length > 0) {
      this.sessions.set(running);
      this.picking.set(true);
      return;
    }
    await this.spawnNewSession();
  }

  async attachExistingSession(sessionId: string): Promise<void> {
    this.closeTerminalPicker();
    try {
      if (!isLiveSession(await getTerminalSession(sessionId))) {
        this.toast.error('That terminal session has already exited.');
        return;
      }
      await this.enter(sessionId);
    } catch (error) {
      this.toast.error(apiErrorMessage(error, 'Failed to load terminal session'));
    }
  }

  async spawnNewSession(): Promise<void> {
    this.closeTerminalPicker();
    try {
      const session = await spawnTerminalSession(this.chatId());
      await this.enter(session.id);
      await this.source?.fetchChat?.();
    } catch (error) {
      this.toast.error(apiErrorMessage(error, 'Failed to spawn terminal session'));
    }
  }

  closeTerminalPicker(): void {
    this.picking.set(false);
    this.sessions.set([]);
  }

  /** Hides the pane. The shell runs on, and the session stays bound. */
  async hidePane(): Promise<void> {
    this.layout.set('normal');
    await this.persist({ terminalMode: 'normal' });
  }

  /** Ends the shell and closes the pane. */
  async killTerminal(): Promise<void> {
    const sessionId = this.session();
    await this.leave();
    if (!sessionId) return;
    try {
      await killTerminalSessionApi(sessionId);
    } catch (error) {
      this.toast.error(apiErrorMessage(error, 'Failed to terminate session'));
    }
  }

  toggleFocusMode(): void {
    const next: TerminalLayout = this.layout() === 'focus' ? 'split' : 'focus';
    this.layout.set(next);
    void this.persist({ terminalMode: next });
  }

  setRightPaneVerticalSplit(position: number): void {
    const clamped = Math.max(20, Math.min(80, Math.round(position)));
    this.split.set(clamped);
    void this.persist({ rightPaneVerticalSplit: clamped });
  }

  /** Shows what the chat's row says, unless its session has died: then no pane, so nobody returns to a dead one. */
  private async adopt(incoming: { mode: TerminalLayout; sessionId: string | null; split: number }, cancelled: () => boolean): Promise<void> {
    this.split.set(incoming.split);
    if (incoming.mode !== 'normal' && incoming.sessionId) {
      const meta = await getTerminalSession(incoming.sessionId).catch(() => null);
      if (cancelled()) return;
      if (!isLiveSession(meta)) {
        await this.leave();
        return;
      }
    }
    this.layout.set(incoming.mode);
    this.session.set(incoming.sessionId);
  }

  private async enter(sessionId: string): Promise<void> {
    this.session.set(sessionId);
    this.layout.set('split');
    await this.persist({ terminalMode: 'split', activeTerminalSessionId: sessionId });
  }

  /** No pane and no session. */
  private async leave(): Promise<void> {
    this.layout.set('normal');
    this.session.set(null);
    await this.persist({ terminalMode: 'normal', activeTerminalSessionId: null });
  }

  /** Kept quietly: a layout that is not saved is no reason to interrupt. */
  private async persist(updates: Parameters<typeof persistChatTerminalState>[1]): Promise<void> {
    const chatId = this.chatId();
    try {
      const write = persistChatTerminalState(chatId, updates);
      await (this.source?.changing?.(write) ?? write);
    } catch (error) {
      console.error('[TerminalMode] Failed to persist chat terminal state', { chatId, error: getErrorMessage(error) });
    }
  }

  private chatId(): string {
    if (!this.source) throw new Error('TerminalMode is used before connect()');
    return this.source.chatId();
  }
}
