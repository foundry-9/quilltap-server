import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { getErrorMessage } from '@/lib/error-utils';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { platformNames, type DataDirInfo } from '@/lib/ui/profile';

import { copyToClipboard } from '../../ui/copy-to-clipboard';
import { Icon } from '../../ui/icon';

/**
 * Where this instance keeps its data, with a button that opens the folder on
 * the host (under Docker, a note in its place). The port of
 * `components/profile/DataDirectorySection.tsx`.
 */
@Component({
  selector: 'qt-data-directory-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'block' },
  template: `
    <div class="qt-card">
      <div class="qt-card-header">
        <h2 class="text-xl font-semibold">Data Directory</h2>
        @if (info()) {
          <p class="qt-text-muted text-sm mt-1">Where Quilltap stores your data, files, and logs</p>
        }
      </div>
      @if (query.isLoading()) {
        <div class="qt-card-body">
          <div class="qt-text-muted text-sm">Loading...</div>
        </div>
      } @else {
        @if (info(); as dir) {
          <div class="qt-card-body space-y-4">
            <div>
              <div class="qt-text-label text-sm mb-1">Location</div>
              <div class="flex items-center gap-2">
                <code class="qt-text-primary font-mono text-sm qt-bg-muted/50 px-2 py-1 rounded flex-1 overflow-x-auto">{{ dir.path }}</code>
                <button
                  type="button"
                  class="qt-copy-button qt-copy-button-icon shrink-0"
                  [class.qt-copy-button-success]="clipboard.copied()"
                  title="Copy path to clipboard"
                  aria-label="Copy path"
                  (click)="clipboard.copy(dir.path)"
                >
                  <qt-icon [name]="clipboard.copied() ? 'check' : 'copy'" class="w-4 h-4" />
                </button>
              </div>
            </div>

            <div>
              <div class="qt-text-label text-sm mb-1">Configuration</div>
              <div class="qt-text-secondary text-sm">{{ dir.sourceDescription }}</div>
            </div>

            <div>
              <div class="qt-text-label text-sm mb-1">Platform</div>
              <div class="qt-text-secondary text-sm">{{ platform() }}</div>
            </div>

            @if (error(); as message) {
              <div class="qt-text-destructive text-sm">{{ message }}</div>
            }

            @if (dir.canOpen) {
              <button type="button" class="qt-button qt-button-secondary inline-flex items-center gap-2" [disabled]="opening()" (click)="openFolder()">
                <qt-icon name="folder" class="w-4 h-4" />
                {{ opening() ? 'Opening...' : 'Open in File Browser' }}
              </button>
            } @else {
              <div class="qt-text-muted text-sm qt-bg-muted/30 p-3 rounded">
                <div class="flex items-start gap-2">
                  <qt-icon name="external-link" class="w-4 h-4 mt-0.5 shrink-0" />
                  <div>
                    <p class="font-medium">Docker Environment</p>
                    <p class="mt-1">
                      The data directory is mounted from your host system. Access it through your
                      host&apos;s file browser at the path you mounted with
                      <code class="text-xs qt-bg-muted px-1 rounded">docker run -v /path:/app/quilltap</code>.
                    </p>
                  </div>
                </div>
              </div>
            }
          </div>
        } @else {
          <div class="qt-card-body">
            <div class="qt-text-destructive text-sm">{{ error() || 'Unable to load data directory information' }}</div>
          </div>
        }
      }
    </div>
  `,
})
export class DataDirectorySection {
  protected readonly query = injectQuery(() => ({
    queryKey: queryKeys.system.dataDir,
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<DataDirInfo>('/api/v1/system/data-dir', { signal }),
  }));

  protected readonly info = computed(() => this.query.data() ?? null);
  protected readonly platform = computed(() => {
    const platform = this.info()?.platform ?? '';
    return platformNames[platform] || platform;
  });
  protected readonly opening = signal(false);
  protected readonly clipboard = copyToClipboard();
  /** Read once, as React reads it: a load that fails after this draws the "Unable to load" line. */
  protected readonly error = signal<string | null>(
    this.query.error() ? getErrorMessage(this.query.error(), 'Failed to load data directory info') : null,
  );

  protected async openFolder(): Promise<void> {
    if (!this.info()?.canOpen) return;
    this.opening.set(true);
    this.error.set(null);
    try {
      await apiFetch('/api/v1/system/data-dir?action=open', { method: 'POST' });
    } catch (err) {
      const message = apiErrorMessage(err, 'Failed to open folder');
      this.error.set(message);
      console.error('Failed to open data directory', { error: message });
    } finally {
      this.opening.set(false);
    }
  }
}
