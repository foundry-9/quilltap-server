import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';

import type { ConsoleAttachmentView } from '@/lib/console-engine/attachment-view.types';
import { buildMountBlobUrl } from '@/lib/files/mount-file-url';

import { Icon } from '../../../ui/icon';
import { FullScreenImageViewer, ViewerCaption } from '../../library/full-screen-image-viewer';

/** An attachment that can be seen, with where it is served. */
interface Viewed {
  attachment: ConsoleAttachmentView;
  url: string;
}

/**
 * The attachments on a message to a console: image thumbnails that open the
 * full-screen viewer, and name chips for other files that open the stored
 * file. A file that is gone shows as a struck-through chip. Bytes are served
 * by the mount-point blob route. The port of `ConsoleMessageAttachments`
 * (`components/brahma-console/ConsoleMessageAttachments.tsx`); the Brahma
 * Console draws it too.
 */
@Component({
  selector: 'qt-console-message-attachments',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FullScreenImageViewer, Icon, ViewerCaption],
  host: { class: 'contents' },
  template: `
    @if (rows().length > 0) {
      <ul class="qt-console-attachment-row qt-console-attachment-row-sent" aria-label="Attachments">
        @for (row of rows(); track row.attachment.id) {
          @if (row.attachment.missing) {
            <li class="qt-console-attachment-chip qt-console-attachment-chip-missing" title="This file is no longer where it was left">
              <qt-icon name="file" class="w-4 h-4 shrink-0" />
              <s class="truncate">{{ row.attachment.filename }}</s>
            </li>
          } @else if (row.attachment.isImage && row.url) {
            <li>
              <button type="button" class="qt-console-attachment-image" [attr.aria-label]="'View ' + row.attachment.filename" (click)="view(row.attachment, row.url)">
                <img [src]="row.url" alt="" loading="lazy" />
              </button>
            </li>
          } @else {
            <li class="qt-console-attachment-chip">
              <qt-icon name="file" class="w-4 h-4 shrink-0" />
              @if (row.url) {
                <a [href]="row.url" target="_blank" rel="noopener noreferrer" class="truncate" [attr.title]="row.attachment.path ?? row.attachment.filename">{{ row.attachment.filename }}</a>
              } @else {
                <span class="truncate">{{ row.attachment.filename }}</span>
              }
            </li>
          }
        }
      </ul>
    }
    @if (viewing(); as shown) {
      <qt-full-screen-image-viewer
        zIndexClass="qt-console-modal-layer"
        [src]="shown.url"
        [alt]="shown.attachment.filename"
        [imageId]="shown.attachment.id"
        [filename]="shown.attachment.filename"
        [missingCleanup]="leaveMissing"
        (closed)="viewing.set(null)"
      >
        <ng-container qtViewerCaption>{{ shown.attachment.filename }}</ng-container>
      </qt-full-screen-image-viewer>
    }
  `,
})
export class ConsoleMessageAttachments {
  readonly attachments = input.required<readonly ConsoleAttachmentView[]>();

  protected readonly viewing = signal<Viewed | null>(null);
  protected readonly rows = computed(() =>
    this.attachments().map((attachment) => ({
      attachment,
      url: attachment.mountPointId && attachment.path ? buildMountBlobUrl(attachment.mountPointId, attachment.path) : null,
    })),
  );

  /** A picture that is gone is left as it is: the transcript shows it as missing. */
  protected readonly leaveMissing = async (): Promise<void> => {};

  protected view(attachment: ConsoleAttachmentView, url: string): void {
    this.viewing.set({ attachment, url });
  }
}
