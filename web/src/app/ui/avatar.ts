import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, InjectionToken, computed, inject, input, output, signal, type Signal } from '@angular/core';

import { SIZE_CONFIGS, getAvatarSrc, type AvatarImageSource, type AvatarSize, type AvatarStyle } from '@/lib/ui/avatar';

import { injectAvatarDisplay } from './avatar-display';

export { getAvatarSrc } from '@/lib/ui/avatar';
export type { AvatarImageSource, AvatarSize, AvatarStyle } from '@/lib/ui/avatar';

/**
 * Whether the surrounding subtree hides its images (the quick-hide "Salon
 * Images" switch): the Angular form of React's `useImagesHidden`
 * (`components/quick-hide/images-hidden-context`). False at the root. The
 * quick-hide lane provides the real signal around the subtrees it governs; an
 * avatar only reads it.
 */
export const IMAGES_HIDDEN = new InjectionToken<Signal<boolean>>('qt images hidden', {
  providedIn: 'root',
  factory: () => signal(false).asReadonly(),
});

/**
 * A unified avatar, used across the application: the port of `Avatar`
 * (`components/ui/Avatar.tsx`). Supports:
 * - size variants (xs, sm, md, lg, xl, chat, or custom dimensions);
 * - style variants (circular, rectangular with a 4:5 aspect ratio), from the
 *   user's avatar display setting unless overridden;
 * - a picture, with the name's initial as the fallback (also drawn when the
 *   surrounding subtree hides its images, see {@link IMAGES_HIDDEN});
 * - an optional name and title beneath;
 * - a ring for the active state;
 * - a queue position badge.
 *
 * React draws a button when it is given a click handler. Angular cannot ask
 * whether an output is bound, so the two click affordances are said outright:
 * `clickable` makes the whole avatar a button (`clicked`), `zoomable` makes
 * the picture alone a button (`imageClicked`).
 *
 * @example
 * <qt-avatar name="Ottoline Vance" [src]="character" size="lg" [showName]="true" />
 */
@Component({
  selector: 'qt-avatar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet],
  // `title` is an input here, so a caller's plain attribute must not stay on
  // the host as a native tooltip.
  host: { class: 'contents', '[attr.title]': 'null' },
  template: `
    <ng-template #avatar>
      <div
        class="qt-avatar-image overflow-hidden qt-bg-muted flex items-center justify-center"
        [class]="containerClass()"
        [style.width.px]="width()"
        [style.height.px]="finalHeight()"
        [style.border-radius]="style() === 'RECTANGULAR' ? 'var(--radius-md)' : null"
      >
        @if (avatarSrc(); as source) {
          <img [src]="source" [alt]="name()" class="w-full h-full object-cover" />
        } @else {
          <span class="font-bold qt-text-secondary" [class]="sizeConfig().textSize">{{ initial() }}</span>
        }
      </div>
    </ng-template>

    <ng-template #badge>
      @if (queuePosition(); as position) {
        @if (position > 0) {
          <div
            class="absolute -top-2 -right-2 w-6 h-6 rounded-full qt-bg-info/20 qt-text-info qt-text-xs font-bold flex items-center justify-center qt-shadow-md z-10"
          >
            {{ position }}
          </div>
        }
      }
    </ng-template>

    <ng-template #labels>
      @if (showName() || showTitle()) {
        <div class="qt-avatar-labels text-center mt-1">
          @if (showName()) {
            <div class="qt-avatar-name text-sm font-semibold qt-text line-clamp-2">{{ name() }}</div>
          }
          @if (showTitle() && title()) {
            <div class="qt-avatar-title qt-text-xs italic line-clamp-2">{{ title() }}</div>
          }
        </div>
      }
    </ng-template>

    @if (clickable()) {
      <button type="button" class="relative flex-shrink-0" [class]="wrapperClass()" (click)="clicked.emit()">
        <ng-container [ngTemplateOutlet]="badge" />
        <ng-container [ngTemplateOutlet]="avatar" />
        <ng-container [ngTemplateOutlet]="labels" />
      </button>
    } @else {
      <div class="relative flex-shrink-0" [class]="wrapperClass()">
        <ng-container [ngTemplateOutlet]="badge" />
        @if (zoomSrc(); as source) {
          <button type="button" class="block cursor-zoom-in" [attr.aria-label]="zoomLabel()" (click)="imageClicked.emit(source)">
            <ng-container [ngTemplateOutlet]="avatar" />
          </button>
        } @else {
          <ng-container [ngTemplateOutlet]="avatar" />
        }
        <ng-container [ngTemplateOutlet]="labels" />
      </div>
    }
  `,
})
export class Avatar {
  /** Name of the entity (used for the fallback initial and the alt text). */
  readonly name = input.required<string>();
  /** Optional title or subtitle. */
  readonly title = input<string | null>();
  /** The picture: a URL, or an object with `defaultImage` / `avatarUrl`. */
  readonly src = input<string | AvatarImageSource | null>();
  /** Size preset, or `chat` for the large chat message avatar. */
  readonly size = input<AvatarSize>('md');
  /** Custom width in pixels (overrides the size preset). */
  readonly customWidth = input<number>();
  /** Custom height in pixels (overrides the size preset). */
  readonly customHeight = input<number>();
  /** Override the global avatar style setting. */
  readonly styleOverride = input<AvatarStyle>();
  /** Show the ring (the current turn, say). */
  readonly active = input(false);
  /** Queue position badge (0 or none: no badge). */
  readonly queuePosition = input<number>();
  /** Show the name below the avatar. */
  readonly showName = input(false);
  /** Show the title below the name. */
  readonly showTitle = input(false);
  /** Additional classes for the wrapper. */
  readonly wrapperClass = input('');
  /** The whole avatar is a button; a press emits `clicked`. */
  readonly clickable = input(false);
  /**
   * The picture alone (not the name and title beneath it) is a button, to open
   * it full size, say; a press emits `imageClicked`. Ignored when there is no
   * picture to show, and when `clickable` already makes the whole avatar a
   * button.
   */
  readonly zoomable = input(false);

  /** The avatar was pressed (`clickable`). */
  readonly clicked = output<void>();
  /** The picture was pressed (`zoomable`); carries the picture's URL. */
  readonly imageClicked = output<string>();

  private readonly globalStyle = injectAvatarDisplay().style;
  private readonly imagesHidden = inject(IMAGES_HIDDEN);

  protected readonly style = computed(() => this.styleOverride() ?? this.globalStyle());
  protected readonly sizeConfig = computed(() => SIZE_CONFIGS[this.size()]);
  protected readonly width = computed(() => this.customWidth() ?? this.sizeConfig().width);

  protected readonly finalHeight = computed(() => {
    const style = this.style();
    const width = this.width();
    const customHeight = this.customHeight();
    // A rectangular avatar keeps 4:5 unless a custom height is given.
    const height = style === 'RECTANGULAR' && !customHeight ? Math.round(width * 1.25) : (customHeight ?? this.sizeConfig().height);
    // A circular one is as tall as it is wide unless custom dimensions are given.
    return style === 'CIRCULAR' && !customHeight && !this.customWidth() ? width : height;
  });

  protected readonly avatarSrc = computed(() => (this.imagesHidden() ? null : getAvatarSrc(this.src())));
  protected readonly zoomSrc = computed(() => (this.zoomable() ? this.avatarSrc() : null));
  protected readonly initial = computed(() => this.name().charAt(0).toUpperCase());
  protected readonly zoomLabel = computed(() => `View ${this.name()}'s picture full size`);

  protected readonly containerClass = computed(() =>
    [
      this.style() === 'CIRCULAR' ? 'rounded-full' : '',
      this.active() ? 'ring-2 qt-ring-brand ring-offset-1 ring-offset-card' : '',
    ]
      .filter(Boolean)
      .join(' '),
  );
}
