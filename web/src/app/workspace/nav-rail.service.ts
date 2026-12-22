import { DestroyRef, Injectable, computed, inject, signal } from '@angular/core';

import { findNavItem, isNavItemId, type NavGroupId, type NavItemId } from '@/lib/navigation/registry';
import { standaloneDocKey, type DocumentStandaloneTabPayload, type TabKind } from '@/lib/workspace/types';
import { focusedActiveTab } from '@/lib/workspace/workspace-reducer';

import { activatorFor, navAvailability, type NavActivatorContext, type NavAvailability } from './activators';
import {
  BrahmaConsoleDoor,
  DocumentPickerDoor,
  HelpChatDoor,
  NewChatDoor,
  NotPortedNotice,
  type NavPanelId,
  type PickedDocument,
} from './doors';
import { NarrowDrawer } from './narrow-drawer';
import { ShellBridgeService } from './shell-bridge.service';
import { WorkspaceService } from './workspace.service';

/** A flyout: one of the four menus, a panel, or the profile menu. */
export type NavMenuId = NavGroupId | NavPanelId | 'profile-menu';

export interface OpenNavMenu {
  id: NavMenuId;
  /** The `data-nav` of the rail button the flyout hangs from (focus returns there). */
  anchor: string;
  /** Focus the first row on open (keyboard), else the flyout itself. */
  focusFirst: boolean;
}

/** Where each panel hangs when nothing more specific is on hand. */
const PANEL_ANCHOR: Record<NavPanelId, string> = { themes: 'studio', 'quick-hide': 'quick-hide' };

/** The rail button carrying a `data-nav`. */
export function railButtonFor(anchor: string): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const buttons = document.querySelectorAll<HTMLElement>('.qt-left-sidebar [data-nav]');
  return Array.from(buttons).find((button) => button.dataset['nav'] === anchor) ?? null;
}

/**
 * The rail's shared state: which flyout is open (one at a time) and
 * `activate(id)`, the one way a navigation item is chosen, whether from a
 * rail button, a flyout row or the desktop shell's native menu (heard here,
 * through the shell bridge). The port of `NavRailProvider`
 * (`components/layout/left-sidebar/nav-rail-context.tsx`).
 *
 * Provided by the workspace shell.
 */
@Injectable()
export class NavRailService {
  private readonly workspace = inject(WorkspaceService);
  private readonly drawer = inject(NarrowDrawer);
  private readonly helpChat = inject(HelpChatDoor, { optional: true });
  private readonly brahmaConsole = inject(BrahmaConsoleDoor, { optional: true });
  private readonly newChat = inject(NewChatDoor, { optional: true });
  private readonly documentPicker = inject(DocumentPickerDoor, { optional: true });
  private readonly notPorted = inject(NotPortedNotice);

  private readonly menu = signal<OpenNavMenu | null>(null);
  /** The open flyout, or null. */
  readonly openMenu = this.menu.asReadonly();

  /** The kind of the surface on show: the focused pane's active tab. */
  readonly currentTabKind = computed<TabKind | null>(() => focusedActiveTab(this.workspace.state())?.kind ?? null);

  constructor() {
    // The desktop shell's native menu sends an item id; it runs the very same
    // activator. A shell without the bridge method simply never calls.
    const stop = inject(ShellBridgeService).onNavigate((itemId) => {
      if (!isNavItemId(itemId)) {
        console.warn('[nav] Native menu sent an unknown item id', { itemId });
        return;
      }
      this.activate(itemId);
    });
    inject(DestroyRef).onDestroy(stop);
  }

  openFlyout(id: NavMenuId, anchor: string, opts?: { focusFirst?: boolean }): void {
    this.menu.set({ id, anchor, focusFirst: Boolean(opts?.focusFirst) });
  }

  toggleFlyout(id: NavMenuId, anchor: string, opts?: { focusFirst?: boolean }): void {
    this.menu.update((prev) => (prev?.id === id ? null : { id, anchor, focusFirst: Boolean(opts?.focusFirst) }));
  }

  /** Close the open flyout; focus returns to its rail button unless told otherwise. */
  closeFlyout(opts?: { restoreFocus?: boolean }): void {
    const anchor = this.menu()?.anchor;
    this.menu.set(null);
    if (anchor && opts?.restoreFocus !== false) {
      // After the flyout is gone, so focus lands on a button that is there.
      setTimeout(() => railButtonFor(anchor)?.focus(), 0);
    }
  }

  /** Choose a navigation item. */
  activate(id: NavItemId): void {
    const item = findNavItem(id);
    if (!item) return;
    if (this.availability(id).disabled) return;
    // A panel replaces the flyout it was chosen from; anything else closes it.
    // The drawer (narrow) closes with it; a panel opens above the drawer.
    if (item.target.type !== 'action' || (item.target.action !== 'themes' && item.target.action !== 'quick-hide')) {
      this.menu.set(null);
      this.drawer.close();
    }
    const context: NavActivatorContext = {
      item,
      openTab: (kind, payload, options) => this.workspace.openTab(kind, payload, options),
      helpChat: this.helpChat,
      brahmaConsole: this.brahmaConsole,
      newChat: this.newChat,
      openPanel: (panel) => {
        this.menu.update((prev) => ({ id: panel, anchor: prev?.anchor ?? PANEL_ANCHOR[panel], focusFirst: true }));
      },
      openDocumentPicker: () => this.openDocumentPicker(),
      notPorted: (what) => this.notPorted.say(what),
    };
    try {
      activatorFor(item)(context);
    } catch (error) {
      console.error('[nav] Activator failed', { id, error });
    }
  }

  /** Whether an item may be chosen now. Reads signals: call it from a template or a computed. */
  availability(id: NavItemId): NavAvailability {
    return navAvailability(id, { helpChat: this.helpChat, brahmaConsole: this.brahmaConsole });
  }

  /**
   * Open Document…: pick a file and open it as a standalone (chat-less)
   * Document Mode tab. No conversation is attached, so nothing is announced
   * when it is edited.
   */
  private openDocumentPicker(): void {
    if (!this.documentPicker) {
      this.notPorted.say('The document picker');
      return;
    }
    this.documentPicker.open((picked) => this.openPickedDocument(picked));
  }

  private openPickedDocument(params: PickedDocument): void {
    // The standalone surface has no project context; `project` can't arrive
    // from a chat-less picker, but map it defensively.
    const scope: DocumentStandaloneTabPayload['scope'] =
      params.scope === 'document_store' ? 'document_store' : 'general';
    const payload: DocumentStandaloneTabPayload = {
      docKey: standaloneDocKey(scope, params.mountPoint ?? null, params.filePath),
      scope,
      mountPoint: params.mountPoint ?? null,
      filePath: params.filePath,
      targetFolder: params.targetFolder,
      displayTitle: params.title,
    };
    const title = params.filePath?.split('/').pop() || params.title || 'New Document';
    this.workspace.openTab('document-standalone', payload, { title });
  }
}
