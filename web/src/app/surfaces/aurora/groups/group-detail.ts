import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
} from '@angular/core';

import type { DocumentStore, Group, GroupForm } from '@/lib/groups/group-page';
import { PROMPT_FIELD_HINTS } from '@/lib/ui/prompt-fields/field-hints';

import { injectOwnerStoreLinks } from '../../../data/owner-store-links';
import { DialogService } from '../../../ui/dialog.service';
import { GlyphEditor, type GlyphEditorChange } from '../../../ui/glyph-editor';
import { Icon } from '../../../ui/icon';
import { MarkdownField } from '../../../ui/markdown-field';
import { PromptFieldLabel } from '../../../ui/prompt-field-label';
import { tabCloseGuard } from '../../../workspace/workspace-tab';
import { HistoryCard } from '../../salon-keeping/history-card';
import { StateEditor } from '../../salon-tools/state-editor';
import { injectGroupDetail } from './group-detail-data';
import { GroupLinkedStoresCard } from './group-linked-stores-card';
import { GroupMembersCard } from './group-members-card';
import { injectGroupMembers } from './group-members-data';
import { GroupScenariosCard } from './group-scenarios-card';

let nextGroupDetailId = 0;

/**
 * A group's page: its form, saved with a button, and the cards for what belongs
 * to it. Drawn in place in the Aurora tab. The parent makes a new one for each
 * group, so no draft is carried from one to the next, and asks {@link GroupDetail.mayLeave}
 * before it puts one group's page in place of another's.
 */
@Component({
  selector: 'qt-group-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GlyphEditor, GroupLinkedStoresCard, GroupMembersCard, GroupScenariosCard, HistoryCard, Icon, MarkdownField, PromptFieldLabel, StateEditor],
  host: { class: 'contents' },
  template: `
    @if (detail.loading()) {
      <div class="flex min-h-screen items-center justify-center">
        <p class="text-lg qt-text">Loading group...</p>
      </div>
    } @else if (failure(); as message) {
      <div class="flex min-h-screen items-center justify-center">
        <div class="text-center">
          <p class="text-lg qt-text-destructive mb-4">Error: {{ message }}</p>
          <button type="button" class="qt-text-primary hover:qt-text-brand/80" (click)="leave()">Back to groups</button>
        </div>
      </div>
    } @else {
      @let form = detail.form.value();
      <div class="qt-page-container qt-text">
        <div class="flex items-center gap-3 mb-6">
          <button
            type="button"
            class="inline-flex items-center justify-center rounded-lg border qt-border-default qt-bg-muted/70 p-2 qt-shadow-sm transition hover:qt-bg-muted"
            title="Go back"
            aria-label="Go back"
            (click)="leave()"
          >
            <qt-icon name="chevron-left" class="w-5 h-5" />
          </button>
          <h1 class="qt-page-title">Edit Group</h1>
        </div>

        <form class="max-w-2xl space-y-6" (submit)="save($event)">
          <div>
            <label [attr.for]="id + '-name'" class="block text-sm font-medium qt-text mb-2">Group Name *</label>
            <input
              #name
              [id]="id + '-name'"
              type="text"
              class="w-full px-4 py-2 rounded-lg border qt-border-default bg-transparent qt-text text-sm"
              required
              [value]="form.name"
              (input)="edit({ name: name.value })"
            />
          </div>

          <div>
            <label [attr.for]="id + '-description'" class="block text-sm font-medium qt-text mb-2">Description</label>
            <textarea
              #description
              [id]="id + '-description'"
              rows="3"
              class="w-full px-4 py-2 rounded-lg border qt-border-default bg-transparent qt-text text-sm resize-none"
              placeholder="Optional description of this group"
              [value]="form.description"
              (input)="edit({ description: description.value })"
            ></textarea>
          </div>

          <!-- The group's standing prompt. -->
          <div>
            <qt-prompt-field-label [hint]="instructionsHint" optional />
            <qt-markdown-field
              ariaLabel="Group instructions"
              minHeight="14rem"
              [value]="instructionsAtLoad() ?? ''"
              (changed)="edit({ instructions: $event })"
            />
          </div>

          <div>
            <label [attr.for]="id + '-color'" class="block text-sm font-medium qt-text mb-2">Color</label>
            <div class="flex items-center gap-3">
              <input
                #swatch
                [id]="id + '-color'"
                type="color"
                class="w-12 h-10 rounded-lg cursor-pointer"
                [value]="form.color || '#808080'"
                (input)="edit({ color: swatch.value })"
              />
              <input
                #hex
                type="text"
                class="flex-1 px-4 py-2 rounded-lg border qt-border-default bg-transparent qt-text text-sm"
                aria-label="Group color (hex value)"
                placeholder="#000000"
                [value]="form.color"
                (input)="edit({ color: hex.value })"
              />
            </div>
          </div>

          <!-- An emoji, and an SVG drawn in its place wherever a picture can be. -->
          <div>
            <div class="block text-sm font-medium qt-text mb-2">Icon</div>
            <qt-glyph-editor
              [emoji]="form.icon"
              [svg]="form.iconSvg"
              [svgError]="detail.svgError()"
              emojiPlaceholder="e.g., 👥 or 🎭"
              (changed)="editGlyph($event)"
            />
          </div>

          <div class="flex gap-2">
            <button
              type="submit"
              class="qt-button qt-button-primary inline-flex items-center rounded-lg px-6 py-2 font-semibold qt-shadow-sm disabled:cursor-not-allowed disabled:opacity-60"
              [disabled]="detail.saving()"
            >
              {{ detail.saving() ? 'Saving...' : 'Save Changes' }}
            </button>
            <button
              type="button"
              class="qt-button qt-button-secondary inline-flex items-center rounded-lg px-6 py-2 font-semibold qt-shadow-sm"
              (click)="editingState.set(true)"
            >
              Group State
            </button>
          </div>
        </form>

        <div class="mt-12 space-y-6">
          <qt-group-members-card
            [members]="members.members()"
            [allCharacters]="members.allCharacters()"
            [add]="members.addMember"
            [remove]="members.removeMember"
            [(expanded)]="membersExpanded"
          />
          <qt-group-linked-stores-card
            [linkedStores]="stores.linkedStores()"
            [allStores]="stores.allStores()"
            [link]="stores.linkStore"
            [unlink]="stores.unlinkStore"
            [(expanded)]="storesExpanded"
          />
          <!-- The margin is its own: the card above has no box to carry the gap. -->
          <qt-group-scenarios-card class="mt-6" [groupId]="groupId()" [(expanded)]="scenariosExpanded" />
          <div>
            <qt-history-card
              ownerKind="group"
              [ownerId]="groupId()"
              [ownerName]="detail.group()?.name ?? ''"
              [expanded]="historyExpanded()"
              (toggled)="historyExpanded.set(!historyExpanded())"
            />
          </div>
        </div>
      </div>
      @if (editingState()) {
        <qt-state-editor entityType="group" [entityId]="groupId()" [entityName]="detail.group()?.name" (closed)="editingState.set(false)" />
      }
    }
  `,
})
export class GroupDetail {
  readonly groupId = input.required<string>();
  /** The person asked to go back to the shelf. */
  readonly closed = output<void>();

  private readonly dialogs = inject(DialogService);
  protected readonly id = `qt-group-detail-${++nextGroupDetailId}`;
  protected readonly instructionsHint = PROMPT_FIELD_HINTS.groupInstructions;
  protected readonly editingState = signal(false);
  protected readonly detail = injectGroupDetail(this.groupId);
  protected readonly members = injectGroupMembers(this.groupId);
  protected readonly stores = injectOwnerStoreLinks<DocumentStore>('group', this.groupId);
  protected readonly membersExpanded = signal(false);
  protected readonly storesExpanded = signal(false);
  protected readonly scenariosExpanded = signal(false);
  protected readonly historyExpanded = signal(false);

  protected readonly failure = computed(() => this.detail.error() ?? (this.detail.group() ? null : 'Group not found'));

  /**
   * What the editor starts from: the instructions as first loaded. It owns its
   * text from then on; the draft follows it.
   */
  protected readonly instructionsAtLoad = linkedSignal<Group | null, string | null>({
    source: this.detail.group,
    computation: (group, previous) => previous?.value ?? (group ? (group.instructions ?? '') : null),
  });

  /** The question while it stands: whoever else asks to leave shares its answer. */
  private leaving: Promise<boolean> | null = null;

  constructor() {
    tabCloseGuard(() => this.mayLeave());
  }

  /** Whether the page may be left: asked of the person when the form is not saved (#875). */
  async mayLeave(): Promise<boolean> {
    if (!this.detail.form.dirty()) return true;
    this.leaving ??= this.dialogs.confirm({
      body: 'Your alterations to this group have not been saved, and will not survive your departure. Leave all the same?',
      confirmLabel: 'Discard changes',
      cancelLabel: 'Keep editing',
      tone: 'danger',
    }).finally(() => (this.leaving = null));
    return this.leaving;
  }

  protected async leave(): Promise<void> {
    if (await this.mayLeave()) this.closed.emit();
  }

  protected edit(patch: Partial<GroupForm>): void {
    this.detail.form.update((form) => ({ ...form, ...patch }));
  }

  protected editGlyph({ patch }: GlyphEditorChange): void {
    this.edit({
      ...(patch.emoji !== undefined && { icon: patch.emoji }),
      ...(patch.svg !== undefined && { iconSvg: patch.svg }),
    });
  }

  protected async save(event: Event): Promise<void> {
    event.preventDefault();
    await this.detail.save();
  }
}
