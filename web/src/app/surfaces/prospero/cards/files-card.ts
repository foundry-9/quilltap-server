import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { projectFilesView } from '@/lib/library/views';

import { CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon } from '../../../ui/collapsible-card';
import { Icon } from '../../../ui/icon';
import { Modal } from '../../../ui/modal';
import { LibraryBrowser } from '../../library/library-browser';
import { injectLibrarySource } from '../../library/library-source';

/**
 * A project's own store as a compact Library list, with *Browse All Files*
 * for the same view in a dialog with room to work: the port of `FilesCard`
 * (`app/prospero/[id]/components/FilesCard.tsx`).
 */
@Component({
  selector: 'qt-project-files-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon, Icon, LibraryBrowser, Modal],
  host: { class: 'contents' },
  template: `
    <qt-collapsible-card title="Files" [description]="description()" [open]="expanded()" (openChange)="toggled.emit()">
      <qt-icon qtCollapsibleCardIcon name="folder" class="w-5 h-5 qt-text-primary" />
      <ng-template qtCollapsibleCardBody>
        <div class="p-2">
          <qt-library-browser [view]="view()" scrollList />
        </div>
        <div class="p-2 border-t qt-border-default flex gap-2">
          <button type="button" class="flex-1 qt-button qt-button-secondary" (click)="browsing.set(true)">
            Browse All Files
          </button>
        </div>
      </ng-template>
    </qt-collapsible-card>

    @if (browsing()) {
      <qt-modal
        title="Project Files"
        maxWidth="3xl"
        [closeOnClickOutside]="false"
        [showCloseButton]="true"
        (closed)="browsing.set(false)"
      >
        <div class="min-h-[400px] p-2">
          <qt-library-browser [view]="view()" scrollList />
        </div>
      </qt-modal>
    }
  `,
})
export class ProjectFilesCard {
  readonly projectId = input.required<string>();
  readonly expanded = input(false);
  readonly toggled = output<void>();

  protected readonly browsing = signal(false);
  protected readonly view = computed(() => projectFilesView(this.projectId()));
  /** For the count in the card's header; the browser reads the same queries. */
  private readonly source = injectLibrarySource(this.view);
  protected readonly description = computed(() => {
    if (this.source.resolving()) return 'Finding the project’s files…';
    if (!this.source.storeId()) return 'No document store of its own';
    const count = this.source.entries().length;
    return `${count} file${count !== 1 ? 's' : ''}`;
  });
}
