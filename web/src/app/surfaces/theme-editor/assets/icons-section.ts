import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';

import { ICON_REGISTRY, type IconName } from '@/lib/icons/registry';
import type { DraftDetail } from '@/lib/themes/drafts/types';
import { ICON_EXTENSIONS, iconOverrides, imageUrl, isTintedIcon } from '@/lib/ui/theme-editor/assets-model';
import { themeDraftAction, themeDraftUpload } from '@/lib/ui/theme-editor/drafts-client';

import { Modal, ModalFooter } from '../../../ui/modal';
import { mintId, valueOf } from '../dom';
import { DraftOperations } from '../draft-saver';
import { FileChooser } from '../file-chooser';
import { ConfirmRemoveDialog } from './shared';

const ICON_NAMES = Object.keys(ICON_REGISTRY) as IconName[];

/** An icon's file, and whether the app tints it. */
interface Glyph {
  url: string | null;
  tinted: boolean;
}

/**
 * One icon as the app paints it: a mask over the text colour, or the picture
 * as it is. The panel wears the house default, so `qt-icon` would draw the
 * default; each glyph is painted from the file it resolves to instead. The
 * port of `IconGlyph` (`components/theme-editor/assets/IconsSection.tsx`).
 */
@Component({
  selector: 'qt-icon-file-glyph',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'inline-block',
    'aria-hidden': 'true',
    '[style.background-color]': "mask() ? 'currentColor' : null",
    '[style.mask]': 'mask()',
    '[style.background-image]': 'picture()',
    '[style.background-size]': "picture() ? 'contain' : null",
    '[style.background-repeat]': "picture() ? 'no-repeat' : null",
    '[style.background-position]': "picture() ? 'center' : null",
  },
  template: '',
})
export class IconFileGlyph {
  readonly glyph = input.required<Glyph>();

  private readonly source = computed(() => (this.glyph().url ? `url("${this.glyph().url}")` : null));
  protected readonly mask = computed(() => (this.source() && this.glyph().tinted ? `${this.source()} center / contain no-repeat` : null));
  protected readonly picture = computed(() => (this.glyph().tinted ? null : this.source()));
}

/**
 * The Icons section. The port of
 * `components/theme-editor/assets/IconsSection.tsx`.
 *
 * Every icon in Quilltap as this theme draws it, in registry order, with a
 * search by name; the ones the theme redraws are marked. Choosing one offers
 * to upload a replacement (SVG, tinted by the text colour as the app tints
 * it, or WebP, drawn as it is) or to remove the override.
 */
@Component({
  selector: 'qt-atelier-icons',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ConfirmRemoveDialog, FileChooser, IconFileGlyph, Modal, ModalFooter],
  host: { class: 'block' },
  template: `
    <div class="px-4 pb-4 space-y-3">
      <div class="flex items-center gap-2 flex-wrap">
        <label [attr.for]="searchId" class="sr-only">Search the icons by name</label>
        <input
          [id]="searchId"
          type="search"
          class="qt-input qt-text-small min-w-0 flex-1"
          placeholder="Search the icons by name"
          [value]="query()"
          (input)="query.set(valueOf($event))"
        />
        <span class="qt-text-xs qt-text-secondary">{{ redrawn() }} of {{ icons().length }} redrawn by this theme</span>
      </div>
      @if (shown().length === 0) {
        <p class="qt-text-small qt-text-muted">No icon goes by that name.</p>
      } @else {
        <ul class="grid gap-2 grid-cols-[repeat(auto-fill,minmax(6.5rem,1fr))]" aria-label="Icons">
          @for (icon of shown(); track icon.name) {
            <li>
              <button
                type="button"
                class="qt-card w-full p-2 flex flex-col items-center gap-1"
                [class.qt-border-primary]="icon.path"
                [attr.aria-label]="icon.name + (icon.path ? ', redrawn by this theme' : '')"
                (click)="choose(icon.name)"
              >
                <qt-icon-file-glyph class="w-6 h-6" [glyph]="icon.glyph" />
                <span class="qt-text-xs break-all">{{ icon.name }}</span>
                @if (icon.path) {
                  <span class="qt-badge-primary">Redrawn</span>
                }
              </button>
            </li>
          }
        </ul>
      }
    </div>

    @if (chosen(); as icon) {
      <qt-modal
        [title]="'The ' + icon.name + ' icon'"
        [subtitle]="icon.path ? 'Redrawn by this theme from ' + icon.path : 'Drawn as Quilltap draws it'"
        [busy]="operations.busy()"
        [dirty]="false"
        (closed)="chosenName.set(null)"
      >
        <div class="space-y-3">
          <div class="flex items-center gap-4">
            <qt-icon-file-glyph class="w-12 h-12" [glyph]="icon.glyph" />
            <qt-icon-file-glyph class="w-6 h-6" [glyph]="icon.glyph" />
            <span class="qt-text-brand inline-flex"><qt-icon-file-glyph class="w-6 h-6" [glyph]="icon.glyph" /></span>
          </div>
          <p class="qt-text-small">An SVG is drawn in the colour of the text around it, as Quilltap’s own icons are, so draw it in one colour on a clear ground. A WebP is drawn exactly as it is, colours and all.</p>
          @if (error()) {
            <p role="alert" class="qt-text-small qt-text-destructive">{{ error() }}</p>
          }
        </div>
        <ng-container qtModalFooter>
          <div class="flex gap-2 justify-between flex-wrap">
            <div>
              @if (icon.path) {
                <button type="button" class="qt-button qt-button-ghost" [disabled]="operations.busy()" (click)="removing.set(icon.name); chosenName.set(null)">Remove the override</button>
              }
            </div>
            <div class="flex gap-2">
              <button type="button" class="qt-button qt-button-secondary" [disabled]="operations.busy()" (click)="chosenName.set(null)">Close</button>
              <qt-file-chooser
                [label]="icon.path ? 'Upload another' : 'Upload a replacement'"
                [accept]="ICON_ACCEPT"
                buttonClass="qt-button qt-button-primary"
                [disabled]="operations.busy()"
                (chosen)="upload(icon.name, $event[0])"
              />
            </div>
          </div>
        </ng-container>
      </qt-modal>
    }

    <qt-confirm-remove-dialog [open]="removing() !== null" title="Remove this override?" confirmLabel="Remove override" [remove]="remove" (closed)="removing.set(null)">
      <p>The {{ removing() }} icon goes back to Quilltap’s own, and its file leaves the draft unless something else uses it.</p>
    </qt-confirm-remove-dialog>
  `,
})
export class IconsSection {
  readonly detail = input.required<DraftDetail>();

  protected readonly operations = inject(DraftOperations);
  protected readonly ICON_ACCEPT = ICON_EXTENSIONS.join(',');
  protected readonly searchId = mintId('icons');
  protected readonly valueOf = valueOf;
  protected readonly query = signal('');
  protected readonly chosenName = signal<IconName | null>(null);
  protected readonly removing = signal<IconName | null>(null);
  protected readonly error = signal<string | null>(null);

  protected readonly icons = computed(() => {
    const detail = this.detail();
    const overrides = iconOverrides(detail.manifest);
    return ICON_NAMES.map((name) => {
      const path: string | undefined = overrides[name];
      const house = ICON_REGISTRY[name];
      const glyph: Glyph = path
        ? { url: imageUrl(detail, path), tinted: isTintedIcon(path) }
        : { url: house.defaultFile, tinted: house.defaultMode === 'mask' };
      return { name, path, glyph };
    });
  });
  protected readonly redrawn = computed(() => this.icons().filter((icon) => icon.path).length);
  protected readonly shown = computed(() => {
    const query = this.query().trim().toLowerCase();
    return query ? this.icons().filter((icon) => icon.name.includes(query)) : this.icons();
  });
  protected readonly chosen = computed(() => this.icons().find((icon) => icon.name === this.chosenName()) ?? null);

  protected choose(name: IconName): void {
    this.error.set(null);
    this.chosenName.set(name);
  }

  protected async upload(name: IconName, file: File): Promise<void> {
    this.error.set(null);
    const result = await this.operations.run(
      (manifestRevision, id) => themeDraftUpload<{ draft: DraftDetail; path?: string }>(id, 'set-icon', file, { manifestRevision, name }),
      { toast: false },
    );
    if (result.ok) this.chosenName.set(null);
    else this.error.set(result.message);
  }

  protected readonly remove = async (): Promise<boolean> => {
    const name = this.removing();
    if (!name) return false;
    const result = await this.operations.run((manifestRevision, id) => themeDraftAction(id, 'clear-icon', { manifestRevision, name }));
    return result.ok;
  };
}
