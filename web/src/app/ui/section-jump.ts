import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

export interface SectionJumpOption {
  id: string;
  label: string;
  /** Extra words for the option, such as "3 set by this theme". */
  note?: string;
}

/** Each control needs an id of its own for its label to point at. */
let nextId = 0;

/**
 * The compact form of a page's section navigation: one select that moves to
 * the chosen section and returns to its prompt. The port of `SectionJump`
 * (`components/ui/SectionJump.tsx`).
 *
 * A long list of section buttons beside a page body is the wide form; where
 * the container is too narrow for the two side by side, the list would sit
 * above the body and push it a screen down. This control stands in for the
 * list there and still reaches every section. The caller decides when each
 * form shows (a container query on the two wrappers).
 *
 * @example
 * <qt-section-jump label="Go to a section" [options]="sections()" (jumped)="scrollTo($event)" />
 */
@Component({
  selector: 'qt-section-jump',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (options().length === 0) {
      @if (emptyText()) {
        <p class="qt-text-xs qt-text-muted" [class]="rootClass()">{{ emptyText() }}</p>
      }
    } @else {
      <div class="flex items-center gap-2" [class]="rootClass()">
        <label [attr.for]="id" class="qt-text-small whitespace-nowrap">{{ label() }}</label>
        <select [id]="id" class="qt-select qt-select-sm min-w-0 flex-1" (change)="choose($event)">
          <option value="" disabled selected>Choose…</option>
          @for (option of options(); track option.id) {
            <option [value]="option.id">{{ text(option) }}</option>
          }
        </select>
      </div>
    }
  `,
})
export class SectionJump {
  /** The visible label, e.g. "Go to a section". */
  readonly label = input.required<string>();
  readonly options = input.required<readonly SectionJumpOption[]>();
  /** Shown when there is nothing to choose. */
  readonly emptyText = input<string>();
  /** Optional classes for the control (or for the empty line). */
  readonly rootClass = input('');
  /** A section was chosen; the value is its id. */
  readonly jumped = output<string>();

  protected readonly id = `qt-section-jump-${nextId++}`;

  protected text(option: SectionJumpOption): string {
    return option.note ? `${option.label} (${option.note})` : option.label;
  }

  protected choose(event: Event): void {
    const select = event.target as HTMLSelectElement;
    const next = select.value;
    // The select is a menu, not a setting: it goes back to its prompt so the
    // same section can be chosen again.
    select.value = '';
    if (next) this.jumped.emit(next);
  }
}
