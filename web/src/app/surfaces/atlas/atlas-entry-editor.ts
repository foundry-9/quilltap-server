import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';

import { atlasImagesUrl, type AtlasContainer } from '@/lib/atlas/container';
import { atlasDraftOf, atlasEntryBody, overlapsOnPage, type AtlasEntryDraft } from '@/lib/atlas/entry-draft';
import type { AtlasLoreDraft } from '@/lib/atlas/lore-draft/request-schema';
import { describeAtlasRefusal } from '@/lib/atlas/refusal';
import { AtlasRequestError, atlasRequest } from '@/lib/atlas/request';
import { queryKeys } from '@/lib/query/keys';
import type { AtlasEntryWithOrigin } from '@/lib/schemas/atlas.types';

import { jsonEqual } from '../../data/draft';
import { GlyphEditor, glyphSvgRefusal, type GlyphEditorChange } from '../../ui/glyph-editor';
import { MarkdownField } from '../../ui/markdown-field';
import { Modal, ModalFooter } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';
import { ItemFolderField } from '../item-browser/item-folder-field';
import { ItemPicturesSection, type ItemPicturesSpec } from '../item-browser/item-pictures-section';
import { AtlasAliasInput } from './alias-input';
import { injectAtlasFolders, injectAtlasOverlaps, type AtlasMutations } from './atlas-data';
import { GraphicPromptCount } from './graphic-prompt-count';
import { OverlapNotices } from './overlap-notices';

/** An existing entry's pictures: the shared section, with the Atlas's wording. */
const ATLAS_PICTURES: ItemPicturesSpec = {
  kind: 'atlas',
  imagesKey: (entryId) => queryKeys.atlas.images(entryId),
  imagesUrl: atlasImagesUrl,
  request: atlasRequest,
  refreshKeys: (entryId) => [queryKeys.atlas.images(entryId), queryKeys.atlas.lists],
  describeError: describeAtlasRefusal,
  generatingLabel: 'Sketching…',
  emptyText:
    'No pictures yet. A picture is for you — it shows in the browser and in the chip’s card, and is never shown to a painter. Generate draws from the graphic prompt (or the name, when there is none).',
  viewLabel: (index, name) => `View picture ${index + 1} of ${name} full screen`,
  uploadLabel: (name) => `Upload a picture of ${name}`,
  headingIdPrefix: 'atlas-pictures',
  noteCurrent: true,
};

let nextEditorId = 0;

/**
 * The Atlas entry editor: create or edit one entry.
 *
 * The canonical name; the aliases (a token input); the graphic prompt (what
 * the thing looks like, for the painters) with a live count and a warning,
 * never a refusal, once it runs past the soft limit; the knowledge, in the
 * Markdown editor; *Always on*; the glyph; and the folder. Beneath the terms
 * sit the overlap notices. An existing entry has a Pictures section.
 *
 * A refusal for a name already filed in the tier (`NAME_TAKEN`) is shown
 * under the name, where the remedy is.
 */
@Component({
  selector: 'qt-atlas-entry-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AtlasAliasInput,
    MarkdownField,
    GlyphEditor,
    GraphicPromptCount,
    ItemFolderField,
    ItemPicturesSection,
    Modal,
    ModalFooter,
    OverlapNotices,
  ],
  host: { class: 'contents' },
  template: `
    <qt-modal
      [title]="title()"
      maxWidth="2xl"
      [dirty]="dirty()"
      [busy]="saving()"
      (closed)="closed.emit()"
    >
      <div class="space-y-3">
        <p class="qt-text-xs qt-text-secondary">{{ entry() ? 'Kept in' : 'Will be kept in' }} {{ containerLabel() }}</p>

        <div class="space-y-1">
          <label class="text-sm qt-text" [attr.for]="id + '-name'">Name</label>
          <input
            [id]="id + '-name'"
            type="text"
            class="qt-input qt-input-sm w-full"
            [value]="draft().name"
            placeholder="Convertible"
            [attr.aria-invalid]="nameRefusal() ? 'true' : null"
            [attr.aria-describedby]="nameRefusal() ? id + '-name-error' : null"
            (input)="set('name', $any($event.target).value)"
          />
          @if (nameRefusal(); as refusal) {
            <p [id]="id + '-name-error'" role="alert" class="qt-text-xs qt-text-destructive">{{ refusal }}</p>
          }
        </div>

        <qt-atlas-alias-input
          [fieldId]="id + '-aliases'"
          label="Aliases"
          [aliases]="draft().aliases"
          [name]="draft().name"
          [disabled]="saving()"
          (changed)="set('aliases', $event)"
        />

        @if (notices().length > 0) {
          <qt-atlas-overlap-notices [overlaps]="notices()" />
        }

        <div class="space-y-1">
          <label class="text-sm qt-text" [attr.for]="id + '-graphic-prompt'">Graphic prompt</label>
          <p class="qt-text-xs qt-text-secondary">
            What it looks like, in a sentence or two. Handed to the painters as a reference whenever it may be in the
            picture, and to a character who describes it.
          </p>
          <textarea
            [id]="id + '-graphic-prompt'"
            rows="3"
            class="qt-textarea w-full"
            [value]="draft().graphicPrompt"
            placeholder="A 1930s roadster, cream paintwork, chrome running boards, the hood folded down"
            [attr.aria-describedby]="id + '-prompt-count'"
            (input)="set('graphicPrompt', $any($event.target).value)"
          ></textarea>
          <qt-graphic-prompt-count [countId]="id + '-prompt-count'" [length]="draft().graphicPrompt.length" />
        </div>

        <div class="space-y-1">
          <span class="text-sm qt-text block">Knowledge</span>
          <p class="qt-text-xs qt-text-secondary">
            What is known of it. Told to every character who can reach this entry while it is being spoken of.
          </p>
          <qt-markdown-field
            ariaLabel="Knowledge"
            minHeight="8rem"
            [value]="draft().knowledge"
            [disabled]="saving()"
            (changed)="set('knowledge', $event)"
          />
        </div>

        <label class="flex items-start gap-3 cursor-pointer">
          <input
            type="checkbox"
            [checked]="draft().alwaysOn"
            (change)="set('alwaysOn', $any($event.target).checked)"
            [disabled]="saving()"
            class="qt-checkbox mt-1"
          />
          <span class="flex-1 min-w-0">
            <span class="text-sm qt-text block">Always on</span>
            <span class="qt-text-xs qt-text-secondary block mt-0.5">
              Told to every character who can reach this entry on every turn, spoken of or not, ahead of the entries
              that are named. It draws on the same small allowance, so keep such entries few and brief.
            </span>
          </span>
        </label>

        <div class="space-y-1">
          <span class="text-sm qt-text block">Glyph</span>
          <p class="qt-text-xs qt-text-secondary">
            A small mark for the cramped places — chips and lists — and for a row when the entry has no picture.
            For your eyes only: no character is told of it.
          </p>
          <qt-glyph-editor
            [emoji]="draft().emoji"
            [svg]="draft().svg"
            [svgError]="svgError()"
            [disabled]="saving()"
            emojiPlaceholder="🗺️"
            (changed)="changeGlyph($event)"
          />
        </div>

        <qt-item-folder-field
          [fieldId]="id + '-folder'"
          [folders]="tree.folders()"
          [value]="draft().folder"
          rootLabel="Atlas (top level)"
          placeholder="e.g., Vehicles/Motorcars"
          hint="Where it is filed for your browsing; it never changes who is told of it."
          labelClass="text-sm qt-text block mb-1"
          inputClass="qt-input qt-input-sm w-full"
          selectClass="qt-select qt-select-sm w-full"
          (changed)="set('folder', $event)"
        />

        @if (entry(); as existing) {
          <qt-item-pictures-section [spec]="pictures" [container]="container()" [itemId]="existing.id" [itemTitle]="existing.name" />
        }
      </div>
      <ng-container qtModalFooter>
        <div class="flex items-center justify-end gap-2">
          <button type="button" class="qt-button-secondary qt-button-sm" (click)="closed.emit()" [disabled]="saving()">Cancel</button>
          <button type="button" class="qt-button-primary qt-button-sm" (click)="save()" [disabled]="saving()">{{
            saving() ? 'Saving…' : 'Save'
          }}</button>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class AtlasEntryEditor {
  /** The tier a new entry is created in; an edited one's own tier. */
  readonly container = input.required<AtlasContainer>();
  readonly containerLabel = input.required<string>();
  /** null to create. */
  readonly entry = input.required<AtlasEntryWithOrigin | null>();
  readonly initialFolder = input('');
  /** A new entry's fields, prefilled (the lore wizard's draft). Ignored when editing. */
  readonly initialDraft = input<AtlasLoreDraft>();
  readonly mutations = input.required<Pick<AtlasMutations, 'create' | 'update'>>();

  readonly closed = output<void>();
  readonly saved = output<void>();

  private readonly toasts = inject(ToastService);

  protected readonly id = `qt-atlas-entry-${++nextEditorId}`;
  protected readonly pictures = ATLAS_PICTURES;
  protected readonly title = computed(() => {
    const entry = this.entry();
    return entry ? `Edit ${entry.name}` : 'New Atlas entry';
  });

  // The entry is the one the editor was opened with, never a query's, so a
  // refetch cannot reach what is being typed.
  private readonly opening = computed<AtlasEntryDraft>(() =>
    atlasDraftOf(this.entry(), this.initialFolder(), this.entry() ? undefined : this.initialDraft()),
  );
  protected readonly draft = linkedSignal<AtlasEntryDraft>(() => this.opening());
  /** What closing would lose; a draft handed over by the lore wizard is filed nowhere yet, touched or not. */
  protected readonly dirty = computed(
    () => (!this.entry() && this.initialDraft() !== undefined) || !jsonEqual(this.draft(), this.opening()),
  );
  protected readonly saving = signal(false);
  protected readonly nameRefusal = signal<string | null>(null);
  protected readonly svgError = signal<string | null>(null);

  protected readonly tree = injectAtlasFolders(() => this.container());
  private readonly overlaps = injectAtlasOverlaps(() => (this.entry() ? this.container() : null));
  protected readonly notices = computed(() => {
    const entry = this.entry();
    return entry ? overlapsOnPage(this.overlaps(), entry.id, this.draft()) : [];
  });

  protected set<K extends keyof AtlasEntryDraft>(key: K, value: AtlasEntryDraft[K]): void {
    this.draft.update((draft) => ({ ...draft, [key]: value }));
    if (key === 'name') this.nameRefusal.set(null);
  }

  protected changeGlyph({ patch }: GlyphEditorChange): void {
    if (patch.emoji !== undefined) this.set('emoji', patch.emoji);
    if (patch.svg !== undefined) {
      this.svgError.set(null);
      this.set('svg', patch.svg);
    }
  }

  protected async save(): Promise<void> {
    const entry = this.entry();
    const draft = this.draft();
    const name = draft.name.trim();
    if (!name) {
      this.nameRefusal.set('Every entry needs a name to be found by.');
      return;
    }
    const body = atlasEntryBody(draft, name);
    this.saving.set(true);
    try {
      if (!entry) {
        await this.mutations().create(this.container(), body);
        this.toasts.success(`"${name}" is inked into the Atlas`);
      } else {
        await this.mutations().update(this.container(), entry.id, body);
        this.toasts.success('Saved');
      }
      this.saved.emit();
    } catch (error) {
      this.svgError.set(glyphSvgRefusal(error));
      if (error instanceof AtlasRequestError && error.code === 'NAME_TAKEN') {
        this.nameRefusal.set(describeAtlasRefusal(error, 'That name is taken'));
      } else {
        this.toasts.error(describeAtlasRefusal(error, 'The entry would not be saved'));
      }
    } finally {
      this.saving.set(false);
    }
  }
}
