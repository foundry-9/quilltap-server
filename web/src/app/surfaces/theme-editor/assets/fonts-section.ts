import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';

import type { DraftDetail } from '@/lib/themes/drafts/types';
import { formatFontFamily } from '@/lib/themes/engine/client';
import {
  FONT_EXTENSIONS,
  PROPRIETARY,
  becomesWoff2,
  familiesInUse,
  fontEntries,
  fontFamilies,
  sampleWeight,
  type FontEntry,
} from '@/lib/ui/theme-editor/assets-model';
import { themeDraftAction } from '@/lib/ui/theme-editor/drafts-client';
import { formatBytes } from '@/lib/utils/format-bytes';

import { DraftOperations } from '../draft-saver';
import { DraftEditing } from '../editing';
import { FileChooser } from '../file-chooser';
import { AddFontDialog, EditFontDialog, asFontStyle } from './font-dialogs';
import { ConfirmRemoveDialog, ProprietaryNote } from './shared';

const SAMPLE = 'The quick brown fox jumps over the lazy dog — 0123456789';

/** One face of a family, with a line set in it. The port of `FontFaceRow`. */
@Component({
  selector: 'qt-font-face-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block space-y-1' },
  template: `
    @let entry = face();
    <div class="flex items-start justify-between gap-2 flex-wrap">
      <div class="qt-text-small">
        <span class="font-medium">Weight {{ entry.weight ?? '400' }}</span>, {{ entry.style ?? 'normal' }}<span class="qt-text-secondary"> · {{ entry.license ?? 'no licence named' }}</span>@if (entry.licenseFile) {<span class="qt-text-secondary"> · licence text in {{ entry.licenseFile }}</span>}
        <div class="qt-text-xs qt-text-muted font-mono">{{ entry.src }}{{ entry.file ? ' · ' + formatBytes(entry.file.size) : ' · the file is missing' }}</div>
      </div>
      <div class="flex gap-1">
        <button type="button" class="qt-button qt-button-ghost qt-button-sm" [disabled]="disabled()" [attr.aria-label]="'Edit ' + name()" (click)="edited.emit()">Edit</button>
        <button type="button" class="qt-button qt-button-ghost qt-button-sm" [disabled]="disabled()" [attr.aria-label]="'Remove ' + name()" (click)="removed.emit()">Remove</button>
      </div>
    </div>
    <p class="qt-text-large truncate" [style.font-family]="family()" [style.font-weight]="sampleWeight(entry.weight)" [style.font-style]="asFontStyle(entry.style)">{{ SAMPLE }}</p>
    <div class="flex gap-2 flex-wrap">
      @if (entry.file?.font?.embedding === 'restricted') {
        <span class="qt-badge-warning">The font’s own tables forbid embedding</span>
      }
      @if (becomesWoff2(entry.src)) {
        <span class="qt-badge-info">Becomes WOFF2 at install</span>
      }
      @if (entry.file?.font?.variable) {
        <span class="qt-badge-secondary">Variable</span>
      }
    </div>
  `,
})
export class FontFace {
  readonly face = input.required<FontEntry>();
  readonly disabled = input(false);
  readonly edited = output<void>();
  readonly removed = output<void>();

  protected readonly SAMPLE = SAMPLE;
  protected readonly asFontStyle = asFontStyle;
  protected readonly becomesWoff2 = becomesWoff2;
  protected readonly formatBytes = formatBytes;
  protected readonly sampleWeight = sampleWeight;
  protected readonly name = computed(() => faceName(this.face()));
  protected readonly family = computed(() => `${formatFontFamily(this.face().family)}, system-ui`);
}

const faceName = (face: FontEntry): string => `${face.family} ${face.weight ?? '400'} ${face.style ?? 'normal'}`;

/**
 * The Fonts section. The port of
 * `components/theme-editor/assets/FontsSection.tsx`.
 *
 * One card per family the manifest declares, listing its faces (weight,
 * style, licence, file) with a sample line in each; "Add font" reads each
 * chosen file, lets the author correct what was read, and asks for the
 * licence once for the batch. A font whose own tables forbid embedding is
 * flagged; a `.ttf` or `.otf` is marked as becoming WOFF2 at install; a
 * family no font-family token names says so.
 */
@Component({
  selector: 'qt-atelier-fonts',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AddFontDialog, ConfirmRemoveDialog, EditFontDialog, FileChooser, FontFace, ProprietaryNote],
  host: { class: 'block' },
  template: `
    <div class="px-4 pb-4 space-y-4">
      <div class="flex items-center gap-2 flex-wrap">
        <qt-file-chooser label="Add font" [accept]="FONT_ACCEPT" [multiple]="true" [disabled]="operations.busy()" (chosen)="adding.set($event)" />
        <span class="qt-text-xs qt-text-secondary">WOFF2, WOFF, TrueType or OpenType; several at once for a family’s weights.</span>
      </div>
      @if (anyProprietary()) {
        <qt-proprietary-note />
      }
      @if (!previewing() && families().length > 0) {
        <p class="qt-text-xs qt-text-muted">The samples are drawn in the draft’s fonts while the preview is on.</p>
      }
      @for (group of families(); track group.family.toLowerCase()) {
        <section class="qt-card p-3 space-y-2" [attr.aria-label]="'Font family ' + group.family">
          <h4 class="qt-heading-4">{{ group.family }}</h4>
          @if (!inUse().has(group.family.toLowerCase())) {
            <p class="qt-text-xs qt-text-warning flex items-center gap-2 flex-wrap">
              No font-family token names this family yet, so nothing is set in it.
              <button type="button" class="qt-button qt-button-ghost qt-button-sm" (click)="fontTokensWanted.emit()">Open the font stacks</button>
            </p>
          }
          <ul class="space-y-3">
            @for (face of group.faces; track face.index) {
              <li class="border-t qt-border-default pt-2">
                <qt-font-face-row [face]="face" [disabled]="operations.busy()" (edited)="editing.set(face)" (removed)="removing.set(face)" />
              </li>
            }
          </ul>
        </section>
      } @empty {
        <p class="qt-text-small qt-text-muted">This theme carries no fonts of its own; it sets type in fonts the reader already has.</p>
      }
    </div>

    @if (adding(); as files) {
      <qt-add-font-dialog [files]="files" [draftId]="detail().id" (closed)="adding.set(null)" />
    }
    @if (editing(); as face) {
      <qt-edit-font-dialog [face]="face" [detail]="detail()" (closed)="editing.set(null)" />
    }
    <qt-confirm-remove-dialog [open]="removing() !== null" title="Remove this font?" confirmLabel="Remove font" [remove]="remove" (closed)="removing.set(null)">
      <p>{{ removingName() }} leaves the theme’s font list.</p>
      <p>Its file goes with it unless something else still names it.</p>
    </qt-confirm-remove-dialog>
  `,
})
export class FontsSection {
  readonly detail = input.required<DraftDetail>();
  /** The preview is on, so the draft's faces are loaded and the samples drawn in them. */
  readonly previewing = input.required<boolean>();
  /** The section holding the font-family tokens is to be opened. */
  readonly fontTokensWanted = output<void>();

  protected readonly operations = inject(DraftOperations);
  private readonly tokens = inject(DraftEditing).tokens;
  protected readonly FONT_ACCEPT = FONT_EXTENSIONS.join(',');
  protected readonly adding = signal<readonly File[] | null>(null);
  protected readonly editing = signal<FontEntry | null>(null);
  protected readonly removing = signal<FontEntry | null>(null);

  private readonly entries = computed(() => fontEntries(this.detail().manifest, this.detail().files));
  protected readonly families = computed(() => fontFamilies(this.entries()));
  protected readonly inUse = computed(() => familiesInUse(this.tokens()));
  protected readonly anyProprietary = computed(() => this.entries().some((entry) => entry.license === PROPRIETARY));
  protected readonly removingName = computed(() => {
    const face = this.removing();
    return face ? faceName(face) : '';
  });

  protected readonly remove = async (): Promise<boolean> => {
    const face = this.removing();
    if (!face) return false;
    const result = await this.operations.run((manifestRevision, id) => themeDraftAction(id, 'remove-font', { manifestRevision, index: face.index }));
    return result.ok;
  };
}
