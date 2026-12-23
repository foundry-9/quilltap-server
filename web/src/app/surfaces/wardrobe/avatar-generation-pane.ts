import { ChangeDetectionStrategy, Component, computed, inject, input, signal } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { downloadFetchedFile } from '@/lib/download-utils';
import { getErrorMessage } from '@/lib/error-utils';
import { fetchJson } from '@/lib/fetch-helpers';
import { pickProfileId } from '@/lib/profiles/pick';
import { queryKeys } from '@/lib/query/keys';
import type { EquippedSlots } from '@/lib/schemas/wardrobe.types';
import { profileLabel, type ImageProfileOption } from '@/lib/ui/wardrobe/item-image';

import { injectImageProfiles } from '../../data/profiles';
import { ToastService, toastIdFor } from '../../ui/toast.service';

const NO_PROFILES: ImageProfileOption[] = [];

/**
 * A portrait in the Outfit Builder's composition: the port of
 * `AvatarGenerationPane` (`components/wardrobe/AvatarGenerationPane.tsx`).
 *
 * In a chat it queues a new avatar there in this outfit, once; what the
 * character wears is untouched. Out of one it draws a portrait to look at,
 * which is also kept in their photos. Either may use another image profile
 * for that one picture.
 *
 * A failure's toast carries the action's stable id, so a retry that fails
 * replaces it and the next success takes it down (#651).
 */
@Component({
  selector: 'qt-avatar-generation-pane',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block qt-card py-3 px-3 qt-bg-muted/30' },
  template: `
    <div class="flex flex-wrap items-center gap-2">
      <label for="wardrobe-image-profile" class="text-sm qt-text-secondary">Image model</label>
      <select
        id="wardrobe-image-profile"
        class="qt-select flex-1 min-w-[12rem]"
        (change)="picked.set($any($event.target).value || null)"
      >
        @for (profile of profiles(); track profile.id) {
          <option [value]="profile.id" [selected]="profile.id === selected()">{{ labelOf(profile) }}</option>
        } @empty {
          <option value="" disabled selected>No image profiles configured</option>
        }
      </select>
      <button
        type="button"
        class="qt-button-secondary qt-button-sm"
        (click)="generate()"
        [disabled]="generating() || profiles().length === 0"
      >{{ generating() ? 'Generating…' : inChat() ? 'Generate avatar' : 'Preview' }}</button>
    </div>

    <p class="mt-2 qt-text-xs qt-text-small">{{
      inChat()
        ? "Replaces this chat's avatar with the staged outfit."
        : 'Generates a portrait and keeps it in ' + characterName() + "'s photos. To make it the avatar, choose it from the avatar menu's Choose from photos."
    }}</p>

    @if (!inChat() && preview(); as shown) {
      <div class="mt-3 flex flex-col sm:flex-row gap-3 items-start">
        <div class="relative">
          <img
            [src]="shown.url"
            [alt]="'Preview of ' + characterName()"
            class="qt-bg-muted rounded border qt-border-default max-h-[40cqh]"
          />
          <button
            type="button"
            (click)="preview.set(null)"
            aria-label="Close preview"
            title="Close preview (the portrait stays in their photos)"
            class="absolute top-1 right-1 w-6 h-6 rounded-full qt-bg-default border qt-border-default flex items-center justify-center qt-text-secondary hover:qt-text shadow-sm"
          >×</button>
        </div>
        <div class="flex flex-col gap-2">
          <button type="button" (click)="download()" class="qt-button-primary qt-button-sm">Download</button>
        </div>
      </div>
    }
  `,
})
export class AvatarGenerationPane {
  readonly characterId = input.required<string>();
  readonly characterName = input.required<string>();
  /** In a chat: the avatar is drawn again there. Out of one: a portrait to look at. */
  readonly chatId = input.required<string | null>();
  /** The composition to dress the portrait in. */
  readonly slots = input.required<EquippedSlots>();

  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);
  private readonly list = injectImageProfiles<ImageProfileOption>();

  protected readonly inChat = computed(() => this.chatId() !== null);
  protected readonly profiles = computed(() => this.list.data() ?? NO_PROFILES);
  // Null = "the default" until the operator picks one.
  protected readonly picked = signal<string | null>(null);
  protected readonly selected = computed(() => this.picked() ?? pickProfileId(this.profiles(), { lastResort: 'first' }));
  protected readonly generating = signal(false);
  protected readonly preview = signal<{ url: string; filename: string } | null>(null);
  // An uncensored profile is not marked here, as React does not mark it.
  protected readonly labelOf = (profile: ImageProfileOption) => profileLabel({ ...profile, isDangerousCompatible: false });

  protected async generate(): Promise<void> {
    const characterId = this.characterId();
    const chatId = this.chatId();
    const profileId = this.selected();
    // In a chat and out of one are two actions, each with its own error.
    const errorToastId = toastIdFor(chatId ? 'chat-avatar-regenerate' : 'wardrobe-preview-avatar', characterId, chatId);
    const request = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        characterId,
        equippedSlots: this.slots(),
        ...(profileId ? { imageProfileId: profileId } : {}),
      }),
    };
    this.preview.set(null);
    this.generating.set(true);
    try {
      if (chatId) {
        const result = await fetchJson<{ queued: boolean }>(`/api/v1/chats/${chatId}?action=regenerate-avatar`, request);
        if (!result.ok) {
          this.toasts.error(result.error || 'Failed to queue avatar generation', { id: errorToastId });
          return;
        }
        this.toasts.dismiss(errorToastId);
        this.toasts.success('Avatar generation queued — the new portrait will appear shortly.');
        return;
      }
      const result = await fetchJson<{ fileId: string; url: string }>('/api/v1/wardrobe?action=preview-avatar', request);
      if (!result.ok || !result.data) {
        this.toasts.error(result.error || 'Failed to generate preview', { id: errorToastId });
        return;
      }
      this.toasts.dismiss(errorToastId);
      this.preview.set({
        url: result.data.url,
        filename: `${this.characterName().replace(/[^a-zA-Z0-9]/g, '_') || 'avatar'}_preview.webp`,
      });
      // The portrait is now in the album and among the avatar rolls (#465).
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.characters.photos(characterId) });
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.characters.avatarRolls(characterId) });
    } finally {
      this.generating.set(false);
    }
  }

  protected async download(): Promise<void> {
    const preview = this.preview();
    if (!preview) return;
    try {
      await downloadFetchedFile(preview.url, preview.filename);
    } catch (error) {
      console.error('Failed to download avatar preview:', { error: getErrorMessage(error) });
      this.toasts.error('Failed to download avatar preview');
    }
  }
}
