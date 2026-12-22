import { Injectable, computed, effect, inject, signal, untracked, type Signal } from '@angular/core';

import { clientUuid } from '@/lib/utils/client-uuid';
import type { PaneId, TabKind, WorkspaceState, WorkspaceTab } from '@/lib/workspace/types';
import {
  hydrateWorkspaceState,
  readScopedLayout,
  serializeWorkspaceState,
  workspaceStorageKey,
} from '@/lib/workspace/workspace-persistence';
import {
  createInitialState,
  tabIdentity,
  workspaceReducer,
  type WorkspaceAction,
} from '@/lib/workspace/workspace-reducer';
import {
  HOME_TAB_ID,
  PERSIST_DEBOUNCE_MS,
  tabsClosedWith,
  type OpenTabOptions,
  type TabCloseGuard,
} from '@/lib/workspace/workspace-store';

import { browserStorage } from '../ui/persistent-state';
import { WorkspaceSession } from './session';

export type { OpenTabOptions, TabCloseGuard } from '@/lib/workspace/workspace-store';

function freshId(): string {
  return clientUuid();
}

/**
 * The store of the tabbed workspace: the open tabs, their pane, the active
 * tab of each pane, the focused pane and the split ratio. The port of
 * `WorkspaceProvider` (`components/providers/workspace-provider.tsx`).
 *
 * The state is `lib/workspace/`'s: every change goes through
 * `workspaceReducer`, and the saved layout is read and written by
 * `workspace-persistence.ts` under the same key React uses
 * (`quilltap.workspace.layout.<instanceId>`), so a layout saved by either UI
 * opens in the other. This service only binds that to a signal, mints ids and
 * keeps the close guards.
 *
 * Keep-alive: the store never decides whether a view is mounted. The host
 * draws every open tab and hides the ones not in front.
 *
 * - The layout is read once, after the session has named the instance (#663:
 *   a layout saved by another instance on this origin must not load here);
 *   `hydrated` turns true then. An `?open=` address is applied only after it.
 * - Every later change is saved {@link PERSIST_DEBOUNCE_MS} after the last one.
 */
@Injectable({ providedIn: 'root' })
export class WorkspaceService {
  private readonly session = inject(WorkspaceSession);

  private readonly current = signal<WorkspaceState>(createInitialState(HOME_TAB_ID));
  private readonly isHydrated = signal(false);

  /** The layout. */
  readonly state: Signal<WorkspaceState> = this.current.asReadonly();
  /** True once the saved layout has been read (or found absent). */
  readonly hydrated: Signal<boolean> = this.isHydrated.asReadonly();
  /** Every open tab, by id. */
  readonly tabs = computed(() => this.current().tabs);

  private readonly storageKey = computed(() => workspaceStorageKey(this.session.instanceId()));

  private readonly closeGuards = new Map<string, TabCloseGuard>();
  /** A close already being decided, so a double-click on the cross joins it and no guard runs twice. */
  private readonly pendingCloses = new Map<string, Promise<boolean>>();

  constructor() {
    // Read the saved layout once, when the session has named the instance.
    effect(() => {
      if (this.isHydrated()) return;
      if (this.session.status() !== 'authenticated') return;
      const storageKey = this.storageKey();
      const instanceId = this.session.instanceId();
      untracked(() => {
        try {
          const storage = browserStorage();
          const raw = storage ? readScopedLayout(storage, storageKey, instanceId) : null;
          if (raw) {
            this.dispatch({ type: 'REPLACE_STATE', state: hydrateWorkspaceState(raw, {}, freshId()) });
          }
        } catch {
          // Corrupt or unavailable storage: keep the default.
        }
        this.isHydrated.set(true);
      });
    });

    // Save after every change, but only once hydrated, so a stored layout is
    // never overwritten by the default that stands in before it is read.
    effect((onCleanup) => {
      const state = this.current();
      const storageKey = this.storageKey();
      if (!this.isHydrated()) return;
      const handle = setTimeout(() => {
        try {
          browserStorage()?.setItem(storageKey, serializeWorkspaceState(state));
        } catch {
          // Storage full or unavailable: the layout simply is not saved.
        }
      }, PERSIST_DEBOUNCE_MS);
      onCleanup(() => clearTimeout(handle));
    });
  }

  /** The one way the layout changes. */
  dispatch(action: WorkspaceAction): void {
    this.current.update((state) => workspaceReducer(state, action));
  }

  /**
   * Open (or focus an existing) tab. De-dupes by kind and identity. Returns
   * the resulting tab id (the existing one when de-duped). Never pass `title`
   * to rename a tab: a view names its own tab (`tabTitle`).
   */
  openTab = (kind: TabKind, payload?: unknown, opts: OpenTabOptions = {}): string => {
    const identity = tabIdentity({ kind, payload });
    const existing = Object.values(this.current().tabs).find((t) => tabIdentity(t) === identity);
    const id = existing?.id ?? freshId();
    this.dispatch({
      type: 'OPEN_TAB',
      id,
      kind,
      payload,
      title: opts.title,
      icon: opts.icon,
      parentTabId: opts.parentTabId,
      pane: opts.pane,
      focus: opts.focus,
    });
    return id;
  };

  /**
   * Close a tab unconditionally (and its child tabs). Programmatic closes (a
   * view dismissing itself after it has settled, the Salon retiring its mode
   * panes) use this. A person's close uses {@link requestCloseTab}.
   */
  closeTab = (id: string): void => {
    this.dispatch({ type: 'CLOSE_TAB', id, homeFallbackId: freshId() });
  };

  /**
   * A person's close (the strip's cross, Delete on a tab, the close chord):
   * asks the close guards of the tab and of every child tab the close would
   * take, and closes only if all agree. Resolves whether it closed.
   */
  requestCloseTab = (id: string): Promise<boolean> => {
    const pending = this.pendingCloses.get(id);
    if (pending) return pending;

    const run = (async (): Promise<boolean> => {
      const tabs = this.current().tabs;
      if (!tabs[id]) return false;
      // The close cascades to child tabs, so each of them gets a say too.
      for (const tabId of tabsClosedWith(tabs, id)) {
        const guard = this.closeGuards.get(tabId);
        if (!guard) continue;
        let allowed = false;
        try {
          allowed = await guard();
        } catch (error) {
          console.warn('[Workspace] Tab close guard threw; keeping the tab open', { tabId, error });
          allowed = false;
        }
        if (!allowed) return false;
      }
      this.closeTab(id);
      return true;
    })();

    this.pendingCloses.set(id, run);
    void run.finally(() => {
      if (this.pendingCloses.get(id) === run) this.pendingCloses.delete(id);
    });
    return run;
  };

  /** Register a close guard for a tab; returns the function that removes it. One guard per tab: a later one replaces an earlier. */
  registerCloseGuard(tabId: string, guard: TabCloseGuard): () => void {
    this.closeGuards.set(tabId, guard);
    return () => {
      if (this.closeGuards.get(tabId) === guard) this.closeGuards.delete(tabId);
    };
  }

  moveTab(id: string, toPane: PaneId, toIndex?: number): void {
    this.dispatch({ type: 'MOVE_TAB', id, toPane, toIndex });
  }

  reorderTab(id: string, toIndex: number): void {
    const pane: PaneId = this.current().panes.left.order.includes(id) ? 'left' : 'right';
    this.dispatch({ type: 'MOVE_TAB', id, toPane: pane, toIndex });
  }

  setActive(pane: PaneId, id: string): void {
    this.dispatch({ type: 'SET_ACTIVE', pane, id });
  }

  setFocusedPane(pane: PaneId): void {
    this.dispatch({ type: 'SET_FOCUSED_PANE', pane });
  }

  /** Move a tab into the other pane, creating the split if needed. */
  splitTo(id: string, pane: PaneId): void {
    this.dispatch({ type: 'MOVE_TAB', id, toPane: pane });
  }

  unsplit(): void {
    this.dispatch({ type: 'UNSPLIT' });
  }

  setSplitRatio(ratio: number): void {
    this.dispatch({ type: 'SET_SPLIT_RATIO', ratio });
  }

  /**
   * Rename a tab to what its view shows (a chat's title, a character's name).
   * Nothing happens when the tab is gone or already has that title. A view
   * calls it through `tabTitle`; the Salon names its child tabs with it.
   */
  setTabTitle(tabId: string, title: string): void {
    this.dispatch({ type: 'SET_TAB_TITLE', id: tabId, title });
  }
}
