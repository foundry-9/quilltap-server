import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';

import type { CharacterResponse } from '@/lib/api/contract/responses/characters';
import { getErrorMessage } from '@/lib/error-utils';
import { PROGRESSIONS_METADATA_KEY } from '@/lib/progressions/schema';
import { apiFetch } from '@/lib/query/fetcher';
import { editableMetadata, metadataPatchForSave, parseMetadataDraft } from '@/lib/ui/character/metadata-draft';

import { Modal, ModalFooter } from '../../../ui/modal';
import { ToastService } from '../../../ui/toast.service';
import { characterRequest } from '../character-request';
import { elementId } from '../element-id';
import { CharacterPageContext } from '../page-context';
import { SECTION_CARD } from '../section-card';

const SAVE_FAILURE = 'metadata.json could not be saved.';

/**
 * The Metadata card: the character's freeform fact sheet, the vault's
 * `metadata.json`. The card lists its keys; *Edit metadata.json…* opens the
 * JSON in a dialog. The port of `MetadataCard`
 * (`app/aurora/[id]/cards/MetadataCard.tsx`).
 *
 * The reserved `progressions` key is the Progressions card's, so it is kept
 * out of the editor, and a save sends a key-level patch
 * (`?action=patch-metadata`): the keys held are set, those opened with and
 * gone are unset, and nothing else is touched. So the progressions, and any
 * key a tool wrote meanwhile, survive.
 */
@Component({
  selector: 'qt-character-metadata-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter, SECTION_CARD],
  host: { class: 'block' },
  template: `
    <qt-section-card title="Metadata" anchor="metadata">
      <ng-template qtCardDescription>
        The freeform fact sheet in the vault’s <code>metadata.json</code>: keys of your own that Pascal’s custom tools can test (<code>when.metadata.&lt;key&gt;</code>). It never reaches a model as written. Progressions live here too, under their own card.
      </ng-template>
      <ng-template qtCardActions>
        <button
          type="button"
          class="qt-button-secondary"
          [disabled]="page.readOnly() || !hasVault()"
          [title]="hasVault() ? 'Edit the keys in metadata.json' : 'This character has no vault yet; save any particular once to provision one.'"
          (click)="openEditor()"
        >
          Edit metadata.json…
        </button>
      </ng-template>

      @if (keys().length === 0) {
        <p class="qt-text-small qt-text-secondary">No keys of your own yet.</p>
      } @else {
        <p class="qt-text-small">
          {{ keys().length === 1 ? '1 key' : keys().length + ' keys' }}: @for (key of keys(); track key; let first = $first) {{{ first ? '' : ', ' }}<code>{{ key }}</code>}
        </p>
      }
    </qt-section-card>

    <!-- Not guarded against a stray click: React's dialog is not either. -->
    <qt-modal
      [open]="open()"
      [title]="'metadata.json — ' + page.name()"
      maxWidth="2xl"
      [showCloseButton]="true"
      [dirty]="false"
      (closed)="close()"
    >
      <div class="space-y-2">
        <label [attr.for]="fieldId" class="qt-label block">Keys (a JSON object)</label>
        <textarea
          #text
          [id]="fieldId"
          class="qt-input font-mono text-sm"
          [class.qt-border-destructive]="error()"
          rows="14"
          spellcheck="false"
          [value]="draft()"
          [attr.aria-invalid]="error() ? true : null"
          [attr.aria-describedby]="fieldId + '-hint'"
          (input)="edit(text.value)"
        ></textarea>
        <p [id]="fieldId + '-hint'" class="qt-text-small" [class]="error() ? 'qt-text-destructive' : 'qt-text-secondary'">
          {{ error() ?? reservedNote }}
        </p>
      </div>

      <ng-container qtModalFooter>
        <div class="flex justify-end gap-2">
          <button type="button" class="qt-button-secondary" [disabled]="saving()" (click)="open.set(false)">Cancel</button>
          <button type="button" class="qt-button-primary" [disabled]="saving()" (click)="save()">{{ saving() ? 'Saving…' : 'Save' }}</button>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class MetadataCard {
  protected readonly page = inject(CharacterPageContext);
  private readonly toasts = inject(ToastService);

  protected readonly fieldId = elementId('metadata');
  protected readonly reservedNote = `The "${PROGRESSIONS_METADATA_KEY}" key is kept as it is and edited on the Progressions card.`;
  protected readonly hasVault = computed(() => !!this.page.character().characterDocumentMountPointId);
  protected readonly keys = computed(() => Object.keys(editableMetadata(this.page.character().metadata)));
  protected readonly open = signal(false);
  protected readonly draft = signal('');
  protected readonly error = signal<string | null>(null);
  protected readonly saving = signal(false);
  private openedKeys: string[] = [];

  protected async openEditor(): Promise<void> {
    // Start from the file as it is now, not the page's copy: a character's
    // own edit or one of Pascal's may have landed since the page was read.
    let source: unknown = this.page.character().metadata;
    try {
      const { character } = await apiFetch<CharacterResponse>(`/api/v1/characters/${this.page.characterId()}`, { cache: 'no-store' });
      source = character?.metadata;
    } catch {
      // The page's copy will do: a save touches only the keys it names.
    }
    const current = editableMetadata(source);
    this.openedKeys = Object.keys(current);
    this.draft.set(this.openedKeys.length === 0 ? '{\n  \n}' : JSON.stringify(current, null, 2));
    this.error.set(null);
    this.open.set(true);
  }

  protected edit(text: string): void {
    this.draft.set(text);
    this.error.set(null);
  }

  protected close(): void {
    if (!this.saving()) this.open.set(false);
  }

  protected async save(): Promise<void> {
    const parsed = parseMetadataDraft(this.draft());
    if ('error' in parsed) {
      this.error.set(parsed.error);
      return;
    }
    this.saving.set(true);
    try {
      await characterRequest(
        `/api/v1/characters/${this.page.characterId()}?action=patch-metadata`,
        { method: 'PUT', body: metadataPatchForSave(parsed.value, this.openedKeys) },
        SAVE_FAILURE,
      );
      await this.page.reload();
      this.toasts.success('metadata.json saved.');
      this.open.set(false);
    } catch (error) {
      const message = getErrorMessage(error, SAVE_FAILURE);
      this.error.set(message);
      this.toasts.error(message);
    } finally {
      this.saving.set(false);
    }
  }
}
