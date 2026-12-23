import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { ParsedSpeaker, SpeakerMapping } from '@/lib/sillytavern/multi-char-parser';

/** A character a speaker can be mapped to. */
export interface MappableCharacter {
  id: string;
  name: string;
  title?: string | null;
}

export interface MappableProfile {
  id: string;
  name: string;
}

/** One speaker's change of mapping. */
export interface MappingChange {
  index: number;
  change: Partial<SpeakerMapping>;
}

let nextMapperId = 0;

/**
 * Who each speaker of an imported chat becomes: a character there already, a
 * new one, or nobody. The port of `SpeakerMapper`
 * (`components/import/speaker-mapper.tsx`).
 */
@Component({
  selector: 'qt-speaker-mapper',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet],
  host: { class: 'block space-y-6' },
  template: `
    <ng-template #profileOptions let-chosen>
      <option value="" [selected]="!chosen">Use default profile</option>
      @for (profile of profiles(); track profile.id) {
        <option [value]="profile.id" [selected]="profile.id === chosen">{{ profile.name }}</option>
      }
    </ng-template>

    <div class="qt-bg-muted rounded-lg p-4">
      <label [attr.for]="id + '-default-profile'" class="qt-label mb-2">Default Connection Profile</label>
      <p class="qt-text-xs mb-2">This profile will be used for any characters that don&apos;t have a specific profile assigned.</p>
      <select #defaultProfile [id]="id + '-default-profile'" class="qt-select" (change)="defaultProfilePicked.emit(defaultProfile.value)">
        <option value="" [selected]="!defaultProfileId()">Select a profile</option>
        @for (profile of profiles(); track profile.id) {
          <option [value]="profile.id" [selected]="profile.id === defaultProfileId()">{{ profile.name }}</option>
        }
      </select>
    </div>

    @for (group of groups(); track group.title) {
      <div>
        <h4 class="text-sm qt-text-primary mb-3">{{ group.title }}</h4>
        <div class="space-y-3">
          @for (row of group.rows; track row.index) {
            <div class="border qt-border-default rounded-lg p-4 qt-bg-muted">
              <div class="flex items-center gap-2 mb-3">
                <span
                  class="inline-flex items-center px-2 py-1 rounded qt-text-label-xs"
                  [class]="row.speaker.isUser ? 'qt-bg-success/10 qt-text-success' : 'qt-bg-primary/10 qt-text-brand'"
                >{{ row.speaker.isUser ? 'User' : 'AI' }}</span>
                <span class="qt-text-primary">&ldquo;{{ row.speaker.name }}&rdquo;</span>
                <span class="qt-text-small">({{ row.speaker.messageCount }} message{{ row.speaker.messageCount !== 1 ? 's' : '' }})</span>
              </div>

              <div class="space-y-3">
                <label class="flex items-start gap-2">
                  <input
                    type="radio"
                    class="mt-1"
                    [name]="id + '-mapping-' + row.index"
                    [checked]="row.mapping.mappingType === 'existing_character'"
                    (change)="useExisting(row.index, row.speaker)"
                  />
                  <div class="flex-1">
                    <span class="text-sm qt-text">Map to existing character</span>
                    @if (row.mapping.mappingType === 'existing_character') {
                      <select
                        #character
                        class="mt-1 qt-select"
                        [attr.aria-label]="'Character for ' + row.speaker.name"
                        (change)="chooseCharacter(row.index, character.value)"
                      >
                        <option value="" [selected]="!row.mapping.entityId">Select a character</option>
                        @for (one of characters(); track one.id) {
                          <option [value]="one.id" [selected]="one.id === row.mapping.entityId">{{ one.title ? one.name + ' (' + one.title + ')' : one.name }}</option>
                        }
                      </select>
                      @if (!row.speaker.isUser) {
                        <div class="mt-2">
                          <span class="qt-text-xs">Connection Profile (optional override):</span>
                          <select
                            #override
                            class="mt-1 qt-select"
                            [attr.aria-label]="'Connection profile for ' + row.speaker.name"
                            (change)="mapped.emit({ index: row.index, change: { connectionProfileId: override.value || undefined } })"
                          >
                            <ng-container [ngTemplateOutlet]="profileOptions" [ngTemplateOutletContext]="{ $implicit: row.mapping.connectionProfileId }" />
                          </select>
                        </div>
                      }
                    }
                  </div>
                </label>

                <label class="flex items-start gap-2">
                  <input
                    type="radio"
                    class="mt-1"
                    [name]="id + '-mapping-' + row.index"
                    [checked]="row.mapping.mappingType === 'create_character'"
                    (change)="createNew(row.index, row.speaker)"
                  />
                  <div class="flex-1">
                    <span class="text-sm qt-text">Create new character named &ldquo;{{ row.speaker.name }}&rdquo;</span>
                    @if (row.mapping.mappingType === 'create_character' && !row.speaker.isUser) {
                      <div class="mt-2">
                        <span class="qt-text-xs">Connection Profile:</span>
                        <select
                          #assigned
                          class="mt-1 qt-select"
                          [attr.aria-label]="'Connection profile for ' + row.speaker.name"
                          (change)="mapped.emit({ index: row.index, change: { connectionProfileId: assigned.value || undefined } })"
                        >
                          <ng-container [ngTemplateOutlet]="profileOptions" [ngTemplateOutletContext]="{ $implicit: row.mapping.connectionProfileId }" />
                        </select>
                      </div>
                    }
                  </div>
                </label>

                <label class="flex items-start gap-2">
                  <input
                    type="radio"
                    class="mt-1"
                    [name]="id + '-mapping-' + row.index"
                    [checked]="row.mapping.mappingType === 'skip'"
                    (change)="skip(row.index)"
                  />
                  <span class="qt-text-small">Skip (messages from this speaker will be discarded)</span>
                </label>
              </div>
            </div>
          }
        </div>
      </div>
    }

    @if (speakers().length === 0) {
      <div class="text-center py-8 qt-text-secondary">No speakers found in the file</div>
    }
  `,
})
export class SpeakerMapper {
  readonly speakers = input.required<readonly ParsedSpeaker[]>();
  /** One for each speaker, in the same order. */
  readonly mappings = input.required<readonly SpeakerMapping[]>();
  readonly characters = input.required<readonly MappableCharacter[]>();
  readonly profiles = input.required<readonly MappableProfile[]>();
  readonly defaultProfileId = input.required<string>();

  readonly mapped = output<MappingChange>();
  readonly defaultProfilePicked = output<string>();

  protected readonly id = `qt-speaker-mapper-${++nextMapperId}`;

  protected readonly groups = computed(() => {
    const mappings = this.mappings();
    const rows = this.speakers().map((speaker, index) => ({ speaker, index, mapping: mappings[index] }));
    return [
      { title: 'User Speakers', rows: rows.filter((row) => row.speaker.isUser) },
      { title: 'AI Speakers', rows: rows.filter((row) => !row.speaker.isUser) },
    ].filter((group) => group.rows.length > 0);
  });

  protected useExisting(index: number, { isUser }: ParsedSpeaker): void {
    const first = this.characters()[0];
    this.mapped.emit({
      index,
      change: { mappingType: 'existing_character', entityId: first?.id, entityName: first?.name, controlledBy: isUser ? 'user' : 'llm' },
    });
  }

  protected chooseCharacter(index: number, id: string): void {
    this.mapped.emit({ index, change: { entityId: id, entityName: this.characters().find((one) => one.id === id)?.name } });
  }

  protected createNew(index: number, { name, isUser }: ParsedSpeaker): void {
    this.mapped.emit({
      index,
      change: { mappingType: 'create_character', entityId: undefined, entityName: name, controlledBy: isUser ? 'user' : 'llm' },
    });
  }

  protected skip(index: number): void {
    this.mapped.emit({ index, change: { mappingType: 'skip', entityId: undefined, entityName: undefined, connectionProfileId: undefined } });
  }
}
