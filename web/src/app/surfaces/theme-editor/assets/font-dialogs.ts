import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal, type OnInit } from '@angular/core';

import { getErrorMessage } from '@/lib/error-utils';
import type { DraftDetail, UploadedFontReading } from '@/lib/themes/drafts/types';
import {
  LICENCE_FILE_EXTENSIONS,
  PROPRIETARY,
  becomesWoff2,
  licenceFiles,
  licenceFromHint,
  type FontEntry,
} from '@/lib/ui/theme-editor/assets-model';
import { themeDraftAction, themeDraftUpload } from '@/lib/ui/theme-editor/drafts-client';
import { formatBytes } from '@/lib/utils/format-bytes';

import { Modal, ModalFooter } from '../../../ui/modal';
import { mintId, valueOf } from '../dom';
import { DraftOperations } from '../draft-saver';
import { FileChooser } from '../file-chooser';
import { SelectValue } from '../select-value';
import { LicencePicker, ProprietaryNote } from './shared';

export const FONT_STYLES = ['normal', 'italic', 'oblique'] as const;
export type FontStyleName = (typeof FONT_STYLES)[number];

/** `style` as one the manifest takes; `normal` for anything else. */
export const asFontStyle = (style: string | null | undefined): FontStyleName =>
  (FONT_STYLES as readonly string[]).includes(style ?? '') ? (style as FontStyleName) : 'normal';

interface PendingFont {
  file: File;
  status: 'reading' | 'ready' | 'added' | 'failed';
  family: string;
  weight: string;
  style: FontStyleName;
  /** Fields taken from the file name because the font could not be read. */
  guessed: boolean;
  reason: string | null;
  restricted: boolean;
  licenceHint: string | null;
  error: string | null;
}

const pendingFont = (file: File): PendingFont => ({
  file,
  status: 'reading',
  family: '',
  weight: '400',
  style: 'normal',
  guessed: false,
  reason: null,
  restricted: false,
  licenceHint: null,
  error: null,
});

/** What reading a font gave, as its row's fields. */
function fieldsRead(font: UploadedFontReading): Partial<PendingFont> {
  return font.read
    ? {
        status: 'ready',
        family: font.info.family,
        weight: font.info.weight,
        style: asFontStyle(font.info.style),
        restricted: font.info.embedding === 'restricted',
        licenceHint: font.info.licence,
      }
    : { status: 'ready', family: font.guess.family, weight: font.guess.weight, style: asFontStyle(font.guess.style), guessed: true, reason: font.reason };
}

/**
 * Adds one or several fonts: each read, corrected if need be, under one
 * licence. The port of `AddFontForm`
 * (`components/theme-editor/assets/FontsSection.tsx`). Mounted afresh for
 * each batch of files chosen.
 */
@Component({
  selector: 'qt-add-font-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FileChooser, LicencePicker, Modal, ModalFooter, ProprietaryNote, SelectValue],
  host: { class: 'contents' },
  template: `
    <qt-modal
      title="Add fonts"
      subtitle="Here is what each file says it is. Correct anything amiss, then name the licence they come under."
      maxWidth="2xl"
      [busy]="busy()"
      [dirty]="false"
      (closed)="closed.emit()"
    >
      <div class="space-y-4">
        <ul class="space-y-3">
          @for (row of rows(); track $index; let i = $index) {
            <li class="qt-card p-3 space-y-2" [attr.aria-label]="row.file.name">
              <div class="flex items-center justify-between gap-2 flex-wrap">
                <span class="font-mono qt-text-small">{{ row.file.name }}</span>
                <span class="qt-text-xs qt-text-muted">{{ formatBytes(row.file.size) }}{{ row.status === 'reading' ? ' · reading…' : row.status === 'added' ? ' · added' : '' }}</span>
              </div>
              @if (row.status !== 'reading' && row.status !== 'added' && row.error === null) {
                @if (row.guessed) {
                  <p class="qt-text-xs qt-text-warning">The font’s own tables could not be read{{ row.reason ? ' (' + row.reason + ')' : '' }}; the family, weight and style below are guessed from the file name. Check them.</p>
                }
                <div class="grid gap-2 @xl:grid-cols-[2fr_1fr_1fr]">
                  <div>
                    <label [attr.for]="uid + '-' + i + '-family'" class="qt-label">Family@if (row.guessed) {<span class="qt-text-xs qt-text-warning"> (guessed)</span>}</label>
                    <input [id]="uid + '-' + i + '-family'" class="qt-input w-full" maxlength="100" [value]="row.family" (input)="update(i, { family: valueOf($event) })" />
                  </div>
                  <div>
                    <label [attr.for]="uid + '-' + i + '-weight'" class="qt-label">Weight@if (row.guessed) {<span class="qt-text-xs qt-text-warning"> (guessed)</span>}</label>
                    <input [id]="uid + '-' + i + '-weight'" class="qt-input w-full" maxlength="20" placeholder="400, or 100 900" [value]="row.weight" (input)="update(i, { weight: valueOf($event) })" />
                  </div>
                  <div>
                    <label [attr.for]="uid + '-' + i + '-style'" class="qt-label">Style@if (row.guessed) {<span class="qt-text-xs qt-text-warning"> (guessed)</span>}</label>
                    <select [id]="uid + '-' + i + '-style'" class="qt-select w-full" [qtSelectValue]="row.style" (change)="update(i, { style: asFontStyle(valueOf($event)) })">
                      @for (style of FONT_STYLES; track style) {
                        <option [value]="style">{{ style }}</option>
                      }
                    </select>
                  </div>
                </div>
                <div class="flex gap-2 flex-wrap">
                  @if (row.restricted) {
                    <span class="qt-badge-warning">The font’s own tables forbid embedding</span>
                  }
                  @if (becomesWoff2(row.file.name)) {
                    <span class="qt-badge-info">Becomes WOFF2 at install; the draft keeps this file</span>
                  }
                </div>
              }
              @if (row.error) {
                <p role="alert" class="qt-text-small qt-text-destructive">{{ row.error }}</p>
              }
            </li>
          }
        </ul>
        <qt-licence-picker label="Licence, for every font above" [value]="licence()" (changed)="licence.set($event)" />
        @if (licence() === PROPRIETARY) {
          <qt-proprietary-note />
        }
        <div class="flex items-center gap-2 flex-wrap">
          <qt-file-chooser
            [label]="licenceFile() ? 'Choose another licence file' : 'Attach a licence file'"
            [accept]="LICENCE_ACCEPT"
            [disabled]="busy()"
            (chosen)="licenceFile.set($event[0])"
          />
          <span class="qt-text-xs qt-text-secondary">{{ licenceFile() ? licenceFile()?.name + ' goes in with them.' : 'Optional: the licence text (.txt or .md), kept beside the fonts.' }}</span>
        </div>
        @if (error()) {
          <p role="alert" class="qt-text-small qt-text-destructive">{{ error() }}</p>
        }
      </div>
      <ng-container qtModalFooter>
        <div class="flex gap-2 justify-end">
          <button type="button" class="qt-button qt-button-secondary" [disabled]="busy()" (click)="closed.emit()">{{ anyAdded() ? 'Done' : 'Cancel' }}</button>
          <button type="button" class="qt-button qt-button-primary" [disabled]="!canAdd()" (click)="submit()">{{ busy() ? 'Adding…' : toAdd().length === 1 ? 'Add the font' : 'Add ' + toAdd().length + ' fonts' }}</button>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class AddFontDialog implements OnInit {
  readonly files = input.required<readonly File[]>();
  readonly draftId = input.required<string>();
  readonly closed = output<void>();

  private readonly operations = inject(DraftOperations);
  protected readonly uid = mintId('add-font-row');
  protected readonly FONT_STYLES = FONT_STYLES;
  protected readonly LICENCE_ACCEPT = LICENCE_FILE_EXTENSIONS.join(',');
  protected readonly PROPRIETARY = PROPRIETARY;
  protected readonly asFontStyle = asFontStyle;
  protected readonly becomesWoff2 = becomesWoff2;
  protected readonly formatBytes = formatBytes;
  protected readonly valueOf = valueOf;

  protected readonly rows = signal<readonly PendingFont[]>([]);
  protected readonly licence = signal('');
  protected readonly licenceFile = signal<File | null>(null);
  /**
   * The licence file once uploaded, and the draft path it landed at: a retry
   * after a font fails reuses the path rather than forgetting it (#318).
   */
  private uploadedLicence: { file: File; path: string | undefined } | null = null;
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);

  protected readonly toAdd = computed(() => this.rows().filter((row) => row.status === 'ready'));
  protected readonly anyAdded = computed(() => this.rows().some((row) => row.status === 'added'));
  protected readonly canAdd = computed(
    () =>
      !this.busy() &&
      !this.rows().some((row) => row.status === 'reading') &&
      this.toAdd().length > 0 &&
      this.licence().trim() !== '' &&
      this.toAdd().every((row) => row.family.trim() !== ''),
  );

  /** Read each file once, as the dialog opens. */
  ngOnInit(): void {
    const files = this.files();
    this.rows.set(files.map(pendingFont));
    void Promise.all(files.map((file, i) => this.read(file, i))).then((hints) => {
      const named = hints.map(licenceFromHint).find((licence) => licence !== null);
      if (named) this.licence.update((current) => current || named);
    });
  }

  protected update(index: number, part: Partial<PendingFont>): void {
    this.rows.update((rows) => rows.map((row, i) => (i === index ? { ...row, ...part } : row)));
  }

  protected async submit(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      const licence = await this.addLicenceFile();
      if (!licence.ok) return;
      for (const [index, row] of this.rows().entries()) {
        if (row.status !== 'ready') continue;
        const result = await this.operations.run(
          (manifestRevision, id) =>
            themeDraftUpload<{ draft: DraftDetail; path?: string }>(id, 'add-font', row.file, {
              manifestRevision,
              license: this.licence().trim(),
              family: row.family.trim(),
              weight: row.weight.trim() || undefined,
              style: row.style,
              licenseFile: licence.path,
            }),
          { toast: false },
        );
        if (!result.ok) {
          this.update(index, { status: result.conflict ? 'ready' : 'failed', error: result.message });
          if (result.conflict) this.error.set(result.message);
          return;
        }
        this.update(index, { status: 'added', error: null });
      }
      this.closed.emit();
    } finally {
      this.busy.set(false);
    }
  }

  private async read(file: File, index: number): Promise<string | null> {
    let next: Partial<PendingFont>;
    try {
      const { font } = await themeDraftUpload<{ font: UploadedFontReading }>(this.draftId(), 'read-font', file, {});
      next = fieldsRead(font);
    } catch (error) {
      next = { status: 'failed', error: getErrorMessage(error, 'The font could not be read.') };
    }
    this.update(index, next);
    return next.licenceHint ?? null;
  }

  /** The licence file, uploaded once: where it landed, or `ok: false` when it was refused (and said so). */
  private async addLicenceFile(): Promise<{ ok: boolean; path?: string }> {
    const file = this.licenceFile();
    if (!file) return { ok: true };
    if (this.uploadedLicence?.file === file) return { ok: true, path: this.uploadedLicence.path };
    const result = await this.operations.run(
      (manifestRevision, id) => themeDraftUpload<{ draft: DraftDetail; path?: string }>(id, 'add-licence-file', file, { manifestRevision }),
      { toast: false },
    );
    if (!result.ok) {
      this.error.set(`The licence file: ${result.message}`);
      return { ok: false };
    }
    this.uploadedLicence = { file, path: result.value.path };
    return { ok: true, path: result.value.path };
  }
}

const NO_FILE = '';

/** Changes what the manifest says of one face. The port of `EditFontForm`. Mounted afresh for each face. */
@Component({
  selector: 'qt-edit-font-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LicencePicker, Modal, ModalFooter, ProprietaryNote, SelectValue],
  host: { class: 'contents' },
  template: `
    <qt-modal [title]="'Edit ' + face().family" [subtitle]="face().src" [busy]="busy()" [dirty]="false" (closed)="closed.emit()">
      <div class="space-y-3">
        <div>
          <label [attr.for]="uid + '-family'" class="qt-label">Family</label>
          <input [id]="uid + '-family'" class="qt-input w-full" maxlength="100" [value]="family()" (input)="family.set(valueOf($event))" />
        </div>
        <div class="grid gap-2 @lg:grid-cols-2">
          <div>
            <label [attr.for]="uid + '-weight'" class="qt-label">Weight</label>
            <input [id]="uid + '-weight'" class="qt-input w-full" maxlength="20" placeholder="400, or 100 900" [value]="weight()" (input)="weight.set(valueOf($event))" />
          </div>
          <div>
            <label [attr.for]="uid + '-style'" class="qt-label">Style</label>
            <select [id]="uid + '-style'" class="qt-select w-full" [qtSelectValue]="style()" (change)="style.set(asFontStyle(valueOf($event)))">
              @for (option of FONT_STYLES; track option) {
                <option [value]="option">{{ option }}</option>
              }
            </select>
          </div>
        </div>
        <qt-licence-picker [value]="licence()" (changed)="licence.set($event)" />
        @if (licence() === PROPRIETARY) {
          <qt-proprietary-note />
        }
        <div>
          <label [attr.for]="uid + '-licence-file'" class="qt-label">Licence file</label>
          <select [id]="uid + '-licence-file'" class="qt-select w-full" [qtSelectValue]="licenceFile()" (change)="licenceFile.set(valueOf($event))">
            <option [value]="NO_FILE">None</option>
            @for (file of licenceFiles(); track file.path) {
              <option [value]="file.path">{{ file.path }}</option>
            }
          </select>
        </div>
        @if (error()) {
          <p role="alert" class="qt-text-small qt-text-destructive">{{ error() }}</p>
        }
      </div>
      <ng-container qtModalFooter>
        <div class="flex gap-2 justify-end">
          <button type="button" class="qt-button qt-button-secondary" [disabled]="busy()" (click)="closed.emit()">Cancel</button>
          <button type="button" class="qt-button qt-button-primary" [disabled]="busy() || family().trim() === ''" (click)="save()">{{ busy() ? 'Saving…' : 'Save' }}</button>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class EditFontDialog implements OnInit {
  readonly face = input.required<FontEntry>();
  readonly detail = input.required<DraftDetail>();
  readonly closed = output<void>();

  private readonly operations = inject(DraftOperations);
  protected readonly uid = mintId('edit-font');
  protected readonly FONT_STYLES = FONT_STYLES;
  protected readonly NO_FILE = NO_FILE;
  protected readonly PROPRIETARY = PROPRIETARY;
  protected readonly asFontStyle = asFontStyle;
  protected readonly valueOf = valueOf;

  protected readonly family = signal('');
  protected readonly weight = signal('');
  protected readonly style = signal<FontStyleName>('normal');
  protected readonly licence = signal('');
  protected readonly licenceFile = signal(NO_FILE);
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly licenceFiles = computed(() => licenceFiles(this.detail().files));

  ngOnInit(): void {
    const face = this.face();
    this.family.set(face.family);
    this.weight.set(face.weight ?? '');
    this.style.set(asFontStyle(face.style));
    this.licence.set(face.license ?? '');
    this.licenceFile.set(face.licenseFile ?? NO_FILE);
  }

  protected async save(): Promise<void> {
    this.busy.set(true);
    this.error.set(null);
    try {
      const weight = this.weight().trim();
      const licence = this.licence().trim();
      const fields: Record<string, unknown> = {
        family: this.family().trim(),
        weight: weight === '' ? null : weight,
        style: this.style(),
        licenseFile: this.licenceFile() === NO_FILE ? null : this.licenceFile(),
      };
      if (licence) fields['license'] = licence;
      const { index } = this.face();
      const result = await this.operations.run((manifestRevision, id) => themeDraftAction(id, 'update-font', { manifestRevision, index, fields }), { toast: false });
      if (result.ok) this.closed.emit();
      else this.error.set(result.message);
    } finally {
      this.busy.set(false);
    }
  }
}
