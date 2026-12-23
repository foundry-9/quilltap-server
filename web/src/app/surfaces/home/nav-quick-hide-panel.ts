import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { QuickHideState } from '../../data/quick-hide';
import { Icon } from '../../ui/icon';
import { notPortedSentence } from '../../workspace/doors';

function itemClass(active: boolean): string {
  return `qt-navbar-dropdown-item ${active ? 'qt-navbar-dropdown-item-active' : ''}`;
}

/**
 * The contents of the rail's Quick-hide panel: the tags marked for quick-hide,
 * then the content filters. The port of `NavUserMenuQuickHideContent`
 * (`components/dashboard/nav-user-menu-quick-hide.tsx`).
 *
 * What is hidden is `QuickHideState`, which lane L7 provides; until it does,
 * the panel says it is not ported, as the shell did. The tag's badge
 * (`components/tags/tag-badge.tsx`, lane L10) is a slot: the tag's name stands
 * there in plain text, so its button has a name.
 */
@Component({
  selector: 'qt-nav-quick-hide-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    @if (!state) {
      <p class="qt-text-small qt-text-secondary">{{ notPorted }}</p>
    } @else if (state.loading()) {
      <div class="p-3 qt-text-small">Loading tags...</div>
    } @else {
      <div class="space-y-1">
        @if (state.quickHideTags().length > 0) {
          <div class="qt-navbar-dropdown-section space-y-1">
            <div class="qt-navbar-dropdown-label">Quick Hide Tags</div>
            @for (tag of state.quickHideTags(); track tag.id) {
              @let hidden = state.hiddenTagIds().has(tag.id);
              <button type="button" (click)="state.toggleTag(tag.id)" [attr.aria-pressed]="hidden" [class]="itemClass(hidden)">
                <!-- L10's slot: the tag's badge, small. -->
                <span class="text-sm">{{ tag.name }}</span>
                <qt-icon [name]="hidden ? 'eye-off' : 'eye'" class="w-4 h-4 flex-shrink-0" />
              </button>
            }
          </div>
        }

        <div class="qt-navbar-dropdown-section space-y-1">
          <div class="qt-navbar-dropdown-label">Content Filters</div>
          <button type="button" (click)="state.toggleHideDangerousChats()" [class]="itemClass(state.hideDangerousChats())">
            <span class="text-sm">Dangerous Chats</span>
            <qt-icon [name]="state.hideDangerousChats() ? 'eye-off' : 'eye'" class="w-4 h-4 flex-shrink-0" />
          </button>

          <button
            type="button"
            (click)="state.toggleIncludeAutonomousRooms()"
            [class]="itemClass(state.includeAutonomousRooms())"
            title="Show autonomous character-to-character rooms in the Salon chat list"
          >
            <span class="text-sm">Show Autonomous Rooms</span>
            <qt-icon [name]="state.includeAutonomousRooms() ? 'eye' : 'eye-off'" class="w-4 h-4 flex-shrink-0" />
          </button>

          <button
            type="button"
            (click)="state.toggleHideSalonImages()"
            [class]="itemClass(state.hideSalonImages())"
            title="Hide backgrounds, avatars and attached images in the Salon"
          >
            <span class="text-sm">Salon Images</span>
            <qt-icon [name]="state.hideSalonImages() ? 'eye-off' : 'eye'" class="w-4 h-4 flex-shrink-0" />
          </button>
        </div>
      </div>
    }
  `,
})
export class NavQuickHidePanel {
  protected readonly state = inject(QuickHideState, { optional: true });
  protected readonly notPorted = notPortedSentence('The Quick-hide panel');
  protected readonly itemClass = itemClass;
}
