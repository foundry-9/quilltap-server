import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';

import type { AtlasContainer } from '@/lib/atlas/container';
import { joinUnder, lorebookReadError, plural, type AtlasLorebookImportSource } from '@/lib/atlas/lorebook-words';
import { describeAtlasRefusal } from '@/lib/atlas/refusal';
import {
  lorebookFolderName,
  parseLorebook,
  planLorebookImport,
  type LorebookImportResult,
  type ParsedLorebook,
} from '@/lib/sillytavern/lorebook';

import { Modal, ModalFooter } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';
import type { AtlasMutations } from './atlas-data';
import { LorebookNotes } from './lorebook-notes';

interface ChosenFile {
  fileName: string;
  raw: unknown;
  book: ParsedLorebook;
}

/**
 * The lorebook import: a SillyTavern World Info file (or a character book, or
 * a whole card carrying one) filed as Atlas entries in the tier being
 * browsed, or the lorebook a character's own imported card carried, filed in
 * that character's tier. The port of `AtlasLorebookImportDialog`
 * (`components/atlas/AtlasLorebookImportDialog.tsx`).
 *
 * A file is read and mapped in the browser with the same code the server
 * imports with, so the preview says what will be filed and what will be left
 * out before anything is written. The server reads the file again and files
 * it in one write.
 */
@Component({
  selector: 'qt-atlas-lorebook-import-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LorebookNotes, Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <qt-modal
      [title]="source().kind === 'card' ? cardTitle : 'Import a SillyTavern lorebook'"
      [subtitle]="'Into ' + containerLabel()"
      maxWidth="xl"
      [busy]="busy()"
      [dirty]="false"
      (closed)="closed.emit()"
    >
      @if (result(); as filed) {
        <div>
          <p class="text-sm">{{ filedSentence() }}</p>
          <qt-lorebook-notes [alwaysOn]="filed.alwaysOn" [losses]="filed.losses" [skipped]="filed.skipped" />
        </div>
      } @else {
        <div>
          @if (cardSentence(); as sentence) {
            <p class="text-sm qt-text-secondary">{{ sentence }}</p>
          } @else {
            <p class="text-sm qt-text-secondary">
              Choose a World Info file from SillyTavern (or a character card saved as JSON that carries a lorebook). Each entry
              becomes an atlas entry: its title is the name, its keys are the aliases, and its text is what is known of it.
            </p>
            <div class="mt-3 flex items-center gap-2">
              <button type="button" class="qt-button-secondary qt-button-sm" (click)="file.click()" [disabled]="busy()">Choose file…</button>
              <span class="text-sm qt-text-secondary truncate">{{ chosen()?.fileName ?? 'No file chosen' }}</span>
              <input
                #file
                type="file"
                accept=".json,application/json"
                class="hidden"
                aria-label="Lorebook file"
                (change)="choose($event)"
              />
            </div>
            @if (readError(); as message) {
              <p class="mt-2 text-sm qt-text-destructive">{{ message }}</p>
            }
          }

          @if (plan(); as planned) {
            <div class="mt-4">
              <p class="text-sm">{{ planSentence() }}</p>
              <qt-lorebook-notes [alwaysOn]="alwaysOnToFile()" [losses]="planned.losses" [skipped]="planned.skipped" />
            </div>
          }

          @if (source().kind === 'card' || chosen()) {
            <label class="mt-4 block">
              <span class="text-sm qt-text-secondary">File them in the folder (leave empty for the front of the atlas)</span>
              <input
                type="text"
                class="qt-input mt-1 w-full"
                [value]="folder()"
                (input)="folder.set($any($event.target).value)"
                [disabled]="busy()"
                aria-label="Folder"
              />
            </label>
          }
          @if (error(); as message) {
            <p class="mt-2 text-sm qt-text-destructive">{{ message }}</p>
          }
        </div>
      }
      <ng-container qtModalFooter>
        @if (result()) {
          <div class="flex justify-end">
            <button type="button" class="qt-button-primary" (click)="closed.emit()">Done</button>
          </div>
        } @else {
          <div class="flex justify-end gap-2">
            <button type="button" class="qt-button-secondary" (click)="closed.emit()" [disabled]="busy()">Cancel</button>
            <button type="button" class="qt-button-primary" (click)="submit()" [disabled]="!canImport()">{{
              busy() ? 'Filing…' : 'Import'
            }}</button>
          </div>
        }
      </ng-container>
    </qt-modal>
  `,
})
export class AtlasLorebookImportDialog {
  readonly container = input.required<AtlasContainer>();
  readonly containerLabel = input.required<string>();
  readonly source = input.required<AtlasLorebookImportSource>();
  /** The names already in the tier, for the preview's "already filed". */
  readonly existingNames = input.required<readonly string[]>();
  /** The folder being browsed; a book's own folder goes inside it. */
  readonly baseFolder = input.required<string>();
  readonly mutations = input.required<Pick<AtlasMutations, 'importLorebook' | 'importCardLorebook'>>();

  readonly closed = output<void>();

  private readonly toasts = inject(ToastService);
  protected readonly cardTitle = "Bring in the card's lorebook";

  protected readonly chosen = signal<ChosenFile | null>(null);
  protected readonly readError = signal<string | null>(null);
  protected readonly folder = linkedSignal(() => {
    const source = this.source();
    return source.kind === 'card' ? joinUnder(this.baseFolder(), lorebookFolderName(source.summary.name)) : '';
  });
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly result = signal<LorebookImportResult | null>(null);

  protected readonly plan = computed(() => {
    const chosen = this.chosen();
    return chosen ? planLorebookImport(chosen.book, { existingNames: this.existingNames() }) : null;
  });
  protected readonly alwaysOnToFile = computed(() => this.plan()?.items.filter((item) => item.alwaysOn).length ?? 0);

  private readonly bookName = computed(() => {
    const source = this.source();
    if (source.kind === 'card') return source.summary.name;
    const chosen = this.chosen();
    return chosen?.book.name ?? chosen?.fileName ?? null;
  });
  protected readonly canImport = computed(() => {
    const source = this.source();
    if (this.busy() || this.result()) return false;
    return source.kind === 'card' ? source.summary.toFile > 0 : (this.plan()?.items.length ?? 0) > 0;
  });

  /** What the card carries and how much is not yet filed; null for a file. */
  protected readonly cardSentence = computed(() => {
    const source = this.source();
    if (source.kind !== 'card') return null;
    const { entryCount, toFile } = source.summary;
    const name = this.bookName();
    const rest =
      toFile === 0
        ? 'Every one of them is already in this atlas.'
        : `${plural(toFile, 'entry is', 'entries are')} not yet in this character's atlas. Each becomes an atlas entry: its title is the name, its keys are the aliases, and its text is what is known of it.`;
    return `The card this character arrived on carries a lorebook${name ? `, "${name}"` : ''}, of ${plural(entryCount, 'entry', 'entries')}. ${rest}`;
  });

  protected readonly planSentence = computed(() => {
    const plan = this.plan();
    const chosen = this.chosen();
    if (!plan || !chosen) return '';
    const name = this.bookName();
    const archived = plan.items.filter((item) => item.archived).length;
    const off = archived > 0 ? `, ${archived} of them archived because they were turned off` : '';
    return `${name ? `"${name}": ` : ''}${plural(chosen.book.entries.length, 'entry', 'entries')} in the book; ${plural(plan.items.length, 'entry', 'entries')} to file${off}.`;
  });

  protected readonly filedSentence = computed(() => {
    const filed = this.result();
    if (!filed) return '';
    const where = filed.folder ? ` in the folder "${filed.folder}"` : ' at the front of the atlas';
    const off =
      filed.archived > 0
        ? `, ${filed.archived} of them folded away (archived) because they were turned off in SillyTavern`
        : '';
    return `${plural(filed.created, 'entry', 'entries')} filed${where}${off}.`;
  });

  protected async choose(event: Event): Promise<void> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.readError.set(null);
    this.chosen.set(null);
    this.error.set(null);
    try {
      const raw: unknown = JSON.parse(await file.text());
      const book = parseLorebook(raw);
      this.chosen.set({ fileName: file.name, raw, book });
      this.folder.set(joinUnder(this.baseFolder(), lorebookFolderName(book.name ?? file.name)));
    } catch (error) {
      this.readError.set(lorebookReadError(error));
    }
  }

  protected async submit(): Promise<void> {
    const source = this.source();
    const chosen = this.chosen();
    const folder = this.folder();
    this.busy.set(true);
    this.error.set(null);
    try {
      const outcome =
        source.kind === 'card'
          ? await this.mutations().importCardLorebook(source.characterId, { folder })
          : await this.mutations().importLorebook(this.container(), {
              lorebook: chosen?.raw,
              name: chosen?.fileName.replace(/\.json$/i, '') ?? null,
              folder,
            });
      this.result.set(outcome);
      this.toasts.success(`${plural(outcome.created, 'entry', 'entries')} charted in the atlas`);
    } catch (error) {
      this.error.set(describeAtlasRefusal(error, 'The lorebook would not be filed'));
    } finally {
      this.busy.set(false);
    }
  }
}
