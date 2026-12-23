import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';

import { STYLE_OPTIONS, type DelimiterFormEntry } from '@/lib/ui/roleplay-templates/template-form';
import { DEFAULT_TAG_TOKEN_PATTERN, type DelimiterAddOns } from '@/lib/schemas/template.types';

import { CONTROLLED } from '../shared/controlled';
import { fieldId } from '../shared/field-id';
import { AddOnsEditor } from './add-ons-editor';

/**
 * One formatting delimiter of a roleplay template: what marks it, what it is
 * called in the toolbar, and how it looks. The port of the delimiter row in
 * `components/settings/roleplay-templates/index.tsx`. `field` is one text field
 * (the form keeps the closing mark in step); `patched` is the rest.
 */
@Component({
  selector: 'qt-delimiter-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddOnsEditor, CONTROLLED],
  host: { class: 'block border qt-border-default rounded-lg p-3 qt-bg-muted/20' },
  template: `
    <div class="flex items-center justify-between mb-2">
      <span class="qt-text-xs font-medium">Delimiter {{ number() }}</span>
      <button type="button" class="text-xs qt-text-destructive hover:underline" (click)="removed.emit()">Remove</button>
    </div>
    <div class="mb-2">
      <label class="qt-text-xs" [attr.for]="id + '-kind'">Kind</label>
      <select
        class="qt-select w-full text-sm"
        [id]="id + '-kind'"
        [qtValue]="delimiter().kind"
        (qtValueChange)="field.emit({ name: 'kind', value: $event })"
      >
        <option value="wrap">Wrap — open…close around a span (e.g. *action*)</option>
        <option value="linePrefix">Line prefix — marker styles the whole line (e.g. // OOC)</option>
        <option value="tagPrefix">Tag prefix — [TOKEN] at line start styles the whole line</option>
      </select>
    </div>
    <div class="grid grid-cols-2 gap-2 mb-2">
      <div>
        <label class="qt-text-xs" [attr.for]="id + '-name'">Name</label>
        <input
          type="text"
          class="qt-input w-full text-sm"
          placeholder="Narration"
          maxlength="50"
          [id]="id + '-name'"
          [qtValue]="delimiter().name"
          (qtValueChange)="field.emit({ name: 'name', value: $event })"
        />
      </div>
      <div>
        <label class="qt-text-xs" [attr.for]="id + '-button'">Button Label</label>
        <input
          type="text"
          class="qt-input w-full text-sm"
          placeholder="Nar"
          maxlength="10"
          [id]="id + '-button'"
          [qtValue]="delimiter().buttonName"
          (qtValueChange)="field.emit({ name: 'buttonName', value: $event })"
        />
      </div>
    </div>
    <div class="mb-2">
      <label class="qt-text-xs" [attr.for]="id + '-style'">Style (CSS class)</label>
      <input
        type="text"
        maxlength="50"
        class="qt-input w-full text-sm font-mono"
        placeholder="qt-chat-narration"
        [id]="id + '-style'"
        [attr.list]="id + '-styles'"
        [qtValue]="delimiter().style"
        (qtValueChange)="field.emit({ name: 'style', value: $event })"
      />
      <datalist [id]="id + '-styles'">
        @for (style of styles; track style.value) {
          <option [value]="style.value">{{ style.label }}</option>
        }
      </datalist>
      <p class="qt-text-xs qt-text-secondary mt-1">Pick a built-in style or enter your own theme class.</p>
    </div>

    @switch (delimiter().kind) {
      @case ('wrap') {
        <div>
          <div class="flex items-center gap-2 mb-1" role="radiogroup" [attr.aria-labelledby]="id + '-mode'">
            <span class="qt-text-xs" [id]="id + '-mode'">Delimiters:</span>
            @for (mode of modes; track mode.value) {
              <label class="flex items-center gap-1 cursor-pointer">
                <input
                  type="radio"
                  class="qt-radio"
                  [attr.name]="id + '-mode'"
                  [qtChecked]="delimiter().delimiterMode === mode.value"
                  (qtCheckedChange)="field.emit({ name: 'delimiterMode', value: mode.value })"
                />
                <span class="text-xs">{{ mode.label }}</span>
              </label>
            }
          </div>
          <div class="flex items-center gap-2">
            @if (delimiter().delimiterMode === 'single') {
              <input
                type="text"
                class="qt-input w-20 font-mono text-center text-sm"
                placeholder="*"
                aria-label="Delimiter"
                [qtValue]="delimiter().delimiterOpen"
                (qtValueChange)="field.emit({ name: 'delimiterOpen', value: $event })"
              />
            } @else {
              <input
                type="text"
                class="qt-input w-20 font-mono text-center text-sm"
                placeholder="["
                aria-label="Opening delimiter"
                [qtValue]="delimiter().delimiterOpen"
                (qtValueChange)="field.emit({ name: 'delimiterOpen', value: $event })"
              />
              <span class="qt-text-xs">to</span>
              <input
                type="text"
                class="qt-input w-20 font-mono text-center text-sm"
                placeholder="]"
                aria-label="Closing delimiter"
                [qtValue]="delimiter().delimiterClose"
                (qtValueChange)="field.emit({ name: 'delimiterClose', value: $event })"
              />
            }
          </div>
        </div>
        <div class="mt-2 space-y-1">
          <label class="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" class="qt-checkbox" [qtChecked]="delimiter().matchCurlyQuotes" (qtCheckedChange)="patched.emit({ matchCurlyQuotes: $event })" />
            <span class="qt-text-xs">Straight quotes also match curly ones (&quot; and &ldquo;&hellip;&rdquo; alike)</span>
          </label>
          <label class="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" class="qt-checkbox" [qtChecked]="delimiter().closeOptional" (qtCheckedChange)="patched.emit({ closeOptional: $event })" />
            <span class="qt-text-xs">May run unclosed to the end of a paragraph (speech carried over several)</span>
          </label>
        </div>
      }
      @case ('linePrefix') {
        <div>
          <label class="qt-text-xs" [attr.for]="id + '-marker'">Line marker</label>
          <input
            type="text"
            class="qt-input w-28 font-mono text-sm"
            placeholder="// "
            [id]="id + '-marker'"
            [qtValue]="delimiter().marker"
            (qtValueChange)="field.emit({ name: 'marker', value: $event })"
          />
          <p class="qt-text-xs qt-text-secondary mt-1">A line beginning with this marker is styled in full.</p>
        </div>
      }
      @case ('tagPrefix') {
        <div class="space-y-2">
          <div class="flex items-center gap-2">
            <label class="qt-text-xs whitespace-nowrap" [attr.for]="id + '-tag-open'">Brackets:</label>
            <input
              type="text"
              class="qt-input w-16 font-mono text-center text-sm"
              placeholder="["
              [id]="id + '-tag-open'"
              [qtValue]="delimiter().tagOpen"
              (qtValueChange)="field.emit({ name: 'tagOpen', value: $event })"
            />
            <span class="qt-text-xs">TOKEN</span>
            <input
              type="text"
              class="qt-input w-16 font-mono text-center text-sm"
              placeholder="]"
              aria-label="Closing bracket"
              [qtValue]="delimiter().tagClose"
              (qtValueChange)="field.emit({ name: 'tagClose', value: $event })"
            />
          </div>
          <div>
            <label class="qt-text-xs" [attr.for]="id + '-token'">Token pattern (regex, Unicode)</label>
            <input
              type="text"
              class="qt-input w-full font-mono text-sm"
              [id]="id + '-token'"
              [placeholder]="defaultPattern"
              [qtValue]="delimiter().tokenPattern"
              (qtValueChange)="field.emit({ name: 'tokenPattern', value: $event })"
            />
            <p class="qt-text-xs qt-text-secondary mt-1">
              The token between the brackets must match this. Default = uppercase / non-cased, never lowercase. A line like
              <code class="font-mono">{{ delimiter().tagOpen || '[' }}CAPTAIN{{ delimiter().tagClose || ']' }}</code> at the
              start of a line is then styled in full.
            </p>
          </div>
        </div>
      }
    }

    <div class="mt-3 pt-3 border-t qt-border-default space-y-2">
      <label class="flex items-center gap-2 cursor-pointer">
        <input type="checkbox" class="qt-checkbox" [qtChecked]="delimiter().hideDelimiter" (qtCheckedChange)="patched.emit({ hideDelimiter: $event })" />
        <span class="qt-text-xs">Conceal the marks when rendered</span>
      </label>
      <qt-add-ons-editor [addOns]="delimiter().addOns" (changed)="patchAddOns($event)" />
    </div>
  `,
})
export class DelimiterEditor {
  readonly delimiter = input.required<DelimiterFormEntry>();
  /** Its place in the list, from one. */
  readonly number = input.required<number>();
  readonly field = output<{ name: keyof DelimiterFormEntry; value: string }>();
  readonly patched = output<Partial<DelimiterFormEntry>>();
  readonly removed = output<void>();

  protected readonly id = fieldId();
  protected readonly styles = STYLE_OPTIONS;
  protected readonly defaultPattern = DEFAULT_TAG_TOKEN_PATTERN;
  protected readonly modes = [
    { value: 'single', label: 'Same' },
    { value: 'pair', label: 'Pair' },
  ] as const;

  protected patchAddOns(change: Partial<DelimiterAddOns>): void {
    this.patched.emit({ addOns: { ...this.delimiter().addOns, ...change } });
  }
}
