import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';

import type { InterventionFieldKey } from '@/lib/pascal/custom-tool.types';
import { isToolFieldShown, withToolFieldShown } from '@/lib/ui/custom-tools/builder';

import { Icon } from '../../ui/icon';
import { WorkbenchDraft } from './workbench-draft';

/** The small raised hand beside a field's label: pressed, the field is shown in the hold dialog. The port of `InterventionToggle`. */
@Component({
  selector: 'qt-intervention-toggle',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <button
      type="button"
      class="qt-intervene-toggle"
      [class.qt-intervene-toggle--off]="!shown()"
      [attr.aria-pressed]="shown()"
      [attr.aria-label]="label()"
      [attr.title]="label() + (shown() ? ' (shown)' : ' (hidden)')"
      (click)="changed.emit(!shown())"
    >
      <qt-icon name="hand-raised" class="w-3.5 h-3.5" />
    </button>
  `,
})
export class InterventionToggle {
  readonly shown = input.required<boolean>();
  /** Its name: "Show the roll in the hold dialog". */
  readonly label = input.required<string>();
  readonly changed = output<boolean>();
}

/** The hand of a field of the tool itself. Draws nothing while no roll is held; what was chosen is kept. */
@Component({
  selector: 'qt-tool-field-intervention',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [InterventionToggle],
  host: { class: 'contents' },
  template: `
    @if (bench.draft().intervention.enabled) {
      <qt-intervention-toggle [shown]="shown()" [label]="label()" (changed)="show($event)" />
    }
  `,
})
export class ToolFieldIntervention {
  readonly field = input.required<InterventionFieldKey>();
  readonly label = input.required<string>();

  protected readonly bench = inject(WorkbenchDraft);
  protected readonly shown = computed(() => isToolFieldShown(this.bench.draft(), this.field()));

  protected show(shown: boolean): void {
    this.bench.change((draft) => withToolFieldShown(draft, this.field(), shown));
  }
}
