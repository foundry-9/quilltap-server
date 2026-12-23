import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { Scenario } from '@/lib/ui/scenario/scenario-file';

import { ItemActionMenu, type MenuEntry } from '../item-browser/item-action-menu';

/**
 * One scenario on a shelf: the port of `ScenarioRow`
 * (`components/scenarios/ScenarioRow.tsx`). It draws and reports; every change
 * is `qt-scenarios-manager`'s.
 *
 * The row holds both forms of its actions and the CSS shows one, by the
 * shelf's own width (a container query): buttons from `@lg` up, one ⋮ menu
 * below it, so the four never wrap on a narrow card.
 */
@Component({
  // eslint-disable-next-line @angular-eslint/component-selector -- a list holds only list items, and the list's rules between rows fall on them, so the row is the <li> itself
  selector: 'li[qtScenarioRow]',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ItemActionMenu],
  host: { class: 'py-3 flex items-start gap-3' },
  template: `
    <!-- An archived scenario is barred from default resolution by the server,
         so its radio would be a control that quietly does nothing. -->
    <input
      type="radio"
      class="qt-radio mt-1"
      [checked]="scenario().isDefault"
      [disabled]="scenario().archived"
      [title]="radioTitle()"
      [attr.aria-label]="'Set ' + scenario().name + ' as ' + scopeLabel() + ' default'"
      (change)="chooseDefault($event)"
    />

    <div class="flex-1 min-w-0">
      <div class="flex items-baseline gap-2 flex-wrap">
        <h4 class="qt-label truncate">{{ scenario().name }}</h4>
        <span class="qt-text-xs qt-text-secondary truncate">{{ scenario().filename }}.md</span>
        @if (scenario().isDefault) {
          <!-- No qt-text-xs: it forces the secondary text colour over the badge's own. -->
          <span class="qt-badge qt-badge-primary">Default</span>
        }
        @if (scenario().archived) {
          <span class="qt-badge qt-badge-secondary">Archived</span>
        }
      </div>
      @if (scenario().description; as description) {
        <p class="qt-text-small qt-text-secondary mt-1">{{ description }}</p>
      }
    </div>

    <div class="hidden @lg:flex items-center gap-1 shrink-0">
      <button type="button" class="qt-button qt-button-ghost qt-button-sm" title="Edit scenario" (click)="edited.emit()">Edit</button>
      <button type="button" class="qt-button qt-button-ghost qt-button-sm" title="Rename file" (click)="renamed.emit()">Rename</button>
      <button
        type="button"
        class="qt-button qt-button-ghost qt-button-sm"
        [title]="scenario().archived ? 'Restore this scenario to the pickers' : 'Hide this scenario from the pickers'"
        (click)="archiveToggled.emit()"
      >{{ archiveLabel() }}</button>
      <button
        type="button"
        class="qt-button qt-button-ghost qt-button-sm qt-text-destructive"
        title="Delete scenario"
        (click)="deleted.emit()"
      >Delete</button>
    </div>

    <div class="@lg:hidden shrink-0">
      <qt-item-action-menu
        [label]="'More actions for ' + scenario().name"
        [room]="200"
        minWidthClass="min-w-[10rem]"
        [entries]="entries()"
      />
    </div>
  `,
})
export class ScenarioRow {
  readonly scenario = input.required<Scenario>();
  /** Names the scope in the radio's title and name: "project", "group" or "general". */
  readonly scopeLabel = input.required<string>();

  readonly defaultChosen = output<void>();
  readonly edited = output<void>();
  readonly renamed = output<void>();
  readonly deleted = output<void>();
  /** Archive an active scenario, or restore an archived one. */
  readonly archiveToggled = output<void>();

  protected readonly archiveLabel = computed(() => (this.scenario().archived ? 'Restore' : 'Archive'));
  protected readonly radioTitle = computed(() => {
    const { archived, isDefault } = this.scenario();
    if (archived) return 'Archived scenarios cannot be the default';
    return isDefault ? `${this.scopeLabel()} default` : `Set as ${this.scopeLabel()} default`;
  });
  protected readonly entries = computed<MenuEntry[]>(() => [
    { key: 'edit', label: 'Edit', onSelect: () => this.edited.emit() },
    { key: 'rename', label: 'Rename', onSelect: () => this.renamed.emit() },
    { key: 'archive', label: this.archiveLabel(), onSelect: () => this.archiveToggled.emit() },
    { key: 'delete', label: 'Delete', destructive: true, onSelect: () => this.deleted.emit() },
  ]);

  /** The radio shows what the file says: it is filled once the server has answered, and stays empty if it refuses. */
  protected chooseDefault(event: Event): void {
    (event.target as HTMLInputElement).checked = this.scenario().isDefault;
    this.defaultChosen.emit();
  }
}
