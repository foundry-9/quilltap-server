import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { Icon } from '../../ui/icon';
import { RoomDrawer } from './room-drawer';

/** The toolbar's Participants button, in a narrow window: it opens the drawer over the chat, and closes it. */
@Component({
  selector: 'qt-participants-toggle',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    @if (drawer.narrowWindow()) {
      <!-- data-sidebar-overlay-toggle: a press on it is left to its own click (sidebar-overlay-dismiss.ts). -->
      <button
        type="button"
        class="p-1.5 rounded transition-colors"
        [class]="drawer.overlayOpen() ? 'qt-bg-primary/15 qt-text-brand' : 'qt-text-secondary hover:qt-text'"
        title="Participants"
        aria-label="Participants"
        data-sidebar-overlay-toggle
        [attr.aria-expanded]="drawer.overlayOpen()"
        (click)="drawer.overlayOpen.set(!drawer.overlayOpen())"
      >
        <qt-icon name="users" class="w-4 h-4" />
      </button>
    }
  `,
})
export class ParticipantsToggle {
  protected readonly drawer = inject(RoomDrawer);
}
