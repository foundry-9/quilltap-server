import { ChangeDetectionStrategy, Component, computed } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import type { SystemStatusResponse } from '@/lib/api/contract/responses/system';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { injectCharactersList } from './data/characters-list';
import { injectInstanceReady } from './data/instance-ready';
import { StartupGate } from './startup/startup-gate';
import { PrimitivesGallery } from './ui/gallery/primitives-gallery';
import { ToastRegion } from './ui/toast-region';

/** The fields of a character row the shell reads. */
interface ShellCharacter {
  id: string;
  name: string;
}

const byName = (rows: ShellCharacter[]) => [...rows].sort((a, b) => a.name.localeCompare(b.name));

/**
 * The shell of the Angular app (5.0 port). Phase A1: it asks the server which
 * Quilltap this is and shows the version. Phase A3: once the instance is
 * ready it lists the characters through the data layer, and the list follows
 * the realtime socket. Phase A4: it mounts the one toast region, and with
 * `?gallery` in the address it shows the primitives gallery in place of the
 * roll (a development page; the workspace replaces this switch and cutover
 * deletes the gallery). Phase A5: everything but the gallery and the toast
 * region sits behind the start-up gate (`qt-startup-gate`), which shows set-up,
 * unlock or the start-up screen in its place until the instance is open; the
 * template it is handed is not created before then. The workspace (A6)
 * replaces what is inside the gate.
 */
@Component({
  selector: 'qt-root',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PrimitivesGallery, StartupGate, ToastRegion],
  template: `
    @if (gallery) {
      @defer {
        <qt-primitives-gallery />
      }
    } @else {
    <qt-startup-gate>
    <ng-template>
    <main class="qt-page-container">
      <h1 class="qt-heading-1">Quilltap</h1>
      @if (status.isPending()) {
        <p class="qt-text-muted" role="status">Enquiring after the version…</p>
      } @else if (status.isError()) {
        <p class="qt-alert-error" role="alert">{{ failure() }}</p>
      } @else {
        <p class="qt-text-secondary">Version {{ status.data()?.version }}</p>
      }

      <section aria-labelledby="qt-shell-characters">
        <h2 class="qt-heading-2" id="qt-shell-characters">The Company</h2>
        @if (!ready()) {
          <p class="qt-text-muted" role="status">The house is not yet open; the roll will be called when it is.</p>
        } @else if (characters.isPending()) {
          <p class="qt-text-muted" role="status">Calling the roll…</p>
        } @else if (characters.isError()) {
          <p class="qt-alert-error" role="alert">{{ charactersFailure() }}</p>
        } @else {
          <ul class="qt-text-secondary">
            @for (character of characters.data(); track character.id) {
              <li>{{ character.name }}</li>
            } @empty {
              <li class="qt-text-muted">Nobody has been engaged as yet.</li>
            }
          </ul>
        }
      </section>
    </main>
    </ng-template>
    </qt-startup-gate>
    }
    <qt-toast-region />
  `,
})
export class App {
  /** `?gallery` in the address asks for the primitives gallery. Read once: the page is loaded with it or without. */
  protected readonly gallery = typeof location !== 'undefined' && new URLSearchParams(location.search).has('gallery');

  protected readonly status = injectQuery(() => ({
    queryKey: queryKeys.system.status,
    queryFn: ({ signal }) => apiFetch<SystemStatusResponse>('/api/v1/system/status', { signal }),
  }));

  protected readonly failure = computed(() =>
    apiErrorMessage(this.status.error(), 'The server would not say which version it is.'),
  );

  /** A query at the app root waits for the instance (#649). */
  protected readonly ready = injectInstanceReady();

  protected readonly characters = injectCharactersList<ShellCharacter, ShellCharacter[]>(undefined, () => ({
    enabled: this.ready(),
    select: byName,
  }));

  protected readonly charactersFailure = computed(() =>
    apiErrorMessage(this.characters.error(), 'The roll of characters could not be fetched.'),
  );
}
