import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  computed,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  viewChild,
} from '@angular/core';

import type { DocumentStore, Group, GroupForm } from '@/lib/groups/group-page';
import { PROMPT_FIELD_HINTS } from '@/lib/ui/prompt-fields/field-hints';

import { injectOwnerStoreLinks } from '../../../data/owner-store-links';
import { RichEditor } from '../../../editor/rich-editor';
import { GlyphEditor, type GlyphEditorChange } from '../../../ui/glyph-editor';
import { Icon } from '../../../ui/icon';
import { PromptFieldLabel } from '../../../ui/prompt-field-label';
import { NotPortedNotice } from '../../../workspace/doors';
import { HistoryCard } from '../../salon-keeping/history-card';
import { injectGroupDetail } from './group-detail-data';
import { GroupLinkedStoresCard } from './group-linked-stores-card';
import { GroupMembersCard } from './group-members-card';
import { injectGroupMembers } from './group-members-data';
import { GroupScenariosCard } from './group-scenarios-card';

let nextGroupDetailId = 0;
/** How long the editor rests before the draft takes its Markdown: React's bridge waits the same. */
const EDITOR_REST_MS = 16;

/**
 * A group's page: its form, saved with a button, and the cards for what
 * belongs to it. The port of `GroupDetailView`
 * (`app/aurora/groups/[id]/GroupDetailView.tsx`), drawn in place in the Aurora
 * tab. The parent makes a new one for each group, so no draft is carried from
 * one to the next.
 *
 * One piece of the page is another lane's and is not drawn yet
 * (`web/port/L10/divergences.md`): the instructions field's toolbar (L8). The Group State button says its editor (L6) is not ported.
 */
@Component({
  selector: 'qt-group-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [GlyphEditor, GroupLinkedStoresCard, GroupMembersCard, GroupScenariosCard, HistoryCard, Icon, PromptFieldLabel, RichEditor],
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
          <button type="button" class="qt-text-primary hover:qt-text-brand/80" (click)="closed.emit()">Back to groups</button>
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
            (click)="closed.emit()"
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
            <div
              class="rounded-lg border qt-border-default qt-bg-card qt-shadow-sm overflow-clip focus-within:outline-none focus-within:ring-2 focus-within:ring-ring"
              role="group"
              aria-label="Group instructions"
            >
              <div class="qt-doc-editor-with-gutter">
                <div class="flex-1">
                  <div class="relative">
                    <qt-rich-editor
                      ariaLabel="Group instructions"
                      minHeight="14rem"
                      lineHeight="1.6"
                      [value]="instructionsAtLoad() ?? ''"
                      (changed)="onInstructionsEdited()"
                    />
                  </div>
                </div>
              </div>
            </div>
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
              (click)="notPorted.say('The state editor')"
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
    }
  `,
})
export class GroupDetail {
  readonly groupId = input.required<string>();
  /** The person asked to go back to the shelf. */
  readonly closed = output<void>();

  protected readonly id = `qt-group-detail-${++nextGroupDetailId}`;
  protected readonly instructionsHint = PROMPT_FIELD_HINTS.groupInstructions;
  protected readonly notPorted = inject(NotPortedNotice);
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
   * text from then on, as React's does; the draft follows it.
   */
  protected readonly instructionsAtLoad = linkedSignal<Group | null, string | null>({
    source: this.detail.group,
    computation: (group, previous) => previous?.value ?? (group ? (group.instructions ?? '') : null),
  });

  private readonly editor = viewChild(RichEditor);
  private editorTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.stopEditorTimer());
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

  protected onInstructionsEdited(): void {
    this.stopEditorTimer();
    this.editorTimer = setTimeout(() => this.takeInstructions(), EDITOR_REST_MS);
  }

  protected async save(event: Event): Promise<void> {
    event.preventDefault();
    // An edit still resting goes with this save.
    if (this.editorTimer !== null) this.takeInstructions();
    await this.detail.save();
  }

  private takeInstructions(): void {
    this.stopEditorTimer();
    const editor = this.editor();
    if (editor) this.edit({ instructions: editor.getMarkdown() });
  }

  private stopEditorTimer(): void {
    if (this.editorTimer !== null) clearTimeout(this.editorTimer);
    this.editorTimer = null;
  }
}
