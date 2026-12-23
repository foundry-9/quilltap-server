import { ChangeDetectionStrategy, Component } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { reportWorkspaceBackdrop } from '../../workspace/workspace-backdrop';
import { injectDynamicBackground } from './dynamic-background';
import { HomeView, type HomeData } from './home-view';

/**
 * The workspace's `home` tab: fetches the home payload
 * (`/api/v1/system/home`) and draws `HomeView`. The port of
 * `HomeViewContainer` (`components/homepage/HomeViewContainer.tsx`).
 */
@Component({
  selector: 'qt-home-tab',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HomeView],
  host: { class: 'contents' },
  template: `
    @if (home.isLoading()) {
      <div class="flex h-full items-center justify-center">
        <p class="qt-text-muted text-sm">Setting the table…</p>
      </div>
    } @else if (home.error() || !home.data()) {
      <div class="flex h-full items-center justify-center">
        <p class="qt-text-destructive text-sm">The home parlour could not be readied just now.</p>
      </div>
    } @else if (home.data(); as data) {
      <qt-home-view [data]="data" [backgroundUrl]="dynamicUrl()" />
    }
  `,
})
export class HomeTab {
  protected readonly home = injectQuery(() => ({
    queryKey: queryKeys.home.all,
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<HomeData>('/api/v1/system/home', { signal }),
  }));

  // The home tab has no background of its own; with dynamic backgrounds on,
  // the workspace backdrop paints the collage behind it, and HomeView marks
  // its root so the collage takes precedence over a theme's page background.
  protected readonly dynamicUrl = injectDynamicBackground('home');

  constructor() {
    reportWorkspaceBackdrop(this.dynamicUrl, () => false);
  }
}
