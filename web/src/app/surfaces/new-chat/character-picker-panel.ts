import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import { getAvatarClasses } from '@/lib/avatar-styles';
import { characterAvatarSrc } from '@/lib/characters/avatar-src';
import { resolveDefaultSystemPromptId } from '@/lib/characters/default-system-prompt';
import { pickerCharacters, pickerListHeightPx } from '@/lib/ui/new-chat/character-picker';
import type { Character, ConnectionProfile, SelectedCharacter } from '@/lib/ui/new-chat/types';

import { injectAvatarDisplay } from '../../ui/avatar-display';
import { Icon } from '../../ui/icon';
import { ProviderModelBadge } from '../../ui/provider-model-badge';
import { SubpromptPicker } from '../character/subprompts/subprompt-picker';
import { ChatModeCard } from './chat-mode-card';
import { NewChatStore } from './new-chat-store';

let nextId = 0;

/**
 * The New Chat dialog's cast picker: the roster with its search on the left
 * and the mode card beneath it, the chosen cast with each seat's profile and
 * prompt on the right. The port of `CharacterPickerPanel`
 * (`components/new-chat/CharacterPickerPanel.tsx`).
 *
 * React can focus the search box on mount for a page that no longer exists
 * (`/salon/new` is the dialog now), so that choice is not here.
 */
@Component({
  selector: 'qt-character-picker-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ChatModeCard, Icon, NgTemplateOutlet, ProviderModelBadge, SubpromptPicker],
  host: { class: 'new-chat-character-picker grid grid-cols-1 gap-6 lg:grid-cols-2 items-stretch' },
  template: `
    <ng-template #avatar let-character>
      @if (avatarSrc(character); as src) {
        <img [src]="src" [alt]="character.name" [class]="avatarClasses().imageClass" />
      } @else {
        <div [class]="avatarClasses().wrapperClass" [style.aspect-ratio]="style() === 'RECTANGULAR' ? '4/5' : null">
          <span [class]="avatarClasses().fallbackClass">{{ initialOf(character) }}</span>
        </div>
      }
    </ng-template>

    <div class="flex flex-col gap-6">
      <div class="flex flex-col rounded-xl border qt-border-default qt-bg-card p-6">
        <h2 class="mb-4 qt-section-title">Select Characters</h2>
        <div class="mb-4 flex-shrink-0">
          <input
            #search
            type="text"
            placeholder="Search characters..."
            aria-label="Search characters"
            [value]="searchQuery()"
            class="w-full rounded-lg border qt-border-default qt-bg-default px-4 py-2 qt-text placeholder:qt-text-secondary focus:outline-none focus:ring-2 qt-focus-ring"
            (input)="searchQuery.set(search.value)"
          />
        </div>
        <div class="space-y-2 overflow-y-auto" [style.height.px]="listHeight()">
          @for (character of filtered(); track character.id) {
            <button
              type="button"
              [disabled]="store.creating()"
              class="w-full flex items-center gap-3 rounded-lg border p-3 transition"
              [class]="
                selectedIds().has(character.id)
                  ? 'qt-border-primary qt-bg-primary/10'
                  : 'qt-border-default qt-bg-card hover:qt-border-primary/50 hover:qt-bg-muted/50'
              "
              (click)="store.toggleCharacter(character)"
            >
              <ng-container [ngTemplateOutlet]="avatar" [ngTemplateOutletContext]="{ $implicit: character }" />
              <div class="flex-1 text-left">
                <div class="qt-text-primary">{{ character.name }}</div>
                @if (character.title) {
                  <div class="qt-text-small">{{ character.title }}</div>
                }
              </div>
              <div
                class="flex h-6 w-6 items-center justify-center rounded-full border-2"
                [class]="
                  selectedIds().has(character.id)
                    ? 'qt-border-primary qt-bg-primary qt-text-on-primary'
                    : 'border-muted-foreground'
                "
              >
                @if (selectedIds().has(character.id)) {
                  <qt-icon name="check" class="h-4 w-4" />
                }
              </div>
            </button>
          } @empty {
            <div class="py-8 text-center qt-text-small">
              {{ searchQuery() ? 'No characters match your search' : 'No characters available' }}
            </div>
          }
        </div>
      </div>
      <qt-chat-mode-card />
    </div>

    <div class="rounded-xl border qt-border-default qt-bg-card p-6">
      <h2 class="mb-4 qt-section-title">Selected Characters ({{ store.selectedCharacters().length }})</h2>
      @if (store.selectedCharacters().length === 0) {
        <div class="py-8 text-center qt-text-small">Click on characters to add them to the chat</div>
      } @else {
        <div class="space-y-4">
          @for (sc of store.selectedCharacters(); track sc.character.id) {
            <div class="border qt-border-default rounded-lg p-4 qt-bg-muted/30">
              <div class="flex items-start gap-3">
                <ng-container [ngTemplateOutlet]="avatar" [ngTemplateOutletContext]="{ $implicit: sc.character }" />
                <div class="flex-1">
                  <!-- No "speaks first" mark: the opener is drawn by talkativeness, not list order. -->
                  <div class="flex items-center gap-2">
                    <span class="qt-text-primary">{{ sc.character.name }}</span>
                  </div>
                  @if (sc.character.title) {
                    <div class="qt-text-small">{{ sc.character.title }}</div>
                  }
                  @if (sc.controlledBy === 'user') {
                    <p class="mt-2 qt-text-xs qt-text-muted" data-testid="new-chat-played-seat">You play this character.</p>
                  } @else {
                    <div class="mt-3">
                      <label [attr.for]="id + '-profile-' + sc.character.id" class="mb-1 block text-xs font-medium qt-text-xs">Connection Profile</label>
                      <select
                        #profile
                        [id]="id + '-profile-' + sc.character.id"
                        [disabled]="store.creating()"
                        class="w-full rounded-lg border qt-border-default qt-bg-default px-3 py-1.5 text-sm qt-text focus:outline-none focus:ring-2 qt-focus-ring"
                        (change)="store.setConnectionProfile(sc.character.id, profile.value)"
                      >
                        <option value="" [selected]="!sc.connectionProfileId">Select profile...</option>
                        @for (row of store.profiles(); track row.id) {
                          <option [value]="row.id" [selected]="row.id === sc.connectionProfileId">{{ row.name }}{{ row.modelName ? ' (' + row.modelName + ')' : '' }}</option>
                        }
                      </select>
                      @if (profileOf(sc); as chosen) {
                        @if (chosen.provider) {
                          <div class="mt-1">
                            <qt-provider-model-badge [provider]="chosen.provider" [modelName]="chosen.modelName" size="sm" />
                          </div>
                        }
                      }
                    </div>
                    @if (sc.character.systemPrompts?.length) {
                      <div class="mt-2">
                        <label [attr.for]="id + '-prompt-' + sc.character.id" class="mb-1 block text-xs font-medium qt-text-xs">System Prompt</label>
                        <select
                          #prompt
                          [id]="id + '-prompt-' + sc.character.id"
                          [disabled]="store.creating()"
                          class="w-full rounded-lg border qt-border-default qt-bg-default px-3 py-1.5 text-sm qt-text focus:outline-none focus:ring-2 qt-focus-ring"
                          (change)="store.setSystemPrompt(sc.character.id, prompt.value || null)"
                        >
                          <option value="" [selected]="!sc.selectedSystemPromptId">Use Default</option>
                          @for (row of sc.character.systemPrompts; track row.id) {
                            <option [value]="row.id" [selected]="row.id === sc.selectedSystemPromptId">{{ row.name }}{{ row.id === defaultPromptId(sc.character) ? ' (Default)' : '' }}</option>
                          }
                        </select>
                      </div>
                    }
                    <div class="mt-2">
                      <qt-subprompt-picker
                        [characterId]="sc.character.id"
                        [characterName]="sc.character.name"
                        [selectedIds]="sc.selectedSubpromptIds ?? []"
                        [disabled]="store.creating()"
                        (changed)="store.setSubprompts(sc.character.id, $event)"
                      />
                    </div>
                  }
                </div>
                <button
                  type="button"
                  [disabled]="store.creating()"
                  class="rounded p-1 qt-text-secondary hover:qt-bg-destructive/10 hover:qt-text-destructive"
                  title="Remove character"
                  aria-label="Remove character"
                  (click)="store.removeCharacter(sc.character.id)"
                >
                  <qt-icon name="close" class="h-5 w-5" />
                </button>
              </div>
            </div>
          }
        </div>
      }
    </div>
  `,
})
export class CharacterPickerPanel {
  protected readonly store = inject(NewChatStore);
  protected readonly id = `qt-cast-${++nextId}`;
  protected readonly searchQuery = signal('');

  protected readonly style = injectAvatarDisplay().style;
  protected readonly avatarClasses = computed(() => getAvatarClasses(this.style(), 'sm'));

  protected readonly selectedIds = computed(() => new Set(this.store.selectedCharacters().map((sc) => sc.character.id)));
  protected readonly filtered = computed(() => pickerCharacters(this.store.characters(), this.searchQuery()));
  protected readonly listHeight = computed(() =>
    pickerListHeightPx(this.store.characters(), this.store.selectedCharacters().length),
  );

  protected avatarSrc(character: Character): string | null {
    return characterAvatarSrc(character);
  }

  protected initialOf(character: Character): string {
    return character.name.charAt(0).toUpperCase();
  }

  protected profileOf(sc: SelectedCharacter): ConnectionProfile | undefined {
    return this.store.profiles().find((p) => p.id === sc.connectionProfileId);
  }

  protected defaultPromptId(character: Character): string | null | undefined {
    return resolveDefaultSystemPromptId(character);
  }
}
