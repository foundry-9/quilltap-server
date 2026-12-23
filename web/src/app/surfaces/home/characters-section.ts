import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  inject,
  input,
  signal,
  viewChild,
} from '@angular/core';

import type { HomepageCharacter } from '@/lib/services/home-data.types';
import { DEFAULT_COLUMNS, measureWallColumns, wallLayout } from '@/lib/ui/home/character-wall';

import { QuickHideState } from '../../data/quick-hide';
import { Icon } from '../../ui/icon';
import { CharacterCard } from './character-card';

/**
 * The company: a wall of portraits, favourites first and then the most
 * called-upon, two rows deep. The width decides how many fit; the last place
 * goes to a tile for everyone else. The port of `CharactersSection`
 * (`components/homepage/CharactersSection.tsx`); the wall's arithmetic is
 * `lib/ui/home/character-wall.ts`, shared with React.
 */
@Component({
  selector: 'qt-home-characters',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CharacterCard, Icon],
  host: { class: 'contents' },
  template: `
    <section class="qt-homepage-section" data-section="characters">
      <div class="qt-homepage-section-header">
        <h2 class="qt-homepage-section-title">The Company</h2>
        <a href="/aurora" class="qt-homepage-section-link">View all &rarr;</a>
      </div>
      <div #wall class="qt-homepage-section-content">
        @if (visible().length === 0) {
          <div class="qt-homepage-empty">
            <p class="qt-card-subtitle">No one has been engaged as yet.</p>
            <a href="/aurora" class="text-sm qt-text-brand hover:underline">Make a character&rsquo;s acquaintance</a>
          </div>
        } @else {
          <div class="qt-characters-grid">
            @for (character of shown(); track character.id; let index = $index) {
              <qt-home-character
                [character]="character"
                [align]="index % columns() >= columns() / 2 ? 'end' : 'start'"
                [placement]="rowOf(index) < layout().lastRow ? 'above' : 'below'"
              />
            }
            @if (layout().overflowing) {
              <a href="/aurora" class="qt-character-card" data-kind="all">
                <span class="qt-character-card-more">
                  <qt-icon name="characters" class="w-6 h-6" />
                </span>
                <span class="qt-character-card-name">
                  @if (nothingHidden()) {All {{ total() }}} @else {Everyone}
                </span>
              </a>
            }
          </div>
        }
      </div>
    </section>
  `,
})
export class CharactersSection {
  readonly characters = input.required<HomepageCharacter[]>();
  /** How many characters there are in all, shown ones included. */
  readonly total = input.required<number>();

  private readonly quickHide = inject(QuickHideState, { optional: true });
  private readonly wall = viewChild.required<ElementRef<HTMLElement>>('wall');

  /** How many tiles sit side by side at this width. */
  protected readonly columns = signal(DEFAULT_COLUMNS);
  protected readonly visible = computed(() =>
    this.characters().filter((character) => !this.quickHide?.shouldHideByIds(character.tags ?? [])),
  );
  /** With quick-hide concealing someone, a head count would give them away. */
  protected readonly nothingHidden = computed(() => this.visible().length === this.characters().length);
  protected readonly layout = computed(() =>
    wallLayout(this.columns(), this.visible().length, this.total() - this.characters().length),
  );
  protected readonly shown = computed(() => this.visible().slice(0, this.layout().shownCount));

  constructor() {
    const destroyRef = inject(DestroyRef);
    afterNextRender(() => {
      const wall = this.wall().nativeElement;
      const measure = () => {
        const next = measureWallColumns(wall);
        if (next !== null) this.columns.set(next);
      };
      measure();
      // jsdom has no ResizeObserver.
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(measure);
      observer.observe(wall);
      destroyRef.onDestroy(() => observer.disconnect());
    });
  }

  protected rowOf(index: number): number {
    return Math.floor(index / this.columns());
  }
}
