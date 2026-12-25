import { ChangeDetectionStrategy, Component, computed, effect, input, output, signal, untracked } from '@angular/core';

import {
  EMPTY_EQUIPPED_SLOTS,
  WARDROBE_SLOT_META,
  WARDROBE_SLOT_TYPES,
  allEquippedItemIds,
  type OutfitSelectionMode,
} from '@/lib/schemas/wardrobe.types';
import type { OutfitSelection, PreviousOutfitSummary } from '@/lib/ui/wardrobe/outfit-selection';
import { buildDefaultOutfit, buildDefaultOutfitWithCredit } from '@/lib/wardrobe/default-outfit';
import { appendWornBundleIds } from '@/lib/wardrobe/staged-live-outfits';

import { Icon } from '../../ui/icon';
import { composerHandlers } from './composer-handlers';
import { OutfitComposer } from './outfit-composer';
import { PronounAwareToggle } from './pronoun-aware-toggle';
import { injectCharacterWardrobe, injectPronounGuidanceFilter } from './wardrobe-data';

export type { OutfitSelection, PreviousOutfitSummary } from '@/lib/ui/wardrobe/outfit-selection';

export interface OutfitSelectorCharacter {
  id: string;
  name: string;
  /** Played by the operator: not offered "Let character choose", since this *is* the choosing. */
  isUserControlled?: boolean;
}

/** The chosen mode, on a folded seat's header. */
const MODE_SUMMARY: Record<OutfitSelectionMode, string> = {
  default: 'Defaults',
  manual: 'Composed',
  llm_choose: 'Dress Themselves',
  none: 'Undressed',
  previous_chat: 'Same as Last',
};

const MODE_CHOICES: { value: OutfitSelectionMode; label: string; description: string }[] = [
  {
    value: 'previous_chat',
    label: 'Same as last conversation',
    description: 'Carry forward whatever they were wearing at the end of the source chat',
  },
  { value: 'default', label: 'Use defaults', description: 'Items marked default in their wardrobe.' },
  { value: 'manual', label: 'Compose outfit', description: 'Pick the starting outfit slot by slot.' },
  {
    value: 'llm_choose',
    label: 'Let character choose',
    description: 'The character picks clothes, and what to carry, based on the scenario.',
  },
  { value: 'none', label: 'Start undressed', description: 'Character will start undressed.' },
];

/** One seat's starting outfit. */
@Component({
  selector: 'qt-character-outfit-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, OutfitComposer, PronounAwareToggle],
  host: { class: 'block rounded-lg border qt-border-default qt-bg-muted/20 p-3' },
  template: `
    @if (showHeader()) {
      <button
        type="button"
        (click)="expanded.set(!expanded())"
        class="flex w-full items-center justify-between text-left cursor-pointer"
        [disabled]="disabled()"
      >
        <span class="text-sm font-medium qt-text-primary">{{ character().name }}</span>
        <span class="flex items-center gap-2">
          <span class="text-xs qt-text-secondary">{{ summary() }}</span>
          <qt-icon name="chevron-down" class="w-4 h-4 qt-text-secondary transition-transform" [class.rotate-180]="expanded()" />
        </span>
      </button>
    }

    @if (expanded() || !showHeader()) {
      <div [class.mt-3]="showHeader()">
        <div class="space-y-1.5">
          @for (choice of choices(); track choice.value) {
            <label class="flex items-start gap-2 rounded px-2 py-1.5 text-sm transition cursor-pointer hover:qt-bg-muted/40">
              <input
                type="radio"
                [name]="'outfit-mode-' + character().id"
                [value]="choice.value"
                [checked]="mode() === choice.value"
                (change)="changeMode(choice.value)"
                [disabled]="disabled()"
                class="qt-radio mt-0.5"
              />
              <div class="flex-1 min-w-0">
                <span class="qt-text-primary">{{ choice.label }}</span>
                <span class="ml-1.5 text-xs qt-text-secondary italic">{{ choice.description }}</span>
              </div>
            </label>
          }
        </div>

        @if (mode() === 'manual') {
          <div class="mt-3 pl-6">
            @if (wardrobe.loading() || reachable.loading()) {
              <p class="text-xs qt-text-secondary">Loading wardrobe…</p>
            } @else {
              <div class="flex items-center justify-end gap-3 mb-2">
                <qt-pronoun-aware-toggle [filter]="pronounFilter" [items]="wardrobe.items()" />
                <button
                  type="button"
                  (click)="clearAll()"
                  [disabled]="disabled()"
                  class="qt-button-ghost qt-button-sm"
                  title="Empty every slot and start from scratch"
                >Clear all</button>
              </div>
              <qt-outfit-composer
                [items]="wardrobe.items()"
                [pickableItems]="pickable()"
                [slots]="slots()"
                [handlers]="handlers"
              />
            }
          </div>
        }

        @if (mode() === 'none') {
          <div class="mt-2 ml-6 rounded border qt-border-warning/50 qt-bg-warning/10 px-2 py-1.5 text-xs qt-text-warning">Character will start undressed</div>
        }

        @if (mode() === 'previous_chat' && previousPreview()) {
          <div class="mt-2 ml-6 rounded border qt-border-default qt-bg-muted/40 px-2 py-1.5 text-xs qt-text-secondary">{{ previousPreview() }}</div>
        }
      </div>
    }
  `,
})
export class CharacterOutfitSection {
  readonly character = input.required<OutfitSelectorCharacter>();
  readonly selection = input.required<OutfitSelection>();
  /** The operator has changed this seat; only then is it sent. */
  readonly touched = input.required<boolean>();
  readonly disabled = input(false);
  /** Name the seat, and fold it (a cast of more than one). */
  readonly showHeader = input.required<boolean>();
  /** Offer "Same as last conversation". */
  readonly showPreviousChat = input(false);
  /** What this character wore at the end of the source chat. */
  readonly previousSlots = input<PreviousOutfitSummary[string] | null>(null);
  readonly projectId = input<string | null | undefined>(null);
  readonly chatId = input<string | null | undefined>(null);

  readonly changed = output<OutfitSelection>();

  protected readonly expanded = signal(false);

  // A seat the server would dress in its defaults, but whose wardrobe has none
  // to use, is shown on Compose outfit, opened so the empty slots are seen.
  // Display only: the mode is not sent until something is changed, and
  // defaults with nothing marked dress the seat as an empty composer would.
  private readonly mayShowAsCompose = computed(() => !this.touched() && this.selection().mode === 'default');
  private readonly wardrobeOf = computed(() =>
    this.selection().mode === 'manual' || this.mayShowAsCompose() ? this.character().id : null,
  );
  // Without the archived garments: this composes an opening outfit, and a
  // retired one must not audition.
  protected readonly wardrobe = injectCharacterWardrobe(this.wardrobeOf, () => ({
    projectId: this.projectId(),
    chatId: this.chatId(),
  }));
  // With them, never to be offered: a default outfit's pieces must be found to
  // be known as archived, and left off as the server leaves them off.
  protected readonly reachable = injectCharacterWardrobe(this.wardrobeOf, () => ({
    projectId: this.projectId(),
    chatId: this.chatId(),
    includeArchived: true,
  }));
  private readonly showsAsCompose = computed(
    () =>
      this.mayShowAsCompose() &&
      this.wardrobe.fetched() &&
      this.reachable.fetched() &&
      allEquippedItemIds(buildDefaultOutfit(this.wardrobe.items(), this.reachable.items())).length === 0,
  );
  protected readonly mode = computed(() => (this.showsAsCompose() ? 'manual' : this.selection().mode));
  protected readonly summary = computed(() => MODE_SUMMARY[this.mode()]);
  protected readonly choices = computed(() =>
    MODE_CHOICES.filter(
      ({ value }) =>
        (value !== 'previous_chat' || this.showPreviousChat()) &&
        (value !== 'llm_choose' || !this.character().isUserControlled),
    ),
  );

  // The pickers are pronoun-aware; the defaults seeded stay as they are.
  protected readonly pronounFilter = injectPronounGuidanceFilter(() =>
    this.mode() === 'manual' ? this.character().id : null,
  );
  protected readonly pickable = computed(() => this.pronounFilter.offer(this.wardrobe.items()));
  protected readonly slots = computed(() => this.selection().slots ?? EMPTY_EQUIPPED_SLOTS);

  protected readonly handlers = composerHandlers({
    itemsById: computed(() => new Map(this.wardrobe.items().map((item) => [item.id, item]))),
    apply: (gesture) => {
      const { wornBundleIds } = this.selection();
      this.changed.emit({
        characterId: this.character().id,
        mode: 'manual',
        slots: gesture.mutate(this.slots()),
        // An outfit put on carries its id beside its pieces, for the wear ledger.
        wornBundleIds:
          gesture.wornBundleIds.length > 0 ? appendWornBundleIds(wornBundleIds, gesture.wornBundleIds) : wornBundleIds,
      });
    },
  });

  protected readonly previousPreview = computed(() => {
    const previous = this.previousSlots();
    if (!previous) return null;
    const worn = WARDROBE_SLOT_TYPES.filter((slot) => (previous[slot] ?? []).length > 0);
    if (worn.length === 0) return 'Nothing equipped at the end of the source chat — defaults will be used.';
    return worn
      .map((slot) => `${WARDROBE_SLOT_META[slot].label}: ${(previous[slot] ?? []).map((item) => item.title).join(', ')}`)
      .join(' · ');
  });

  constructor() {
    // Open the seat once, when it first shows as Compose outfit.
    let opened = false;
    effect(() => {
      if (!this.showsAsCompose() || opened) return;
      opened = true;
      this.expanded.set(true);
    });

    // Choosing Compose outfit seeds the slots from the wardrobe's defaults,
    // once; every later change is the operator's.
    let seeded = false;
    effect(() => {
      const { mode, slots } = this.selection();
      const items = this.wardrobe.items();
      const reachable = this.reachable.items();
      if (seeded || !this.touched() || mode !== 'manual' || items.length === 0 || !this.reachable.fetched()) return;
      seeded = true;
      if (slots && allEquippedItemIds(slots).length > 0) return;
      const defaults = buildDefaultOutfitWithCredit(items, reachable);
      untracked(() =>
        this.changed.emit({
          characterId: this.character().id,
          mode: 'manual',
          slots: defaults.slots,
          wornBundleIds: defaults.wornBundles.map((bundle) => bundle.id),
        }),
      );
    });
  }

  protected changeMode(mode: OutfitSelectionMode): void {
    const { slots, wornBundleIds } = this.selection();
    const composed = mode === 'manual';
    this.changed.emit({
      characterId: this.character().id,
      mode,
      slots: composed ? (slots ?? { ...EMPTY_EQUIPPED_SLOTS }) : undefined,
      wornBundleIds: composed ? wornBundleIds : undefined,
    });
  }

  protected clearAll(): void {
    this.changed.emit({ characterId: this.character().id, mode: 'manual', slots: { ...EMPTY_EQUIPPED_SLOTS } });
  }
}

/**
 * The outfit each seat starts in, for the cast of a new chat, a joining
 * character or a merge.
 *
 * Each seat opens on the server's mode (`defaultModes`) and only the seats
 * the operator changed are reported: an untouched one is left out, so the
 * server applies its own rule. *Compose outfit* opens the same composer the
 * wardrobe dialog uses, seeded from the character's defaults.
 *
 * @example
 * <qt-outfit-selector [characters]="cast()" [defaultModes]="defaults()?.outfitModes" (selectionsChanged)="store.setOutfitSelections($event)" />
 */
@Component({
  selector: 'qt-outfit-selector',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CharacterOutfitSection],
  host: { class: 'block' },
  template: `
    @if (characters().length > 0) {
      <div class="space-y-2">
        <span class="block mb-2 qt-label">Starting Outfit</span>
        @for (seat of seats(); track seat.character.id) {
          <qt-character-outfit-section
            [character]="seat.character"
            [selection]="seat.selection"
            [touched]="seat.touched"
            [disabled]="disabled()"
            [showHeader]="characters().length > 1"
            [showPreviousChat]="!!sourceChatId()"
            [previousSlots]="previousOutfitSummary()?.[seat.character.id] ?? null"
            [projectId]="projectId()"
            [chatId]="chatId()"
            (changed)="change($event)"
          />
        }
      </div>
    }
  `,
})
export class OutfitSelector {
  readonly characters = input.required<readonly OutfitSelectorCharacter[]>();
  /**
   * The mode the server gives each seat untouched (the casting defaults'
   * `outfitModes`). A seat missing here shows the previous chat's outfit when
   * there is a source chat, else defaults.
   */
  readonly defaultModes = input<Record<string, OutfitSelectionMode> | null>();
  readonly disabled = input(false);
  /** A continuation: offer "Same as last conversation". */
  readonly sourceChatId = input<string | null>();
  readonly previousOutfitSummary = input<PreviousOutfitSummary | null>();
  /** Project the new chat will belong to: its wardrobe joins the pickers. */
  readonly projectId = input<string | null>();
  /** The chat a character is joining: its project is found from it. */
  readonly chatId = input<string | null>();

  /** The seats the operator has changed. */
  readonly selectionsChanged = output<OutfitSelection[]>();

  private readonly choices = signal<ReadonlyMap<string, OutfitSelection>>(new Map());
  protected readonly seats = computed(() =>
    this.characters().map((character) => {
      const choice = this.choices().get(character.id);
      const mode = this.defaultModes()?.[character.id] ?? (this.sourceChatId() ? 'previous_chat' : 'default');
      return { character, touched: !!choice, selection: choice ?? { characterId: character.id, mode } };
    }),
  );

  constructor() {
    // A character who leaves the cast takes their choice with them.
    effect(() => {
      const cast = new Set(this.characters().map((character) => character.id));
      const chosen = [...this.choices().values()].filter((choice) => cast.has(choice.characterId));
      untracked(() => this.selectionsChanged.emit(chosen));
    });
  }

  protected change(selection: OutfitSelection): void {
    this.choices.update((choices) => new Map(choices).set(selection.characterId, selection));
  }
}
