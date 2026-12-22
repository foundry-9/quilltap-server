import { DestroyRef, inject } from '@angular/core';
import { Router } from '@angular/router';

import { WORKSPACE_PATH } from '@/lib/navigation/workspace-address';
import { openHrefInWorkspace } from '@/lib/ui/workspace-navigation';

import { isAppRoutePath } from './old-routes';
import { injectOpenNewChat } from './workspace-navigate';
import { WorkspaceService } from './workspace.service';

/**
 * Set on an anchor whose own click handler deals with the click in place
 * inside its workspace tab; the interceptor then leaves it alone.
 */
export const WORKSPACE_IN_PLACE_ATTR = 'data-workspace-in-place';

/**
 * One delegated click handler that keeps the whole app's links
 * keep-alive-safe inside the workspace: the port of `WorkspaceLinkInterceptor`
 * (`components/workspace/WorkspaceLinkInterceptor.tsx`).
 *
 * It listens once, at the document, in the capture phase, and intercepts any
 * anchor click whose href maps to a tab, opening (or focusing) that tab in
 * place with no navigation. `/salon/new` opens the New Chat dialog. A link
 * elsewhere needs no handler of its own.
 *
 * Where React leaves the rest to Next's `<Link>` (a client navigation the
 * workspace's address reader then applies), a plain anchor here would reload
 * the page: so an in-app address with no tab of its own (`/workspace?open=…`,
 * `/foundry/…`) is handed to the router, which gets it to the same reader.
 * Anything else (an `/api/` file, an external link, a download) is the
 * browser's.
 *
 * Call it once, in an injection context (the workspace shell does).
 */
export function interceptWorkspaceLinks(): void {
  const workspace = inject(WorkspaceService);
  const router = inject(Router);
  const openNewChat = injectOpenNewChat();

  const onClick = (e: MouseEvent) => {
    if (window.location.pathname !== WORKSPACE_PATH) return;
    // Left-click only; let modified clicks open a real browser tab or window.
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (e.defaultPrevented) return;

    const target = e.target as HTMLElement | null;
    const anchor = target?.closest?.('a[href]') as HTMLAnchorElement | null;
    if (!anchor) return;
    if (anchor.hasAttribute('download')) return;
    // An anchor that handles its own click in place (a list drilling into an
    // entry inside its tab) opts out; otherwise both would run and one click
    // would open a second tab beside the drill-down.
    if (anchor.hasAttribute(WORKSPACE_IN_PLACE_ATTR)) return;
    const linkTarget = anchor.getAttribute('target');
    if (linkTarget && linkTarget !== '_self') return;

    const href = anchor.getAttribute('href') || '';
    if (!href.startsWith('/')) return; // external / hash / relative

    // /salon/new opens the New Chat dialog in place. Autonomous-room creation
    // (`?autonomous=1`) opens the same dialog in autonomous mode.
    const [path, queryStr] = href.split('?');
    if (path === '/salon/new') {
      const q = new URLSearchParams(queryStr ?? '');
      e.preventDefault();
      openNewChat({
        projectId: q.get('projectId') ?? undefined,
        characterId: q.get('characterId') ?? undefined,
        autonomous: q.get('autonomous') === '1',
      });
      return;
    }

    const opened = openHrefInWorkspace(
      href,
      (kind, payload, options) => {
        e.preventDefault();
        return workspace.openTab(kind, payload, options);
      },
      openNewChat,
    );
    if (opened) return;

    // No tab of its own, but an address the app answers: the router takes it
    // (and redirects a kept old address into the workspace) without a reload.
    if (isAppRoutePath((path ?? '').split('#')[0] ?? '')) {
      e.preventDefault();
      void router.navigateByUrl(href);
    }
  };

  document.addEventListener('click', onClick, true); // capture
  inject(DestroyRef).onDestroy(() => document.removeEventListener('click', onClick, true));
}
