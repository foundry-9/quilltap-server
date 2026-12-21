import { ChangeDetectionStrategy, Component, computed } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import type { SystemStatusResponse } from '@/lib/api/contract/responses/system';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

/**
 * The shell of the Angular app (5.0 port, phase A1): it asks the server which
 * Quilltap this is and shows the version. The start-up gate (A5) and the
 * workspace (A6) replace its template.
 */
@Component({
  selector: 'qt-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <main class="qt-page-container">
      <h1 class="qt-heading-1">Quilltap</h1>
      @if (status.isPending()) {
        <p class="qt-text-muted" role="status">Enquiring after the version…</p>
      } @else if (status.isError()) {
        <p class="qt-alert-error" role="alert">{{ failure() }}</p>
      } @else {
        <p class="qt-text-secondary">Version {{ status.data()?.version }}</p>
      }
    </main>
  `,
})
export class App {
  protected readonly status = injectQuery(() => ({
    queryKey: queryKeys.system.status,
    queryFn: ({ signal }) => apiFetch<SystemStatusResponse>('/api/v1/system/status', { signal }),
  }));

  protected readonly failure = computed(() =>
    apiErrorMessage(this.status.error(), 'The server would not say which version it is.'),
  );
}
