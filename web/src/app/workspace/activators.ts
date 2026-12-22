/**
 * What a navigation item does when chosen, mapped by item id: the port of
 * `components/layout/left-sidebar/activators.ts`.
 *
 * The registry (`lib/navigation/registry.ts`) says what the items are; this
 * file says what choosing one does. A rail click, a flyout row and a native
 * menu click (the shell bridge's `onNavigate`) all run the same activator, so
 * they cannot behave differently.
 *
 * - Every action has an activator (`ACTION_ACTIVATORS` is a full record, so
 *   the compiler refuses a missing one).
 * - A destination opens its tab in the workspace. In the Angular app the rail
 *   is drawn only with the workspace, so React's other branch (load the
 *   `href`; open the Wardrobe, Inventory or Atlas dialog against the Salon
 *   chat on show) has nothing to port: those routes redirect to the workspace
 *   in React too.
 * - An action whose surface no lane has ported yet says so.
 */

import type { Signal } from '@angular/core';

import { parseHrefToIntent } from '@/lib/navigation/route-to-intent';
import type { NavActionId, NavItem, NavItemId } from '@/lib/navigation/registry';
import type { OpenTab } from '@/lib/workspace/workspace-store';

import type { NavPanelId, NewChatOptions } from './doors';

export interface NavActivatorContext {
  item: NavItem<NavItemId>;
  openTab: OpenTab;
  /** The help chat, when its lane has ported it. */
  helpChat: { isEligible: Signal<boolean>; eligibilityLoading: Signal<boolean>; openHelpChat(): void } | null;
  /** The Brahma console's eligibility, when its lane has ported it. */
  brahmaConsole: { isEligible: Signal<boolean> } | null;
  newChat: { open(options?: NewChatOptions): void } | null;
  openPanel: (panel: NavPanelId) => void;
  openDocumentPicker: () => void;
  /** Say that a surface is not ported yet. */
  notPorted: (what: string) => void;
}

export type NavActivator = (ctx: NavActivatorContext) => void;

/** Whether an item can be chosen now, and why not when it cannot. */
export interface NavAvailability {
  disabled: boolean;
  reason?: string;
}

/** Open the item's tab in the workspace. */
export const openDestination: NavActivator = (ctx) => {
  const { target } = ctx.item;
  if (target.type !== 'destination') return;
  // `/workspace?open=<kind>` hrefs have no route to parse: the declared kind is the tab.
  const intent = parseHrefToIntent(target.href);
  ctx.openTab(intent?.kind ?? target.tabKind, intent?.payload);
};

/** Every action's behaviour. A full record: a new action id will not compile without one. */
export const ACTION_ACTIVATORS: Record<NavActionId, NavActivator> = {
  help: (ctx) => {
    if (!ctx.helpChat) return ctx.notPorted('The help chat');
    if (!ctx.helpChat.isEligible()) return;
    ctx.helpChat.openHelpChat();
  },
  'new-chat': (ctx) => {
    if (ctx.newChat) ctx.newChat.open();
    else ctx.notPorted('The New Chat dialog');
  },
  'open-document': (ctx) => ctx.openDocumentPicker(),
  themes: (ctx) => ctx.openPanel('themes'),
  'quick-hide': (ctx) => ctx.openPanel('quick-hide'),
};

/** Destinations whose behaviour is not the default. */
export const DESTINATION_ACTIVATORS: Partial<Record<NavItemId, NavActivator>> = {
  brahma: (ctx) => {
    if (ctx.brahmaConsole && !ctx.brahmaConsole.isEligible()) return;
    openDestination(ctx);
  },
};

/** The activator for an item: its action's, its override, or the default. */
export function activatorFor(item: NavItem<NavItemId>): NavActivator {
  if (item.target.type === 'action') return ACTION_ACTIVATORS[item.target.action];
  return DESTINATION_ACTIVATORS[item.id] ?? openDestination;
}

/** Whether an item may be chosen now. Only Help and Brahma ever say no. */
export function navAvailability(
  id: NavItemId,
  deps: Pick<NavActivatorContext, 'helpChat' | 'brahmaConsole'>,
): NavAvailability {
  if (id === 'help' && deps.helpChat && !deps.helpChat.isEligible() && !deps.helpChat.eligibilityLoading()) {
    return { disabled: true, reason: 'Needs a help-enabled character with a tool-capable connection' };
  }
  if (id === 'brahma' && deps.brahmaConsole && !deps.brahmaConsole.isEligible()) {
    return { disabled: true, reason: 'Needs a connection profile that allows tools' };
  }
  return { disabled: false };
}
