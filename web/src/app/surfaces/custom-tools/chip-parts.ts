import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { AGGREGATE_KEY_SKELETONS, AGGREGATE_KEY_TITLE, aggregateKeyFromSkeleton } from '@/lib/ui/custom-tools/conditions';

import { takenChoice } from '../../ui/taken-choice';

/** The key a chip tests: flagged while blank, since a test of nothing never holds. */
@Component({
  selector: 'qt-subject-key-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <input
      #key
      type="text"
      class="qt-input w-44 text-sm"
      [class.qt-input-error]="value().trim() === ''"
      [value]="value()"
      [placeholder]="placeholder()"
      [attr.aria-label]="label()"
      [attr.title]="hint()"
      (input)="changed.emit(key.value)"
    />
  `,
})
export class SubjectKeyField {
  readonly value = input.required<string>();
  readonly placeholder = input.required<string>();
  readonly hint = input.required<string>();
  readonly label = input.required<string>();
  readonly changed = output<string>();
}

/**
 * The key box of an `inventoryAggregate` chip, with a helper that fills in a
 * `<scope>.<field>` skeleton. The port of `AggregateKeyField`.
 */
@Component({
  selector: 'qt-aggregate-key-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <input
      #key
      type="text"
      class="qt-input w-56 text-sm"
      [class.qt-input-error]="value().trim() === ''"
      [value]="value()"
      placeholder="equipped.metadata.toolVersion.max"
      aria-label="Inventory aggregate key"
      [attr.title]="hint"
      (input)="changed.emit(key.value)"
    />
    <select
      #skeleton
      class="qt-select qt-select-sm w-24 shrink-0"
      aria-label="Insert an aggregate key"
      title="Fill the box with a scope and a field; type the metadata key yourself."
      (change)="insert(skeleton)"
    >
      <option value="">Insert key…</option>
      @for (one of skeletons; track one) {
        <option [value]="one">{{ one }}</option>
      }
    </select>
  `,
})
export class AggregateKeyField {
  readonly value = input.required<string>();
  readonly changed = output<string>();

  protected readonly hint = AGGREGATE_KEY_TITLE;
  protected readonly skeletons = AGGREGATE_KEY_SKELETONS;

  protected insert(select: HTMLSelectElement): void {
    const chosen = takenChoice(select, '');
    if (chosen) this.changed.emit(aggregateKeyFromSkeleton(chosen, this.value()));
  }
}

/** The ⓘ beside a test that declines, rather than errs, when the stored value is the wrong type. */
@Component({
  selector: 'qt-fail-soft-hint',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `<span class="text-xs qt-text-secondary" [attr.title]="hint()">ⓘ</span>`,
})
export class FailSoftHint {
  readonly hint = input.required<string>();
}

/** A value the form shows but does not author (a `$state` reference, a hand-written condition). */
@Component({
  selector: 'qt-raw-ref-badge',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `<span class="qt-text-xs qt-text-secondary font-mono rounded qt-bg-muted px-2 py-1" [class.qt-input-error]="hasError()" [attr.title]="hint()"><ng-content /></span>`,
})
export class RawRefBadge {
  readonly hint = input.required<string>();
  readonly hasError = input(false);
}

/** Chooses the parameter a `$param` reference names. One no longer eligible stays among the choices, and stays an error. */
@Component({
  selector: 'qt-param-ref-select',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <select
      #select
      class="qt-select qt-select-sm w-28"
      [class.qt-input-error]="hasError()"
      [attr.aria-label]="label()"
      (change)="changed.emit(takenChoice(select, value()))"
    >
      @for (name of choices(); track name) {
        <option [value]="name" [selected]="name === value()">{{ name || '—' }}</option>
      }
    </select>
  `,
})
export class ParamRefSelect {
  readonly value = input.required<string>();
  readonly names = input.required<readonly string[]>();
  readonly label = input.required<string>();
  readonly hasError = input(false);
  readonly changed = output<string>();

  protected readonly takenChoice = takenChoice;
  protected readonly choices = computed(() => {
    const names = this.names();
    return names.includes(this.value()) ? names : [this.value()].concat(names);
  });
}
