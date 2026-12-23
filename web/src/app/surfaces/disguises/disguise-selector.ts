import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal, untracked } from '@angular/core';

import { disguiseOriginLabel } from '@/lib/disguises/container';
import type { DisguiseSelection, DisguiseSelectionMode } from '@/lib/schemas/disguise.types';
import {
  arrivalClashes,
  arrivesAsBadge,
  choiceKey,
  disguiseSelectionsOf,
  untouchedChoice,
  type DisguiseSelectorCharacter,
  type PreviousDisguises,
  type RowChoice,
} from '@/lib/ui/disguises/arrives-as';
import { disguisePortraitUrl } from '@/lib/ui/disguises/preview';
import { groupDisguisesByShelf, type ReachableDisguise } from '@/lib/ui/disguises/reach';

import { Icon } from '../../ui/icon';
import { DisguisePortrait, DisguisePreview } from './disguise-preview';
import { injectReachablePools } from './wearing-data';

/**
 * One arriving character's row of "Arrives as": how it arrives, folded; and
 * unfolded, as themself, as before, or in a disguise within reach, with "The
 * company knows who it is". The port of `CharacterDisguiseRow`
 * (`components/disguises/disguise-selector.tsx`).
 */
@Component({
  selector: 'qt-disguise-selector-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DisguisePortrait, DisguisePreview, Icon],
  // A block, not `contents`: the block above spaces its direct children.
  host: { class: 'block' },
  template: `
    <div class="qt-disguise-selector-row" [attr.data-testid]="'disguise-selector-row-' + character().id">
      <button
        type="button"
        class="qt-disguise-selector-header"
        (click)="expanded.set(!expanded())"
        [attr.aria-expanded]="expanded()"
        [disabled]="disabled()"
      >
        <span class="text-sm font-medium qt-text-primary">{{ character().name }}</span>
        <span class="flex items-center gap-2">
          <span class="qt-text-xs" data-testid="disguise-selector-badge">{{ badge() }}</span>
          <qt-icon name="chevron-down" class="w-4 h-4 qt-text-secondary transition-transform" [class.rotate-180]="expanded()" />
        </span>
      </button>
      @if (clash()) {
        <p class="qt-hint qt-text-warning" role="alert" data-testid="disguise-selector-clash">{{ clash() }}</p>
      }

      @if (expanded()) {
        <div class="mt-3 space-y-2" role="radiogroup" [attr.aria-label]="'How ' + character().name + ' arrives'">
          <label class="qt-choice-label">
            <input
              type="radio"
              [name]="radioName()"
              class="qt-radio"
              [checked]="choice().mode === 'none'"
              (change)="changed.emit({ mode: 'none', key: null, inOnIt: false })"
              [disabled]="disabled()"
            />As themself</label>
          @if (previous(); as before) {
            <label class="qt-choice-label">
              <input
                type="radio"
                [name]="radioName()"
                class="qt-radio"
                [checked]="choice().mode === 'previous_chat'"
                (change)="changed.emit({ mode: 'previous_chat', key: null, inOnIt: choice().inOnIt })"
                [disabled]="disabled()"
              />
              <qt-disguise-portrait [url]="before.portraitUrl" [size]="24" [name]="before.name" />As before: {{ before.name }}</label>
          }

          @if (loading()) {
            <p class="qt-text-xs">Rummaging through the dressing room…</p>
          } @else {
            @for (shelf of shelves(); track shelf.key) {
              <div role="group" [attr.aria-label]="shelf.label">
                <div class="qt-disguise-dialog-shelf-heading">{{ shelf.label }}</div>
                @for (one of shelf.disguises; track one.key) {
                  <label class="qt-disguise-choice">
                    <input
                      type="radio"
                      [name]="radioName()"
                      class="qt-radio"
                      [checked]="choice().mode === 'chosen' && choice().key === one.key"
                      (change)="changed.emit({ mode: 'chosen', key: one.key, inOnIt: choice().inOnIt })"
                      [disabled]="disabled()"
                    />
                    <qt-disguise-portrait [url]="one.portrait" [size]="24" [name]="one.name" />
                    <span class="min-w-0 flex-1 truncate">{{ one.name }}</span>
                  </label>
                }
              </div>
            }
          }

          @if (chosen(); as disguise) {
            <qt-disguise-preview [disguise]="disguise" />
          }

          @if (choice().mode !== 'none') {
            <label [attr.for]="inOnItId()" class="qt-choice-label">
              <input
                [id]="inOnItId()"
                type="checkbox"
                class="qt-checkbox"
                [checked]="choice().inOnIt"
                (change)="changed.emit({ mode: choice().mode, key: choice().key, inOnIt: $any($event.target).checked })"
                [disabled]="disabled()"
              />The company knows who it is</label>
          }
        </div>
      }
    </div>`,
})
export class DisguiseSelectorRow {
  readonly character = input.required<DisguiseSelectorCharacter>();
  readonly disguises = input.required<readonly ReachableDisguise[]>();
  readonly loading = input.required<boolean>();
  readonly previous = input.required<PreviousDisguises[string] | null>();
  readonly choice = input.required<RowChoice>();
  /** Why the room will refuse this row's disguise, if it will. */
  readonly clash = input<string | null>(null);
  readonly disabled = input(false);

  readonly changed = output<RowChoice>();

  protected readonly expanded = signal(false);
  protected readonly radioName = computed(() => `disguise-mode-${this.character().id}`);
  protected readonly inOnItId = computed(() => `disguise-in-on-it-${this.character().id}`);
  protected readonly shelves = computed(() =>
    groupDisguisesByShelf(this.disguises()).map((shelf) => ({
      key: shelf.key,
      label: disguiseOriginLabel(shelf.origin) ?? shelf.origin.name,
      disguises: shelf.disguises.map((disguise) => ({
        key: choiceKey(disguise),
        name: disguise.name,
        portrait: disguisePortraitUrl(disguise.imageFileId),
      })),
    })),
  );
  protected readonly chosen = computed(() => {
    const { mode, key } = this.choice();
    return mode === 'chosen' ? (this.disguises().find((disguise) => choiceKey(disguise) === key) ?? null) : null;
  });
  protected readonly badge = computed(() =>
    arrivesAsBadge(this.choice().mode, this.chosen()?.name ?? null, this.previous()?.name ?? null),
  );
}

/**
 * "Arrives as": one row per arriving character, directly under Starting
 * Outfit in New Chat, Add Character and Merge From. The port of
 * `DisguiseSelector` (`components/disguises/disguise-selector.tsx`).
 *
 * Each row opens on the server's mode (`defaultModes`): as themself, or, for a
 * continuation, a merge or a returning seat, as before, in the disguise the
 * source chat has them in now (`previousDisguises`). It reports only the rows
 * the operator changed, so the server applies its own rule to the rest: once
 * when it is drawn (an empty list) and then whenever the selections change.
 *
 * A row is hidden for a character with no reachable disguise and no previous
 * one; the block is hidden when every row is.
 *
 * @example
 * <qt-disguise-selector
 *   [characters]="cast()"
 *   [projectId]="projectId()"
 *   [defaultModes]="defaults()?.disguiseModes"
 *   [previousDisguises]="defaults()?.previousDisguises"
 *   [disabled]="creating()"
 *   (selectionsChanged)="setDisguiseSelections($event)"
 * />
 */
@Component({
  selector: 'qt-disguise-selector',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DisguiseSelectorRow],
  // A box of its own, so a parent that spaces its children spaces this one, and none at all while there is no row.
  host: { '[class]': "rows().length > 0 ? 'block' : 'hidden'" },
  template: `
    @if (rows().length > 0) {
      <div class="space-y-2" data-testid="disguise-selector">
        <span class="mb-2 qt-label block">Arrives as</span>
        @for (row of rows(); track row.character.id) {
          <qt-disguise-selector-row
            [character]="row.character"
            [disguises]="row.disguises"
            [loading]="row.loading"
            [previous]="row.previous"
            [choice]="row.choice"
            [clash]="clashes().get(row.character.id) ?? null"
            [disabled]="disabled()"
            (changed)="choose(row.character.id, $event)"
          />
        }
      </div>
    }
  `,
})
export class DisguiseSelector {
  /** The arriving characters. */
  readonly characters = input.required<readonly DisguiseSelectorCharacter[]>();
  /** characterId → the mode the server gives that seat untouched (`disguiseModes`). */
  readonly defaultModes = input<Record<string, DisguiseSelectionMode> | null>();
  /** characterId → the disguise "as before" means. */
  readonly previousDisguises = input<PreviousDisguises | null>();
  readonly disabled = input(false);
  /** The project the chat will belong to (its shelf is reachable). */
  readonly projectId = input<string | null>(null);
  /** An existing chat (Add Character, Merge From): its project is resolved server-side. */
  readonly chatId = input<string | null>(null);

  /** The rows the operator changed (an untouched row is absent). */
  readonly selectionsChanged = output<DisguiseSelection[]>();

  /** Only the rows the operator changed. */
  private readonly touched = signal<ReadonlyMap<string, RowChoice>>(new Map());

  // Every character's pool, read once each (shared with the Salon's dialog).
  private readonly pools = injectReachablePools(
    () => this.characters().map((character) => character.id),
    () => ({ projectId: this.projectId(), chatId: this.chatId() }),
  );

  private readonly seats = computed(() => {
    const pools = this.pools();
    const touched = this.touched();
    return this.characters().map((character, index) => {
      const pool = pools[index]?.disguises ?? [];
      const previous = this.previousDisguises()?.[character.id] ?? null;
      return {
        character,
        previous,
        pool,
        disguises: pool.filter((disguise) => !disguise.archivedAt),
        loading: pools[index]?.loading ?? false,
        choice: touched.get(character.id) ?? untouchedChoice(this.defaultModes()?.[character.id], previous !== null),
      };
    });
  });

  // Hidden: no disguise within reach and none to arrive in as before.
  protected readonly rows = computed(() => this.seats().filter((seat) => seat.previous || seat.disguises.length > 0));

  // The choices as they stand, checked as the room will check them.
  protected readonly clashes = computed(() =>
    arrivalClashes(
      this.seats().map(({ character, choice, pool }) => ({
        character,
        chosen: choice.mode === 'chosen' ? (pool.find((disguise) => choiceKey(disguise) === choice.key) ?? null) : null,
      })),
    ),
  );

  // Compared by what it says: the parent hears of a change only when the
  // selections themselves change, not when a pool is read again.
  private readonly selections = computed(
    () => {
      const pools = this.pools();
      return disguiseSelectionsOf(this.characters(), this.touched(), (index) => pools[index]?.disguises ?? []);
    },
    { equal: (a, b) => JSON.stringify(a) === JSON.stringify(b) },
  );

  constructor() {
    effect(() => {
      const selections = this.selections();
      untracked(() => this.selectionsChanged.emit(selections));
    });
  }

  protected choose(characterId: string, choice: RowChoice): void {
    this.touched.update((touched) => new Map(touched).set(characterId, choice));
  }
}
