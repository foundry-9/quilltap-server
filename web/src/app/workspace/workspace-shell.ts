import { NgComponentOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, ElementRef, effect, inject, viewChild } from '@angular/core';

import { hrefForTabIntent } from '@/lib/navigation/route-to-intent';
import { focusedActiveTab } from '@/lib/workspace/workspace-reducer';

import { keepAppHeight } from './app-height';
import { ContentWidth } from './content-width';
import { closeDeadChatTabs } from './dead-chat-tabs';
import { HelpChatDoor } from './doors';
import { Footer } from './footer';
import { LeftSidebar } from './left-sidebar';
import { NarrowDrawer } from './narrow-drawer';
import { NavRailService } from './nav-rail.service';
import { PageToolbarBar } from './page-toolbar';
import { ShellBridgeService } from './shell-bridge.service';
import { ShortcutsDialogHost } from './shortcuts-dialog';
import { StartupGate } from './startup-gate';
import { WorkspaceAddress } from './workspace-address';
import { WorkspaceHost } from './workspace-host';
import { interceptWorkspaceLinks } from './workspace-link-interceptor';
import { WorkspaceService } from './workspace.service';

/**
 * The app's shell at `/workspace`: the rail, the page toolbar, the two-pane
 * tab host and the footer. The port of `AppLayout`
 * (`components/layout/app-layout.tsx`) with the workspace page
 * (`app/workspace/page.tsx`) and its providers
 * (`components/workspace/WorkspaceProviders.tsx`) folded in: the Angular app
 * has one page, so the layout and the page are one component.
 *
 * What React mounts as providers above the workspace is mounted here: the
 * rail's state and the drawer (provided), the address's reader and writer,
 * the link interceptor, dead-tab closing, the app-height keeper, the content
 * width and the desktop shell's dictionary feed. The dialogs that belong to
 * other lanes (help chat, Brahma, the item families) arrive through the
 * doors in `doors.ts`.
 *
 * The start-up gate ({@link StartupGate}, phase A5's) decides whether any of
 * it is drawn.
 */
@Component({
  selector: 'qt-workspace-shell',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgComponentOutlet, LeftSidebar, PageToolbarBar, WorkspaceHost, Footer, ShortcutsDialogHost],
  providers: [NarrowDrawer, NavRailService, WorkspaceAddress],
  host: { class: 'contents' },
  template: `
    @if (gate.open()) {
      <div class="qt-app-layout">
        <a href="#main-content" class="qt-skip-link" (click)="skipToContent($event)">Skip to content</a>
        <qt-left-sidebar />
        <div class="qt-app-main">
          <main
            #main
            id="main-content"
            tabindex="-1"
            class="qt-app-content flex flex-col flex-1 min-h-0 overflow-hidden focus:outline-none"
          >
            <qt-page-toolbar />
            <div class="qt-app-scroll flex-1 min-h-0 overflow-y-auto">
              <qt-workspace-host />
            </div>
          </main>
          <qt-footer />
        </div>
      </div>
      <qt-shortcuts-dialog-host />
    } @else {
      <!-- The start-up gate's slot (phase A5): its screen shows until it opens. -->
      <div class="flex flex-col h-screen qt-bg-default qt-text" data-testid="startup-gate">
        <main class="qt-app-content flex-1 min-h-0 overflow-auto">
          @if (gate.screen; as screen) {
            <ng-container *ngComponentOutlet="screen" />
          } @else {
            <p class="qt-text-muted" role="status">The house is not yet open.</p>
          }
        </main>
      </div>
    }
  `,
})
export class WorkspaceShell {
  protected readonly gate = inject(StartupGate);
  private readonly main = viewChild<ElementRef<HTMLElement>>('main');

  constructor() {
    // The workspace's address: read what it names, write the tab in front.
    inject(WorkspaceAddress);
    // Keep every in-app link keep-alive-safe.
    interceptWorkspaceLinks();
    // Restored tabs whose chat is gone are closed once the layout loads.
    closeDeadChatTabs();
    // The narrow layout's height, and the content width's CSS variables.
    keepAppHeight();
    inject(ContentWidth);
    // Under the desktop shell, the characters' names feed its spell-checker.
    inject(ShellBridgeService).feedDictionary();

    // Tell the help chat which page the workspace is showing: the path is
    // always /workspace, so it cannot tell on its own (#247).
    const helpChat = inject(HelpChatDoor, { optional: true });
    if (helpChat) {
      const workspace = inject(WorkspaceService);
      effect((onCleanup) => {
        let href: string | null = null;
        if (workspace.hydrated()) {
          const tab = focusedActiveTab(workspace.state());
          if (tab) href = hrefForTabIntent(tab.kind, tab.payload);
        }
        helpChat.reportWorkspacePageUrl(href);
        onCleanup(() => helpChat.reportWorkspacePageUrl(null));
      });
    }
  }

  /**
   * The skip link. The page's `<base href="/">` would turn `#main-content`
   * into a navigation to `/`, so the jump is made by hand.
   */
  protected skipToContent(event: Event): void {
    event.preventDefault();
    this.main()?.nativeElement.focus();
  }
}
