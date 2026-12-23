import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { WardrobeVantage } from '@/lib/pascal/wardrobe-vantage.types';
import type { CustomToolDestinations } from '@/lib/pascal/workbench.types';
import {
  BROWSING_WORDS,
  NONE_VALUE,
  decodeWardrobeVantage,
  encodeWardrobeVantage,
  wardrobeVantageName,
  wardrobeVantageOrigin,
  type VantageBrowsing,
} from '@/lib/ui/custom-tools/vantage';
import {
  GENERAL_CONTAINER,
  GENERAL_WARDROBE_NAME,
  encodeWardrobeContainer,
  wardrobeReachLabel,
} from '@/lib/wardrobe/wardrobe-container';

import { takenChoice } from '../../ui/taken-choice';

/**
 * Whose wardrobe (or inventory) the Workbench is looking at: a character, or
 * one shared store, and a line saying what that means for a file any
 * character may one day roll. The port of `WardrobeVantageSelect`.
 */
@Component({
  selector: 'qt-wardrobe-vantage-select',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block space-y-1 text-sm' },
  template: `
    <label class="flex items-center gap-2 flex-wrap">
      <span>Browsing @if (name(); as whose) {<strong>{{ vantage().kind === 'character' ? whose + '’s' : whose }}</strong>} {{ words().store }}</span>
      <select
        #select
        class="qt-select qt-select-sm"
        [attr.aria-label]="'Whose ' + words().store + ' to browse'"
        (change)="changed.emit(decode(takenChoice(select, chosen())))"
      >
        <option [value]="none" [selected]="chosen() === none">— choose —</option>
        @for (group of groups(); track group.label) {
          <optgroup [label]="group.label">
            @for (option of group.options; track option.value) {
              <option [value]="option.value" [selected]="option.value === chosen()">{{ option.label }}</option>
            }
          </optgroup>
        }
      </select>
    </label>
    <p class="text-xs qt-text-secondary">
      @switch (vantage().kind) {
        @case ('character') {
          What {{ name() }} can reach: {{ name() }}’s own {{ words().store }}, the {{ words().stores }} of {{ name() }}’s groups, and {{ general }}. Another character rolling this tool sees their own.
          @if (homeProjectName(); as project) {
            This tool lives in {{ project }}’s store; {{ words().things }} from {{ project }}’s {{ words().store }} will also be in reach when it runs there.
          }
        }
        @case ('container') {Every one of the {{ words().things }} here, and who can reach them: {{ reach() }}.}
        @default {Choose whose {{ words().store }} to browse before picking {{ words().things }}.}
      }
    </p>
  `,
})
export class WardrobeVantageSelect {
  readonly vantage = input.required<WardrobeVantage>();
  readonly destinations = input<CustomToolDestinations>();
  /** The project whose store the file lives in: a character's reach here leaves it out, and a run there does not. */
  readonly homeProjectName = input<string | null>(null);
  /** What is being browsed, for the wording. */
  readonly browsing = input<VantageBrowsing>('wardrobe');
  readonly changed = output<WardrobeVantage>();

  protected readonly takenChoice = takenChoice;
  protected readonly decode = decodeWardrobeVantage;
  protected readonly none = NONE_VALUE;
  protected readonly general = GENERAL_WARDROBE_NAME;
  protected readonly words = computed(() => BROWSING_WORDS[this.browsing()]);
  protected readonly chosen = computed(() => encodeWardrobeVantage(this.vantage()));
  protected readonly name = computed(() => wardrobeVantageName(this.vantage(), this.destinations()));
  protected readonly reach = computed(() => wardrobeReachLabel(wardrobeVantageOrigin(this.vantage(), this.destinations())));
  protected readonly groups = computed(() => {
    const { characters = [], projects = [], groups = [] } = this.destinations() ?? {};
    const shared = [
      { value: encodeWardrobeContainer(GENERAL_CONTAINER), label: GENERAL_WARDROBE_NAME },
      ...projects.map((p) => ({ value: encodeWardrobeContainer({ scope: 'project', id: p.projectId }), label: `Project · ${p.projectName}` })),
      ...groups.map((g) => ({ value: encodeWardrobeContainer({ scope: 'group', id: g.groupId }), label: `Group · ${g.groupName}` })),
    ];
    return [
      { label: 'Characters', options: characters.map((c) => ({ value: `char:${c.characterId}`, label: c.characterName })) },
      { label: this.words().shared, options: shared },
    ].filter((group) => group.options.length > 0);
  });
}
