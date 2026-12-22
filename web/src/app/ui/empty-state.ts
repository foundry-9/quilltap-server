import { ChangeDetectionStrategy, Component, Directive, computed, contentChild, input, output } from '@angular/core';

/**
 * Marks the icon handed to `qt-empty-state`.
 *
 * @example
 * <qt-empty-state title="No items found"><qt-icon qtEmptyStateIcon name="inbox" /></qt-empty-state>
 */
@Directive({ selector: '[qtEmptyStateIcon]' })
export class EmptyStateIcon {}

/**
 * A flexible empty state with an icon, a title, a description and an optional
 * action, in one of three looks. The port of `EmptyState`
 * (`components/ui/EmptyState.tsx`).
 *
 * The host element is the container itself (`qt-empty-state` lays it out).
 * The action button is drawn when `actionLabel` is given, and a click on it
 * is the `acted` output.
 */
@Component({
  selector: 'qt-empty-state',
  changeDetection: ChangeDetectionStrategy.OnPush,
  // `title` is an input here, not a tooltip for the whole container.
  host: { '[class]': 'containerClass()', '[attr.title]': 'null' },
  template: `
    @if (icon()) {
      <div class="qt-empty-state-icon">
        <ng-content select="[qtEmptyStateIcon]" />
      </div>
    }
    <h3 class="qt-empty-state-title">{{ title() }}</h3>
    @if (description()) {
      <p class="qt-empty-state-description">{{ description() }}</p>
    }
    @if (actionLabel()) {
      <div class="qt-empty-state-action">
        <button type="button" class="qt-button-primary qt-button-sm" (click)="acted.emit()">{{ actionLabel() }}</button>
      </div>
    }
  `,
})
export class EmptyState {
  /** Title text. */
  readonly title = input.required<string>();
  /** Optional description text. */
  readonly description = input<string>();
  /** The action button's label; with none there is no button. */
  readonly actionLabel = input<string>();
  /** Visual variant. */
  readonly variant = input<'default' | 'dashed' | 'muted'>('default');
  /** The action button was clicked. */
  readonly acted = output<void>();

  /** The icon the caller handed in, if any; its frame is drawn only then. */
  protected readonly icon = contentChild(EmptyStateIcon);

  protected readonly containerClass = computed(() => {
    switch (this.variant()) {
      case 'dashed':
        return 'qt-empty-state rounded-lg border border-dashed qt-border-default bg-transparent';
      case 'muted':
        return 'qt-empty-state rounded-lg qt-bg-muted/50';
      case 'default':
      default:
        return 'qt-empty-state rounded-lg qt-bg-muted border qt-border-default';
    }
  });
}

/**
 * The large dashed card a list page shows when it has nothing to list (no
 * projects, no chats, no photos yet). The caller supplies the words and the
 * call to action; the panel is the frame they sit in. The port of
 * `EmptyStatePanel` (`components/ui/EmptyState.tsx`).
 */
@Component({
  selector: 'qt-empty-state-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `<div [class]="panelClass()"><ng-content /></div>`,
})
export class EmptyStatePanel {
  /** Extra classes, e.g. a theme hook such as `chat-empty-state`. */
  readonly rootClass = input('');
  /** Taller padding (`py-16` rather than `py-12`). */
  readonly spacious = input(false);

  protected readonly panelClass = computed(() => {
    const base = this.spacious()
      ? 'mt-12 rounded-2xl border border-dashed qt-border-default/70 qt-bg-card/80 px-8 py-16 text-center qt-shadow-sm'
      : 'mt-12 rounded-2xl border border-dashed qt-border-default/70 qt-bg-card/80 px-8 py-12 text-center qt-shadow-sm';
    const extra = this.rootClass();
    return extra ? `${extra} ${base}` : base;
  });
}
