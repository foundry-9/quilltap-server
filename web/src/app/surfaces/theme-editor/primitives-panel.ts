import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';

import {
  PRIMITIVE_TYPES,
  addPrimitive,
  primitiveNameProblem,
  removePrimitive,
  renamePrimitive,
  setPrimitiveDark,
  setPrimitiveType,
  setPrimitiveValue,
  type ThemePrimitive,
} from '@/lib/themes/engine/client';
import { primitiveRowView, primitiveStarter, valueProblem, type EditorMode, type PrimitiveRowView } from '@/lib/themes/editor-model';

import { jsonEqual } from '../../data/draft';
import { DestructiveActions } from '../../ui/destructive-actions';
import { Icon } from '../../ui/icon';
import { Modal, ModalTitle } from '../../ui/modal';
import type { ControlProps } from './controls/control';
import { ValueControl } from './controls/value-control';
import { mintId, valueOf } from './dom';
import { DraftEditing } from './editing';
import { SelectValue } from './select-value';

type PrimitiveType = ThemePrimitive['type'];

const TYPE_LABELS: Readonly<Record<PrimitiveType, string>> = {
  color: 'Colour',
  length: 'Length',
  radius: 'Radius',
  shadow: 'Shadow',
  'font-family': 'Font family',
  'font-weight': 'Font weight',
  duration: 'Duration',
  easing: 'Easing',
  opacity: 'Opacity',
  image: 'Image',
  number: 'Number',
  raw: 'Anything (raw)',
};

const usersCount = (view: PrimitiveRowView): number => view.users.tokens.length + view.users.primitives.length;

/** What follows a primitive: the tokens, then the other primitives. The port of `UsersList`. */
@Component({
  selector: 'qt-primitive-users',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <ul class="qt-text-xs qt-text-secondary list-disc pl-5 space-y-0.5">
      @for (token of view().users.tokens; track token.name) {
        <li>{{ token.label }} <span class="font-mono qt-text-muted">{{ token.name }}</span></li>
      }
      @for (primitive of view().users.primitives; track primitive) {
        <li>Primitive “{{ primitive }}”</li>
      }
    </ul>
  `,
})
export class PrimitiveUsers {
  readonly view = input.required<PrimitiveRowView>();
}

/** The rename field: commits a valid, free name on Enter or blur; Escape puts the old one back. The port of `RenameField`. */
@Component({
  selector: 'qt-primitive-rename',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  template: `
    <input
      type="text"
      class="qt-input qt-text-xs font-mono w-48"
      spellcheck="false"
      [value]="text()"
      [attr.aria-label]="'Name of primitive ' + name()"
      [attr.aria-invalid]="problem() ? 'true' : null"
      [attr.aria-describedby]="problem() ? errorId : null"
      (input)="text.set(valueOf($event))"
      (blur)="commit()"
      (keydown.enter)="$event.preventDefault(); commit()"
      (keydown.escape)="text.set(name())"
    />
    @if (problem()) {
      <p [id]="errorId" class="qt-text-xs qt-text-destructive mt-1">{{ problem() }}; the old name stands.</p>
    }
  `,
})
export class PrimitiveRename {
  readonly name = input.required<string>();

  private readonly editing = inject(DraftEditing);
  protected readonly errorId = mintId('rename-error');
  protected readonly valueOf = valueOf;
  protected readonly text = linkedSignal(() => this.name());
  protected readonly problem = computed(() => {
    const next = this.text().trim();
    return next !== this.name() && next !== '' ? primitiveNameProblem(this.editing.tokens(), next) : null;
  });

  protected commit(): void {
    const name = this.name();
    const next = this.text().trim();
    if (next === name || next === '' || this.problem()) {
      if (next === '') this.text.set(name);
      return;
    }
    this.editing.edit(`primitive:${name}:rename`, (s) => {
      const result = renamePrimitive(s.tokens, name, next);
      return result.ok ? result.document : s.tokens;
    });
  }
}

/**
 * One primitive's row: its name, its type, its value in each mode and what
 * follows it. The port of `PrimitiveRow`
 * (`components/theme-editor/PrimitivesPanel.tsx`).
 */
@Component({
  selector: 'qt-primitive-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, PrimitiveRename, PrimitiveUsers, SelectValue, ValueControl],
  host: { class: 'block' },
  template: `
    @if (view(); as row) {
      <div class="py-3 space-y-2" role="group" [attr.aria-labelledby]="labelId">
        <p [id]="labelId" class="sr-only">Primitive {{ row.name }}</p>
        <div class="flex items-start justify-between gap-2 flex-wrap">
          <div class="flex items-start gap-2 flex-wrap">
            <qt-primitive-rename [name]="row.name" />
            <select class="qt-select qt-text-xs" [qtSelectValue]="row.type" [attr.aria-label]="'Type of primitive ' + row.name" (change)="setType(valueOf($event))">
              @for (type of PRIMITIVE_TYPES; track type) {
                <option [value]="type">{{ TYPE_LABELS[type] }}</option>
              }
            </select>
            <span class="qt-text-xs qt-text-muted font-mono pt-2">{{ row.variable }}</span>
          </div>
          <button type="button" class="qt-button qt-button-ghost qt-button-sm" [attr.aria-label]="'Remove primitive ' + row.name" (click)="removed.emit(row)">
            <qt-icon name="trash" class="w-4 h-4" />
            <span class="ml-1">Remove</span>
          </button>
        </div>
        <div class="grid gap-3 @xl:grid-cols-2">
          @for (block of blocks(); track block.mode) {
            <div class="space-y-1 min-w-0">
              <div class="flex items-center justify-between gap-2 flex-wrap">
                <p class="qt-text-label-xs">{{ block.heading }}</p>
                @if (block.mode === 'dark') {
                  <button type="button" class="qt-button qt-button-ghost qt-button-sm" [attr.aria-label]="'Make primitive ' + row.name + ' the same in dark as in light'" (click)="setDark(undefined)">
                    <qt-icon name="sun" class="w-4 h-4" />
                    <span class="ml-1">Same as light</span>
                  </button>
                } @else if (row.sameAsLight) {
                  <button type="button" class="qt-button qt-button-ghost qt-button-sm" [attr.aria-label]="'Give primitive ' + row.name + ' a dark value of its own'" (click)="setDark(row.light.value)">
                    <qt-icon name="moon" class="w-4 h-4" />
                    <span class="ml-1">Dark apart</span>
                  </button>
                }
              </div>
              <qt-value-control [props]="block.control" (committed)="commit(block.mode, $event)" />
              @if (block.problem) {
                <p role="status" class="qt-text-xs qt-text-destructive">
                  <qt-icon name="alert-triangle" class="qt-icon-inline-note" />
                  The value does not fit its type: {{ block.problem }}.
                </p>
              }
            </div>
          }
        </div>
        @if (count() === 0) {
          <p class="qt-text-xs qt-text-muted">Nothing follows it yet.</p>
        } @else {
          <details>
            <summary class="qt-text-xs qt-text-secondary cursor-pointer">Followed by {{ count() === 1 ? 'one value' : count() + ' values' }}</summary>
            <div class="mt-1"><qt-primitive-users [view]="row" /></div>
          </details>
        }
      </div>
    }
  `,
})
export class PrimitiveRow {
  readonly name = input.required<string>();
  /** Its removal was asked for. */
  readonly removed = output<PrimitiveRowView>();

  private readonly editing = inject(DraftEditing);
  protected readonly labelId = mintId('primitive');
  protected readonly PRIMITIVE_TYPES = PRIMITIVE_TYPES;
  protected readonly TYPE_LABELS = TYPE_LABELS;
  protected readonly valueOf = valueOf;

  protected readonly view = computed(() => primitiveRowView(this.name(), this.editing.snapshot()), { equal: jsonEqual });
  protected readonly count = computed(() => {
    const view = this.view();
    return view ? usersCount(view) : 0;
  });
  /** A block for each mode with a value of its own: the light one, and the dark one when it stands apart. */
  protected readonly blocks = computed(() => {
    const view = this.view();
    if (!view) return [];
    const block = (mode: EditorMode, heading: string) => ({
      mode,
      heading,
      problem: valueProblem(view.type, view[mode].value),
      control: { type: view.type, label: `${view.name}, ${mode}`, value: view[mode].value, literal: view[mode].literal } satisfies ControlProps,
    });
    return view.sameAsLight ? [block('light', 'Light and dark')] : [block('light', 'Light'), block('dark', 'Dark')];
  });

  protected setType(type: string): void {
    const name = this.name();
    this.editing.edit(`primitive:${name}:type`, (s) => setPrimitiveType(s.tokens, name, type as PrimitiveType));
  }

  protected setDark(value: string | undefined): void {
    const name = this.name();
    this.editing.edit(`primitive:${name}:dark`, (s) => setPrimitiveDark(s.tokens, name, value));
  }

  protected commit(mode: EditorMode, value: string): void {
    const name = this.name();
    this.editing.edit(`primitive:${name}:${mode}`, (s) =>
      mode === 'light' ? setPrimitiveValue(s.tokens, name, value) : setPrimitiveDark(s.tokens, name, value),
    );
  }
}

/** The form that adds a primitive: a name, a type, and a starting value for that type. The port of `AddPrimitiveForm`. */
@Component({
  selector: 'qt-add-primitive-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, SelectValue],
  host: { class: 'block' },
  template: `
    <form class="pt-3 border-t qt-border-default space-y-1" (submit)="$event.preventDefault(); add()">
      <p class="qt-text-label-xs">Add a primitive</p>
      <div class="flex items-end gap-2 flex-wrap">
        <div class="flex flex-col gap-1">
          <label [attr.for]="nameId" class="qt-text-xs qt-text-secondary">Name of the new primitive</label>
          <input
            [id]="nameId"
            type="text"
            class="qt-input qt-text-xs font-mono w-48"
            placeholder="brass-ink"
            spellcheck="false"
            [value]="name()"
            [attr.aria-invalid]="shown() ? 'true' : null"
            [attr.aria-describedby]="shown() ? errorId : null"
            (input)="name.set(valueOf($event))"
            (blur)="touched.set(trimmed() !== '')"
          />
        </div>
        <div class="flex flex-col gap-1">
          <label [attr.for]="typeId" class="qt-text-xs qt-text-secondary">Its type</label>
          <select [id]="typeId" class="qt-select qt-text-xs" [qtSelectValue]="type()" (change)="setType(valueOf($event))">
            @for (option of PRIMITIVE_TYPES; track option) {
              <option [value]="option">{{ TYPE_LABELS[option] }}</option>
            }
          </select>
        </div>
        <button type="submit" class="qt-button qt-button-secondary qt-button-sm" [disabled]="trimmed() === ''">
          <qt-icon name="plus" class="w-4 h-4" />
          <span class="ml-1">Add</span>
          <span class="sr-only"> the primitive</span>
        </button>
      </div>
      @if (shown()) {
        <p [id]="errorId" class="qt-text-xs qt-text-destructive">{{ shown() }}.</p>
      }
      <p class="qt-text-xs qt-text-muted">It starts as {{ starter() }}; change it once it is on the list.</p>
    </form>
  `,
})
export class AddPrimitiveForm {
  private readonly editing = inject(DraftEditing);
  protected readonly nameId = mintId('new-primitive');
  protected readonly typeId = mintId('new-primitive-type');
  protected readonly errorId = mintId('new-primitive-error');
  protected readonly PRIMITIVE_TYPES = PRIMITIVE_TYPES;
  protected readonly TYPE_LABELS = TYPE_LABELS;
  protected readonly valueOf = valueOf;

  protected readonly name = signal('');
  protected readonly type = signal<PrimitiveType>('color');
  protected readonly touched = signal(false);
  protected readonly trimmed = computed(() => this.name().trim());
  private readonly problem = computed(() => (this.trimmed() === '' ? null : primitiveNameProblem(this.editing.tokens(), this.trimmed())));
  protected readonly shown = computed(() => (this.touched() ? this.problem() : null));
  protected readonly starter = computed(() => primitiveStarter(this.type()));

  protected setType(type: string): void {
    this.type.set(type as PrimitiveType);
  }

  protected add(): void {
    this.touched.set(true);
    const name = this.trimmed();
    if (name === '' || this.problem()) return;
    const primitive: ThemePrimitive = { type: this.type(), value: this.starter() };
    this.editing.edit(`primitive:${name}:add`, (s) => {
      const result = addPrimitive(s.tokens, name, primitive);
      return result.ok ? result.document : s.tokens;
    });
    this.name.set('');
    this.touched.set(false);
  }
}

/**
 * The primitives panel. The port of `PrimitivesPanel`
 * (`components/theme-editor/PrimitivesPanel.tsx`).
 *
 * A primitive is one of the theme's own named values (`--p-<name>`). Each row
 * edits its value with the control for its type, gives it a dark value apart
 * or joins it again, changes its type, renames it (every reference is
 * rewritten) and removes it (every reference is given its value in place,
 * after a confirm that lists them). A form at the foot adds one. Every edit
 * is an engine function from the tokens document to a tokens document, made
 * through `DraftEditing.edit`, so it joins undo.
 */
@Component({
  selector: 'qt-primitives-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddPrimitiveForm, DestructiveActions, Modal, ModalTitle, PrimitiveRow, PrimitiveUsers],
  host: { class: 'block' },
  template: `
    <details class="qt-card" [open]="filtering() && names().length > 0">
      <summary class="p-4 cursor-pointer">
        <span class="qt-heading-4">Primitives</span>
        <span class="qt-text-xs qt-text-muted ml-2">{{ filtering() ? names().length + ' of ' + total() + ' answering' : total() + ' defined' }}</span>
        <p class="qt-text-xs qt-text-secondary mt-1">The theme’s own named values. Point a token at one with its “Follows” choice, and every token that follows it changes when it does.</p>
      </summary>
      <div class="px-4 pb-4">
        @if (names().length === 0) {
          <p class="qt-text-small qt-text-muted">{{ filtering() && total() > 0 ? 'None answers to that description.' : 'This theme defines none yet.' }}</p>
        } @else {
          <div class="divide-y qt-border-default">
            @for (name of names(); track name) {
              <qt-primitive-row [name]="name" (removed)="removing.set($event)" />
            }
          </div>
        }
        <qt-add-primitive-form />
      </div>
    </details>

    <qt-modal [open]="removing() !== null" role="alertdialog" [headerless]="true" dialogClass="p-6" (closed)="removing.set(null)">
      <div class="space-y-3 mb-6">
        <qt-modal-title class="*:mb-3" titleClass="qt-heading-4">Remove the primitive “{{ removing()?.name }}”?</qt-modal-title>
        @if (followed(); as view) {
          <p class="qt-text-small qt-text-secondary">{{ count() === 1 ? 'One value follows it' : count() + ' values follow it' }}; each will be handed its value outright, so nothing changes to look at.</p>
          <qt-primitive-users [view]="view" />
        } @else {
          <p class="qt-text-small qt-text-secondary">Nothing follows it, so nothing else is disturbed.</p>
        }
        <p class="qt-text-xs qt-text-muted">Undo brings it back, should you think better of it.</p>
      </div>
      <qt-destructive-actions confirmLabel="Remove primitive" (confirmed)="remove()" (cancelled)="removing.set(null)" />
    </qt-modal>
  `,
})
export class PrimitivesPanel {
  /** The primitives to show (narrowed by search), in order. */
  readonly names = input.required<readonly string[]>();
  /** How many the draft defines in all. */
  readonly total = input.required<number>();
  readonly filtering = input.required<boolean>();

  private readonly editing = inject(DraftEditing);
  protected readonly removing = signal<PrimitiveRowView | null>(null);
  protected readonly count = computed(() => {
    const view = this.removing();
    return view ? usersCount(view) : 0;
  });
  /** What is being removed, when something follows it. */
  protected readonly followed = computed(() => (this.count() > 0 ? this.removing() : null));

  protected remove(): void {
    const target = this.removing();
    this.removing.set(null);
    if (target) this.editing.edit(`primitive:${target.name}:remove`, (s) => removePrimitive(s.tokens, target.name));
  }
}
