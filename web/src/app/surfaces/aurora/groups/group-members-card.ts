import { ChangeDetectionStrategy, Component, computed, input, model, signal } from '@angular/core';

import { groupMembersDescription, type GroupMember } from '@/lib/groups/group-page';

import { CollapsibleCard, CollapsibleCardIcon } from '../../../ui/collapsible-card';
import { Icon } from '../../../ui/icon';

/**
 * The characters in a group, with add and remove: the port of
 * `GroupMembersCard` (`app/aurora/groups/components/GroupMembersCard.tsx`).
 */
@Component({
  selector: 'qt-group-members-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CollapsibleCard, CollapsibleCardIcon, Icon],
  host: { class: 'contents' },
  template: `
    <qt-collapsible-card title="Members" [description]="description()" [(open)]="expanded">
      <qt-icon qtCollapsibleCardIcon name="users" class="w-5 h-5 qt-text-primary" />

      @if (members().length === 0) {
        <div class="p-4 text-center qt-text-secondary">
          <p>No members yet.</p>
          <p class="qt-text-small mt-1">Add characters to this group.</p>
        </div>
      } @else {
        <div class="max-h-64 overflow-y-auto p-2 space-y-1">
          @for (member of members(); track member.id) {
            <div class="flex items-center justify-between p-3 rounded-lg hover:qt-bg-muted transition-colors">
              <div class="flex-1 min-w-0 flex items-center gap-2">
                <p class="qt-label truncate">{{ member.name }}</p>
                @if (member.archivedAt) {
                  <span
                    class="inline-flex flex-shrink-0 items-center rounded-full border qt-border-default qt-bg-muted px-2 py-0.5 text-xs qt-text-secondary"
                    title="Resting in the archive — still a member, but takes no turns until rehydrated"
                    >Archived</span
                  >
                }
              </div>
              <button
                type="button"
                class="ml-2 flex-shrink-0 p-1.5 rounded hover:qt-text-destructive transition-colors disabled:opacity-50"
                title="Remove member"
                aria-label="Remove member"
                [disabled]="removing() === member.id"
                (click)="removeMember(member.id)"
              >
                <qt-icon name="close" class="w-4 h-4" />
              </button>
            </div>
          }
        </div>
      }

      <div class="p-2 border-t qt-border-default">
        @if (!picking()) {
          <button
            type="button"
            class="w-full qt-button qt-button-primary text-sm"
            [disabled]="available().length === 0"
            [attr.title]="available().length === 0 ? 'All characters are already members' : ''"
            (click)="picking.set(true)"
          >
            Add Member
          </button>
        } @else {
          <div class="space-y-2">
            <select
              #choice
              class="qt-select"
              aria-label="Character to add"
              (change)="selectedId.set(choice.value || null)"
            >
              <option value="" [selected]="!selectedId()">Select a character...</option>
              @for (character of available(); track character.id) {
                <option [value]="character.id" [selected]="selectedId() === character.id">{{ character.name }}</option>
              }
            </select>
            <div class="flex gap-2">
              <button
                type="button"
                class="flex-1 qt-button qt-button-primary text-sm"
                [disabled]="!selectedId() || adding()"
                (click)="addSelected()"
              >
                {{ adding() ? 'Adding...' : 'Add' }}
              </button>
              <button type="button" class="flex-1 qt-button qt-button-secondary text-sm" (click)="stopPicking()">
                Cancel
              </button>
            </div>
          </div>
        }
      </div>
    </qt-collapsible-card>
  `,
})
export class GroupMembersCard {
  readonly members = input.required<GroupMember[]>();
  readonly allCharacters = input.required<GroupMember[]>();
  /** Each resolves whether it worked, having said so itself. */
  readonly add = input.required<(characterId: string) => Promise<boolean>>();
  readonly remove = input.required<(characterId: string) => Promise<boolean>>();
  readonly expanded = model(false);

  protected readonly picking = signal(false);
  protected readonly selectedId = signal<string | null>(null);
  protected readonly adding = signal(false);
  protected readonly removing = signal<string | null>(null);

  protected readonly description = computed(() => groupMembersDescription(this.members()));
  protected readonly available = computed(() => {
    const members = new Set(this.members().map((member) => member.id));
    return this.allCharacters().filter((character) => !members.has(character.id));
  });

  protected stopPicking(): void {
    this.picking.set(false);
    this.selectedId.set(null);
  }

  protected async addSelected(): Promise<void> {
    const id = this.selectedId();
    if (!id) return;
    this.adding.set(true);
    try {
      if (await this.add()(id)) this.stopPicking();
    } finally {
      this.adding.set(false);
    }
  }

  protected async removeMember(id: string): Promise<void> {
    this.removing.set(id);
    try {
      await this.remove()(id);
    } finally {
      this.removing.set(null);
    }
  }
}
