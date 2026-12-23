import { ChangeDetectionStrategy, Component, booleanAttribute, input, model, signal } from '@angular/core';

import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';

import { Icon } from '../../ui/icon';

/** What `GET /api/v1/system/directories` answers. */
interface BrowseResult {
  path: string;
  parent: string | null;
  directories: Array<{ name: string; path: string }>;
  /** Set when the folder could be named but not read. */
  error?: string;
}

/**
 * A folder on the server's machine: typed, or found by walking its folders.
 * The port of `DirectoryPicker` (`app/scriptorium/components/DirectoryPicker.tsx`).
 *
 * @example
 * <qt-directory-picker [(value)]="basePath" required placeholder="/path/to/documents" />
 */
@Component({
  selector: 'qt-directory-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'block' },
  template: `
    <div class="flex gap-2">
      <input
        #path
        aria-label="Directory path"
        type="text"
        class="qt-input flex-1"
        [required]="required()"
        [placeholder]="placeholder()"
        [value]="value()"
        (input)="value.set(path.value)"
      />
      <button
        type="button"
        class="qt-button-secondary inline-flex items-center gap-1.5 shrink-0"
        title="Browse folders"
        (click)="openBrowser()"
      >
        <qt-icon name="folder" class="w-4 h-4" />
        Browse
      </button>
    </div>

    @if (browsing()) {
      <div class="mt-2 rounded-xl border qt-border-default qt-bg-card overflow-hidden">
        <!-- The folder being looked at -->
        <div class="flex items-center gap-2 px-3 py-2 border-b qt-border-default qt-bg-muted/30">
          @if (result()?.parent; as parent) {
            <button
              type="button"
              class="p-1 rounded hover:qt-bg-muted transition-colors shrink-0"
              title="Go to parent directory"
              aria-label="Go to parent directory"
              (click)="look(parent)"
            >
              <qt-icon name="chevron-down" class="w-4 h-4 rotate-180" />
            </button>
          }
          <span class="text-xs font-mono qt-text-secondary truncate flex-1" [title]="result()?.path ?? ''">{{ result()?.path || '...' }}</span>
        </div>

        <!-- Its folders -->
        <div class="max-h-48 overflow-y-auto">
          @if (loading()) {
            <div class="px-3 py-4 text-center text-sm qt-text-secondary">Loading...</div>
          } @else if (failure()) {
            <div class="px-3 py-4 text-center text-sm qt-text-destructive">{{ failure() }}</div>
          } @else if (result()?.error) {
            <div class="px-3 py-4 text-center text-sm qt-text-warning">{{ result()?.error }}</div>
          } @else if (result()?.directories?.length === 0) {
            <div class="px-3 py-4 text-center text-sm qt-text-secondary">No subdirectories</div>
          } @else {
            @for (directory of result()?.directories; track directory.path) {
              <button
                type="button"
                class="w-full flex items-center gap-2 px-3 py-1.5 text-left text-sm qt-text hover:qt-bg-muted/50 transition-colors"
                (click)="look(directory.path)"
              >
                <qt-icon name="folder" class="w-4 h-4 qt-text-secondary shrink-0" />
                <span class="truncate">{{ directory.name }}</span>
              </button>
            }
          }
        </div>

        <div class="flex items-center justify-between gap-2 px-3 py-2 border-t qt-border-default">
          <span class="text-xs qt-text-secondary truncate">{{ result()?.path ? 'Select: ' + result()?.path : 'Navigate to a folder' }}</span>
          <div class="flex gap-2 shrink-0">
            <button type="button" class="qt-button-secondary text-xs px-3 py-1" (click)="browsing.set(false)">Cancel</button>
            <button type="button" class="qt-button-primary text-xs px-3 py-1" (click)="choose()">Select</button>
          </div>
        </div>
      </div>
    }
  `,
})
export class DirectoryPicker {
  /** The folder's absolute path. */
  readonly value = model.required<string>();
  readonly placeholder = input('/path/to/documents');
  readonly required = input(false, { transform: booleanAttribute });

  protected readonly browsing = signal(false);
  /** The folder last read. A refusal leaves it, so its path still stands and can be chosen. */
  protected readonly result = signal<BrowseResult | null>(null);
  protected readonly loading = signal(false);
  protected readonly failure = signal<string | null>(null);

  /** Start from the folder typed, else from the one the server offers (its home). */
  protected openBrowser(): void {
    this.browsing.set(true);
    void this.look(this.value() || undefined);
  }

  protected async look(path?: string): Promise<void> {
    this.loading.set(true);
    this.failure.set(null);
    try {
      const url = path ? `/api/v1/system/directories?path=${encodeURIComponent(path)}` : '/api/v1/system/directories';
      this.result.set(await apiFetch<BrowseResult>(url));
    } catch (err) {
      this.failure.set(apiErrorMessage(err, 'Failed to browse directory'));
    } finally {
      this.loading.set(false);
    }
  }

  protected choose(): void {
    const path = this.result()?.path;
    if (path) this.value.set(path);
    this.browsing.set(false);
  }
}
