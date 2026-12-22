import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { STACK_SIZE_CONFIGS, getAvatarSrc, type AvatarStackEntity, type AvatarStackSize, type AvatarStyle } from '@/lib/ui/avatar';

import { injectAvatarDisplay } from './avatar-display';

export type { AvatarStackEntity, AvatarStackSize } from '@/lib/ui/avatar';

/**
 * A stack of overlapping avatars for a context with several characters: the
 * port of `AvatarStack` (`components/ui/AvatarStack.tsx`). Used in chat lists
 * and recent chats to show all participants.
 *
 * - One entity: a single avatar.
 * - Several: overlapping avatars, the first on top (four shown by default; the
 *   rest are left out, with no count).
 * - None: a question mark.
 * - Circular or rectangular, from the user's avatar display setting unless
 *   overridden.
 *
 * @example
 * <qt-avatar-stack [entities]="chat.participants" size="md" />
 */
@Component({
  selector: 'qt-avatar-stack',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (entities().length === 0) {
      <div
        class="qt-bg-muted flex items-center justify-center flex-shrink-0"
        [class]="singleClass()"
        [style.width.px]="config().singleWidth"
        [style.height.px]="singleHeight()"
        [style.aspect-ratio]="style() === 'RECTANGULAR' ? '4/5' : null"
      >
        <span class="font-bold qt-text-secondary" [class]="config().textSize">?</span>
      </div>
    } @else if (entities().length === 1) {
      <div
        class="overflow-hidden qt-bg-muted flex items-center justify-center flex-shrink-0"
        [class]="singleClass()"
        [style.width.px]="config().singleWidth"
        [style.height.px]="singleHeight()"
        [style.aspect-ratio]="style() === 'RECTANGULAR' ? '4/5' : null"
      >
        @if (srcOf(entities()[0]); as source) {
          <img [src]="source" [alt]="entities()[0].name" class="w-full h-full object-cover" />
        } @else {
          <span class="font-bold qt-text-secondary" [class]="config().textSize">{{ initialOf(entities()[0]) }}</span>
        }
      </div>
    } @else {
      <!-- The stack is as tall as a single avatar; its width follows the shape. -->
      <div
        class="flex items-stretch h-full"
        [class]="stackClass()"
        [style.margin-right.px]="absOverlap() * (displayEntities().length - 1)"
      >
        @for (entity of displayEntities(); track entity.id; let index = $index) {
          <div
            class="overflow-hidden qt-bg-muted flex items-center justify-center flex-shrink-0 border-2 border-card"
            [class.rounded-full]="style() === 'CIRCULAR'"
            [style.width.px]="stackWidth()"
            [style.height.px]="singleHeight()"
            [style.z-index]="displayEntities().length - index"
            [style.margin-left.px]="index === 0 ? 0 : overlapOffset()"
            [style.border-radius]="style() === 'RECTANGULAR' ? 'var(--radius-sm)' : null"
          >
            @if (srcOf(entity); as source) {
              <img [src]="source" [alt]="entity.name" class="w-full h-full object-cover" />
            } @else {
              <span class="font-bold qt-text-secondary" [class]="config().stackTextSize">{{ initialOf(entity) }}</span>
            }
          </div>
        }
      </div>
    }
  `,
})
export class AvatarStack {
  /** The entities to display. */
  readonly entities = input.required<AvatarStackEntity[]>();
  /** Maximum number of avatars to show. */
  readonly maxDisplay = input(4);
  /** Size variant. */
  readonly size = input<AvatarStackSize>('lg');
  /** Override the global avatar style setting. */
  readonly styleOverride = input<AvatarStyle>();
  /** Additional classes on the stack (or on the single avatar). */
  readonly stackClass = input('');

  private readonly globalStyle = injectAvatarDisplay().style;

  protected readonly style = computed(() => this.styleOverride() ?? this.globalStyle());
  protected readonly config = computed(() => STACK_SIZE_CONFIGS[this.size()]);
  protected readonly singleHeight = computed(() =>
    this.style() === 'CIRCULAR' ? this.config().circularHeight : this.config().height,
  );
  protected readonly singleClass = computed(() =>
    [this.style() === 'CIRCULAR' ? 'rounded-full' : '', this.stackClass()].filter(Boolean).join(' '),
  );

  protected readonly displayEntities = computed(() => this.entities().slice(0, this.maxDisplay()));
  // Rectangular is 4:5, so its width is 0.8 of the height; circular is as wide as tall.
  protected readonly stackWidth = computed(() =>
    this.style() === 'CIRCULAR' ? this.singleHeight() : Math.round(this.singleHeight() * 0.8),
  );
  protected readonly overlapOffset = computed(() =>
    this.style() === 'CIRCULAR' ? this.config().overlapOffset : Math.round(this.stackWidth() * -0.25),
  );
  protected readonly absOverlap = computed(() => Math.abs(this.overlapOffset()));

  protected srcOf(entity: AvatarStackEntity): string | null {
    return getAvatarSrc(entity);
  }

  protected initialOf(entity: AvatarStackEntity): string {
    return entity.name.charAt(0).toUpperCase();
  }
}
