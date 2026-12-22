/**
 * Where an old per-surface address goes in the workspace (5.0 port, spec 2
 * §5.5; decision D17): `/salon/<id>` to `/workspace?open=salon&chatId=<id>`,
 * and so on. In React each address is a `page.tsx` that redirects on the
 * server (`lib/navigation/workspace-redirect.ts`); here the router redirects,
 * and the answer comes from the same `lib/navigation/` functions the
 * workspace reads an address with.
 *
 * The addresses kept are `OLD_ROUTE_PATHS` (generated from
 * `web/port/lanes.json`); anything else falls to Home.
 */

import { DEFAULT_SUBSYSTEM_DEFINITIONS } from '@/lib/foundry/subsystem-defaults';
import { parseHrefToIntent } from '@/lib/navigation/route-to-intent';
import { WORKSPACE_PATH, workspaceAddressFor } from '@/lib/navigation/workspace-address';

import { OLD_ROUTE_PATHS } from './old-routes.generated';

/** The address of Home. */
export const HOME_ADDRESS = `${WORKSPACE_PATH}?open=home`;

function queryString(entries: Record<string, string | undefined | null>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(entries)) {
    if (value) search.set(key, value);
  }
  return search.toString();
}

function withQuery(address: string, extra: string): string {
  if (!extra) return address;
  return `${address}${address.includes('?') ? '&' : '?'}${extra}`;
}

const FOUNDRY = /^\/foundry(?:\/(.+))?$/;
const TERMINAL = /^\/salon\/([^/]+)\/terminal\/([^/]+)$/;

/**
 * The `/workspace?open=…` address an old address stands for, or Home's when
 * it names nothing the workspace can open. `href` is a path with its query
 * (`/aurora/abc?tab=memories`).
 */
export function oldRouteWorkspaceAddress(href: string): string {
  const qIdx = href.indexOf('?');
  let path = qIdx >= 0 ? href.slice(0, qIdx) : href;
  const query = new URLSearchParams(qIdx >= 0 ? href.slice(qIdx + 1) : '');
  if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);

  // The Foundry's old addresses lead to the Settings page.
  const foundry = FOUNDRY.exec(path);
  if (foundry) {
    const rest = foundry[1];
    if (!rest) return oldRouteWorkspaceAddress('/settings');
    if (rest === 'forge/wizard') return oldRouteWorkspaceAddress('/settings/wizard');
    const subsystem = (DEFAULT_SUBSYSTEM_DEFINITIONS as Record<string, { href: string } | undefined>)[rest];
    return subsystem ? oldRouteWorkspaceAddress(subsystem.href) : HOME_ADDRESS;
  }

  // New Chat is a dialog, not a tab: the workspace opens it on arrival.
  if (path === '/salon/new') {
    return withQuery(
      `${WORKSPACE_PATH}?open=new-chat`,
      queryString({
        projectId: query.get('projectId'),
        characterId: query.get('characterId'),
        autonomous: query.get('autonomous') === '1' ? '1' : undefined,
      }),
    );
  }

  const terminal = TERMINAL.exec(path);
  if (terminal) {
    return workspaceAddressFor({ kind: 'terminal', payload: { chatId: terminal[1], sessionId: terminal[2] } });
  }

  const intent = parseHrefToIntent(href);
  if (!intent) return HOME_ADDRESS;
  const address = workspaceAddressFor(intent);
  if (address === WORKSPACE_PATH) return HOME_ADDRESS;

  // What a link asks for once, beside the tab: a message to reveal in a
  // Salon, the New Chat dialog for a character.
  if (intent.kind === 'salon') return withQuery(address, queryString({ msg: query.get('msg') }));
  if (intent.kind === 'character') return withQuery(address, queryString({ action: query.get('action') }));
  return address;
}

const KEPT = OLD_ROUTE_PATHS.map(
  (pattern) => new RegExp(`^/${pattern.replace(/:[^/]+/g, '[^/]+')}/?$`),
);

/** Whether a path is an address the app's router answers (the workspace, or a kept old address). */
export function isAppRoutePath(path: string): boolean {
  return path === '/' || path === WORKSPACE_PATH || KEPT.some((pattern) => pattern.test(path));
}
