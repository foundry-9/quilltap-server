import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import { DISGUISE_OUTFIT_MAX, DISGUISE_OUTFIT_REF_MAX } from '@/lib/schemas/disguise.types';
import { addOutfitRef, liveSorted } from '@/lib/ui/disguises/outfit';
import { GENERAL_CONTAINER, type WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

import { injectWardrobeTier } from '../wardrobe/wardrobe-data';

/**
 * A disguise's outfit: the wardrobe pieces that go on with it and come off
 * with it. Each piece is a reference, an item's id when picked from the
 * wardrobe or a title typed by hand; both are resolved in the wearer's own
 * reach at put-on, and one that cannot be found is skipped, never fatal. The
 * port of `DisguiseOutfitField` (`components/disguises/disguise-outfit-field.tsx`).
 *
 * The picker offers the shelf's own wardrobe and Quilltap General's, the two a
 * wearer of this disguise can most surely reach. A reference that names an
 * item in either is shown by that item's title; anything else as typed.
 */
@Component({
  selector: 'qt-disguise-outfit-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div class="space-y-1">
      <span [id]="fieldId() + '-label'" class="qt-label">Outfit (optional)</span>
      <p class="qt-text-xs qt-text-secondary">Pieces from the wardrobe that go on with the disguise and come off with it. Each is looked for in the
        wearer’s own reach when the disguise is put on; one that cannot be found is quietly left on the hanger.</p>
      @if (pieces().length > 0) {
        <ul class="flex flex-wrap items-center gap-1" [attr.aria-labelledby]="fieldId() + '-label'">
          @for (piece of pieces(); track $index) {
            <li class="qt-badge qt-badge-secondary inline-flex items-center gap-1">
              <span>{{ piece.label }}</span>
              <button
                type="button"
                class="qt-button-ghost qt-button-sm leading-none px-1"
                [attr.aria-label]="'Remove ' + piece.label + ' from the outfit'"
                [attr.title]="'Remove ' + piece.label + ' from the outfit'"
                [disabled]="disabled()"
                (click)="removeAt($index)"
              >×</button>
            </li>
          }
        </ul>
      }
      <div class="flex flex-wrap items-center gap-2">
        <select
          #picker
          class="qt-select qt-select-sm qt-disguise-outfit-control"
          aria-label="Add a piece from the wardrobe"
          [disabled]="disabled() || full()"
          (change)="pick(picker)"
        >
          <option value="">Add from the wardrobe…</option>
          @for (shelf of offered(); track $index) {
            <optgroup [label]="shelf.label">
              @for (item of shelf.items; track item.id) {
                <option [value]="item.id" [disabled]="value().includes(item.id)">{{ item.title }}</option>
              }
            </optgroup>
          }
        </select>
        <input
          type="text"
          class="qt-input qt-input-sm qt-disguise-outfit-control"
          aria-label="Or type a piece's title"
          placeholder="Or type a title — Evening dress"
          [value]="typed()"
          [attr.maxlength]="refMax"
          [disabled]="disabled() || full()"
          (input)="typed.set($any($event.target).value)"
          (keydown.enter)="$event.preventDefault(); addTyped()"
        />
        <button
          type="button"
          class="qt-button-secondary qt-button-sm"
          [disabled]="disabled() || full() || !typed().trim()"
          (click)="addTyped()"
        >Add</button>
      </div>
    </div>`,
})
export class DisguiseOutfitField {
  readonly fieldId = input.required<string>();
  /** The shelf the disguise hangs on; its wardrobe is offered beside General's. */
  readonly container = input.required<WardrobeContainer>();
  readonly value = input.required<readonly string[]>();
  readonly disabled = input(false);

  readonly changed = output<string[]>();

  protected readonly refMax = DISGUISE_OUTFIT_REF_MAX;
  protected readonly typed = signal('');
  protected readonly full = computed(() => this.value().length >= DISGUISE_OUTFIT_MAX);

  private readonly isGeneral = computed(() => this.container().scope === 'general');
  private readonly own = injectWardrobeTier(() => this.container());
  private readonly general = injectWardrobeTier(() => (this.isGeneral() ? null : GENERAL_CONTAINER));
  private readonly ownItems = computed(() => liveSorted(this.own.items()));
  private readonly generalItems = computed(() => (this.isGeneral() ? [] : liveSorted(this.general.items())));

  protected readonly offered = computed(() =>
    [
      { label: this.isGeneral() ? 'Quilltap General' : 'This shelf', items: this.ownItems() },
      { label: 'Quilltap General', items: this.generalItems() },
    ].filter((shelf) => shelf.items.length > 0),
  );
  /** The outfit as it is shown: a known piece by its title, anything else as typed. */
  protected readonly pieces = computed(() => {
    const titles = new Map([...this.ownItems(), ...this.generalItems()].map((item) => [item.id, item.title]));
    return this.value().map((ref) => ({ ref, label: titles.get(ref) ?? ref }));
  });

  protected pick(picker: HTMLSelectElement): void {
    const id = picker.value;
    // The select always rests on its prompt.
    picker.value = '';
    if (id) this.changed.emit(addOutfitRef(this.value(), id));
  }

  protected addTyped(): void {
    this.changed.emit(addOutfitRef(this.value(), this.typed()));
    this.typed.set('');
  }

  protected removeAt(index: number): void {
    this.changed.emit(this.value().filter((_, i) => i !== index));
  }
}
