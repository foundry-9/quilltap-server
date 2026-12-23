import { ChangeDetectionStrategy, Component, ElementRef, booleanAttribute, computed, inject, input, output, signal } from '@angular/core';

import { compareTitles } from '@/lib/utils/title-sort';

import { injectCharactersList } from '../../data/characters-list';
import { clickOutside } from '../../ui/click-outside';
import { Icon } from '../../ui/icon';

/**
 * "Other Characters...": a button that opens a searchable list of every
 * character, to insert one by name. The port of `EntitySearchDropdown` and
 * `useEntitySearch` (`components/chat/EntitySearchDropdown.tsx`,
 * `components/chat/useEntitySearch.ts`), one component here because the list
 * has no other reader.
 */
@Component({
  selector: 'qt-character-search',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'block relative pt-4' },
  template: `
    <button
      type="button"
      class="w-full px-3 py-2 text-sm qt-text qt-bg-muted hover:qt-bg-muted/80 rounded border qt-border-input transition-colors flex items-center justify-between"
      [disabled]="disabled()"
      (click)="isOpen.set(!isOpen())"
    >
      <span>Other Characters...</span>
      <qt-icon name="chevron-down" class="w-4 h-4 transition-transform" [class.rotate-180]="isOpen()" />
    </button>

    @if (isOpen()) {
      <div class="absolute top-full left-0 right-0 mt-1 qt-bg-popover border qt-border-default rounded-lg qt-shadow-lg max-h-64 overflow-hidden flex flex-col z-10">
        <div class="p-2 border-b qt-border-default">
          <input
            #search
            aria-label="Search characters"
            type="text"
            placeholder="Search..."
            class="qt-input"
            [value]="term()"
            (input)="term.set(search.value)"
          />
        </div>
        <div class="overflow-y-auto">
          @for (character of found(); track character.id) {
            <button
              type="button"
              class="w-full px-3 py-2 text-left text-sm qt-hover-accent flex items-center gap-2"
              (click)="choose(character.name)"
            >
              <span class="px-1.5 py-0.5 text-xs rounded qt-bg-accent qt-text-on-accent">C</span>
              <span class="qt-text">{{ character.name }}</span>
            </button>
          } @empty {
            <div class="px-3 py-4 qt-text-small text-center">No matches found</div>
          }
        </div>
      </div>
    }
  `,
})
export class CharacterSearch {
  readonly disabled = input(false, { transform: booleanAttribute });
  /** A character was chosen: its name. */
  readonly chosen = output<string>();

  protected readonly term = signal('');
  protected readonly isOpen = signal(false);
  private readonly characters = injectCharactersList<{ id: string; name: string }>();
  private readonly sorted = computed(() => [...(this.characters.data() ?? [])].sort((a, b) => compareTitles(a.name, b.name)));
  protected readonly found = computed(() => {
    const term = this.term().toLowerCase();
    return this.sorted().filter((character) => character.name.toLowerCase().includes(term));
  });

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    clickOutside({ element: () => host, onClickOutside: () => this.isOpen.set(false), enabled: this.isOpen });
  }

  /** Close the list and forget what was searched for. */
  reset(): void {
    this.isOpen.set(false);
    this.term.set('');
  }

  protected choose(name: string): void {
    this.chosen.emit(name);
    this.reset();
  }
}
