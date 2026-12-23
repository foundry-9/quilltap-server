import { ChangeDetectionStrategy, Component, inject, input, output, signal } from '@angular/core';

import type { DisguiseContainer } from '@/lib/disguises/container';
import type { CatalogueCharacter } from '@/lib/folder-browser/container-catalogue';
import { DISGUISE_NAME_MAX, type DisguiseWithOrigin } from '@/lib/schemas/disguise.types';
import { describeDisguiseRefusal } from '@/lib/ui/disguises/refusal';

import { Modal, ModalFooter } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';
import type { DisguiseMutations } from './disguises-data';

let nextDialogId = 0;

/**
 * *Copy from a Character…*: fill a new disguise from a real character's
 * outward fields (name, aliases, pronouns, age, identity, description,
 * physical description and its image prompts). A one-time copy with no live
 * link. Give it a new name to make a false name over the character's own
 * face. The port of `CopyFromCharacterDialog`
 * (`components/disguises/CopyFromCharacterDialog.tsx`).
 *
 * On success the new disguise opens in the editor.
 */
@Component({
  selector: 'qt-copy-from-character-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <qt-modal
      title="Copy from a Character"
      maxWidth="lg"
      [dirty]="false"
      [closeOnClickOutside]="!saving()"
      (closed)="closed.emit()"
    >
      <div class="space-y-3">
        <p class="qt-text-small qt-text-secondary">A tailor’s copy of a character’s outward particulars — name, aliases, pronouns, age, identity,
          description and physical description — made once, with no thread left between them. Give it a new name to
          wear their own face under a false one. It will hang in {{ containerLabel() }}.</p>

        <div class="space-y-1">
          <label class="qt-label" [attr.for]="id + '-character'">Character</label>
          <select
            [id]="id + '-character'"
            class="qt-select qt-select-sm w-full"
            [disabled]="saving()"
            (change)="characterId.set($any($event.target).value)"
          >
            <option value="" [selected]="characterId() === ''">Choose a character</option>
            @for (character of characters(); track character.id) {
              <option [value]="character.id" [selected]="character.id === characterId()">{{ character.name }}</option>
            }
          </select>
        </div>

        <div class="space-y-1">
          <label class="qt-label" [attr.for]="id + '-name'">New name (optional)</label>
          <input
            [id]="id + '-name'"
            type="text"
            class="qt-input qt-input-sm w-full"
            [value]="name()"
            [attr.maxlength]="nameMax"
            [disabled]="saving()"
            placeholder="Leave empty to keep the character's own"
            (input)="name.set($any($event.target).value)"
          />
        </div>
      </div>
      <ng-container qtModalFooter>
        <div class="flex items-center justify-end gap-2">
          <button type="button" class="qt-button-secondary qt-button-sm" (click)="closed.emit()" [disabled]="saving()">Cancel</button>
          <button
            type="button"
            class="qt-button-primary qt-button-sm"
            (click)="copy()"
            [disabled]="saving() || !characterId()"
          >{{ saving() ? 'Copying…' : 'Copy' }}</button>
        </div>
      </ng-container>
    </qt-modal>`,
})
export class CopyFromCharacterDialog {
  readonly container = input.required<DisguiseContainer>();
  readonly containerLabel = input.required<string>();
  /** The folder the copy is filed in. */
  readonly folder = input('');
  readonly characters = input.required<readonly CatalogueCharacter[]>();
  readonly mutations = input.required<Pick<DisguiseMutations, 'copyFromCharacter'>>();

  readonly closed = output<void>();
  readonly copied = output<DisguiseWithOrigin>();

  private readonly toasts = inject(ToastService);

  protected readonly id = `qt-copy-from-character-${++nextDialogId}`;
  protected readonly nameMax = DISGUISE_NAME_MAX;
  protected readonly characterId = signal('');
  protected readonly name = signal('');
  protected readonly saving = signal(false);

  protected async copy(): Promise<void> {
    const characterId = this.characterId();
    if (!characterId) return;
    this.saving.set(true);
    try {
      const name = this.name().trim();
      const folder = this.folder();
      const disguise = await this.mutations().copyFromCharacter(this.container(), {
        characterId,
        ...(name ? { name } : {}),
        ...(folder ? { folder } : {}),
      });
      this.toasts.success(`"${disguise.name}" is cut and stitched`);
      this.copied.emit(disguise);
    } catch (error) {
      this.toasts.error(describeDisguiseRefusal(error, 'The character would not be copied'));
    } finally {
      this.saving.set(false);
    }
  }
}
