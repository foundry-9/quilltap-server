import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';

import { orderProfilesByChatUse, resolveDefaultConnectionProfileId } from '@/lib/llm/profile-usage';

import { injectConnectionProfiles } from '../../data/profiles';
import { Avatar } from '../../ui/avatar';
import { Icon } from '../../ui/icon';
import { Modal, ModalFooter } from '../../ui/modal';
import { Spinner } from '../../ui/spinner';
import { ToastService } from '../../ui/toast.service';
import { SalonDialogRef } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { RoomSeats } from './room-seats';

interface ProfileRow {
  id: string;
  name: string;
  provider?: string;
  modelName?: string;
}

/**
 * Which model takes a seat the operator gives up that has none of its own: the
 * port of `SelectLLMProfileDialog`. Opened with `{ participantId }`.
 */
@Component({
  selector: 'qt-select-llm-profile-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Avatar, Icon, Modal, ModalFooter, Spinner],
  host: { class: 'contents' },
  template: `
    @if (character(); as character) {
      <qt-modal title="Hand Off Character to AI" maxWidth="md" [dirty]="false" (closed)="dialog.close()">
        <div class="space-y-4">
          <div class="flex items-center gap-3 p-3 qt-card">
            <qt-avatar [name]="character.name" [src]="character" size="md" styleOverride="RECTANGULAR" />
            <div>
              <div class="font-semibold">{{ character.name }}</div>
              <div class="qt-text-xs">Will be controlled by AI</div>
            </div>
          </div>
          <div>
            <span class="qt-label mb-2 block">Select an LLM Connection Profile</span>
            @if (profiles.isLoading()) {
              <div class="flex items-center gap-2 qt-text-small py-4"><qt-spinner class="h-4 w-4" />Loading profiles...</div>
            } @else {
              <div class="space-y-2 max-h-64 overflow-y-auto">
                @for (profile of profiles.data() ?? []; track profile.id) {
                  <label
                    class="flex items-center gap-3 p-3 rounded-lg cursor-pointer transition-colors"
                    [class]="chosen() === profile.id ? 'qt-option-selected' : 'qt-card hover:qt-bg-muted/50'"
                  >
                    <input type="radio" name="connectionProfile" class="sr-only" [value]="profile.id" [checked]="chosen() === profile.id" (change)="picked.set(profile.id)" />
                    <div class="flex-1">
                      <div class="font-medium">{{ profile.name }}</div>
                      @if (profile.modelName) {
                        <div class="qt-text-xs">{{ profile.provider ? profile.provider + ': ' : '' }}{{ profile.modelName }}</div>
                      }
                    </div>
                    @if (chosen() === profile.id) {
                      <qt-icon name="check" class="w-5 h-5 qt-text-brand" />
                    }
                  </label>
                } @empty {
                  <div class="qt-text-small py-4 text-center">
                    No connection profiles available.<br />
                    <span class="qt-text-xs">Please create one in Settings → Connection Profiles.</span>
                  </div>
                }
              </div>
            }
          </div>
          <p class="qt-text-xs">
            The selected profile will be used when this character speaks. You can change this later in the chat settings.
          </p>
        </div>
        <ng-container qtModalFooter>
          <div class="flex justify-end gap-2">
            <button type="button" class="qt-button qt-button-secondary" (click)="dialog.close()">Cancel</button>
            <button type="button" class="qt-button qt-button-primary" [disabled]="profiles.isLoading() || !chosen()" (click)="handOff()">Assign & Hand Off</button>
          </div>
        </ng-container>
      </qt-modal>
    }
  `,
})
export class SelectLlmProfileDialog {
  protected readonly dialog = inject<SalonDialogRef<{ participantId: string }>>(SalonDialogRef);
  private readonly session = inject(SalonSession);
  private readonly seats = inject(RoomSeats);
  private readonly toasts = inject(ToastService);

  protected readonly character = computed(
    () => this.session.participantData().find((seat) => seat.id === this.dialog.payload.participantId)?.character ?? null,
  );
  protected readonly profiles = injectConnectionProfiles<ProfileRow>({ select: orderProfilesByChatUse });
  protected readonly picked = signal<string | null>(null);
  protected readonly chosen = computed(() => {
    const rows = this.profiles.data() ?? [];
    return this.picked() ?? resolveDefaultConnectionProfileId(null, rows) ?? rows[0]?.id ?? null;
  });

  constructor() {
    effect(() => {
      const error = this.profiles.error();
      if (!error) return;
      console.error('[SelectLLMProfileDialog] Failed to fetch profiles', { error: error.message });
      untracked(() => this.toasts.error('Failed to load connection profiles'));
    });
  }

  protected handOff(): void {
    const profileId = this.chosen();
    if (!profileId) return;
    void this.seats.handOff(this.dialog.payload.participantId, profileId);
    this.dialog.close();
  }
}
