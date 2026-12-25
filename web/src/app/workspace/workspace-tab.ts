/**
 * What a view knows of the workspace tab it is drawn in, and what it may ask of
 * it: its title, closing itself, guarding a close, drilling down in place, and
 * hearing that it came to the front.
 *
 * `qt-tab-view` provides {@link WorkspaceTabRef} for each kept-alive tab; a
 * view reads its payload from `tab()`. Every function here is called in an
 * injection context and does nothing outside a tab.
 */

import {
  DestroyRef,
  Injectable,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
  type Signal,
  type WritableSignal,
} from '@angular/core';

import type { WorkspaceTab } from '@/lib/workspace/types';
import type { TabCloseGuard } from '@/lib/workspace/workspace-store';

import { WORKSPACE_TAB_VISIBLE } from '../ui/dialog-layer';
import { WorkspaceService } from './workspace.service';

export { portalKey } from '@/lib/workspace/workspace-store';

// ---------------------------------------------------------------------------
// Which tab am I?
// ---------------------------------------------------------------------------

/** The tab a view is drawn in. Provided by `qt-tab-view`; absent outside the workspace. */
export abstract class WorkspaceTabRef {
  /** The tab's id: it never changes for the life of the view. */
  abstract readonly id: string;
  /** The tab, following its title and payload (a deep link re-opening it refreshes the payload). */
  abstract readonly tab: Signal<WorkspaceTab>;
  /** Whether the tab is on screen (`isTabShown`): its pane's active tab, in a pane that is drawn. */
  abstract readonly visible: Signal<boolean>;
}

/** The current tab's id, or null outside the workspace. */
export function injectWorkspaceTabId(): string | null {
  return inject(WorkspaceTabRef, { optional: true })?.id ?? null;
}

/** Whether the containing tab is on screen. True outside the workspace. */
export function injectWorkspaceTabVisible(): Signal<boolean> {
  return inject(WORKSPACE_TAB_VISIBLE);
}

// ---------------------------------------------------------------------------
// Re-activation
// ---------------------------------------------------------------------------

/**
 * Runs `callback` each time the containing tab is re-activated: a hidden to
 * visible change, when the person went elsewhere and came back. A view uses it
 * to refresh what it shows, since a kept-alive view is never rebuilt. It does
 * not fire when the view is first drawn, and never outside the workspace.
 */
export function onTabActivated(callback: () => void): void {
  const tab = inject(WorkspaceTabRef, { optional: true });
  if (!tab) return;
  let previous: boolean | null = null;
  effect(() => {
    const visible = tab.visible();
    const was = previous;
    previous = visible;
    if (visible && was === false) untracked(callback);
  });
}

// ---------------------------------------------------------------------------
// What a view asks of its tab
// ---------------------------------------------------------------------------

/**
 * A view tells its tab what it shows: `tabTitle(() => entityTabTitle('salon', chat()?.title))`.
 * The tab follows every rename the view learns. Does nothing outside the
 * workspace or while the title is empty; the reducer ignores an unchanged one.
 *
 * It speaks only when the title itself changes: `keepChatTabTitles` can learn
 * of a rename first, and a view that still holds the old title must not put it
 * back when something else it reads changes.
 */
export function tabTitle(title: () => string | null | undefined): void {
  const tabId = injectWorkspaceTabId();
  if (!tabId) return;
  const workspace = inject(WorkspaceService);
  const current = computed(title);
  effect(() => {
    const next = current();
    if (!next) return;
    untracked(() => workspace.setTabTitle(tabId, next));
  });
}

/**
 * Returns a function that closes the tab the caller is drawn in and answers
 * true; outside the workspace it does nothing and answers false. For a view
 * whose Save or Cancel dismisses its own tab.
 */
export function injectCloseSelfTab(): () => boolean {
  const tabId = injectWorkspaceTabId();
  const workspace = inject(WorkspaceService);
  return () => {
    if (!tabId) return false;
    workspace.closeTab(tabId);
    return true;
  };
}

/**
 * Lets the tab the caller is drawn in refuse a person's close (the strip's
 * cross, Delete on a tab, the close chord). Registered for the life of the
 * view. A programmatic `closeTab` is not guarded.
 */
export function tabCloseGuard(guard: TabCloseGuard): void {
  const tabId = injectWorkspaceTabId();
  if (!tabId) return;
  const unregister = inject(WorkspaceService).registerCloseGuard(tabId, () => guard());
  inject(DestroyRef).onDestroy(unregister);
}

/** What a list view drawn in a tab needs to show an entry in place. */
export interface InTabDrilldown {
  /** True when drawn in a workspace tab, where an entry's detail is drawn in place. */
  inTab: boolean;
  /** The entry drilled into, or null for the list. */
  selectedId: WritableSignal<string | null>;
}

/**
 * In-place drill-down for a list view (Characters' groups, Projects, the
 * Scriptorium's stores). `initialId` is the entry the tab's payload asks for;
 * when a deep link re-opens the tab, with another or with the same one again
 * (#891), the view follows into it.
 */
export function inTabDrilldown(initialId: () => string | undefined): InTabDrilldown {
  const inTab = injectWorkspaceTabId() !== null;
  const selectedId = linkedSignal<string | undefined, string | null>({
    source: initialId,
    computation: (id, previous) => id ?? (previous ? previous.value : null),
  });
  return { inTab, selectedId };
}

// ---------------------------------------------------------------------------
// Cross-tab portal registry
// ---------------------------------------------------------------------------

/**
 * Lets a view (the Salon) draw a subtree into another tab's element without
 * changing where it lives: how the Terminal and Document panes sit in sibling
 * tabs while their state stays in the kept-alive Salon view. A host tab calls
 * `setNode(portalKey(…), element)`; the source view reads `nodes()[key]`.
 */
@Injectable({ providedIn: 'root' })
export class WorkspacePortals {
  private readonly registered = signal<Record<string, HTMLElement>>({});
  readonly nodes: Signal<Record<string, HTMLElement>> = this.registered.asReadonly();

  setNode(key: string, node: HTMLElement | null): void {
    this.registered.update((previous) => {
      if ((previous[key] ?? null) === node) return previous;
      const next = { ...previous };
      if (node) next[key] = node;
      else delete next[key];
      return next;
    });
  }
}
