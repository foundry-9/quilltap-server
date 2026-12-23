import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';

import type { CharacterListRow } from '@/lib/api/contract/responses/characters';
import { rosterCandidates, visibleRoster, type Project } from '@/lib/projects/project-page';

import { injectCharactersList } from '../../../data/characters-list';
import { Autofocus } from '../../../ui/autofocus';
import { Avatar } from '../../../ui/avatar';
import { CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon } from '../../../ui/collapsible-card';
import { Icon } from '../../../ui/icon';
import { HIDES_BY_TAGS } from '../../../ui/quick-hide-rule';

const NO_CHARACTERS: CharacterListRow[] = [];

/**
 * A project's roster: the port of `CharactersCard`
 * (`app/prospero/[id]/components/CharactersCard.tsx`).
 *
 * The roster decides which characters may use their tools on the project's
 * files, its wardrobe and its Inventory shelf (`lib/projects/roster-access.ts`),
 * not who may chat in the project. With *Allow Any Character* off it is kept
 * by hand here: added from the picker, removed on each card. Nobody is added
 * on their own.
 */
@Component({
  selector: 'qt-project-characters-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Autofocus, Avatar, CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon, Icon],
  host: { class: 'contents' },
  template: `
    @let anyone = project().allowAnyCharacter;
    <qt-collapsible-card title="Characters" [description]="description()" [open]="expanded()" (openChange)="toggled.emit()">
      <qt-icon qtCollapsibleCardIcon name="characters" class="w-5 h-5 qt-text-primary" />
      <ng-template qtCollapsibleCardBody>
        <div class="flex items-center justify-between gap-3 px-4 py-3 qt-bg-muted">
          <div>
            <h4 class="qt-label qt-text">Allow Any Character</h4>
            <p class="qt-text-xs qt-text-secondary">
              {{
                anyone
                  ? 'Every character may use the project files, the shared wardrobe and the project’s Inventory shelf.'
                  : 'Only roster characters may use the project files, the shared wardrobe and the project’s Inventory shelf.'
              }}
            </p>
          </div>
          <button
            type="button"
            class="relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors"
            [class]="anyone ? 'qt-bg-primary' : 'qt-toggle-off'"
            role="switch"
            [attr.aria-checked]="anyone"
            aria-label="Allow Any Character"
            (click)="allowAnyToggled.emit()"
          >
            <span
              class="inline-block h-4 w-4 transform rounded-full qt-bg-toggle-knob transition-transform"
              [class]="anyone ? 'translate-x-6' : 'translate-x-1'"
            ></span>
          </button>
        </div>

        @if (anyone) {
          <div class="p-4 text-center qt-text-secondary">
            <p class="qt-text-small">
              Any character in a project chat may read and edit its files and borrow from its wardrobe. Turn this off to
              choose who may.
            </p>
          </div>
        } @else {
          <div class="px-3 pt-3">
            @if (!picking()) {
              <button
                type="button"
                class="qt-button qt-button-secondary qt-button-sm w-full"
                (click)="picking.set(true)"
              >
                Add character
              </button>
            } @else {
              <div class="rounded-lg qt-border qt-bg-surface p-2">
                <div class="flex items-center gap-2">
                  <input
                    #term
                    qtAutofocus
                    type="text"
                    class="qt-input flex-1"
                    placeholder="Search characters…"
                    aria-label="Search characters to add"
                    [value]="search()"
                    (input)="search.set(term.value)"
                  />
                  <button type="button" class="qt-button qt-button-ghost qt-button-sm" (click)="stopPicking()">Done</button>
                </div>
                <div class="mt-2 max-h-56 overflow-y-auto">
                  @if (characters.isLoading()) {
                    <p class="p-2 qt-text-small qt-text-secondary">Loading characters…</p>
                  } @else if (candidates().length === 0) {
                    <p class="p-2 qt-text-small qt-text-secondary">
                      {{ search().trim() ? 'No characters match.' : 'Every character is already on the roster.' }}
                    </p>
                  } @else {
                    <ul>
                      @for (character of candidates(); track character.id) {
                        <li>
                          <button
                            type="button"
                            class="w-full flex items-center gap-2 p-2 rounded-md text-left hover:qt-bg-muted transition-colors disabled:opacity-50"
                            [disabled]="adding() !== null"
                            (click)="addCharacter(character.id)"
                          >
                            <qt-avatar [name]="character.name" [src]="character" size="xs" />
                            <span class="flex-1 min-w-0">
                              <span class="block text-sm qt-text truncate">{{ character.name }}</span>
                              @if (character.title; as title) {
                                <span class="block qt-text-xs qt-text-secondary truncate">{{ title }}</span>
                              }
                            </span>
                            <span class="qt-text-xs qt-text-secondary">{{
                              adding() === character.id ? 'Adding…' : 'Add'
                            }}</span>
                          </button>
                        </li>
                      }
                    </ul>
                  }
                </div>
              </div>
            }
          </div>

          @if (roster().length === 0) {
            <div class="p-4 text-center qt-text-secondary">
              @if (project().characterRoster.length === 0) {
                <p>No characters in the roster yet.</p>
                <p class="qt-text-small mt-1">
                  Until someone is added, no character may use the project files or shared wardrobe.
                </p>
              } @else {
                <p>No visible characters (some may be hidden).</p>
              }
            </div>
          } @else {
            <div class="max-h-80 overflow-y-auto p-3">
              <div class="grid grid-cols-2 gap-2">
                @for (character of roster(); track character.id) {
                  <div
                    class="relative flex flex-col p-3 rounded-lg qt-border qt-bg-surface hover:qt-border-primary hover:qt-shadow-md transition-all group"
                  >
                    <button
                      type="button"
                      class="absolute top-1 right-1 p-1 rounded-full opacity-60 group-hover:opacity-100 focus:opacity-100 qt-text-secondary hover:qt-text-destructive hover:qt-bg-destructive/10 transition-all"
                      title="Remove from roster"
                      [attr.aria-label]="'Remove ' + (character.name || 'character') + ' from roster'"
                      (click)="removed.emit(character.id)"
                    >
                      <qt-icon name="close" class="w-3.5 h-3.5" />
                    </button>
                    <a
                      [href]="'/aurora/' + character.id"
                      class="flex flex-col items-center gap-2 hover:opacity-80 transition-opacity"
                    >
                      <qt-avatar [name]="character.name || 'Unknown'" [src]="character" size="md" />
                      <div class="text-center w-full">
                        <h4 class="text-sm font-semibold qt-text truncate px-1">{{ character.name || 'Unknown Character' }}</h4>
                        <p class="qt-text-xs qt-text-secondary">
                          {{ character.chatCount || 0 }} chat{{ character.chatCount !== 1 ? 's' : '' }}
                        </p>
                      </div>
                    </a>
                  </div>
                }
              </div>
            </div>
          }
        }
      </ng-template>
    </qt-collapsible-card>
  `,
})
export class ProjectCharactersCard {
  readonly project = input.required<Project>();
  /** Puts a character on the roster, having said how it went; the picker waits for it. */
  readonly add = input.required<(characterId: string) => Promise<void>>();
  readonly expanded = input(false);
  readonly toggled = output<void>();
  readonly allowAnyToggled = output<void>();
  readonly removed = output<string>();

  private readonly hidesByTags = inject(HIDES_BY_TAGS);
  protected readonly picking = signal(false);
  protected readonly search = signal('');
  protected readonly adding = signal<string | null>(null);

  protected readonly roster = computed(() => visibleRoster(this.project().characterRoster, this.hidesByTags));
  protected readonly description = computed(() => {
    const count = this.roster().length;
    return this.project().allowAnyCharacter
      ? 'Open to every character'
      : `${count} character${count !== 1 ? 's' : ''} in roster`;
  });

  /** Every character not archived, read only while the picker is open. */
  protected readonly characters = injectCharactersList<CharacterListRow>(undefined, () => ({
    enabled: this.expanded() && !this.project().allowAnyCharacter && this.picking(),
  }));
  protected readonly candidates = computed(() =>
    rosterCandidates(
      this.characters.data() ?? NO_CHARACTERS,
      this.project().characterRoster,
      this.search(),
      this.hidesByTags,
    ),
  );

  protected stopPicking(): void {
    this.picking.set(false);
    this.search.set('');
  }

  protected async addCharacter(id: string): Promise<void> {
    this.adding.set(id);
    try {
      await this.add()(id);
    } finally {
      this.adding.set(null);
    }
  }
}
