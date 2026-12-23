import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { CharacterListRow } from '@/lib/api/contract/responses/characters';
import { getAvatarClasses } from '@/lib/avatar-styles';
import { characterAvatarSrc } from '@/lib/characters/avatar-src';
import { processTemplate } from '@/lib/templates/processor';

import { injectAvatarDisplay } from '../../ui/avatar-display';
import { Icon } from '../../ui/icon';
import { ProviderModelBadge } from '../../ui/provider-model-badge';

/** The switches on a card, each the name of the action that turns it. */
export type CharacterSwitch = 'favorite' | 'toggle-carina' | 'toggle-controlled-by';

/** The model behind a character's default connection profile. */
export interface CardProfile {
  provider: string;
  modelName: string;
}

/**
 * One character on the Aurora shelf: the port of the card `AuroraView` draws
 * (`app/aurora/AuroraView.tsx`). The name, Chat and a press anywhere on the
 * card but its other controls open the character in place of the shelf. The
 * first two are links all the same, marked so the workspace's interceptor
 * leaves them to the card.
 */
@Component({
  selector: 'qt-character-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, ProviderModelBadge],
  host: { class: 'contents' },
  template: `
    @let one = character();
    <!-- A pointer's shortcut to what the card's own link does from the keyboard, as in React. -->
    <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events, @angular-eslint/template/interactive-supports-focus -->
    <div
      class="qt-entity-card character-card cursor-pointer hover:qt-border-primary/50 transition-colors"
      (click)="onCardClick($event)"
    >
      <div class="flex items-start justify-between mb-4">
        <div class="flex items-center flex-grow gap-4">
          @if (avatarSrc(); as source) {
            <img [src]="source" [alt]="one.name" width="48" height="48" [class]="avatarClasses().imageClass" />
          } @else {
            <div [class]="avatarClasses().wrapperClass" [style.aspect-ratio]="avatarStyle() === 'RECTANGULAR' ? '4/5' : null">
              <span [class]="avatarClasses().fallbackClass">{{ initial() }}</span>
            </div>
          }
          <div class="flex-grow">
            <h2 class="qt-heading-3 qt-text flex items-center gap-2">
              <a [href]="'/aurora/' + one.id" data-workspace-in-place="" (click)="$event.preventDefault(); opened.emit()">{{ one.name }}</a>
              @if (one.archivedAt) {
                <span
                  class="qt-badge inline-flex items-center rounded-full border qt-border-default qt-bg-muted px-2 py-0.5 text-xs font-medium qt-text-secondary"
                  [title]="'Resting in the archive since ' + archivedOn()"
                  >Archived</span
                >
              }
            </h2>
            @if (one.title) {
              <p class="qt-text-small">{{ one.title }}</p>
            }
            <p class="qt-text-small">{{ one._count.chats }} chat{{ one._count.chats !== 1 ? 's' : '' }}</p>
            @if (profile(); as model) {
              <qt-provider-model-badge [provider]="model.provider" [modelName]="model.modelName" size="sm" />
            }
          </div>
        </div>
        @if (!one.archivedAt) {
          <div class="flex items-center gap-1 ml-2">
            <button
              type="button"
              class="text-2xl qt-text-favorite transition-transform hover:scale-110 inline-flex items-center justify-center min-w-6 min-h-6"
              [title]="one.isFavorite ? 'Remove from favorites' : 'Add to favorites'"
              [attr.aria-label]="'Favorite ' + one.name"
              [attr.aria-pressed]="!!one.isFavorite"
              (click)="switched.emit('favorite')"
            >
              <span aria-hidden="true">{{ one.isFavorite ? '⭐' : '☆' }}</span>
            </button>
            <button
              type="button"
              class="transition hover:scale-110"
              [class]="one.canBeCarina ? 'qt-text-favorite' : 'qt-text-secondary'"
              [title]="one.canBeCarina ? 'Disable Carina answers (@-queries)' : 'Enable Carina answers (@-queries)'"
              [attr.aria-label]="'Carina answers (@-queries) for ' + one.name"
              [attr.aria-pressed]="!!one.canBeCarina"
              (click)="switched.emit('toggle-carina')"
            >
              <qt-icon name="monitor" class="w-6 h-6" />
            </button>
            <button
              type="button"
              class="transition hover:scale-110"
              [class]="one.controlledBy === 'user' ? 'qt-text-favorite' : 'qt-text-secondary'"
              [title]="one.controlledBy === 'user' ? 'Switch to LLM control' : 'Play this character yourself'"
              [attr.aria-label]="'You play ' + one.name"
              [attr.aria-pressed]="one.controlledBy === 'user'"
              (click)="switched.emit('toggle-controlled-by')"
            >
              <qt-icon name="user" class="w-6 h-6" />
            </button>
          </div>
        }
      </div>

      <p class="line-clamp-3 qt-text-small">{{ description() }}</p>

      <div class="qt-entity-card-actions character-card-actions">
        @if (one.archivedAt) {
          <span
            class="inline-flex flex-1 items-center justify-center gap-2 rounded-lg border qt-border-default qt-bg-muted/50 px-4 py-2 text-sm qt-text-secondary"
            title="An archived character neither chats nor exports; open their page to rehydrate them."
            >Resting in the archive</span
          >
        } @else {
          <a
            [href]="'/aurora/' + one.id + '?action=chat'"
            data-workspace-in-place=""
            (click)="$event.preventDefault(); chatAsked.emit()"
            class="character-card__action character-card__action--chat inline-flex flex-1 items-center justify-center gap-2 rounded-lg qt-bg-success px-4 py-2 text-sm font-semibold qt-text-on-success qt-shadow-sm transition hover:qt-bg-success/90"
            title="Start a chat with this character"
          >
            <qt-icon name="chat" class="w-5 h-5" />
            Chat
          </a>
          <a
            [href]="exportUrl()"
            class="character-card__action inline-flex items-center justify-center gap-2 rounded-lg border qt-border-default qt-bg-muted/80 px-3 py-2 text-sm qt-text-primary qt-shadow-sm transition hover:qt-bg-muted"
            title="Export character data"
            [attr.aria-label]="'Export ' + one.name"
          >
            <qt-icon name="download" class="w-5 h-5" />
          </a>
        }
        <button
          type="button"
          class="character-card__action qt-button-secondary qt-shadow-sm hover:qt-text-destructive"
          title="Delete this character"
          [attr.aria-label]="'Delete ' + one.name"
          (click)="deleteAsked.emit()"
        >
          <qt-icon name="trash" class="w-5 h-5" />
        </button>
      </div>
    </div>
  `,
})
export class CharacterCard {
  readonly character = input.required<CharacterListRow>();
  /** The character's default model, when its profile is known. */
  readonly profile = input<CardProfile | null>(null);

  /** The name was pressed, or the card anywhere but on its controls. */
  readonly opened = output<void>();
  /** Chat was pressed: open the character, and New Chat over it. */
  readonly chatAsked = output<void>();
  readonly switched = output<CharacterSwitch>();
  readonly deleteAsked = output<void>();

  protected readonly avatarStyle = injectAvatarDisplay().style;
  protected readonly avatarClasses = computed(() => getAvatarClasses(this.avatarStyle(), 'md'));
  protected readonly avatarSrc = computed(() => characterAvatarSrc(this.character()));
  protected readonly initial = computed(() => this.character().name.charAt(0).toUpperCase());
  protected readonly archivedOn = computed(() => new Date(this.character().archivedAt ?? '').toLocaleDateString());
  protected readonly exportUrl = computed(() => `/api/v1/characters/${this.character().id}?action=export&format=json`);
  protected readonly description = computed(() => {
    const { name, description, controlledBy, defaultPartnerName } = this.character();
    return processTemplate(description || '', {
      char: name,
      user: controlledBy === 'user' ? name : defaultPartnerName || 'User',
    });
  });

  protected onCardClick(event: MouseEvent): void {
    if ((event.target as HTMLElement).closest('button, a')) return;
    this.opened.emit();
  }
}
