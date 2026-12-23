import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import { containerOptionGroups, type ContainerCatalogue } from '@/lib/folder-browser/container-catalogue';

/**
 * The container `<select>` of a tiered browser and of its Move / Copy to
 * another tier dialogs: Characters, General, Projects, Groups, each an
 * `<optgroup>`, every option's value the container's encoded key
 * (`scope:id`). Containers named in `exclude` (an item's own home, in a
 * transfer) are left out; an empty group is dropped. The port of
 * `ContainerSelect` (`components/item-browser/ContainerSelect.tsx`).
 *
 * It is named by a `<label>` whose `for` is `selectId`.
 */
@Component({
  selector: 'qt-container-select',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <!-- Named by the caller's label; the fallback name is for a caller without one. -->
    <select
      [id]="selectId()"
      [class]="selectClass()"
      [disabled]="disabled()"
      [attr.aria-label]="ariaLabel() ?? null"
      (change)="chosen.emit($any($event.target).value)"
    >
      @if (!value()) {
        <option value="" disabled selected>{{ placeholder() }}</option>
      }
      @for (group of groups(); track group.label) {
        <optgroup [label]="group.label">
          @for (option of group.options; track option.key) {
            <option [value]="option.key" [selected]="option.key === value()">{{ option.name }}</option>
          }
        </optgroup>
      }
    </select>
  `,
})
export class ContainerSelect {
  readonly selectId = input.required<string>();
  /** The encoded key of the chosen container, or `''`. */
  readonly value = input.required<string>();
  readonly catalogue = input.required<Pick<ContainerCatalogue, 'characters' | 'projects' | 'groups'>>();
  /** The General option's name, e.g. `Quilltap General`. */
  readonly generalName = input.required<string>();
  /** Shown (disabled) while nothing is chosen. */
  readonly placeholder = input.required<string>();
  /** Encoded keys to leave out. */
  readonly exclude = input<readonly string[]>([]);
  readonly selectClass = input('qt-select w-full');
  readonly disabled = input(false);
  /** Names the select where no label points at it. */
  readonly ariaLabel = input<string>();

  /** The chosen container's encoded key. */
  readonly chosen = output<string>();

  protected readonly groups = computed(() =>
    containerOptionGroups(this.catalogue(), this.generalName(), this.exclude()),
  );
}
