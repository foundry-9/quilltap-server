import {
  ChangeDetectionStrategy,
  Component,
  Injectable,
  computed,
  effect,
  inject,
  signal,
  untracked,
  type Provider,
  type Signal,
} from '@angular/core';

import { arbitrateBackdrop, type BackdropEntry } from '@/lib/workspace/backdrop';

import { SUBSYSTEM_BACKDROP_REPORTER } from '../theme/subsystem-info';
import { injectNarrowLayout } from '../ui/narrow-layout';
import { WorkspaceTabRef } from './workspace-tab';
import { WorkspaceService } from './workspace.service';

/**
 * The backgrounds the open views have reported, by tab: one background is
 * painted for the whole workspace instead of each pane painting its own. The
 * port of `WorkspaceBackdropProvider` (`components/workspace/workspace-backdrop.tsx`).
 */
@Injectable({ providedIn: 'root' })
export class WorkspaceBackdropRegistry {
  private readonly reported = signal<Record<string, BackdropEntry>>({});
  readonly entries: Signal<Record<string, BackdropEntry>> = this.reported.asReadonly();

  report(tabId: string, entry: BackdropEntry): void {
    this.reported.update((previous) => {
      const existing = previous[tabId];
      if (existing && existing.url === entry.url && existing.isSalon === entry.isSalon) return previous;
      return { ...previous, [tabId]: entry };
    });
  }

  clear(tabId: string): void {
    this.reported.update((previous) => {
      if (!(tabId in previous)) return previous;
      const next = { ...previous };
      delete next[tabId];
      return next;
    });
  }
}

/**
 * A view reports its story or subsystem background to the workspace: the port
 * of `useReportWorkspaceBackdrop`. Does nothing outside the workspace, so a
 * view may call it unconditionally. Call it in an injection context.
 */
export function reportWorkspaceBackdrop(url: () => string | null | undefined, isSalon: () => boolean): void {
  const tabId = inject(WorkspaceTabRef, { optional: true })?.id ?? null;
  if (!tabId) return;
  const registry = inject(WorkspaceBackdropRegistry);
  effect((onCleanup) => {
    const current = url();
    const salon = isSalon();
    untracked(() => {
      if (current) registry.report(tabId, { url: current, isSalon: salon });
      else registry.clear(tabId);
    });
    onCleanup(() => registry.clear(tabId));
  });
}

/**
 * Every view's subsystem picture joins the workspace's one backdrop. Provided
 * once, in `app.config.ts`; a view does not provide it again. A view calls the
 * reporter where it may inject, so it reports for its own tab.
 */
export function provideSubsystemBackdropReporter(): Provider {
  return {
    provide: SUBSYSTEM_BACKDROP_REPORTER,
    useValue: (url: Signal<string | null>) => reportWorkspaceBackdrop(url, () => false),
  };
}

/**
 * The workspace's one background, behind both panes: the port of
 * `WorkspaceBackdrop`. Which picture wins is `arbitrateBackdrop`
 * (`lib/workspace/backdrop.ts`): a conversation with a background fills the
 * screen; otherwise the active tab's does, or, split, each pane's own fades
 * into the other at the divider.
 */
@Component({
  selector: 'qt-workspace-backdrop',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (choice(); as shown) {
      <div class="qt-workspace-backdrop" aria-hidden="true" [style.--qt-split]="split()">
        @if (shown.fullUrl; as url) {
          <div class="qt-workspace-backdrop-layer" [style.background-image]="image(url)"></div>
        }
        @if (shown.rightUrl; as url) {
          <div class="qt-workspace-backdrop-layer qt-workspace-backdrop-right" [style.background-image]="image(url)"></div>
        }
        @if (shown.leftUrl; as url) {
          <div class="qt-workspace-backdrop-layer qt-workspace-backdrop-left" [style.background-image]="image(url)"></div>
        }
      </div>
    }
  `,
})
export class WorkspaceBackdrop {
  private readonly workspace = inject(WorkspaceService);
  private readonly registry = inject(WorkspaceBackdropRegistry);
  private readonly narrow = injectNarrowLayout();

  /** What to paint, or null when no view in front has a background. */
  protected readonly choice = computed(() => {
    const choice = arbitrateBackdrop(this.workspace.state(), this.registry.entries(), this.narrow());
    return choice.fullUrl || choice.leftUrl || choice.rightUrl ? choice : null;
  });

  protected readonly split = computed(() => `${Math.round(this.workspace.state().splitRatio * 100)}%`);

  protected image(url: string): string {
    return `url('${url}')`;
  }
}
