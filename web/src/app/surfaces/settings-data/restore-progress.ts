import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import type { RestoreSummary } from '@/lib/backup/types';
import type { RestorePreview } from '@/lib/ui/restore/types';

import { Spinner } from '../../ui/spinner';

interface Count {
  label: string;
  value: number;
}

/**
 * What a backup holds, that it is being restored, and what was restored: the
 * port of `RestoreProgress` (`components/tools/restore/RestoreProgress.tsx`).
 */
@Component({
  selector: 'qt-restore-progress',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Spinner],
  host: { class: 'contents' },
  template: `
    @if (restoring()) {
      <div class="space-y-4">
        <div class="text-center py-8">
          <div class="inline-block"><qt-spinner svgClass="w-12 h-12 qt-text-brand" /></div>
          <p class="mt-4 qt-text-small">Restoring your backup...</p>
        </div>
      </div>
    } @else if (summary() || preview()) {
      <div class="space-y-4">
        @if (summary()) {
          <div class="qt-bg-success/20 border qt-border-success/30 rounded-lg p-4">
            <p class="qt-label qt-text-success">Backup restored successfully!</p>
          </div>
        }

        <div class="grid grid-cols-2 gap-3">
          @for (count of counts(); track count.label) {
            <div class="qt-bg-muted p-4 rounded-lg">
              <p class="qt-heading-2 qt-text">{{ count.value }}</p>
              <p class="qt-text-xs mt-1">{{ count.label }}</p>
            </div>
          }
        </div>

        @if (summary(); as done) {
          @if (done.embeddingProfilesNeedingKey?.length) {
            <div class="qt-bg-muted p-4 rounded-lg">
              <p class="qt-label qt-text">Embedding profiles awaiting their keys</p>
              <p class="qt-text-xs mt-1">
                A backup travels without its API keys, so these embedding profiles arrived keyless. Their indexing waits politely in the queue, and resumes the moment you enter a key for the provider under API Keys in the Foundry:
              </p>
              <p class="qt-text-small mt-2 break-words">{{ done.embeddingProfilesNeedingKey?.join(', ') }}</p>
            </div>
          }
          @if (done.warnings?.length) {
            <div class="qt-bg-warning/20 border qt-border-warning/30 rounded-lg p-4">
              <p class="qt-label qt-text-warning mb-2">Warnings ({{ done.warnings.length }}):</p>
              <ul class="text-sm qt-text-warning space-y-1 max-h-40 overflow-y-auto">
                @for (warning of done.warnings; track $index) {
                  <li class="flex gap-2">
                    <span class="flex-shrink-0">•</span>
                    <span class="break-words">{{ warning }}</span>
                  </li>
                }
              </ul>
            </div>
          }
        } @else if (preview()?.npmPluginNames; as names) {
          @if (names.length > 0) {
            <div class="qt-bg-muted p-4 rounded-lg">
              <p class="qt-label qt-text">Plugins left at the door</p>
              <p class="qt-text-xs mt-1">
                This backup carries the following plugins. A restore installs no code, so you must reinstall any you wish to keep from the Foundry:
              </p>
              <p class="qt-text-small mt-2 break-words">{{ names.join(', ') }}</p>
            </div>
          }
        }
      </div>
    }
  `,
})
export class RestoreProgress {
  readonly restoring = input(false);
  readonly summary = input<RestoreSummary | null>(null);
  readonly preview = input<RestorePreview | null>(null);

  protected readonly counts = computed<Count[]>(() => {
    const done = this.summary();
    if (done) {
      return [
        { label: 'Characters', value: done.characters },
        { label: 'Chats', value: done.chats },
        { label: 'Messages', value: done.messages },
        { label: 'Connection Profiles', value: done.profiles.connection },
        { label: 'Files', value: done.files },
      ];
    }
    const held = this.preview();
    if (!held) return [];
    return [
      { label: 'Characters', value: held.characters },
      { label: 'Chats', value: held.chats },
      { label: 'Messages', value: held.messages },
      { label: 'Tags', value: held.tags },
      { label: 'Memories', value: held.memories },
    ];
  });
}
