import { ChangeDetectionStrategy, Component, ElementRef, afterNextRender, computed, inject, input, output, signal, viewChild } from '@angular/core';

import { fetchJson } from '@/lib/fetch-helpers';
import { jsonEqual } from '@/lib/query/draft';
import { isComposite, type PronounGuidance, type WardrobeItemType } from '@/lib/schemas/wardrobe.types';
import type { CandidateItem } from '@/lib/ui/wardrobe/component-candidates';
import { charCountClass } from '@/lib/utils/char-count';
import { buildCompositeTypes } from '@/lib/wardrobe/composite-types';
import { WARDROBE_IMAGE_PROMPT_MAX_LENGTH } from '@/lib/wardrobe/image-prompt-limit';
import { draftFromItem, emptyDraft, payloadForEdit, validateDraft } from '@/lib/wardrobe/item-draft';
import {
  GENERAL_CONTAINER,
  containerForListedItem,
  wardrobeCollectionUrl,
  wardrobeItemUrl,
  type ListedWardrobeItem,
  type WardrobeContainer,
} from '@/lib/wardrobe/wardrobe-container';

import { asyncOperation } from '../../../ui/async-operation';
import { FormActions } from '../../../ui/form-actions';
import { MarkdownField } from '../../../ui/markdown-field';
import { Modal, ModalFooter } from '../../../ui/modal';
import { ToastService } from '../../../ui/toast.service';
import { ItemFolderField } from '../../item-browser/item-folder-field';
import { SlotCheckboxGroup } from '../slot-ui';
import { injectCharacterWardrobe, injectContainerWardrobe, injectWardrobeFolders } from '../wardrobe-data';
import { WardrobeComponentPicker } from './component-picker';
import { WardrobeItemImageSection } from './item-image-section';
import { WardrobeModeChangePrompt } from './mode-change-prompt';
import { WardrobePronounGuidanceField } from './pronoun-guidance-field';
import { WardrobeWearHistorySection } from './wear-history-section';

export type WardrobeEditorMode = 'single' | 'bundle';

/** Where a new item goes from a character's view: them, everyone, or the chat's project. */
type CreateScope = 'character' | 'global' | 'project';

/** Everything the form holds. */
interface EditorDraft {
  title: string;
  description: string;
  imagePrompt: string;
  appropriateness: string;
  isDefault: boolean;
  /** A single garment's slots. */
  types: WardrobeItemType[];
  /** The slots an outfit covers beyond its components': seeded from what is stored, so editing only widens. */
  designatedTypes: WardrobeItemType[];
  folder: string;
  componentItemIds: string[];
  /** An outfit clears its slots before it is worn, rather than layering. */
  replace: boolean;
  pronounGuidance: PronounGuidance[];
  /** Apart from the components, so switching does not change them at once. */
  mode: WardrobeEditorMode;
  createScope: CreateScope;
}

const WORN_BY_DEFAULT: Record<CreateScope | 'group', string> = {
  character: "Part of this character's default outfit",
  global: 'Worn by default by every character',
  project: 'Worn by default by every character in this project',
  group: 'Worn by default by every character in this group',
};
const WEARABLE_BY: Record<CreateScope | 'group', string> = {
  character: 'Only this character can wear it.',
  global: 'Every character, in every chat, can wear it.',
  project: "Every character in this project's chats can wear it.",
  group: 'Every character in this group can wear it.',
};

const toggled = <T,>(list: readonly T[], entry: T): T[] =>
  list.includes(entry) ? list.filter((other) => other !== entry) : [...list, entry];

/**
 * The wardrobe item editor: make or edit one garment, or an outfit that
 * bundles several. The port of `WardrobeItemEditor`
 * (`components/wardrobe/wardrobe-item-editor.tsx`).
 *
 * Opened on a shared wardrobe it is pinned to it. In a character's view a new
 * item asks where it goes; an existing one is saved in the wardrobe its
 * origin names, so a group's or a project's never leaks into General.
 */
@Component({
  selector: 'qt-wardrobe-item-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    FormActions,
    ItemFolderField,
    MarkdownField,
    Modal,
    ModalFooter,
    SlotCheckboxGroup,
    WardrobeComponentPicker,
    WardrobeItemImageSection,
    WardrobeModeChangePrompt,
    WardrobePronounGuidanceField,
    WardrobeWearHistorySection,
  ],
  host: { class: 'contents' },
  template: `
    @let form = draft();
    <qt-modal
      [title]="item() ? 'Edit Wardrobe Item' : 'New Wardrobe Item'"
      [showCloseButton]="true"
      [dirty]="dirty()"
      maxWidth="wide"
      bodyClass="qt-dialog-body-default space-y-4 flex-1 overflow-y-auto"
      footerClass="qt-dialog-footer-default flex-shrink-0"
      (closed)="closed.emit()"
    >
      @if (!item()) {
        @if (sharedContainer()) {
          <div>
            <span class="qt-label mb-1 block">Add to</span>
            <p class="text-sm qt-text">{{ containerLabel() }}</p>
            <p class="qt-text-xs qt-text-secondary mt-1">{{ wearableBy() }}</p>
          </div>
        } @else {
          <div>
            <span class="qt-label mb-2 block">Add to</span>
            <div
              role="radiogroup"
              aria-label="Where to save this item"
              class="inline-flex flex-wrap gap-1 qt-bg-muted/50 rounded-lg p-1"
            >
              @for (scope of createScopes(); track scope.scope) {
                <button
                  type="button"
                  role="radio"
                  [attr.aria-checked]="form.createScope === scope.scope"
                  (click)="set('createScope', scope.scope)"
                  class="qt-segmented-item px-3 py-1.5 rounded text-sm font-medium transition-colors"
                  [class.qt-segmented-item-active]="form.createScope === scope.scope"
                >{{ scope.label }}</button>
              }
            </div>
            <p class="qt-text-xs qt-text-secondary mt-1">{{ wearableBy() }}</p>
          </div>
        }
      }

      <div role="tablist" aria-label="Wardrobe item kind" class="inline-flex gap-1 qt-bg-muted/50 rounded-lg p-1">
        @for (kind of kinds; track kind.mode) {
          <button
            type="button"
            role="tab"
            [attr.aria-selected]="form.mode === kind.mode"
            (click)="changeMode(kind.mode)"
            class="qt-segmented-item px-3 py-1.5 rounded text-sm font-medium transition-colors"
            [class.qt-segmented-item-active]="form.mode === kind.mode"
          >{{ kind.label }}</button>
        }
      </div>

      @if (isShared()) {
        <div class="rounded border qt-border-warning/50 qt-bg-warning/10 px-3 py-2 qt-text-small qt-text-warning">
          Changes to shared items affect all characters
        </div>
      }

      <div>
        <label for="wardrobe-title" class="qt-label mb-1">Title *</label>
        <input
          #titleInput
          type="text"
          id="wardrobe-title"
          name="title"
          [value]="form.title"
          (input)="set('title', $any($event.target).value)"
          (blur)="touch('title')"
          required
          [placeholder]="isBundle() ? 'e.g., Working Outfit, Sunday Best' : 'e.g., Charcoal Sweater'"
          class="qt-input"
        />
        @if (errors().title) {
          <p class="mt-1 text-xs qt-text-destructive">Enter a title</p>
        }
      </div>

      <qt-item-folder-field
        fieldId="wardrobe-folder"
        [folders]="tree.folders()"
        [value]="form.folder"
        rootLabel="Wardrobe (top level)"
        placeholder="e.g., Formal/Evening"
        hint="Where it is filed for your browsing. Folders never change what anyone can wear."
        (changed)="set('folder', $event)"
      />

      <qt-wardrobe-item-image-section [item]="item()" [container]="home()" (imageChanged)="imageChanged.emit()" />

      @if (isBundle()) {
        <qt-wardrobe-component-picker
          [effectiveTypes]="effectiveTypes()"
          [computedTypes]="computedTypes()"
          [selected]="selectedComponents()"
          [search]="componentSearch()"
          [loading]="candidatesLoading()"
          [anyCandidates]="candidates().length > 0"
          [eligible]="eligibleCandidates()"
          [replace]="form.replace"
          [showError]="errors().components"
          (searchChanged)="componentSearch.set($event)"
          (blurred)="touch('components')"
          (componentToggled)="toggleComponent($event)"
          (typeToggled)="toggleType($event)"
          (replaceChanged)="set('replace', $event)"
        />
      } @else {
        <div>
          <span class="qt-label mb-2 block">Type(s) *</span>
          <qt-slot-checkbox-group [value]="form.types" (toggled)="toggleType($event)" (blurred)="touch('types')" />
          @if (errors().types) {
            <p class="mt-1 text-xs qt-text-destructive">Select at least one type</p>
          }
        </div>
      }

      <div>
        <label class="inline-flex items-start gap-2 cursor-pointer">
          <input
            type="checkbox"
            name="isDefault"
            [checked]="form.isDefault"
            (change)="set('isDefault', $any($event.target).checked)"
            class="qt-checkbox mt-0.5"
          />
          <span class="text-sm qt-text">{{ defaultLabel() }}</span>
        </label>
      </div>

      <div>
        <div class="flex items-center justify-between mb-1">
          <label for="wardrobe-appropriateness" class="qt-label">Appropriateness</label>
          <span class="text-xs" [class]="countClass(form.appropriateness.length, 200)">{{ form.appropriateness.length }}/200</span>
        </div>
        <input
          type="text"
          id="wardrobe-appropriateness"
          name="appropriateness"
          [value]="form.appropriateness"
          (input)="set('appropriateness', $any($event.target).value)"
          maxlength="200"
          placeholder="e.g., formal, casual, intimate, combat"
          class="qt-input"
        />
        <p class="mt-1 text-xs qt-text-small">When is this appropriate to wear? e.g., formal, casual, intimate, combat.</p>
      </div>

      <qt-wardrobe-pronoun-guidance-field [value]="form.pronounGuidance" (changed)="set('pronounGuidance', $event)" />

      <div>
        <div class="flex items-center justify-between mb-1">
          <label for="wardrobe-image-prompt" class="qt-label">Portrait Cue</label>
          <span class="text-xs" [class]="countClass(form.imagePrompt.length, cueLimit)">{{ form.imagePrompt.length }}/{{ cueLimit }}</span>
        </div>
        <input
          type="text"
          id="wardrobe-image-prompt"
          name="imagePrompt"
          [value]="form.imagePrompt"
          (input)="set('imagePrompt', $any($event.target).value)"
          [attr.maxlength]="cueLimit"
          placeholder="e.g., intricate burnished-gold circular rank glyph on the shoulder"
          class="qt-input"
        />
        <p class="mt-1 text-xs qt-text-small">
          A short, literal phrase whispered to the portraitist and the Lantern when a likeness is drawn --- used <em>in place of</em> the title above, should the bare name fail to conjure the right picture. Keep it terse and visual; the flowery Description below is for human eyes and never reaches the easel. Leave it empty to let the title speak.
        </p>
      </div>

      <div>
        <label for="wardrobe-description" class="qt-label mb-1">Description</label>
        <p class="text-xs qt-text-secondary mb-2">Describe the item in detail.</p>
        <qt-markdown-field
          ariaLabel="Wardrobe item description"
          minHeight="10rem"
          [value]="form.description"
          (changed)="set('description', $event)"
        />
      </div>

      @if (ledger(); as at) {
        <qt-wardrobe-wear-history-section
          [itemId]="at.item.id"
          [itemUrl]="at.url"
          [createdAt]="at.item.createdAt"
          [isComposite]="at.composite"
        />
      }

      <ng-container qtModalFooter>
        <qt-form-actions
          [submitLabel]="item() ? 'Update' : 'Create'"
          cancelLabel="Cancel"
          [loading]="saving.loading()"
          [disabled]="incomplete()"
          (cancelled)="closed.emit()"
          (submitted)="save()"
        />
      </ng-container>
    </qt-modal>

    @if (askingAboutTypes()) {
      <qt-wardrobe-mode-change-prompt
        [componentCount]="form.componentItemIds.length"
        (cancelled)="askingAboutTypes.set(false)"
        (resetChosen)="becomeSingle([])"
        (keepChosen)="becomeSingle(effectiveTypes())"
      />
    }
  `,
})
export class WardrobeItemEditor {
  /** The character whose view it was opened from; null on a shared wardrobe. */
  readonly characterId = input.required<string | null>();
  /** null to create. */
  readonly item = input.required<ListedWardrobeItem | null>();
  /** The chat's project: a new item may go to it. */
  readonly projectId = input<string | null>(null);
  /** The wardrobe being browsed; a shared one pins the editor to it. */
  readonly container = input.required<WardrobeContainer | null>();
  readonly containerLabel = input.required<string>();
  /** What a new outfit starts with (Save as outfit). */
  readonly initialComponentItemIds = input<readonly string[]>();
  readonly initialMode = input<WardrobeEditorMode>();
  /** Focus the title when it opens (Save as outfit). */
  readonly autoFocusTitle = input(false);
  /** The folder the browser is showing, where a new item is filed by default. */
  readonly initialFolder = input('');

  readonly closed = output<void>();
  readonly saved = output<void>();
  /** The item's picture changed without the editor closing. */
  readonly imageChanged = output<void>();

  private readonly toasts = inject(ToastService);
  private readonly titleInput = viewChild<ElementRef<HTMLInputElement>>('titleInput');

  protected readonly kinds: { mode: WardrobeEditorMode; label: string }[] = [
    { mode: 'single', label: 'Single garment' },
    { mode: 'bundle', label: 'Outfit bundle' },
  ];
  protected readonly cueLimit = WARDROBE_IMAGE_PROMPT_MAX_LENGTH;
  protected readonly countClass = charCountClass;

  // ---- the draft ------------------------------------------------------------

  // The item is the one the editor was opened with: a refetch behind it
  // cannot reach what is being typed, since the editor is made afresh for each
  // opening and reads its inputs once.
  private readonly opening = computed<EditorDraft>(() => {
    const item = this.item();
    const { types, ...seed } = item ? draftFromItem(item) : emptyDraft();
    const componentItemIds = [...(this.initialComponentItemIds() ?? seed.componentItemIds)];
    return {
      ...seed,
      types,
      designatedTypes: types,
      folder: item ? seed.folder : this.initialFolder(),
      componentItemIds,
      mode: this.initialMode() ?? (componentItemIds.length > 0 ? 'bundle' : 'single'),
      createScope: 'character',
    };
  });
  private readonly edits = signal<Partial<EditorDraft>>({});
  protected readonly draft = computed<EditorDraft>(() => ({ ...this.opening(), ...this.edits() }));
  // A stray click must not throw away what was typed or picked (#516).
  protected readonly dirty = computed(() => !jsonEqual(this.draft(), this.opening()));
  protected readonly isBundle = computed(() => this.draft().mode === 'bundle');

  protected set<K extends keyof EditorDraft>(key: K, value: EditorDraft[K]): void {
    this.edits.update((edits) => ({ ...edits, [key]: value }));
  }

  // ---- where it lives, or will ------------------------------------------------

  /** The shared wardrobe the editor is pinned to, if it is. */
  protected readonly sharedContainer = computed(() => {
    const container = this.container();
    return container && container.scope !== 'character' ? container : null;
  });
  /** An existing item in a shared tier rather than a character's own. */
  protected readonly isShared = computed(() => {
    const item = this.item();
    return item !== null && !item.characterId;
  });
  protected readonly createScopes = computed<{ scope: CreateScope; label: string }[]>(() => [
    { scope: 'character', label: 'This character' },
    { scope: 'global', label: 'Shared — everywhere' },
    ...(this.projectId() ? [{ scope: 'project' as const, label: 'Shared — this project' }] : []),
  ]);
  /** Who a new item is for, by where it goes. */
  private readonly audience = computed(() => {
    const scope = this.sharedContainer()?.scope ?? this.draft().createScope;
    return scope === 'general' ? 'global' : scope;
  });
  protected readonly wearableBy = computed(() => WEARABLE_BY[this.audience()]);
  // A default garment is put on at the start of every chat by everyone who can
  // reach it, so the promise depends on where the item is headed. An existing
  // one is known only to be shared, so its words stay broad.
  protected readonly defaultLabel = computed(() => {
    if (!this.item()) return WORN_BY_DEFAULT[this.audience()];
    return this.isShared() ? 'Worn by default by every character who can reach this item' : WORN_BY_DEFAULT.character;
  });

  /** An existing item's own wardrobe: where it is saved, and where its ledger is read. */
  protected readonly home = computed(() => {
    const item = this.item();
    return item ? (this.sharedContainer() ?? containerForListedItem(item)) : null;
  });
  /** Where a new item will be made. */
  private readonly destination = computed<WardrobeContainer>(() => {
    const shared = this.sharedContainer();
    if (shared) return shared;
    const projectId = this.projectId();
    const scope = this.draft().createScope;
    if (scope === 'project' && projectId) return { scope: 'project', id: projectId };
    if (scope === 'global') return GENERAL_CONTAINER;
    return { scope: 'character', id: this.characterId() };
  });
  protected readonly tree = injectWardrobeFolders(() => {
    if (this.item()) return this.home();
    const destination = this.destination();
    return destination.scope === 'character' && !destination.id ? null : destination;
  });
  protected readonly ledger = computed(() => {
    const item = this.item();
    const home = this.home();
    return item && home ? { item, url: wardrobeItemUrl(home, item.id), composite: isComposite(item) } : null;
  });

  // ---- an outfit's components ---------------------------------------------------

  // From the same reads every wardrobe list uses, archived items included, so
  // an outfit whose parts were archived still resolves, and keeps, their slots
  // (bug 190).
  private readonly ofCharacter = injectCharacterWardrobe(
    () => (this.sharedContainer() ? null : this.characterId()),
    () => ({ projectId: this.projectId(), includeArchived: true }),
  );
  private readonly ofContainer = injectContainerWardrobe(this.sharedContainer, { includeArchived: true });
  protected readonly candidatesLoading = computed(() =>
    this.sharedContainer() ? this.ofContainer.loading() : this.ofCharacter.loading(),
  );
  protected readonly candidates = computed<CandidateItem[]>(() => {
    const shared = this.sharedContainer() !== null;
    const localIds = new Set(this.ofContainer.items().map((item) => item.id));
    const pool = shared ? this.ofContainer.resolutionItems() : this.ofCharacter.items();
    return pool.map((item) => {
      // An item in the wardrobe being edited gets no origin chip.
      const local = shared ? localIds.has(item.id) : Boolean(item.characterId);
      return {
        id: item.id,
        title: item.title,
        types: item.types,
        componentItemIds: Array.isArray(item.componentItemIds) ? item.componentItemIds : [],
        origin: local ? null : (item.origin ?? null),
        archived: Boolean(item.archivedAt),
      };
    });
  });
  protected readonly componentSearch = signal('');
  /**
   * What may be bundled: not this item, nor an outfit that already holds it
   * (a cycle, which the server refuses). An archived item cannot be newly
   * bundled, but one already in the outfit stays listed so it can be taken
   * out.
   */
  protected readonly eligibleCandidates = computed(() => {
    const itemId = this.item()?.id;
    const chosen = this.draft().componentItemIds;
    const term = this.componentSearch().trim().toLowerCase();
    return this.candidates().filter(
      (candidate) =>
        (!itemId || (candidate.id !== itemId && !candidate.componentItemIds.includes(itemId))) &&
        (!candidate.archived || chosen.includes(candidate.id)) &&
        (!term || candidate.title.toLowerCase().includes(term)),
    );
  });
  /** Every component keeps a chip: one that cannot be resolved says so rather than vanishing, and still saves. */
  protected readonly selectedComponents = computed<CandidateItem[]>(() => {
    const known = new Map(this.candidates().map((candidate) => [candidate.id, candidate]));
    const ids = this.draft().componentItemIds;
    if (this.candidatesLoading()) return ids.flatMap((id) => known.get(id) ?? []);
    return ids.map(
      (id) =>
        known.get(id) ?? {
          id,
          title: 'A garment beyond this wardrobe’s reach',
          types: [],
          componentItemIds: [],
          origin: null,
        },
    );
  });

  private readonly components = computed(() => {
    const ids = new Set(this.draft().componentItemIds);
    return this.candidates().filter((candidate) => ids.has(candidate.id));
  });
  /** The slots the components cover: locked on. */
  protected readonly computedTypes = computed(() => buildCompositeTypes(this.components()));
  // An outfit covers its components' slots and those designated beyond them,
  // the server's own rule. It never narrows: a component taken out leaves the
  // slots the item already claimed until they are unticked.
  protected readonly effectiveTypes = computed(() =>
    this.isBundle() ? buildCompositeTypes(this.components(), this.draft().designatedTypes) : this.draft().types,
  );

  protected toggleType(type: WardrobeItemType): void {
    if (!this.isBundle()) this.set('types', toggled(this.draft().types, type));
    else if (!this.computedTypes().includes(type)) this.set('designatedTypes', toggled(this.draft().designatedTypes, type));
  }

  protected toggleComponent(id: string): void {
    this.set('componentItemIds', toggled(this.draft().componentItemIds, id));
  }

  // ---- a garment or an outfit ------------------------------------------------------

  protected readonly askingAboutTypes = signal(false);

  protected changeMode(next: WardrobeEditorMode): void {
    const { mode, componentItemIds } = this.draft();
    if (next === mode) return;
    // Leaving an outfit with components needs a decision about them.
    if (next === 'single' && componentItemIds.length > 0) this.askingAboutTypes.set(true);
    else this.set('mode', next);
  }

  protected becomeSingle(types: WardrobeItemType[]): void {
    this.edits.update((edits) => ({ ...edits, types, componentItemIds: [], mode: 'single' }));
    this.askingAboutTypes.set(false);
  }

  // ---- checking and saving -----------------------------------------------------------

  // What is missing shows only once a field was left, or Save was tried.
  private readonly touched = signal<{ title?: boolean; types?: boolean; components?: boolean }>({});
  protected readonly missing = computed(() => {
    const form = this.draft();
    const bundle = this.isBundle();
    return {
      title: !form.title.trim(),
      types: !bundle && form.types.length === 0,
      components: bundle && form.componentItemIds.length === 0,
    };
  });
  protected readonly errors = computed(() => {
    const missing = this.missing();
    const touched = this.touched();
    return {
      title: missing.title && !!touched.title,
      types: missing.types && !!touched.types,
      components: missing.components && !!touched.components,
    };
  });
  protected readonly incomplete = computed(() => {
    const { title, types, components } = this.missing();
    return title || types || components;
  });
  protected readonly saving = asyncOperation<void>();

  constructor() {
    afterNextRender(() => {
      if (this.autoFocusTitle()) this.titleInput()?.nativeElement.focus();
    });
  }

  protected touch(field: 'title' | 'types' | 'components'): void {
    this.touched.update((touched) => ({ ...touched, [field]: true }));
  }

  protected async save(): Promise<void> {
    this.touched.set({ title: true, types: true, components: true });
    if (this.missing().components) {
      this.toasts.error('Add at least one component');
      return;
    }
    const form = this.draft();
    const item = this.item();
    const home = this.home();
    // One validation, the routes' own body schema (a title, at least one slot).
    const validation = validateDraft({
      title: form.title,
      description: form.description,
      imagePrompt: form.imagePrompt,
      appropriateness: form.appropriateness,
      isDefault: form.isDefault,
      types: this.effectiveTypes(),
      componentItemIds: this.isBundle() ? form.componentItemIds : [],
      replace: form.replace,
      pronounGuidance: form.pronounGuidance,
      folder: form.folder,
    });
    if (!validation.ok) {
      this.toasts.error(validation.error);
      return;
    }
    // An edit that leaves the folder alone doesn't send it.
    const payload = item ? payloadForEdit(validation.payload, this.opening().folder) : validation.payload;
    const url = item && home ? wardrobeItemUrl(home, item.id) : wardrobeCollectionUrl(this.destination());

    await this.saving.execute(async () => {
      const result = await fetchJson<{ id: string }>(url, {
        method: item ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!result.ok) {
        const message = result.error || 'Failed to save wardrobe item';
        this.toasts.error(message);
        throw new Error(message);
      }
      this.toasts.success(item ? 'Wardrobe item updated' : 'Wardrobe item created');
      this.saved.emit();
    });
  }
}
