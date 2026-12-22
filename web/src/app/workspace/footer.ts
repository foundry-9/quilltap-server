import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { version } from '../../../../package.json';
import { copyToClipboard } from '../ui/copy-to-clipboard';
import { ToastService } from '../ui/toast.service';
import { ShellBridgeService } from './shell-bridge.service';

type BackendMode = 'local' | 'Docker' | 'Electron' | 'Electron+Docker';

/** The fields of `GET /api/v1/system/data-dir` the footer reads. */
interface FooterDataDirInfo {
  isDocker?: boolean;
  isElectronShell?: boolean;
  shellVersion?: string;
  hostPath?: string;
}

function backendModeOf(data: FooterDataDirInfo): BackendMode {
  const isShell = data.isElectronShell;
  if (data.isDocker) return isShell ? 'Electron+Docker' : 'Docker';
  return isShell ? 'Electron' : 'local';
}

/**
 * The footer under the workspace: the version, how the server is run, the
 * data directory (which opens in the file browser under the desktop shell,
 * and is copied elsewhere) and the copyright line. The port of
 * `FooterWrapper` (`components/footer-wrapper.tsx`). React hides it on the
 * old `/salon/<id>` page; that page is a redirect, so the footer always shows.
 */
@Component({
  selector: 'qt-footer',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <footer class="qt-footer">
      <!-- At phone width, clear the floating Brahma Console launcher. -->
      <div class="qt-footer-container max-sm:pl-14">
        <span>v{{ version }}{{ suffix() }}</span>
        @if (hostPath(); as hostPath) {
          <button
            type="button"
            class="qt-footer-path"
            [attr.title]="shell.canOpenPath ? 'Open in file browser' : 'Click to copy path'"
            (click)="openOrCopy(hostPath)"
          >
            {{ hostPath }}
          </button>
        }
        <span class="qt-footer-separator">•</span>
        <a href="https://foundry-9.com/" target="_blank" rel="noopener noreferrer" class="qt-footer-link">
          &copy; {{ copyrightYears }} Foundry-9 LLC
        </a>
      </div>
    </footer>
  `,
})
export class Footer {
  protected readonly shell = inject(ShellBridgeService);
  private readonly toasts = inject(ToastService);
  private readonly clipboard = copyToClipboard();
  protected readonly version = version;

  /** The same cache entry the Data Directory card reads. */
  private readonly dataDir = injectQuery(() => ({
    queryKey: queryKeys.system.dataDir,
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<FooterDataDirInfo>('/api/v1/system/data-dir', { signal }),
  }));

  protected readonly suffix = computed(() => {
    const data = this.dataDir.data();
    const backendMode: BackendMode | null = data ? backendModeOf(data) : this.dataDir.isError() ? 'local' : null;
    const shellVersion = data?.isElectronShell && data.shellVersion ? data.shellVersion : null;
    return `${backendMode ? ` (${backendMode})` : ''}${shellVersion ? ` shell v${shellVersion}` : ''}`;
  });
  protected readonly hostPath = computed(() => this.dataDir.data()?.hostPath || null);

  protected readonly copyrightYears = (() => {
    const currentYear = new Date().getFullYear();
    return currentYear > 2025 ? `2025-${currentYear}` : '2025';
  })();

  protected openOrCopy(hostPath: string): void {
    if (this.shell.canOpenPath) {
      this.shell.openPath(hostPath);
      return;
    }
    const copyText = /[\s"'\\$`!#&|;(){}]/.test(hostPath) ? `"${hostPath}"` : hostPath;
    void this.clipboard.copy(copyText).then((ok) => {
      if (ok) this.toasts.success('Path copied to clipboard');
    });
  }
}
