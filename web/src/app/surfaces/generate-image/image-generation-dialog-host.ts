import { ChangeDetectionStrategy, Component, computed } from '@angular/core';

import { injectItemDialog } from '../item-browser/item-dialog';
import { ImageGenerationDialog } from './image-generation-dialog';
import type { ImageGenerationDialogs, ImageGenerationRequest } from './image-generation-dialogs';

/** The window-level mount of the quick Generate Image dialog: one fresh dialog for each opening. */
@Component({
  selector: 'qt-image-generation-dialog-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ImageGenerationDialog],
  host: { class: 'contents' },
  template: `
    @if (service.isOpen()) {
      <qt-image-generation-dialog
        [contextType]="request().contextType"
        [contextId]="request().contextId"
        [orientation]="request().orientation"
        (closed)="service.finish($event)"
      />
    }
  `,
})
export class ImageGenerationDialogHost {
  protected readonly service = injectItemDialog<ImageGenerationRequest>() as ImageGenerationDialogs;
  protected readonly request = computed<ImageGenerationRequest>(() => this.service.context() ?? {});
}
