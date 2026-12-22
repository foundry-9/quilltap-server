import { ChangeDetectionStrategy, Component, computed } from '@angular/core';

import { formatRelativeAge } from '@/lib/format-time';
import { ApiFetchError } from '@/lib/query/fetcher';
import { POLL_INTERVAL_MS, formatTier, startupHeadline } from '@/lib/ui/startup/startup-status';

import { now } from '../ui/now';
import { injectStartupStatus } from './startup-status';

/**
 * The start-up screen: the port of `StartupProgress`
 * (`components/loading/StartupProgress.tsx`).
 *
 * It asks the start-up status every second and shows what the server is
 * working on: the phase in words, the step in hand, its counts ("3/4
 * projects, 224/459 files") and the last five things that happened, each with
 * its age. The ages tick on the shared clock, so a stalled step visibly
 * stalls.
 *
 * It only shows; the gate (`qt-startup-gate`) decides when it comes down.
 */
@Component({
  selector: 'qt-startup-progress',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="qt-pretheme-bg flex h-screen items-center justify-center p-6">
      <div class="qt-card qt-pretheme-card flex w-full max-w-xl flex-col gap-4 p-8">
        <div class="flex flex-col gap-1">
          <div class="qt-text-secondary text-xs uppercase tracking-wide">
            Quilltap is starting up
          </div>
          <h1 class="text-2xl" [class]="errored() ? 'qt-text-danger' : 'qt-text-primary'">
            {{ headline() }}
          </h1>
          @if (currentLabel() && !errored()) {
            <div class="qt-text-secondary text-base">
              {{ currentLabel() }}
            </div>
          }
          @if (status()?.errorMessage; as errorMessage) {
            <div class="qt-text-danger mt-2 text-sm">
              {{ errorMessage }}
            </div>
          }
        </div>

        @if (tiers().length > 0) {
          <div class="flex flex-col gap-1 text-sm qt-text-secondary">
            @for (tier of tiers(); track $index) {
              <div [class]="$index === 0 ? '' : 'pl-4'">
                {{ tier }}
              </div>
            }
          </div>
        }

        @if (events().length > 0) {
          <div class="mt-2 border-t qt-border-default pt-3">
            <div class="qt-text-secondary mb-2 text-xs uppercase tracking-wide">
              Recently
            </div>
            <ul class="flex flex-col gap-1 text-sm">
              @for (event of events(); track event.key) {
                <li [class]="event.levelClass">
                  <span class="qt-text-secondary mr-2 tabular-nums">
                    {{ event.age }}
                  </span>
                  {{ event.prettyLabel }}
                  @if (event.detail) {
                    <span class="qt-text-secondary"> — {{ event.detail }}</span>
                  }
                </li>
              }
            </ul>
          </div>
        }

        @if (fetchError() && !status()) {
          <div class="qt-text-secondary animate-pulse text-sm">
            Loading…
          </div>
        }
      </div>
    </div>
  `,
})
export class StartupProgress {
  private readonly nowMs = now(1_000);
  // Keeps polling for display while the screen is up.
  private readonly query = injectStartupStatus(POLL_INTERVAL_MS);

  protected readonly status = computed(() => this.query.data() ?? null);

  protected readonly fetchError = computed(() => {
    const error = this.query.error();
    if (!error) return null;
    return error instanceof ApiFetchError ? `status endpoint returned ${error.status}` : error.message;
  });

  protected readonly errored = computed(() => (this.status()?.phase ?? 'pending') === 'failed');

  // The server reaches `complete` before the background work settles; that
  // window has a headline of its own (`startupHeadline`).
  protected readonly headline = computed(() => startupHeadline(this.status()));

  protected readonly currentLabel = computed(() => this.status()?.currentLabel ?? null);

  protected readonly tiers = computed(() => (this.status()?.currentSubProgress ?? []).map(formatTier));

  /** The last five events, newest first. */
  protected readonly events = computed(() => {
    const nowMs = this.nowMs();
    return (this.status()?.recentEvents ?? [])
      .slice(-5)
      .reverse()
      .map((event, index) => ({
        key: `${event.ts}-${index}`,
        age: formatRelativeAge(event.ts, nowMs),
        prettyLabel: event.prettyLabel,
        detail: event.detail,
        levelClass:
          event.level === 'error' ? 'qt-text-danger' : event.level === 'warn' ? 'qt-text-warning' : 'qt-text-secondary',
      }));
  });
}
