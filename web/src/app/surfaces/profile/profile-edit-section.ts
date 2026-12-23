import { ChangeDetectionStrategy, Component, computed, inject, input, output, signal } from '@angular/core';

import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import type { UserProfile } from '@/lib/ui/profile';

import { draftOf } from '../../data/draft';
import { Icon } from '../../ui/icon';
import { ToastService } from '../../ui/toast.service';
import { AvatarPicker } from '../library/avatar-picker';

/** What the two writes answer: `{ profile }`, or the bare profile. */
type ProfileAnswer = { profile?: UserProfile } & Partial<UserProfile>;

function profileOf(answer: ProfileAnswer): UserProfile {
  return answer.profile ?? (answer as UserProfile);
}

/**
 * The operator's name, email and picture. The port of
 * `components/profile/ProfileEditSection.tsx`.
 *
 * The picture is chosen in the avatar picker, which shows All photos here: the
 * operator has no album of their own.
 */
@Component({
  selector: 'qt-profile-edit-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AvatarPicker, Icon],
  host: { class: 'block' },
  template: `
    <div class="qt-card">
      <div class="qt-card-header">
        <h2 class="text-xl font-semibold">Profile Settings</h2>
        <p class="qt-text-muted text-sm mt-1">Manage your personal information</p>
      </div>
      <div class="qt-card-body space-y-6">
        <div class="flex items-center gap-6">
          <div class="relative">
            <div class="w-24 h-24 rounded-full overflow-hidden qt-bg-muted flex items-center justify-center">
              @if (avatarSrc(); as src) {
                <img [src]="src" [alt]="profile().name || 'Profile'" width="96" height="96" class="w-full h-full object-cover" />
              } @else {
                <qt-icon name="user" class="w-12 h-12 qt-text-secondary" />
              }
            </div>
            <button
              type="button"
              class="absolute bottom-0 right-0 p-2 rounded-full qt-bg-primary qt-text-on-primary qt-shadow-lg hover:qt-bg-primary/90 transition-colors"
              title="Change avatar"
              aria-label="Change avatar"
              (click)="choosingAvatar.set(true)"
            >
              <qt-icon name="pencil" class="w-4 h-4" />
            </button>
          </div>
          <div>
            <p class="font-medium">{{ profile().name || profile().username }}</p>
            <p class="qt-text-muted text-sm">{{ profile().email || 'No email set' }}</p>
            <button type="button" class="qt-button qt-button-ghost text-sm mt-2" (click)="choosingAvatar.set(true)">Change avatar</button>
          </div>
        </div>

        <div>
          <label for="profile-name" class="qt-label block mb-2">Display Name</label>
          <input
            id="profile-name"
            type="text"
            class="qt-input w-full"
            placeholder="Enter your display name"
            maxlength="100"
            [value]="name.value()"
            (input)="name.set($any($event.target).value)"
          />
          <p class="qt-text-xs qt-text-secondary mt-1">This name is displayed throughout the application</p>
        </div>

        <div>
          <label for="profile-email" class="qt-label block mb-2">Email Address</label>
          <input
            id="profile-email"
            type="email"
            class="qt-input w-full"
            placeholder="Enter your email address"
            [value]="email.value()"
            (input)="email.set($any($event.target).value)"
          />
          <p class="qt-text-xs qt-text-secondary mt-1">
            Optional, and kept only as a note of your own: Quilltap sends no letters and asks for no login
          </p>
        </div>

        <div class="flex justify-end pt-4 border-t qt-border-default">
          <button type="button" class="qt-button qt-button-primary" [disabled]="saving() || !hasChanges()" (click)="save()">
            {{ saving() ? 'Saving...' : 'Save Changes' }}
          </button>
        </div>
      </div>
    </div>

    <qt-avatar-picker
      [open]="choosingAvatar()"
      [canClear]="!!profile().image"
      (picked)="setAvatar($event)"
      (closed)="choosingAvatar.set(false)"
    />
  `,
})
export class ProfileEditSection {
  private readonly toasts = inject(ToastService);

  readonly profile = input.required<UserProfile>();
  /** A write landed: the profile as the server has it now. */
  readonly profileUpdated = output<UserProfile>();

  protected readonly name = draftOf(() => this.profile().name || '');
  protected readonly email = draftOf(() => this.profile().email || '');
  protected readonly saving = signal(false);
  /** Whether the avatar picker is open. */
  protected readonly choosingAvatar = signal(false);
  /** Counts the pictures set here: the address stays the same when the picture behind it changes. */
  private readonly avatarRevision = signal(0);

  protected readonly hasChanges = computed(
    () => this.name.value() !== (this.profile().name || '') || this.email.value() !== (this.profile().email || ''),
  );

  protected readonly avatarSrc = computed(() => {
    const { image } = this.profile();
    if (!image) return null;
    return `${image}${image.includes('?') ? '&' : '?'}v=${this.avatarRevision()}`;
  });

  protected async save(): Promise<void> {
    this.saving.set(true);
    try {
      const answer = await apiFetch<ProfileAnswer>('/api/v1/user/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: this.name.value().trim() || null, email: this.email.value().trim() || null }),
      });
      this.profileUpdated.emit(profileOf(answer));
      this.toasts.success('Profile updated successfully');
    } catch (err) {
      const message = apiErrorMessage(err, 'Failed to update profile');
      console.error('Failed to update profile', { error: message });
      this.toasts.error(message);
    } finally {
      this.saving.set(false);
    }
  }

  /** The avatar picker's choice: a stored picture's link id, or '' to clear the picture. */
  protected async setAvatar(imageId: string): Promise<void> {
    try {
      const answer = await apiFetch<ProfileAnswer>('/api/v1/user/profile?action=set-avatar', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageId: imageId || null }),
      });
      this.profileUpdated.emit(profileOf(answer));
      this.avatarRevision.update((n) => n + 1);
      this.choosingAvatar.set(false);
      this.toasts.success('Avatar updated successfully');
    } catch (err) {
      const message = apiErrorMessage(err, 'Failed to update avatar');
      console.error('Failed to update avatar', { error: message });
      this.toasts.error(message);
    }
  }
}
