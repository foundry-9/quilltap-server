import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import { DEFAULT_SUBSYSTEM_DEFINITIONS, type SubsystemId } from '@/lib/foundry/subsystem-defaults';
import type { DraftDetail } from '@/lib/themes/drafts/types';
import { authorValue, imageUrl, parseTags, pictureFiles, readAuthor, readTags, subsystemFields } from '@/lib/ui/theme-editor/assets-model';
import { themeDraftAction } from '@/lib/ui/theme-editor/drafts-client';

import { draftOf } from '../../../data/draft';
import { checkedOf, mintId, openOf, valueOf } from '../dom';
import { DraftOperations } from '../draft-saver';
import { SelectValue } from '../select-value';

const SUBSYSTEM_IDS = Object.keys(DEFAULT_SUBSYSTEM_DEFINITIONS) as SubsystemId[];

/** What the dark-mode switch does, from how the app treats `supportsDarkMode` today. */
export const DARK_MODE_EXPLAINED =
  'This is a label, not a lock. Unticked, the Appearance settings show the theme in light only and without the dark-mode badge. A reader who prefers the dark still sees it dark: Quilltap draws the dark mode from this theme’s dark values where it sets them, and from the house defaults where it does not.';

const NO_PICTURE = 'none';

type SubsystemField = 'name' | 'description' | 'thumbnail' | 'backgroundImage';

/** One subsystem's name, description and pictures. The port of `SubsystemForm`. */
@Component({
  selector: 'qt-subsystem-form',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [SelectValue],
  host: { class: 'block' },
  template: `
    @let house = def();
    <div class="px-3 pb-3 space-y-3">
      <div class="grid gap-3 grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]">
        <div>
          <label [attr.for]="uid + '-name'" class="qt-label">Name</label>
          <input [id]="uid + '-name'" class="qt-input w-full" maxlength="100" [value]="fields.value().name" [placeholder]="house.name" (input)="set('name', valueOf($event))" />
        </div>
        <div>
          <label [attr.for]="uid + '-description'" class="qt-label">Description</label>
          <input [id]="uid + '-description'" class="qt-input w-full" maxlength="500" [value]="fields.value().description" [placeholder]="house.description" (input)="set('description', valueOf($event))" />
        </div>
        @for (picture of pictureFields(); track picture.key) {
          <div class="space-y-1">
            <label [attr.for]="uid + '-' + picture.key" class="qt-label">{{ picture.label }}</label>
            <select [id]="uid + '-' + picture.key" class="qt-select w-full" [qtSelectValue]="picture.value" (change)="set(picture.key, valueOf($event))">
              <option value="">Quilltap’s own</option>
              <option [value]="NO_PICTURE">None</option>
              @for (path of picture.options; track path) {
                <option [value]="path">{{ path }}</option>
              }
            </select>
            <div class="h-16 w-28 qt-bg-muted rounded overflow-hidden flex items-center justify-center">
              @if (picture.shown) {
                <img [src]="picture.shown" alt="" class="max-w-full max-h-full object-cover" />
              } @else {
                <span class="qt-text-xs qt-text-muted">No picture</span>
              }
            </div>
          </div>
        }
      </div>
      <p class="qt-text-xs qt-text-secondary">An empty name or description keeps Quilltap’s own, shown greyed in the box.</p>
      @if (error()) {
        <p role="alert" class="qt-text-small qt-text-destructive">{{ error() }}</p>
      }
      <div class="flex justify-end">
        <button type="button" class="qt-button qt-button-primary qt-button-sm" [disabled]="!fields.dirty() || operations.busy()" (click)="save()">Save {{ house.name }}</button>
      </div>
    </div>
  `,
})
export class SubsystemForm {
  readonly detail = input.required<DraftDetail>();
  readonly subsystem = input.required<SubsystemId>();

  protected readonly operations = inject(DraftOperations);
  protected readonly uid = mintId('subsystem');
  protected readonly NO_PICTURE = NO_PICTURE;
  protected readonly valueOf = valueOf;
  protected readonly error = signal<string | null>(null);

  protected readonly def = computed(() => DEFAULT_SUBSYSTEM_DEFINITIONS[this.subsystem()]);
  private readonly server = computed(() => subsystemFields(this.detail().manifest, this.subsystem()));
  protected readonly fields = draftOf(() => this.server());
  protected readonly pictureFields = computed(() => {
    const detail = this.detail();
    const pictures = pictureFiles(detail.files).map((file) => file.path);
    const field = (key: 'thumbnail' | 'backgroundImage', label: string) => {
      const value = this.fields.value()[key];
      return {
        key,
        label,
        value,
        // A picture the manifest names that the draft no longer holds is still offered, so it is not lost by looking.
        options: value && value !== NO_PICTURE && !pictures.includes(value) ? [...pictures, value] : pictures,
        shown: value === NO_PICTURE ? null : value ? imageUrl(detail, value) : this.def()[key],
      };
    };
    return [field('thumbnail', 'Thumbnail on the Foundry'), field('backgroundImage', 'Background picture on its page')];
  });

  protected set(key: SubsystemField, value: string): void {
    this.fields.update((fields) => ({ ...fields, [key]: value }));
  }

  protected async save(): Promise<void> {
    this.error.set(null);
    const fields = this.fields.value();
    const server = this.server();
    const changed: Record<string, string> = {};
    for (const key of ['name', 'description', 'thumbnail', 'backgroundImage'] as const) if (fields[key] !== server[key]) changed[key] = fields[key];
    const result = await this.operations.run(
      (manifestRevision, draftId) => themeDraftAction(draftId, 'set-subsystem', { manifestRevision, subsystem: this.subsystem(), fields: changed }),
      { toast: false },
    );
    if (!result.ok) this.error.set(result.message);
  }
}

interface ManifestForm {
  authorName: string;
  authorEmail: string;
  authorUrl: string;
  license: string;
  tags: string;
  supportsDarkMode: boolean;
}

function manifestForm(manifest: Record<string, unknown> | null): ManifestForm {
  const author = readAuthor(manifest);
  return {
    authorName: author.name,
    authorEmail: author.email,
    authorUrl: author.url,
    license: typeof manifest?.['license'] === 'string' ? manifest['license'] : '',
    tags: readTags(manifest).join(', '),
    supportsDarkMode: manifest?.['supportsDarkMode'] !== false,
  };
}

/** The manifest's own details: author, licence, tags and dark mode. The port of `ManifestDetails`. */
@Component({
  selector: 'qt-manifest-details',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    @let values = form.value();
    <section [attr.aria-labelledby]="uid + '-heading'" class="qt-card p-3 space-y-3">
      <h4 [id]="uid + '-heading'" class="qt-heading-4">The theme’s details</h4>
      <div class="grid gap-3 grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]">
        <div>
          <label [attr.for]="uid + '-author'" class="qt-label">Author</label>
          <input [id]="uid + '-author'" class="qt-input w-full" maxlength="200" [value]="values.authorName" (input)="set('authorName', valueOf($event))" />
        </div>
        <div>
          <label [attr.for]="uid + '-email'" class="qt-label">Author’s email (optional)</label>
          <input [id]="uid + '-email'" type="email" class="qt-input w-full" maxlength="200" [value]="values.authorEmail" (input)="set('authorEmail', valueOf($event))" />
        </div>
        <div>
          <label [attr.for]="uid + '-url'" class="qt-label">Author’s web address (optional)</label>
          <input [id]="uid + '-url'" type="url" class="qt-input w-full" maxlength="500" [value]="values.authorUrl" (input)="set('authorUrl', valueOf($event))" />
        </div>
      </div>
      @if (authorCleared()) {
        <p class="qt-text-xs qt-text-warning">A theme keeps its author once named; give another name rather than none.</p>
      }
      <div class="grid gap-3 grid-cols-[repeat(auto-fill,minmax(14rem,1fr))]">
        <div>
          <label [attr.for]="uid + '-licence'" class="qt-label">The theme’s licence</label>
          <input
            [id]="uid + '-licence'"
            class="qt-input w-full"
            maxlength="200"
            placeholder="e.g. MIT, or CC-BY-4.0"
            [value]="values.license"
            [attr.aria-describedby]="uid + '-licence-help'"
            (input)="set('license', valueOf($event))"
          />
          <p [id]="uid + '-licence-help'" class="qt-text-xs qt-text-secondary mt-1">For the theme itself; each font names its own licence in Fonts.</p>
        </div>
        <div>
          <label [attr.for]="uid + '-tags'" class="qt-label">Tags</label>
          <input
            [id]="uid + '-tags'"
            class="qt-input w-full"
            placeholder="dark, serif, art deco"
            [value]="values.tags"
            [attr.aria-describedby]="uid + '-tags-help'"
            [attr.aria-invalid]="tooManyTags() ? 'true' : null"
            (input)="set('tags', valueOf($event))"
          />
          <p [id]="uid + '-tags-help'" class="qt-text-xs mt-1" [class.qt-text-destructive]="tooManyTags()" [class.qt-text-secondary]="!tooManyTags()">Separated by commas; at most 20, each under 40 letters.</p>
        </div>
      </div>
      <div class="space-y-1">
        <label class="qt-text-small flex items-center gap-2">
          <input type="checkbox" [checked]="values.supportsDarkMode" [attr.aria-describedby]="uid + '-dark-help'" (change)="set('supportsDarkMode', checkedOf($event))" />
          This theme has a dark mode
        </label>
        <p [id]="uid + '-dark-help'" class="qt-text-xs qt-text-secondary">{{ DARK_MODE_EXPLAINED }}</p>
      </div>
      @if (error()) {
        <p role="alert" class="qt-text-small qt-text-destructive">{{ error() }}</p>
      }
      <div class="flex justify-end">
        <button type="button" class="qt-button qt-button-primary qt-button-sm" [disabled]="!form.dirty() || operations.busy() || tooManyTags()" (click)="save()">Save the details</button>
      </div>
    </section>
  `,
})
export class ManifestDetails {
  readonly detail = input.required<DraftDetail>();

  protected readonly operations = inject(DraftOperations);
  protected readonly uid = mintId('manifest');
  protected readonly DARK_MODE_EXPLAINED = DARK_MODE_EXPLAINED;
  protected readonly valueOf = valueOf;
  protected readonly checkedOf = checkedOf;
  protected readonly error = signal<string | null>(null);

  private readonly server = computed(() => manifestForm(this.detail().manifest));
  protected readonly form = draftOf(() => this.server());
  private readonly tags = computed(() => parseTags(this.form.value().tags));
  protected readonly tooManyTags = computed(() => this.tags().length > 20 || this.tags().some((tag) => tag.length > 40));
  private readonly author = computed(() => {
    const { authorName, authorEmail, authorUrl } = this.form.value();
    return authorValue({ name: authorName, email: authorEmail, url: authorUrl });
  });
  protected readonly authorCleared = computed(() => !this.author() && this.server().authorName !== '');

  protected set<K extends keyof ManifestForm>(key: K, value: ManifestForm[K]): void {
    this.form.update((form) => ({ ...form, [key]: value }));
  }

  protected async save(): Promise<void> {
    this.error.set(null);
    const form = this.form.value();
    const server = this.server();
    const author = this.author();
    const fields: Record<string, unknown> = {};
    if (form.authorName !== server.authorName || form.authorEmail !== server.authorEmail || form.authorUrl !== server.authorUrl) {
      if (author) fields['author'] = author;
    }
    if (form.license !== server.license) fields['license'] = form.license.trim() || null;
    if (form.tags !== server.tags) fields['tags'] = this.tags();
    if (form.supportsDarkMode !== server.supportsDarkMode) fields['supportsDarkMode'] = form.supportsDarkMode;
    const result = await this.operations.run((manifestRevision, id) => themeDraftAction(id, 'set-manifest', { manifestRevision, fields }), { toast: false });
    if (!result.ok) this.error.set(result.message);
  }
}

/**
 * The Subsystems and details section. The port of
 * `components/theme-editor/assets/DetailsSection.tsx`.
 *
 * The manifest's own details, then, per subsystem, its name, description,
 * thumbnail and background picture (one of the draft's pictures, "none", or
 * Quilltap's own). Each part saves through its named draft operation
 * (`set-manifest`, `set-subsystem`); what is being typed survives a refetch.
 */
@Component({
  selector: 'qt-atelier-details',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ManifestDetails, SubsystemForm],
  host: { class: 'block' },
  template: `
    <div class="px-4 pb-4 space-y-4">
      <qt-manifest-details [detail]="detail()" />
      <section [attr.aria-labelledby]="headingId" class="space-y-2">
        <h4 [id]="headingId" class="qt-heading-4">Subsystems</h4>
        <p class="qt-text-xs qt-text-secondary">What each part of Quilltap is called under this theme, and the pictures it wears on the Foundry and on its own page. Anything left alone stays as Quilltap has it.</p>
        <ul class="space-y-2">
          @for (subsystem of subsystems(); track subsystem.id) {
            <li class="qt-card">
              <details [open]="open() === subsystem.id" (toggle)="toggled(subsystem.id, openOf($event))">
                <summary class="p-3 cursor-pointer qt-text-small"><span class="font-medium">{{ subsystem.name || subsystem.houseName }}</span>@if (subsystem.name) {<span class="qt-text-xs qt-text-muted"> (Quilltap calls it {{ subsystem.houseName }})</span>}@if (subsystem.changed > 0) {<span class="qt-badge-secondary ml-2">{{ subsystem.changed }} changed</span>}</summary>
                @if (open() === subsystem.id) {
                  <qt-subsystem-form [detail]="detail()" [subsystem]="subsystem.id" />
                }
              </details>
            </li>
          }
        </ul>
      </section>
    </div>
  `,
})
export class DetailsSection {
  readonly detail = input.required<DraftDetail>();

  protected readonly headingId = mintId('subsystems');
  protected readonly openOf = openOf;
  protected readonly open = signal<SubsystemId | null>(null);
  protected readonly subsystems = computed(() =>
    SUBSYSTEM_IDS.map((id) => {
      const fields = subsystemFields(this.detail().manifest, id);
      return {
        id,
        name: fields.name,
        houseName: DEFAULT_SUBSYSTEM_DEFINITIONS[id].name,
        changed: Object.values(fields).filter(Boolean).length,
      };
    }),
  );

  protected toggled(id: SubsystemId, open: boolean): void {
    if (open) this.open.set(id);
    else if (this.open() === id) this.open.set(null);
  }
}
