import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { DiagramStyle } from '@/lib/markdown/diagrams';

import { elementId } from './element-id';

const STYLE_OPTIONS: ReadonlyArray<{ value: DiagramStyle; label: string; hint: string }> = [
  { value: 'handDrawn', label: 'Hand-drawn', hint: 'sketched in ink, a touch wobbly' },
  { value: 'clean', label: 'Clean', hint: 'ruled lines, as the engine drew them' },
];

/**
 * Whether the character may draw diagrams, and in which style. The style keeps
 * its value while the ability is off, so switching it off and on loses
 * nothing. The port of `CanDrawDiagramsToggle`
 * (`components/characters/CanDrawDiagramsToggle.tsx`).
 */
@Component({
  selector: 'qt-can-draw-diagrams-toggle',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div class="qt-card" data-testid="can-draw-diagrams">
      <label class="flex items-start gap-3 cursor-pointer">
        <input
          #ability
          type="checkbox"
          class="qt-checkbox mt-1"
          [attr.aria-describedby]="hintId"
          [checked]="checked()"
          [disabled]="disabled()"
          (change)="changed.emit(ability.checked)"
        />
        <span class="flex-1 min-w-0">
          <span class="qt-text-label block">Draws diagrams</span>
          <span [id]="hintId" class="qt-text-small qt-text-secondary block mt-0.5">
            This character may sketch flowcharts, family trees, maps and the like right into the conversation. The toggle only grants the pen — to have them reach for it often, say so in their prompt.
          </span>
        </span>
      </label>
      <fieldset class="mt-3 ml-7" [disabled]="styleDisabled()" [attr.aria-disabled]="styleDisabled()">
        <legend class="qt-text-small mb-1" [class]="styleDisabled() ? 'qt-text-muted' : 'qt-text-secondary'">Drawing style</legend>
        <div class="flex flex-wrap gap-x-6 gap-y-1">
          @for (option of options; track option.value) {
            <label class="flex items-center gap-2 text-sm" [class]="styleDisabled() ? 'cursor-not-allowed qt-text-muted' : 'cursor-pointer'">
              <input
                type="radio"
                class="qt-radio"
                [name]="groupName"
                [value]="option.value"
                [checked]="style() === option.value"
                [disabled]="styleDisabled()"
                (change)="styleChanged.emit(option.value)"
              />
              <span>{{ option.label }}<span class="qt-text-xs qt-text-secondary"> — {{ option.hint }}</span></span>
            </label>
          }
        </div>
      </fieldset>
    </div>
  `,
})
export class CanDrawDiagramsToggle {
  readonly checked = input.required<boolean>();
  readonly style = input.required<DiagramStyle>();
  readonly disabled = input(false);
  readonly changed = output<boolean>();
  readonly styleChanged = output<DiagramStyle>();

  protected readonly options = STYLE_OPTIONS;
  protected readonly hintId = elementId('diagrams-hint');
  protected readonly groupName = elementId('diagram-style');
  protected readonly styleDisabled = computed(() => !this.checked() || this.disabled());
}
