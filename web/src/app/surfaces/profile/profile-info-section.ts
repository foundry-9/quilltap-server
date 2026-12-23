import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { formatDateTime } from '@/lib/format-time';
import type { UserProfile } from '@/lib/ui/profile';

import { copyToClipboard } from '../../ui/copy-to-clipboard';
import { Icon } from '../../ui/icon';

function formatDate(value: string | null): string {
  return formatDateTime(value, { monthStyle: 'long' }) || 'Never';
}

/** The account's own facts, read-only. The port of `components/profile/ProfileInfoSection.tsx`. */
@Component({
  selector: 'qt-profile-info-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'block' },
  template: `
    <div class="qt-card">
      <div class="qt-card-header">
        <h2 class="text-xl font-semibold">Account Information</h2>
        <p class="qt-text-muted text-sm mt-1">System information about your account</p>
      </div>
      <div class="qt-card-body">
        <dl>
          @for (field of fields(); track field.label) {
            <div class="flex items-center justify-between py-3 border-b qt-border-default last:border-b-0">
              <div>
                <dt class="qt-text-label text-sm">{{ field.label }}</dt>
                <dd class="qt-text-primary font-mono text-sm mt-1">{{ field.value }}</dd>
              </div>
              @if (field.copyable) {
                <button
                  type="button"
                  class="qt-copy-button qt-copy-button-icon ml-2"
                  [class.qt-copy-button-success]="clipboard.copied()"
                  title="Copy to clipboard"
                  [attr.aria-label]="'Copy ' + field.label"
                  (click)="clipboard.copy(field.value)"
                >
                  <qt-icon [name]="clipboard.copied() ? 'check' : 'copy'" class="w-4 h-4" />
                </button>
              }
            </div>
          }
        </dl>
      </div>
    </div>
  `,
})
export class ProfileInfoSection {
  readonly profile = input.required<UserProfile>();

  /** One is enough: only the user id is copyable. */
  protected readonly clipboard = copyToClipboard();
  protected readonly fields = computed(() => {
    const profile = this.profile();
    return [
      { label: 'User ID', value: profile.id, copyable: true },
      { label: 'Username', value: profile.username, copyable: false },
      { label: 'Account Created', value: formatDate(profile.createdAt), copyable: false },
      { label: 'Last Updated', value: formatDate(profile.updatedAt), copyable: false },
    ];
  });
}
