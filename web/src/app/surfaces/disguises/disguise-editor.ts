import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';

import { disguiseImagesUrl, type DisguiseContainer } from '@/lib/disguises/container';
import { DisguiseRequestError, disguiseRequest } from '@/lib/disguises/request';
import { queryKeys } from '@/lib/query/keys';
import { DISGUISE_MAX_ALIASES, DISGUISE_NAME_MAX, type DisguiseWithOrigin } from '@/lib/schemas/disguise.types';
import {
  PROMPT_VARIANTS,
  WEARER_NOTES_HINT,
  cleanDisguisePronouns,
  disguiseDraftOf,
  disguiseFields,
  parseDisguiseAge,
  type DisguiseDraft,
  type PromptKey,
} from '@/lib/ui/disguises/editor-draft';
import { describeDisguiseRefusal } from '@/lib/ui/disguises/refusal';
import { PROMPT_FIELD_HINTS } from '@/lib/ui/prompt-fields/field-hints';

import { jsonEqual } from '../../data/draft';
import { Modal, ModalFooter } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';
import { AtlasAliasInput } from '../atlas/alias-input';
import type { ValueBinding } from '../character/field-bindings';
import { PronounsField } from '../character/fields/pronouns-field';
import { ItemFolderField } from '../item-browser/item-folder-field';
import { ItemPicturesSection, type ItemPicturesSpec } from '../item-browser/item-pictures-section';
import { DisguiseHeldMail } from './disguise-held-mail';
import { DisguiseOutfitField } from './disguise-outfit-field';
import { DisguiseTextField } from './disguise-text-field';
import { injectDisguiseFolders, type DisguiseMutations } from './disguises-data';

/** An existing disguise's portraits: the shared section, with the Disguises' wording. */
const DISGUISE_PICTURES: ItemPicturesSpec = {
  kind: 'disguises',
  imagesKey: (disguiseId) => queryKeys.disguises.images(disguiseId),
  imagesUrl: disguiseImagesUrl,
  request: disguiseRequest,
  refreshKeys: (disguiseId) => [queryKeys.disguises.images(disguiseId), queryKeys.disguises.lists],
  describeError: describeDisguiseRefusal,
  generatingLabel: 'Sitting for the portrait…',
  emptyText:
    'No portrait yet. The current one is the face the disguise shows in the Salon until a fresh avatar is drawn. Generate paints one from the physical description.',
  viewLabel: (index, name) => `View portrait ${index + 1} of ${name} full screen`,
  uploadLabel: (name) => `Upload a portrait of ${name}`,
  headingIdPrefix: 'disguise-pictures',
  noteCurrent: true,
};

let nextEditorId = 0;

/**
 * The disguise editor: make or alter one disguise.
 *
 * A disguise replaces every outward fact of whoever wears it: a field left
 * empty here is empty for the room. So the form is the whole of what others
 * will know: the name and aliases; pronouns; a fixed age; the three
 * vantage-point texts; the five image prompts, all optional; whether there is
 * a body to draw as one; the outfit that goes on with it; the notes for the
 * wearer; the folder. An existing disguise also has its portraits, the
 * letters waiting for it, and an *Archived* switch.
 *
 * A refusal for a name already on the shelf (`NAME_TAKEN`) is shown under the
 * name, where the remedy is.
 */
@Component({
  selector: 'qt-disguise-editor',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    AtlasAliasInput,
    DisguiseHeldMail,
    DisguiseOutfitField,
    DisguiseTextField,
    ItemFolderField,
    ItemPicturesSection,
    Modal,
    ModalFooter,
    PronounsField,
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
      <div class="space-y-4">
        <p class="qt-text-xs qt-text-secondary">{{ disguise() ? 'Hangs in' : 'Will hang in' }} {{ containerLabel() }}. Whoever wears it shows the room only what is written
          here — a field left empty is empty for everyone, and nothing of the wearer shows through.</p>

        <div class="space-y-1">
          <label class="qt-label" [attr.for]="id + '-name'">Name</label>
          <input
            [id]="id + '-name'"
            type="text"
            class="qt-input qt-input-sm w-full"
            [value]="draft().name"
            [attr.maxlength]="nameMax"
            placeholder="Count Orlov"
            [disabled]="saving()"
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
          [max]="maxAliases"
          [hint]="aliasHint"
          placeholder="the Count, Orlov"
          [disabled]="saving()"
          (changed)="set('aliases', $event)"
        />

        <div class="grid gap-4 sm:grid-cols-2">
          <qt-pronouns-field
            [fieldId]="id + '-pronouns'"
            [pronouns]="pronouns"
            description="How the room refers to whoever wears it. Not set states none at all."
            [disabled]="saving()"
          />
          <div>
            <label [attr.for]="id + '-age'" class="qt-label mb-1">Age</label>
            <p class="qt-text-xs mb-2">A fixed number of years; it never grows older. Leave empty to state none.</p>
            <input
              [id]="id + '-age'"
              type="text"
              inputmode="numeric"
              class="qt-input"
              [value]="draft().age"
              [disabled]="saving()"
              placeholder="54"
              (input)="set('age', $any($event.target).value)"
            />
          </div>
        </div>

        <qt-disguise-text-field
          [fieldId]="id + '-identity'"
          [hint]="hints.identity"
          [value]="draft().identity"
          [disabled]="saving()"
          (changed)="set('identity', $event)"
        />
        <qt-disguise-text-field
          [fieldId]="id + '-description'"
          [hint]="hints.description"
          [value]="draft().description"
          [disabled]="saving()"
          (changed)="set('description', $event)"
        />
        <qt-disguise-text-field
          [fieldId]="id + '-physical'"
          [hint]="hints.physicalDescription"
          [value]="draft().physicalDescription"
          [rows]="4"
          [disabled]="saving()"
          (changed)="set('physicalDescription', $event)"
        />

        <details class="space-y-2">
          <summary class="text-sm qt-text cursor-pointer">Image prompts (optional)</summary>
          <p class="qt-text-xs qt-text-secondary">Shorter cuts of the physical description for the painters, each for its own frame. Leave any empty and the
            painters fall back to the next that is filled, and at last to the physical description itself.</p>
          @for (prompt of variants; track prompt.key) {
            <div class="space-y-1">
              <label class="qt-label" [attr.for]="id + '-prompt-' + prompt.key">{{ prompt.label }}</label>
              <textarea
                [id]="id + '-prompt-' + prompt.key"
                rows="2"
                class="qt-textarea w-full"
                [value]="draft().prompts[prompt.key]"
                [attr.maxlength]="prompt.limit"
                [disabled]="saving()"
                (input)="setPrompt(prompt.key, $any($event.target).value)"
              ></textarea>
              <p class="qt-text-xs qt-text-secondary">{{ draft().prompts[prompt.key].length }} / {{ prompt.limit }} characters</p>
            </div>
          }
        </details>

        <label class="flex items-start gap-2 text-sm qt-text">
          <input
            type="checkbox"
            class="qt-checkbox mt-0.5"
            [checked]="draft().humanoid"
            [disabled]="saving()"
            (change)="set('humanoid', $any($event.target).checked)"
          />
          <span>Has a body that can be drawn as one
            <span class="block qt-text-xs qt-text-secondary">Clear it for a disguise with no figure to paint — a voice on the wireless, a cloud of steam — and every
              painter treats the wearer as a thing, not a person.</span>
          </span>
        </label>

        <qt-disguise-outfit-field
          [fieldId]="id + '-outfit'"
          [container]="container()"
          [value]="draft().outfit"
          [disabled]="saving()"
          (changed)="set('outfit', $event)"
        />

        <qt-disguise-text-field
          [fieldId]="id + '-wearer-notes'"
          [hint]="wearerNotesHint"
          [value]="draft().wearerNotes"
          [disabled]="saving()"
          (changed)="set('wearerNotes', $event)"
        />

        <qt-item-folder-field
          [fieldId]="id + '-folder'"
          [folders]="tree.folders()"
          [value]="draft().folder"
          rootLabel="Disguises (top level)"
          placeholder="e.g., Nobility/Russian"
          hint="Where it hangs for your browsing; it never changes who may wear it."
          labelClass="text-sm qt-text block mb-1"
          inputClass="qt-input qt-input-sm w-full"
          selectClass="qt-select qt-select-sm w-full"
          (changed)="set('folder', $event)"
        />

        @if (disguise(); as existing) {
          <label class="flex items-start gap-2 text-sm qt-text">
            <input
              type="checkbox"
              class="qt-checkbox mt-0.5"
              [checked]="draft().archived"
              [disabled]="saving()"
              (change)="set('archived', $any($event.target).checked)"
            />
            <span>Archived
              <span class="block qt-text-xs qt-text-secondary">Packed away: kept, but no longer offered to anyone.</span>
            </span>
          </label>
          <qt-item-pictures-section [spec]="pictures" [container]="container()" [itemId]="existing.id" [itemTitle]="existing.name" />
          <qt-disguise-held-mail [container]="container()" [disguiseId]="existing.id" [disguiseName]="existing.name" />
        }
      </div>
      <ng-container qtModalFooter>
        <div class="flex items-center justify-end gap-2">
          @if (formError(); as error) {
            <p role="alert" class="qt-text-xs qt-text-destructive mr-auto">{{ error }}</p>
          }
          <button type="button" class="qt-button-secondary qt-button-sm" (click)="closed.emit()" [disabled]="saving()">Cancel</button>
          <button type="button" class="qt-button-primary qt-button-sm" (click)="save()" [disabled]="saving()">{{
            saving() ? 'Saving…' : 'Save'
          }}</button>
        </div>
      </ng-container>
    </qt-modal>`,
})
export class DisguiseEditor {
  /** The shelf a new disguise is made on; an edited one's own shelf. */
  readonly container = input.required<DisguiseContainer>();
  readonly containerLabel = input.required<string>();
  /** null to create. */
  readonly disguise = input.required<DisguiseWithOrigin | null>();
  readonly initialFolder = input('');
  readonly mutations = input.required<Pick<DisguiseMutations, 'create' | 'update'>>();

  readonly closed = output<void>();
  readonly saved = output<void>();

  private readonly toasts = inject(ToastService);

  protected readonly id = `qt-disguise-${++nextEditorId}`;
  protected readonly pictures = DISGUISE_PICTURES;
  protected readonly hints = PROMPT_FIELD_HINTS;
  protected readonly wearerNotesHint = WEARER_NOTES_HINT;
  protected readonly variants = PROMPT_VARIANTS;
  protected readonly nameMax = DISGUISE_NAME_MAX;
  protected readonly maxAliases = DISGUISE_MAX_ALIASES;
  protected readonly aliasHint = `Other names the disguise answers to — “the Count”, “Orlov”. Press Enter or a comma after each; Backspace in an empty field takes the last one off. Up to ${DISGUISE_MAX_ALIASES}.`;
  protected readonly title = computed(() => {
    const disguise = this.disguise();
    return disguise ? `Edit ${disguise.name}` : 'New disguise';
  });

  // The disguise is the one the editor was opened with, never a query's, so a
  // refetch cannot reach what is being typed.
  private readonly opening = computed<DisguiseDraft>(() => disguiseDraftOf(this.disguise(), this.initialFolder()));
  protected readonly draft = linkedSignal<DisguiseDraft>(() => this.opening());
  protected readonly dirty = computed(() => !jsonEqual(this.draft(), this.opening()));
  protected readonly pronouns: ValueBinding<DisguiseDraft['pronouns']> = {
    value: computed(() => this.draft().pronouns),
    change: (value) => this.set('pronouns', value),
  };
  protected readonly saving = signal(false);
  protected readonly nameRefusal = signal<string | null>(null);
  protected readonly formError = signal<string | null>(null);

  protected readonly tree = injectDisguiseFolders(() => this.container());

  protected set<K extends keyof DisguiseDraft>(key: K, value: DisguiseDraft[K]): void {
    this.draft.update((draft) => ({ ...draft, [key]: value }));
    if (key === 'name') this.nameRefusal.set(null);
    this.formError.set(null);
  }

  protected setPrompt(key: PromptKey, value: string): void {
    this.set('prompts', { ...this.draft().prompts, [key]: value });
  }

  protected async save(): Promise<void> {
    const draft = this.draft();
    const disguise = this.disguise();
    const name = draft.name.trim();
    if (!name) {
      this.nameRefusal.set('Every disguise needs a name to answer to.');
      return;
    }
    const age = parseDisguiseAge(draft.age);
    if (age === undefined) {
      this.formError.set('An age is a whole number of years, or nothing at all.');
      return;
    }
    const pronouns = cleanDisguisePronouns(draft.pronouns);
    if (pronouns === undefined) {
      this.formError.set('Custom pronouns need all three parts, or none.');
      return;
    }
    const fields = disguiseFields(draft, { name, age, pronouns });
    this.saving.set(true);
    try {
      if (!disguise) {
        await this.mutations().create(this.container(), { ...fields, metadata: {} });
        this.toasts.success(`"${name}" is stitched and hung`);
      } else {
        await this.mutations().update(this.container(), disguise.id, {
          ...fields,
          ...(draft.archived !== !!disguise.archivedAt ? { archived: draft.archived } : {}),
        });
        this.toasts.success('Saved');
      }
      this.saved.emit();
    } catch (error) {
      if (error instanceof DisguiseRequestError && error.code === 'NAME_TAKEN') {
        this.nameRefusal.set(describeDisguiseRefusal(error, 'That name is taken'));
      } else {
        this.toasts.error(describeDisguiseRefusal(error, 'The disguise would not be saved'));
      }
    } finally {
      this.saving.set(false);
    }
  }
}
