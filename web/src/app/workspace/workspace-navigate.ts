import { inject } from '@angular/core';
import { Router } from '@angular/router';

import { openHrefInWorkspace } from '@/lib/ui/workspace-navigation';

import { NewChatDoor, NotPortedNotice } from './doors';
import { isAppRoutePath } from './old-routes';
import { WorkspaceService } from './workspace.service';

/**
 * "Go to this href" from code: the port of `useWorkspaceNavigate`
 * (`components/workspace/useWorkspaceNavigate.ts`). If the href maps to a tab
 * it opens or focuses that tab in place, with nothing remounted; otherwise it
 * is handed to the router, which redirects a kept address into the workspace.
 * A link in a template needs none of this: the link interceptor catches the
 * click.
 *
 * Call it in an injection context.
 *
 * @example
 * private readonly navigate = injectWorkspaceNavigate();
 * open(id: string) { this.navigate('/salon/' + id); }
 */
export function injectWorkspaceNavigate(): (href: string) => void {
  const workspace = inject(WorkspaceService);
  const router = inject(Router);
  const openNewChat = injectOpenNewChat();
  return (href: string) => {
    if (openHrefInWorkspace(href, (kind, payload, options) => workspace.openTab(kind, payload, options), openNewChat)) {
      return;
    }
    const path = href.split(/[?#]/)[0] ?? '';
    if (isAppRoutePath(path)) void router.navigateByUrl(href);
    else window.location.assign(href);
  };
}

/**
 * The New Chat dialog's opener for the workspace's own callers (an address, a
 * link): the lane's door when it is ported, else a notice that it is not.
 */
export function injectOpenNewChat(): (options?: Parameters<NewChatDoor['open']>[0]) => void {
  const door = inject(NewChatDoor, { optional: true });
  const notPorted = inject(NotPortedNotice);
  return (options) => {
    if (door) door.open(options);
    else notPorted.say('The New Chat dialog');
  };
}
