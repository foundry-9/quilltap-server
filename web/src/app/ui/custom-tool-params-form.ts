import { ChangeDetectionStrategy, Component, ElementRef, afterRenderEffect, computed, input, output, viewChildren } from '@angular/core';

import { boundsHint, type CustomToolParameterSpec, type ParameterFormValues } from '@/lib/ui/custom-tools/params-form';

import { ShownValue } from './shown-value';

/** The least and the most a growing text field stands, in pixels. */
const TEXTAREA_MIN_HEIGHT = 40;
const TEXTAREA_MAX_HEIGHT = 224;

/**
 * The form drawn from a custom tool's declared parameters: the port of
 * `CustomToolParamsForm` (`components/custom-tools/CustomToolParamsForm.tsx`).
 * `inline` is the compact row, for the proving bench; `stacked` is for a
 * dialog, with each parameter's description and bounds in view.
 *
 * Values are held loosely, as typed; `coerceParamValues`
 * (`lib/ui/custom-tools/params-form.ts`) makes them the declared types. A field
 * left goes back to showing the value it was given, for a caller that keeps
 * the coerced one.
 *
 * Its fields are its caller's to space, as React's fragment's are, but with
 * `gap` in a flex column: the host is `contents`, so `space-y-*` on the
 * container never reaches them.
 */
@Component({
  selector: 'qt-custom-tool-params-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ShownValue],
  host: { class: 'contents' },
  template: `
    @for (field of fields(); track field.name) {
      @if (field.param.type === 'boolean') {
        @if (layout() === 'stacked') {
          <label class="flex items-start gap-2 cursor-pointer">
            <input
              #box
              type="checkbox"
              class="mt-1"
              [id]="field.id"
              [checked]="!!values()[field.name]"
              [disabled]="disabled()"
              (change)="changed.emit({ name: field.name, value: box.checked })"
            />
            <span class="min-w-0">
              <span class="block text-sm font-medium font-mono">{{ field.name }}</span>
              @if (field.param.description) {
                <span class="block text-xs qt-text-secondary">{{ field.param.description }}</span>
              }
            </span>
          </label>
        } @else {
          <label class="flex items-center gap-2 text-sm">
            <input
              #box
              type="checkbox"
              [id]="field.id"
              [checked]="!!values()[field.name]"
              [disabled]="disabled()"
              (change)="changed.emit({ name: field.name, value: box.checked })"
            />
            <span [title]="field.param.description ?? ''">{{ field.name }}</span>
          </label>
        }
      } @else if (layout() === 'stacked') {
        <div>
          <label [attr.for]="field.id" class="flex items-baseline gap-2 mb-1.5">
            <span class="text-sm font-medium font-mono">{{ field.name }}</span>
            <span class="text-xs qt-text-secondary">{{ field.param.type }}{{ field.bounds ? ' · ' + field.bounds : '' }}</span>
          </label>
          @if (field.param.description) {
            <p class="text-xs qt-text-secondary mb-2">{{ field.param.description }}</p>
          }
          @if (field.param.type === 'string') {
            <textarea
              #growing
              rows="1"
              class="qt-textarea w-full"
              [style.min-height.px]="minHeight"
              [style.max-height.px]="maxHeight"
              style="overflow-y: auto"
              [id]="field.id"
              [qtShownValue]="text(field.name)"
              [disabled]="disabled()"
              (input)="changed.emit({ name: field.name, value: growing.value })"
            ></textarea>
          } @else {
            <input
              #number
              type="number"
              class="qt-input w-32"
              [id]="field.id"
              [qtShownValue]="text(field.name)"
              [min]="field.param.min ?? null"
              [max]="field.param.max ?? null"
              [disabled]="disabled()"
              (input)="changed.emit({ name: field.name, value: number.value })"
            />
          }
        </div>
      } @else {
        <div class="flex items-center justify-between gap-2">
          <label [attr.for]="field.id" class="text-sm" [title]="field.param.description ?? ''">{{ field.name }}</label>
          <input
            #plain
            [type]="field.param.type === 'string' ? 'text' : 'number'"
            class="qt-input"
            [class]="field.param.type === 'string' ? 'w-40' : 'w-20'"
            [id]="field.id"
            [qtShownValue]="text(field.name)"
            [min]="field.param.min ?? null"
            [max]="field.param.max ?? null"
            [disabled]="disabled()"
            (input)="changed.emit({ name: field.name, value: plain.value })"
          />
        </div>
      }
    }
  `,
})
export class CustomToolParamsForm {
  readonly parameters = input.required<Record<string, CustomToolParameterSpec>>();
  readonly values = input.required<ParameterFormValues>();
  readonly disabled = input(false);
  /** Unique on the page, so two forms' ids never meet. */
  readonly idPrefix = input.required<string>();
  readonly layout = input<'inline' | 'stacked'>('inline');
  readonly changed = output<{ name: string; value: string | boolean }>();

  protected readonly minHeight = TEXTAREA_MIN_HEIGHT;
  protected readonly maxHeight = TEXTAREA_MAX_HEIGHT;
  protected readonly fields = computed(() =>
    Object.entries(this.parameters()).map(([name, param]) => ({
      name,
      param,
      id: `${this.idPrefix()}-${name}`,
      bounds: boundsHint(param),
    })),
  );
  private readonly growing = viewChildren<ElementRef<HTMLTextAreaElement>>('growing');

  constructor() {
    afterRenderEffect(() => {
      this.values();
      for (const { nativeElement: field } of this.growing()) {
        // Collapsed first, or its height is the height it already has.
        field.style.height = 'auto';
        field.style.height = `${Math.min(Math.max(field.scrollHeight, TEXTAREA_MIN_HEIGHT), TEXTAREA_MAX_HEIGHT)}px`;
      }
    });
  }

  protected text(name: string): string {
    return String(this.values()[name] ?? '');
  }
}
