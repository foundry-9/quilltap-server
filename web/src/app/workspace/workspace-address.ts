import { DestroyRef, Injectable, effect, inject, signal, untracked } from '@angular/core';
import { NavigationEnd, Router } from '@angular/router';

import {
  TRAVERSAL_MARK_MAX_AGE_MS,
  WORKSPACE_PATH,
  currentWorkspaceAddress,
  documentLoadedByTraversal,
  parseWorkspaceIntent,
  workspaceAddressFor,
} from '@/lib/navigation/workspace-address';
import { applyWorkspaceIntent } from '@/lib/ui/workspace-navigation';
import { focusedActiveTab } from '@/lib/workspace/workspace-reducer';

import { injectOpenNewChat } from './workspace-navigate';
import { WorkspaceService } from './workspace.service';

/**
 * The one reader and writer of the workspace's address: the port of
 * `WorkspaceAddress` (`components/workspace/WorkspaceAddress.tsx`).
 *
 * The address bar names the tab in front: `/workspace?open=<kind>&…`
 * (`workspaceAddressFor`). This service:
 *
 * 1. **Reads** a query it did not write and has not applied as an intent (an
 *    old address's redirect, a pasted address, a reload, a link the router
 *    took) and applies it: open or focus the tab, reveal a message, open the
 *    New Chat dialog. It then makes one canonicalising pass, so the one-shot
 *    extras (`msg`, `action`) leave the address.
 * 2. **Writes** the address of the tab in front with
 *    `window.history.replaceState` whenever it changes. No history entry, no
 *    fetch: the path stays `/workspace` and the router is not asked, so a
 *    streaming Salon is never torn down.
 * 3. **Leaves Back and Forward alone.** A traversal is canonicalised, never
 *    applied: it changes no tab. It is recognised by the Navigation API's
 *    `navigate` event (traverse), or by `popstate` where that API is missing;
 *    a document itself loaded by Back or Forward is treated the same way.
 *
 * The router knows only that it is on `/workspace`: its own idea of the query
 * goes stale as tabs change, which is why it is configured to run a
 * navigation to the address it thinks it is already on.
 *
 * `history.replaceState` and `history.pushState` appear nowhere else in the
 * Angular app. Provided by the workspace shell.
 */
@Injectable()
export class WorkspaceAddress {
  private readonly workspace = inject(WorkspaceService);
  private readonly openNewChat = injectOpenNewChat();

  /** The address this service last wrote (or found already right). */
  private lastWritten: string | null = null;
  /**
   * The address the reader last settled (applied as an intent, or marked as a
   * traversal), until the writer canonicalises it. Cleared on every write, so
   * the same link arriving again later is applied again (#467).
   */
  private seen: string | null = null;
  /**
   * The address a Back or Forward is landing on, and when it was seen:
   * canonicalised, not applied. A mark the router never commits (a cancelled
   * traversal) lapses after {@link TRAVERSAL_MARK_MAX_AGE_MS}, so it can
   * never swallow a later link.
   */
  private traversed: { address: string; at: number } | null = null;
  /** The canonicalising tick the writer waits for while an intent's tab changes land. */
  private awaitTick: number | null = null;
  private tick = 0;
  private readonly canonTick = signal(0);
  /** Bumped whenever the router lands on an address. */
  private readonly routed = signal(0);

  constructor() {
    const destroyRef = inject(DestroyRef);

    const subscription = inject(Router).events.subscribe((event) => {
      if (event instanceof NavigationEnd) this.routed.update((n) => n + 1);
    });
    destroyRef.onDestroy(() => subscription.unsubscribe());

    // A Back or Forward press: whatever query it lands on is not an intent.
    // Neither listener marks an address already written or already settled:
    // a late `popstate` must not leave a mark that swallows a later link.
    const markTraversed = (address: string) => {
      if (address === this.lastWritten || address === this.seen) return;
      this.traversed = { address, at: Date.now() };
    };
    const onPopState = () => markTraversed(currentWorkspaceAddress());
    const navigation = (window as unknown as { navigation?: EventTarget }).navigation;
    const onNavigate = (event: Event) => {
      const { navigationType, destination } = event as Event & {
        navigationType?: string;
        destination?: { url?: string };
      };
      if (navigationType !== 'traverse' || !destination?.url) return;
      const url = new URL(destination.url);
      if (url.origin !== window.location.origin) return;
      markTraversed(url.pathname + url.search);
    };
    window.addEventListener('popstate', onPopState);
    navigation?.addEventListener?.('navigate', onNavigate);
    destroyRef.onDestroy(() => {
      window.removeEventListener('popstate', onPopState);
      navigation?.removeEventListener?.('navigate', onNavigate);
    });

    // A document loaded by Back or Forward names a tab from history, not a
    // link: treat its address as a traversal (a reload or a fresh load applies it).
    if (documentLoadedByTraversal()) this.traversed = { address: currentWorkspaceAddress(), at: Date.now() };

    // 1. Read: apply an intent the address names.
    effect(() => {
      this.routed();
      // Wait for the saved layout: applying the intent before it is read
      // would let the layout replace the opened tab.
      if (!this.workspace.hydrated()) return;
      untracked(() => this.read());
    });

    // 2. Write: the address follows the tab in front.
    effect(() => {
      const state = this.workspace.state();
      const canonTick = this.canonTick();
      if (!this.workspace.hydrated()) return;
      untracked(() => this.write(workspaceAddressFor(focusedActiveTab(state)), canonTick));
    });
  }

  private read(): void {
    if (window.location.pathname !== WORKSPACE_PATH) return;
    const address = currentWorkspaceAddress();
    if (address === this.lastWritten) return;
    // A second look before the canonicalising write lands sees the same address.
    if (address === this.seen) return;
    this.seen = address;

    const traversed = this.traversed;
    this.traversed = null;
    // A Back or Forward step only canonicalises the address; it changes no tab.
    const isTraversal =
      traversed !== null && traversed.address === address && Date.now() - traversed.at <= TRAVERSAL_MARK_MAX_AGE_MS;
    if (!isTraversal) {
      const intent = parseWorkspaceIntent(new URLSearchParams(window.location.search));
      if (intent) {
        applyWorkspaceIntent(
          intent,
          this.workspace.state().tabs,
          (kind, payload, options) => this.workspace.openTab(kind, payload, options),
          this.openNewChat,
        );
      }
    }
    // Canonicalise once the intent's tab changes are in.
    const next = this.tick + 1;
    this.tick = next;
    this.awaitTick = next;
    this.canonTick.set(next);
  }

  private write(address: string, canonTick: number): void {
    if (window.location.pathname !== WORKSPACE_PATH) return;
    if (this.awaitTick !== null) {
      if (canonTick < this.awaitTick) return;
      this.awaitTick = null;
    }
    const current = currentWorkspaceAddress();
    // The router moved the address and the reader has not settled it yet.
    if (this.lastWritten !== null && current !== this.lastWritten && current !== this.seen) return;

    this.lastWritten = address;
    this.seen = null;
    if (address === current) return;
    window.history.replaceState(window.history.state, '', address);
  }
}
