import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import type { LibraryEntry } from '@/lib/library/source';
import { avatarRollsView, characterAlbumView, photosView, pickerView } from '@/lib/library/views';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { ToastService } from '../../ui/toast.service';
import { ImageUploadDialog } from './image-upload-dialog';
import { LibraryPickerModal, PickerFooter, PickerHeader, type LibraryPickerChoice } from './library-picker-modal';

/** The picker's choices: the album, the rolls and All photos for a character; All photos alone otherwise. */
export function avatarPickerChoices(characterId: string | null | undefined): LibraryPickerChoice[] {
  const all: LibraryPickerChoice = { key: 'all', label: 'All photos', view: pickerView(photosView()) };
  if (!characterId) return [all];
  return [
    { key: 'album', label: 'Photo Album', view: pickerView(characterAlbumView(characterId)) },
    { key: 'rolls', label: 'Avatar Rolls', view: pickerView(avatarRollsView(characterId)) },
    all,
  ];
}

/**
 * File pictures just added (an upload, an import, a generation) where the
 * avatar picker shows them: the character's album, or, with no character, My
 * Photos. Throws when one could not be filed.
 */
export async function fileForAvatarPicker(characterId: string | null | undefined, linkIds: readonly string[]): Promise<void> {
  for (const linkId of linkIds) {
    await apiFetch(characterId ? `/api/v1/characters/${encodeURIComponent(characterId)}/photos` : '/api/v1/photos', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ linkId }),
    });
  }
}

/**
 * The avatar picker: the Library in pick mode over a character's own pictures
 * (its Photo Album, its Avatar Rolls) and All photos; without a character (the
 * Profile page's avatar), All photos alone. The port of `AvatarPicker`
 * (`components/images/AvatarPicker.tsx`).
 *
 * Choosing a picture is opening it: `picked` carries its link id, or an empty
 * string for Clear Avatar. A roll is promoted first, which copies it into the
 * album, so the portrait names the album copy. The caller saves the choice
 * and closes the picker. **Import Image** adds a picture and files it where
 * the picker can show it.
 *
 * @example
 * <qt-avatar-picker [open]="choosing()" [characterId]="id()" [canClear]="!!portrait()"
 *   (picked)="saveAvatar($event)" (closed)="choosing.set(false)" />
 */
@Component({
  selector: 'qt-avatar-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ImageUploadDialog, LibraryPickerModal, PickerFooter, PickerHeader],
  host: { class: 'contents' },
  template: `
    <qt-library-picker-modal
      [open]="open()"
      title="Select Avatar"
      subtitle="Choose a picture to use as the avatar."
      [choices]="choices()"
      [initialKey]="importedKey() ?? initialChoice()"
      (picked)="pick($event)"
      (avatarChanged)="avatarChanged.emit()"
      (closed)="closed.emit()"
    >
      <ng-container qtPickerHeader>
        <button type="button" class="qt-button qt-button-primary" (click)="importing.set(true)">Import Image</button>
      </ng-container>
      <ng-container qtPickerFooter>
        @if (canClear()) {
          <button type="button" class="qt-button qt-button-ghost" (click)="clear()">Clear Avatar</button>
        }
      </ng-container>
    </qt-library-picker-modal>
    <qt-image-upload-dialog
      [open]="importing()"
      [contextType]="characterId() ? 'CHARACTER' : undefined"
      [contextId]="characterId() ?? undefined"
      generateOrientation="portrait"
      (closed)="importing.set(false)"
      (succeeded)="fileImported($event)"
    />
  `,
})
export class AvatarPicker {
  readonly open = input.required<boolean>();
  /** The character (or persona) whose album and rolls are shown; absent for the Profile page. */
  readonly characterId = input<string | null>();
  /** Offer Clear Avatar (there is an avatar to clear). */
  readonly canClear = input(false);
  /** The choice to open on (`album`, `rolls` or `all`). */
  readonly initialChoice = input<string>();

  readonly closed = output<void>();
  /** Use this stored file (a link id) as the avatar; an empty string clears it. */
  readonly picked = output<string>();
  /** A picture became the avatar through a ⋮ menu inside the picker. */
  readonly avatarChanged = output<void>();

  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);
  protected readonly choices = computed(() => avatarPickerChoices(this.characterId()));
  protected readonly importing = signal(false);
  /** Once something was imported, the picker opens where it was filed. */
  protected readonly importedKey = signal<string | undefined>(undefined);

  protected async pick(entry: LibraryEntry): Promise<void> {
    const characterId = this.characterId();
    if (!characterId || !entry.roll) {
      this.picked.emit(entry.id);
      return;
    }
    try {
      const result = await apiFetch<{ linkId: string }>(
        `/api/v1/characters/${encodeURIComponent(characterId)}/avatar-rolls/${encodeURIComponent(entry.id)}?action=set-avatar`,
        { method: 'POST' },
      );
      this.picked.emit(result.linkId);
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'The avatar could not be set'));
    }
  }

  protected clear(): void {
    this.picked.emit('');
    this.closed.emit();
  }

  /** File what was imported where the picker shows it, then show it there. */
  protected async fileImported(linkIds: string[]): Promise<void> {
    if (linkIds.length === 0) return;
    const characterId = this.characterId();
    try {
      await fileForAvatarPicker(characterId, linkIds);
      await Promise.all([
        this.queryClient.invalidateQueries({ queryKey: queryKeys.mountPoints.all }),
        this.queryClient.invalidateQueries({ queryKey: queryKeys.photos.all }),
        ...(characterId ? [this.queryClient.invalidateQueries({ queryKey: queryKeys.characters.photos(characterId) })] : []),
      ]);
      this.importedKey.set(characterId ? 'album' : 'all');
      this.toasts.success(
        characterId
          ? 'Filed in the photo album. Choose it to make it the avatar.'
          : 'Filed in My Photos. Choose it to make it the avatar.',
      );
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, 'The picture was added but could not be filed for the picker'));
    }
  }
}
