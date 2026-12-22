import { ChangeDetectionStrategy, Component, Directive, booleanAttribute, computed, input, output } from '@angular/core';

/**
 * Marks the icon drawn inside `qt-section-header`'s secondary action button.
 *
 * @example
 * <qt-section-header title="Characters" secondaryActionLabel="Refresh" (secondaryActed)="reload()">
 *   <qt-icon qtSectionHeaderIcon name="refresh" class="w-4 h-4" />
 * </qt-section-header>
 */
@Directive({ selector: '[qtSectionHeaderIcon]' })
export class SectionHeaderIcon {}

/**
 * A header for a section: a title, an optional count in parentheses, an
 * optional action button and an optional secondary action (an icon button
 * with a tooltip). The port of `SectionHeader`
 * (`components/ui/SectionHeader.tsx`).
 *
 * The host element is the header row itself. Each action is drawn when its
 * label is given and its `show…` input has not been turned off; a click is
 * the `acted` or `secondaryActed` output.
 *
 * @example
 * <qt-section-header title="Characters" [count]="5" actionLabel="Add Character" (acted)="add()" />
 */
@Component({
  selector: 'qt-section-header',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // `title` is an input here, not a tooltip for the whole row.
  host: { class: 'flex items-center justify-between gap-4 mb-4', '[attr.title]': 'null' },
  template: `
    @if (level() === 'h2') {
      <h2 class="qt-text-section qt-text flex-1">{{ titleText() }}</h2>
    } @else {
      <h3 class="qt-text-section qt-text flex-1">{{ titleText() }}</h3>
    }
    <div class="flex items-center gap-2 flex-shrink-0">
      @if (showSecondaryAction() && secondaryActionLabel(); as secondaryLabel) {
        <button
          type="button"
          class="qt-button-secondary qt-button-sm !px-2"
          [attr.title]="secondaryLabel"
          [attr.aria-label]="secondaryLabel"
          (click)="secondaryActed.emit()"
        >
          <ng-content select="[qtSectionHeaderIcon]" />
        </button>
      }
      @if (showAction() && actionLabel()) {
        <button type="button" class="qt-button-secondary qt-button-sm" (click)="acted.emit()">{{ actionLabel() }}</button>
      }
    </div>
  `,
})
export class SectionHeader {
  /** Section title. */
  readonly title = input.required<string>();
  /** Optional count to display in parentheses. */
  readonly count = input<number>();
  /** The action button's label; with none there is no button. */
  readonly actionLabel = input<string>();
  /** Turn off to hide the action button while keeping its label bound. */
  readonly showAction = input(true, { transform: booleanAttribute });
  /** The secondary action's name: its tooltip and accessible label. With none there is no button. */
  readonly secondaryActionLabel = input<string>();
  /** Turn off to hide the secondary action while keeping its label bound. */
  readonly showSecondaryAction = input(true, { transform: booleanAttribute });
  /** HTML heading level. */
  readonly level = input<'h2' | 'h3'>('h3');

  /** The action button was clicked. */
  readonly acted = output<void>();
  /** The secondary (icon) button was clicked. */
  readonly secondaryActed = output<void>();

  protected readonly titleText = computed(() => {
    const count = this.count();
    return count !== undefined ? `${this.title()} (${count})` : this.title();
  });
}
