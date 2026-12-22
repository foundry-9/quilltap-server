import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { AutonomousRoomBadges } from './autonomous-room-badges';
import { ContentWidthToggle } from './content-width';
import { NarrowMenuButton } from './narrow-drawer';
import { QueueStatusBadges } from './queue-status-badges';
import { SearchBar } from './search/search-bar';
import { WorkspaceToolbar } from './tab-toolbar';

/**
 * The top toolbar: the search bar in the middle, the activity chips and the
 * width toggle on the right, and on either side whatever the tab in front
 * placed there. The port of `PageToolbar` (`components/layout/page-toolbar.tsx`)
 * with the workspace's bridge (`WorkspaceToolbarBridge`,
 * `components/workspace/tab-toolbar.tsx`) folded in: every tab keeps its own
 * toolbar content in {@link WorkspaceToolbar}, and this draws the content of
 * the focused pane's active tab.
 *
 * On a narrow viewport the left group starts with the Menu button that opens
 * the rail's drawer; it belongs to this one toolbar, not to any tab.
 *
 * While a dialog covers the pane in front, its tab's toolbar content is inert
 * and marked (`data-disabled`): those actions belong to what is under the
 * dialog (#645).
 */
@Component({
  selector: 'qt-page-toolbar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, NarrowMenuButton, SearchBar, AutonomousRoomBadges, QueueStatusBadges, ContentWidthToggle],
  host: { class: 'contents' },
  template: `
    <div class="qt-page-toolbar">
      <!-- Left: the tab's own content -->
      <div class="qt-page-toolbar-left">
        <!-- The rail's drawer (narrow viewport only; hidden by CSS otherwise) -->
        <qt-narrow-menu-button />
        @if (toolbar.left(); as left) {
          <div class="qt-page-toolbar-slot" [attr.inert]="toolbar.covered() ? '' : null" [attr.data-disabled]="toolbar.covered() ? '' : null">
            <ng-container *ngTemplateOutlet="left" />
          </div>
        }
      </div>

      <!-- Centre: the search bar -->
      <div class="qt-page-toolbar-center">
        <qt-search-bar />
      </div>

      <!-- Right: autonomous rooms, queue status, the tab's own content, the width toggle -->
      <div class="qt-page-toolbar-right">
        <qt-autonomous-room-badges />
        <qt-queue-status-badges />
        @if (toolbar.right(); as right) {
          <div class="qt-page-toolbar-slot" [attr.inert]="toolbar.covered() ? '' : null" [attr.data-disabled]="toolbar.covered() ? '' : null">
            <ng-container *ngTemplateOutlet="right" />
          </div>
        }
        <qt-content-width-toggle />
      </div>
    </div>
  `,
})
export class PageToolbarBar {
  protected readonly toolbar = inject(WorkspaceToolbar);
}
