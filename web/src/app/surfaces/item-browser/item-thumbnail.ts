import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, Directive, contentChild, input, output } from '@angular/core';

import { wardrobeImageThumbnailUrl } from '@/lib/wardrobe/item-images-client';

import { Icon, type IconName } from '../../ui/icon';

/** Marks what the placeholder square bears in place of the icon (an Atlas entry's glyph). */
@Directive({ selector: '[qtThumbnailPlaceholder]' })
export class ThumbnailPlaceholder {}

/**
 * An item's current picture, as a small square thumbnail, so two same-named
 * things with different pictures are told apart at a glance. The port of
 * `WardrobeItemThumbnail` (`components/wardrobe/wardrobe-item-thumbnail.tsx`,
 * lane L13's), written here because `qt-named-item-row` draws it.
 *
 * It draws nothing when the item has no current picture, unless
 * `placeholderIcon` (or content marked `qtThumbnailPlaceholder`) asks for a
 * decorative square in its place; callers need not guard. With `openable` it
 * is its own button, answering `opened`. Leave that off where it already sits
 * inside a button, since buttons do not nest.
 */
@Component({
  selector: 'qt-item-thumbnail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, NgTemplateOutlet],
  host: { class: 'contents' },
  template: `
    <ng-template #picture let-id>
      <img
        [src]="url(id)"
        [alt]="alt()"
        [attr.width]="size()"
        [attr.height]="size()"
        loading="lazy"
        data-testid="wardrobe-item-thumbnail"
        class="flex-shrink-0 rounded object-cover border qt-border-default qt-bg-muted"
        [class]="imageClass()"
        [style.width.px]="size()"
        [style.height.px]="size()"
      />
    </ng-template>

    @if (fileId(); as id) {
      @if (openable()) {
        <button
          type="button"
          (click)="opened.emit()"
          class="flex-shrink-0 rounded cursor-zoom-in hover:opacity-80 transition-opacity"
          [attr.title]="openLabel()"
          [attr.aria-label]="openLabel()"
          [attr.data-testid]="openTestId()"
        ><ng-container [ngTemplateOutlet]="picture" [ngTemplateOutletContext]="{ $implicit: id }" /></button>
      } @else {
        <ng-container [ngTemplateOutlet]="picture" [ngTemplateOutletContext]="{ $implicit: id }" />
      }
    } @else if (placeholder() || placeholderIcon()) {
      <span
        class="inline-flex items-center justify-center rounded border qt-border-default qt-bg-muted shrink-0"
        [style.width.px]="size()"
        [style.height.px]="size()"
        aria-hidden="true"
        data-testid="item-thumbnail-placeholder"
      >
        @if (placeholder()) {
          <ng-content select="[qtThumbnailPlaceholder]" />
        } @else if (placeholderIcon(); as icon) {
          <qt-icon [name]="icon" class="w-5 h-5 qt-text-secondary" />
        }
      </span>
    }
  `,
})
export class ItemThumbnail {
  /** The item's current picture (`imageFileId`). */
  readonly fileId = input.required<string | null | undefined>();
  /** Edge length in pixels. */
  readonly size = input.required<number>();
  /**
   * Alt text. Empty by default: beside the title the picture is decorative,
   * and an empty alt keeps the surrounding button's accessible name the title.
   */
  readonly alt = input('');
  readonly imageClass = input('');
  /** Makes the thumbnail a button that opens the picture full screen. */
  readonly openable = input(false);
  /** Accessible name for the button form. */
  readonly openLabel = input('View picture full size');
  /** The button form's test id. */
  readonly openTestId = input('wardrobe-item-thumbnail-open');
  /** With no picture, a decorative square bearing this icon instead of nothing. */
  readonly placeholderIcon = input<IconName>();

  readonly opened = output<void>();

  protected readonly placeholder = contentChild(ThumbnailPlaceholder);
  protected readonly url = wardrobeImageThumbnailUrl;
}
