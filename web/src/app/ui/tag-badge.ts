import { ChangeDetectionStrategy, Component, booleanAttribute, computed, inject, input, output } from '@angular/core';

import type { TagVisualStyle } from '@/lib/schemas/types';
import { mergeWithDefaultTagStyle } from '@/lib/tags/styles';

import { TagStyles } from '../data/tag-styles';
import { Glyph } from './glyph';
import { Icon } from './icon';

/**
 * A tag, drawn in its own colours with its own glyph: the port of `TagBadge`
 * (`components/tags/tag-badge.tsx`). The style is the tag's own
 * ({@link TagStyles}) unless `styleOverride` is given, as the Tags settings
 * card does for its preview.
 *
 * React draws the remove button when it is given a handler; here the caller
 * says so with `removable`, and the click is the `removed` output.
 *
 * @example
 * <qt-tag-badge [tag]="tag" size="sm" removable (removed)="drop(tag.id)" />
 */
@Component({
  selector: 'qt-tag-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Glyph, Icon],
  host: { class: 'contents' },
  template: `
    <span
      [class]="classes()"
      [style.color]="style().foregroundColor"
      [style.border-color]="style().foregroundColor"
      [style.background-color]="style().backgroundColor"
      [attr.title]="iconOnly() ? tag().name : null"
    >
      @if (hasGlyph()) {
        <!-- A monochrome SVG takes the badge's foreground colour: the badge sets the text colour. -->
        <span aria-hidden="true" class="qt-tag-badge-emoji"><qt-glyph [svg]="style().svg" [emoji]="style().emoji" size="inherit" /></span>
      }
      @if (!iconOnly()) {
        <span>{{ tag().name }}</span>
      }
      @if (removable()) {
        <button
          type="button"
          class="qt-tag-badge-remove"
          [attr.aria-label]="'Remove ' + tag().name + ' tag'"
          [disabled]="disabled()"
          (click)="remove($event)"
        >
          <qt-icon name="close" class="h-3 w-3" />
        </button>
      }
    </span>
  `,
})
export class TagBadge {
  readonly tag = input.required<{ id: string; name: string }>();
  readonly removable = input(false, { transform: booleanAttribute });
  readonly disabled = input(false);
  readonly size = input<'sm' | 'md'>('md');
  /** Extra classes for the badge. */
  readonly badgeClass = input('');
  /** Draw this style, over the defaults, in place of the tag's own. */
  readonly styleOverride = input<Partial<TagVisualStyle>>();

  readonly removed = output<void>();

  private readonly tagStyles = inject(TagStyles);

  protected readonly style = computed(() => {
    const override = this.styleOverride();
    return override ? mergeWithDefaultTagStyle(override) : this.tagStyles.styleFor(this.tag().id);
  });
  // The SVG wins wherever a picture can be drawn; the emoji is kept under it.
  protected readonly hasGlyph = computed(() => Boolean(this.style().svg || this.style().emoji));
  protected readonly iconOnly = computed(() => this.style().emojiOnly && this.hasGlyph());
  protected readonly classes = computed(() => {
    const { bold, italic, strikethrough } = this.style();
    return [
      'qt-tag-badge',
      this.size() === 'sm' ? 'qt-tag-badge-sm' : 'qt-tag-badge-md',
      bold && 'font-bold',
      italic && 'italic',
      strikethrough && 'line-through',
      this.badgeClass(),
    ]
      .filter(Boolean)
      .join(' ');
  });

  protected remove(event: Event): void {
    event.stopPropagation();
    this.removed.emit();
  }
}
