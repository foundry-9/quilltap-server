import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';

import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

import { CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon } from '../../../ui/collapsible-card';
import { DialogService } from '../../../ui/dialog.service';
import { Icon } from '../../../ui/icon';
import { ITEM_PICTURE_FRAME } from '../../item-browser/item-picture-frame';
import { WardrobeBrowser } from '../../wardrobe/wardrobe-browser';
import { injectWardrobeListData } from '../../wardrobe/wardrobe-data';
import { WardrobeInstructionsSection } from '../../wardrobe/wardrobe-instructions-section';
import { wardrobeItemActions } from '../../wardrobe/wardrobe-item-actions';
import { WardrobeItemOverlays } from '../../wardrobe/wardrobe-item-overlays';

/**
 * A project's Wardrobe: the shared wardrobe browser on this project's store,
 * whose garments every character may wear in its chats. The port of
 * `WardrobeCard` (`app/prospero/[id]/components/WardrobeCard.tsx`).
 */
@Component({
  selector: 'qt-project-wardrobe-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CollapsibleCard,
    CollapsibleCardBody,
    CollapsibleCardIcon,
    Icon,
    WardrobeBrowser,
    WardrobeInstructionsSection,
    WardrobeItemOverlays,
  ],
  providers: [ITEM_PICTURE_FRAME],
  host: { class: 'contents' },
  template: `
    <qt-collapsible-card
      [title]="'Wardrobe (' + data.listItems().length + ')'"
      description="Shared garments every character in this project can wear"
      [open]="expanded()"
      (openChange)="toggled.emit()"
    >
      <qt-icon qtCollapsibleCardIcon name="wardrobe" class="w-5 h-5 qt-text-primary" />
      <ng-template qtCollapsibleCardBody>
        <qt-wardrobe-instructions-section [container]="container()" />
        <qt-wardrobe-browser
          [container]="container()"
          [data]="data"
          [actions]="actions"
          [showArchived]="showArchived()"
          (showArchivedChanged)="showArchived.set($event)"
          [scrollList]="false"
        />
      </ng-template>
    </qt-collapsible-card>
    <qt-wardrobe-item-overlays
      [container]="container()"
      [containerLabel]="projectName() || 'This project'"
      [data]="data"
      [actions]="actions"
    />
  `,
})
export class ProjectWardrobeCard {
  readonly projectId = input.required<string>();
  readonly projectName = input<string>();
  readonly expanded = input(false);
  readonly toggled = output<void>();

  private readonly dialogs = inject(DialogService);
  /** "Show archived" is a different server read, not a filter here. */
  protected readonly showArchived = signal(false);
  protected readonly container = computed<WardrobeContainer>(() => ({ scope: 'project', id: this.projectId() }));
  protected readonly data = injectWardrobeListData(this.container, () => ({ includeArchived: this.showArchived() }));
  protected readonly actions = wardrobeItemActions({
    container: this.container,
    chatId: () => null,
    requestConfirmation: (options) => this.dialogs.confirm(options),
  });
}
