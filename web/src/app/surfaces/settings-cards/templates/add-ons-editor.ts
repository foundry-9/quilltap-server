import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { FONT_OPTIONS } from '@/lib/ui/roleplay-templates/template-form';
import { type DelimiterAddOns } from '@/lib/schemas/template.types';

import { CONTROLLED } from '../shared/controlled';
import { fieldId } from '../shared/field-id';

/**
 * The flourishes laid over a style: bold, italic, reverse, an underline, a border
 * and a font. Shared by a delimiter and by unmarked text. The port of
 * `AddOnsEditor` (`components/settings/roleplay-templates/index.tsx`).
 */
@Component({
  selector: 'qt-add-ons-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED],
  host: { class: 'block' },
  template: `
    <span class="qt-text-xs qt-text-secondary" [id]="id + '-flourishes'">Flourishes</span>
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1" role="group" [attr.aria-labelledby]="id + '-flourishes'">
        <label class="flex items-center gap-1 cursor-pointer">
          <input type="checkbox" class="qt-checkbox" [qtChecked]="addOns().bold" (qtCheckedChange)="changed.emit({ bold: $event })" />
          <span class="text-xs">Bold</span>
        </label>
        <label class="flex items-center gap-1 cursor-pointer">
          <input type="checkbox" class="qt-checkbox" [qtChecked]="addOns().italic" (qtCheckedChange)="changed.emit({ italic: $event })" />
          <span class="text-xs">Italic</span>
        </label>
        <label class="flex items-center gap-1 cursor-pointer" title="Swap foreground and background">
          <input type="checkbox" class="qt-checkbox" [qtChecked]="addOns().reverse" (qtCheckedChange)="changed.emit({ reverse: $event })" />
          <span class="text-xs">Reverse</span>
        </label>
    </div>
    <div class="grid grid-cols-3 gap-2 mt-2">
        <div>
          <label class="qt-text-xs" [attr.for]="id + '-underline'">Underline</label>
          <select
            class="qt-select w-full text-sm"
            [id]="id + '-underline'"
            [qtValue]="addOns().underline"
            (qtValueChange)="changed.emit({ underline: $any($event) })"
          >
            @for (option of underlines; track option.value) {
              <option [value]="option.value">{{ option.label }}</option>
            }
          </select>
        </div>
        <div>
          <label class="qt-text-xs" [attr.for]="id + '-border'">Border</label>
          <select
            class="qt-select w-full text-sm"
            [id]="id + '-border'"
            [qtValue]="addOns().border"
            (qtValueChange)="changed.emit({ border: $any($event) })"
          >
            @for (option of borders; track option.value) {
              <option [value]="option.value">{{ option.label }}</option>
            }
          </select>
        </div>
        <div>
          <label class="qt-text-xs" [attr.for]="id + '-font'">Font</label>
          <select
            class="qt-select w-full text-sm"
            [id]="id + '-font'"
            [qtValue]="addOns().font"
            (qtValueChange)="changed.emit({ font: $any($event) })"
          >
            @for (option of fonts; track option.value) {
              <option [value]="option.value">{{ option.label }}</option>
            }
          </select>
        </div>
    </div>
  `,
})
export class AddOnsEditor {
  readonly addOns = input.required<DelimiterAddOns>();
  readonly changed = output<Partial<DelimiterAddOns>>();

  protected readonly id = fieldId();
  protected readonly fonts = FONT_OPTIONS;
  protected readonly underlines = [
    { value: 'none', label: 'None' },
    { value: 'single', label: 'Single' },
    { value: 'double', label: 'Double' },
  ];
  protected readonly borders = [
    { value: 'none', label: 'None' },
    { value: 'solid', label: 'Solid' },
    { value: 'dashed', label: 'Dashed' },
  ];
}
