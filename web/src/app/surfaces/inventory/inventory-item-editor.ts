import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';

import { starredFirst } from '@/lib/mount-index/item-rules';
import { glyphSvgBytes } from '@/lib/glyph/svg';
import {
  GENERAL_INVENTORY_CONTAINER,
  inventoryImagesUrl,
  type InventoryContainer,
} from '@/lib/inventory/container';
import {
  INVENTORY_DRAFT_FIELD,
  inheritedFieldsOf,
  inventoryDraftOf,
  inventoryItemBody,
  type InventoryDraft,
} from '@/lib/inventory/item-draft';
import { inventoryRequest } from '@/lib/inventory/request';
import { queryKeys } from '@/lib/query/keys';
import { GLYPH_SVG_MAX_BYTES } from '@/lib/schemas/glyph.types';
import type { InventoryInheritableField, ResolvedInventoryItem } from '@/lib/schemas/inventory.types';

import { jsonEqual } from '../../data/draft';
import {
  GlyphEditor,
  GlyphEmojiHeader,
  GlyphSvgHeader,
  glyphSvgRefusal,
  type GlyphEditorChange,
} from '../../ui/glyph-editor';
import { Modal, ModalFooter } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';
import { ItemFolderField } from '../item-browser/item-folder-field';
import { ItemPicturesSection, type ItemPicturesSpec } from '../item-browser/item-pictures-section';
import { injectInventoryFolders, injectInventoryList, type InventoryMutations } from './inventory-data';
import { InventoryPicture } from './inventory-glyph';
import { describeInventoryRefusal, type InventoryCreateMode } from './inventory-item-actions';
import { StarMark } from '../item-browser/star-mark';

type TextKey = 'name' | 'title' | 'description' | 'imageDescription' | 'metadataText';
type CheckKey = 'showInAvatar' | 'equippedByDefault' | 'canCopy' | 'isArchetype';

/** An existing object's pictures: the shared section, with the Inventory's wording. */
const INVENTORY_PICTURES: ItemPicturesSpec = {
  kind: 'inventory',
  imagesKey: (itemId) => queryKeys.inventory.images(itemId),
  imagesUrl: inventoryImagesUrl,
  request: inventoryRequest,
  refreshKeys: (itemId) => [queryKeys.inventory.images(itemId), queryKeys.inventory.lists],
  describeError: describeInventoryRefusal,
  generatingLabel: 'Drawing…',
  emptyText: 'No pictures yet. A picture is for choosing the object in pickers; rows show its glyph.',
  inheritedNote: "Showing the archetype's pictures; upload or generate one to give this object its own.",
  viewLabel: () => 'View picture full screen',
};

/**
 * The Inventory object editor: create or edit one object, kit or archetype.
 *
 * Every field of the object: the name and title, the two descriptions (what
 * the characters know about it; how it should be drawn), *Equipped by
 * default*, the per-chat cap, *Can be copied*, the glyph, the folder and
 * free-form metadata. A kit edits its members with a picker over what the
 * tier can reach: pictures shown, archetypes allowed, kits excluded. An
 * existing object has a Pictures section.
 *
 * **An instance inherits.** Each inheritable field shows the archetype's
 * value in italics with an *Inherit* toggle; turning it on clears the override on
 * save, editing the field sets one.
 */
@Component({
  selector: 'qt-inventory-item-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    GlyphEditor,
    GlyphEmojiHeader,
    GlyphSvgHeader,
    InventoryPicture,
    ItemFolderField,
    ItemPicturesSection,
    Modal,
    ModalFooter,
    NgTemplateOutlet,
    StarMark,
  ],
  host: { class: 'contents' },
  template: `
    <ng-template #inheritToggle let-key>
      @if (inheritable(key); as field) {
        <label class="flex items-center gap-1 qt-text-xs qt-text-secondary">
          <input
            type="checkbox"
            class="qt-checkbox"
            [checked]="inherit().has(field)"
            (change)="toggleInherit(key, field, $any($event.target).checked)"
            [attr.aria-label]="'Inherit ' + field"
          />
          Inherit
        </label>
      }
    </ng-template>

    <ng-template #textField let-key let-label="label" let-placeholder="placeholder">
      <div class="space-y-1">
        <div class="flex items-center justify-between">
          <label class="text-sm qt-text" [attr.for]="'inventory-' + key">{{ label }}</label>
          <ng-container [ngTemplateOutlet]="inheritToggle" [ngTemplateOutletContext]="{ $implicit: key }" />
        </div>
        <input
          [id]="'inventory-' + key"
          type="text"
          class="qt-input qt-input-sm w-full"
          [class.italic]="inherited(key)"
          [attr.aria-label]="label"
          [value]="text(key)"
          [placeholder]="placeholder"
          (input)="set(key, $any($event.target).value)"
        />
      </div>
    </ng-template>

    <ng-template #areaField let-key let-label="label" let-hint="hint" let-rows="rows">
      <div class="space-y-1">
        <div class="flex items-center justify-between">
          <label class="text-sm qt-text" [attr.for]="'inventory-' + key">{{ label }}</label>
          <ng-container [ngTemplateOutlet]="inheritToggle" [ngTemplateOutletContext]="{ $implicit: key }" />
        </div>
        <p class="qt-text-xs qt-text-secondary">{{ hint }}</p>
        <textarea
          [id]="'inventory-' + key"
          [rows]="rows"
          class="qt-textarea w-full"
          [class.italic]="inherited(key)"
          [attr.aria-label]="label"
          [value]="text(key)"
          (input)="set(key, $any($event.target).value)"
        ></textarea>
      </div>
    </ng-template>

    <ng-template #checkField let-key let-label="label" let-hint="hint">
      <div class="flex items-start justify-between gap-2">
        <label class="flex items-start gap-2 text-sm qt-text">
          <input
            type="checkbox"
            class="qt-checkbox mt-0.5"
            [checked]="checked(key)"
            (change)="set(key, $any($event.target).checked)"
          />
          <span>
            {{ label }}
            <span class="block qt-text-xs qt-text-secondary">{{ hint }}</span>
          </span>
        </label>
        <ng-container [ngTemplateOutlet]="inheritToggle" [ngTemplateOutletContext]="{ $implicit: key }" />
      </div>
    </ng-template>

    <qt-modal
      [title]="title()"
      maxWidth="2xl"
      [dirty]="dirty()"
      [busy]="saving()"
      (closed)="closed.emit()"
    >
      <div class="space-y-3">
        <p class="qt-text-xs qt-text-secondary">
          {{ item() ? 'Kept in' : 'Will be kept in' }} {{ containerLabel() }}
          @if (isInstance()) {
            @if (parent(); as archetype) {
              · an instance of <strong>{{ archetype.title || archetype.name }}</strong>
            } @else {
              · an instance whose archetype is out of view
            }
          }
        </p>
        <div class="grid md:grid-cols-2 gap-3">
          <ng-container
            [ngTemplateOutlet]="textField"
            [ngTemplateOutletContext]="{ $implicit: 'name', label: 'Name', placeholder: isKit() ? kitName : 'sword' }"
          />
          <ng-container
            [ngTemplateOutlet]="textField"
            [ngTemplateOutletContext]="{ $implicit: 'title', label: 'Title', placeholder: isKit() ? 'The Night Shift' : 'Excalibur' }"
          />
        </div>
        @for (area of descriptions; track area.$implicit) {
          <ng-container [ngTemplateOutlet]="areaField" [ngTemplateOutletContext]="area" />
        }
        @if (isKit()) {
          <fieldset class="space-y-1">
            <legend class="text-sm qt-text">Members</legend>
            <p class="qt-text-xs qt-text-secondary">
              Equipping the kit takes up every member; an archetype member is made into an instance for the character who equips it.
            </p>
            <ul class="max-h-56 overflow-y-auto space-y-1" aria-label="Kit members">
              @for (choice of memberChoices(); track choice.id) {
                <li>
                  <label class="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      class="qt-checkbox"
                      [checked]="draft().itemIds.includes(choice.id)"
                      (change)="toggleMember(choice.id)"
                    />
                    <qt-inventory-picture [item]="choice" [size]="32" />
                    <qt-star-mark [starred]="choice.starred" />
                    <span class="flex-1 min-w-0 truncate">{{ choice.title || choice.name }}</span>
                    @if (choice.isArchetype) {
                      <span class="qt-badge qt-badge-primary">Archetype</span>
                    }
                  </label>
                </li>
              }
              @if (memberChoices().length === 0) {
                <li class="qt-text-xs qt-text-secondary">Nothing here to put in a kit yet.</li>
              }
            </ul>
          </fieldset>
        } @else {
          <div class="space-y-2">
            @for (check of checks(); track check.$implicit) {
              <ng-container [ngTemplateOutlet]="checkField" [ngTemplateOutletContext]="check" />
            }
            <div class="flex items-center gap-2">
              <label class="text-sm qt-text" for="inventory-maxEquipped">Carried at most</label>
              <input
                id="inventory-maxEquipped"
                type="number"
                min="1"
                max="999"
                class="qt-input qt-input-sm w-20"
                [class.italic]="inherited('maxEquipped')"
                [value]="maxEquipped()"
                (input)="set('maxEquipped', +$any($event.target).value)"
              />
              <span class="qt-text-xs qt-text-secondary">at a time, per chat, across objects of the same name</span>
              <ng-container [ngTemplateOutlet]="inheritToggle" [ngTemplateOutletContext]="{ $implicit: 'maxEquipped' }" />
            </div>
          </div>
        }
        <div class="space-y-1">
          <qt-item-folder-field
            fieldId="inventory-folder"
            [folders]="tree.folders()"
            [value]="draft().folder"
            rootLabel="Inventory (top level)"
            [placeholder]="isKit() ? 'e.g., Loadouts' : 'e.g., Weapons/Edged'"
            hint="Where it is filed for your browsing; it never changes what anyone carries."
            labelClass="text-sm qt-text block mb-1"
            inputClass="qt-input qt-input-sm w-full"
            selectClass="qt-select qt-select-sm w-full"
            (changed)="set('folder', $event)"
          />
        </div>
        <div class="space-y-1">
          <div class="text-sm qt-text">Glyph</div>
          <qt-glyph-editor
            [emoji]="glyph('emoji')"
            [svg]="glyph('svg')"
            [emojiInherited]="inherited('emoji')"
            [svgInherited]="inherited('svg')"
            [emojiPlaceholder]="isKit() ? '🎒' : '🗡️'"
            [svgError]="svgError()"
            (changed)="changeGlyph($event)"
          >
            <ng-container qtGlyphEmojiHeader>
              <ng-container [ngTemplateOutlet]="inheritToggle" [ngTemplateOutletContext]="{ $implicit: 'emoji' }" />
            </ng-container>
            <ng-container qtGlyphSvgHeader>
              <ng-container [ngTemplateOutlet]="inheritToggle" [ngTemplateOutletContext]="{ $implicit: 'svg' }" />
            </ng-container>
          </qt-glyph-editor>
        </div>
        <ng-container [ngTemplateOutlet]="areaField" [ngTemplateOutletContext]="metadataField" />
        @if (item(); as existing) {
          <qt-item-pictures-section
            [spec]="pictures"
            [container]="container()"
            [itemId]="existing.id"
            [itemTitle]="existing.title || existing.name"
          />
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
export class InventoryItemEditor {
  /** The tier a new object is created in; an edited one's own tier. */
  readonly container = input.required<InventoryContainer>();
  readonly containerLabel = input.required<string>();
  /** null to create. */
  readonly item = input.required<ResolvedInventoryItem | null>();
  /** What a create makes. */
  readonly createMode = input<InventoryCreateMode>('item');
  readonly initialFolder = input('');
  /** Everything the tier can reach (kit members, an instance's archetype). */
  readonly poolItems = input.required<readonly ResolvedInventoryItem[]>();
  /** The project whose shelf the pool includes, so a kit's members check against it. */
  readonly projectId = input<string | null>(null);
  readonly mutations = input.required<Pick<InventoryMutations, 'create' | 'update' | 'clearOverrides'>>();

  readonly closed = output<void>();
  readonly saved = output<void>();

  private readonly toasts = inject(ToastService);

  protected readonly pictures = INVENTORY_PICTURES;
  protected readonly kitName = "burglar's kit";
  protected readonly descriptions = [
    {
      $implicit: 'description',
      label: 'What the characters know about it',
      hint: 'Told to the model while the object is carried. Leave empty and the object is silent to the model.',
      rows: 3,
    },
    {
      $implicit: 'imageDescription',
      label: 'How it should be drawn',
      hint: 'Rendering hints joined to the character\'s appearance while carried, and the subject of the object\'s own picture. Leave empty and the object is invisible in story backgrounds and every other picture of the character (its own picture falls back to the description above). Avatars show it only when "Show in avatar" below is on.',
      rows: 2,
    },
  ];
  protected readonly metadataField = {
    $implicit: 'metadataText',
    label: 'Metadata',
    hint: 'Free-form JSON object for anything else (weight, value, charges…).',
    rows: 3,
  };
  protected readonly checks = computed(() => [
    {
      $implicit: 'showInAvatar',
      label: 'Show in avatar',
      hint: "While carried, it is drawn into the character's head-and-shoulders avatar: spectacles, a hat, a pipe. Off keeps it out of the portrait, so taking it up or putting it down never calls for a new avatar.",
    },
    {
      $implicit: 'equippedByDefault',
      label: 'Equipped by default',
      hint: 'Every character who can reach it arrives in a new chat carrying it.',
    },
    {
      $implicit: 'canCopy',
      label: 'Can be copied',
      hint: 'Off refuses Duplicate and copy-transfers; moving and instantiating stay allowed.',
    },
    ...(this.isInstance()
      ? []
      : [
          {
            $implicit: 'isArchetype',
            label: 'Archetype',
            hint: 'A class of object, never carried itself; characters get instances of it.',
          },
        ]),
  ]);

  protected readonly isKit = computed(() => (this.item() ? this.item()?.kind === 'kit' : this.createMode() === 'kit'));
  protected readonly isInstance = computed(() => !!this.item()?.parentId);
  protected readonly parent = computed(() => {
    const parentId = this.item()?.parentId;
    return (parentId && this.poolItems().find((candidate) => candidate.id === parentId)) || null;
  });
  private readonly parentDraft = computed(() => {
    const parent = this.parent();
    return parent ? inventoryDraftOf(parent, 'item', '') : null;
  });

  // The object is the one the editor was opened with, never a query's, so a
  // refetch cannot reach what is being typed.
  private readonly opening = computed<InventoryDraft>(() =>
    inventoryDraftOf(this.item(), this.createMode(), this.initialFolder()),
  );
  protected readonly draft = linkedSignal<InventoryDraft>(() => this.opening());
  private readonly openingInherit = computed<ReadonlySet<InventoryInheritableField>>(() => inheritedFieldsOf(this.item()));
  /** The fields that follow the archetype. */
  protected readonly inherit = linkedSignal<ReadonlySet<InventoryInheritableField>>(() => this.openingInherit());
  protected readonly dirty = computed(
    () =>
      !jsonEqual(this.draft(), this.opening()) || !jsonEqual([...this.inherit()].sort(), [...this.openingInherit()].sort()),
  );
  private readonly touched = signal<ReadonlySet<keyof InventoryDraft>>(new Set());
  protected readonly saving = signal(false);
  protected readonly svgError = signal<string | null>(null);

  protected readonly tree = injectInventoryFolders(() => this.container());
  // A project or group kit may also name Quilltap General's objects.
  private readonly generalExtra = injectInventoryList(
    () => {
      const { scope } = this.container();
      return this.isKit() && (scope === 'project' || scope === 'group') ? GENERAL_INVENTORY_CONTAINER : null;
    },
    { includeArchived: false },
  );
  protected readonly memberChoices = computed(() => {
    const seen = new Set<string>();
    return starredFirst(
      [...this.poolItems(), ...this.generalExtra.items()].filter((candidate) => {
        if (candidate.kind === 'kit' || candidate.archivedAt || seen.has(candidate.id)) return false;
        seen.add(candidate.id);
        return true;
      }),
    );
  });

  protected readonly title = computed(() => {
    const item = this.item();
    if (item) return `Edit ${item.title || item.name}`;
    if (this.isKit()) return 'New kit';
    return this.draft().isArchetype ? 'New archetype' : 'New object';
  });

  /** The archetype field behind a draft field, when an instance may inherit it. */
  protected inheritable(key: keyof InventoryDraft): InventoryInheritableField | null {
    return (this.isInstance() && INVENTORY_DRAFT_FIELD[key]) || null;
  }

  /** The field shows the archetype's value, set in italics. */
  protected inherited(key: keyof InventoryDraft): boolean {
    const field = this.inheritable(key);
    return field !== null && this.inherit().has(field);
  }

  protected text(key: TextKey): string {
    return this.inherited(key) ? (this.parentDraft()?.[key] ?? '') : this.draft()[key];
  }

  protected glyph(key: 'emoji' | 'svg'): string {
    return this.inherited(key) ? (this.parentDraft()?.[key] ?? '') : this.draft()[key];
  }

  protected checked(key: CheckKey): boolean {
    const parent = this.parent();
    return this.inherited(key) && parent ? Boolean(parent[key]) : this.draft()[key];
  }

  protected readonly maxEquipped = computed(() => {
    const parent = this.parent();
    return this.inherited('maxEquipped') && parent ? parent.maxEquipped : this.draft().maxEquipped;
  });

  protected set<K extends keyof InventoryDraft>(key: K, value: InventoryDraft[K]): void {
    this.draft.update((draft) => ({ ...draft, [key]: value }));
    this.touch(key);
    const field = INVENTORY_DRAFT_FIELD[key];
    if (field) this.setInherit(field, false);
  }

  /**
   * Inherit on: the field follows the archetype (its override is cleared on
   * save). Inherit off: the archetype's value becomes the instance's own
   * override, to be edited from there.
   */
  protected toggleInherit(key: keyof InventoryDraft, field: InventoryInheritableField, on: boolean): void {
    this.setInherit(field, on);
    if (on) return;
    const parent = this.parentDraft();
    if (parent) this.draft.update((draft) => ({ ...draft, [key]: parent[key] }));
    this.touch(key);
  }

  protected toggleMember(id: string): void {
    const members = this.draft().itemIds;
    this.set('itemIds', members.includes(id) ? members.filter((member) => member !== id) : members.concat(id));
  }

  protected changeGlyph({ patch }: GlyphEditorChange): void {
    if (patch.emoji !== undefined) this.set('emoji', patch.emoji);
    // A blur that changed nothing must not end an inheritance.
    if (patch.svg !== undefined && patch.svg !== this.glyph('svg')) {
      this.svgError.set(null);
      this.set('svg', patch.svg);
    }
  }

  protected async save(): Promise<void> {
    const item = this.item();
    const draft = this.draft();
    const inherit = this.inherit();
    if (!draft.name.trim() && !(this.isInstance() && inherit.has('name'))) {
      this.toasts.error('An object needs a name');
      return;
    }
    if (glyphSvgBytes(draft.svg) > GLYPH_SVG_MAX_BYTES) {
      this.toasts.error(`An SVG glyph may be at most ${GLYPH_SVG_MAX_BYTES / 1024} KB`);
      return;
    }
    const body = inventoryItemBody({ draft, item, isKit: this.isKit(), inherit, touched: this.touched() });
    if (!body) {
      this.toasts.error('Metadata must be a JSON object');
      return;
    }
    const container = this.container();
    const mutations = this.mutations();
    this.saving.set(true);
    try {
      if (!item) {
        await mutations.create(container, body, this.projectId());
        this.toasts.success(`"${draft.title || draft.name}" is laid on the table`);
      } else {
        await mutations.update(container, item.id, body, this.projectId());
        const toClear = item.parentId ? Array.from(inherit).filter((field) => item.overriddenFields?.includes(field)) : [];
        if (toClear.length > 0) await mutations.clearOverrides(container, item.id, toClear);
        this.toasts.success('Saved');
      }
      this.saved.emit();
    } catch (error) {
      this.svgError.set(glyphSvgRefusal(error));
      this.toasts.error(describeInventoryRefusal(error, 'The object would not be saved'));
    } finally {
      this.saving.set(false);
    }
  }

  private touch(key: keyof InventoryDraft): void {
    this.touched.update((touched) => new Set(touched).add(key));
  }

  private setInherit(field: InventoryInheritableField, on: boolean): void {
    this.inherit.update((inherit) => {
      const next = new Set(inherit);
      if (on) next.add(field);
      else next.delete(field);
      return next;
    });
  }
}
