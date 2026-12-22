import { NgComponentOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  InjectionToken,
  computed,
  effect,
  forwardRef,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  type Signal,
  type Type,
} from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { tabActivationQueryKeys } from '@/lib/workspace/tab-refetch';
import type { PaneId, WorkspaceTab } from '@/lib/workspace/types';

import { DialogPaneScopeSource, WORKSPACE_TAB_VISIBLE, type DialogPaneScope } from '../ui/dialog-layer';
import { ErrorAlert } from '../ui/error-alert';
import { NotPortedPane } from './not-ported-pane';
import { PageToolbar, TabPageToolbar } from './tab-toolbar';
import { WORKSPACE_VIEWS, type WorkspaceViewMap } from './views';
import { WorkspaceTabRef } from './workspace-tab';

/** The view map the tab views read; a spec provides its own. */
export const WORKSPACE_VIEW_MAP = new InjectionToken<WorkspaceViewMap>('qt workspace views', {
  providedIn: 'root',
  factory: () => WORKSPACE_VIEWS,
});

/**
 * One tab's cell in the workspace grid, and the view in it. The port of
 * `TabView` (`components/workspace/TabView.tsx`) together with the
 * `qt-tab-pane` cell `WorkspaceHost` draws around it.
 *
 * Lazy, then kept alive: a tab's view is not created until the tab first
 * comes to the front, and once created it is never destroyed by a tab switch
 * (a tab not in front is `display: none`). That is what lets a streaming Salon
 * survive a tab switch. The view is loaded by kind from `WORKSPACE_VIEWS`; a
 * kind with no row draws the not-ported pane.
 *
 * The component provides what the view beneath it injects, per tab:
 * {@link WorkspaceTabRef} (which tab, its payload, whether it is on screen),
 * `WORKSPACE_TAB_VISIBLE`, the pane its dialogs open in (#645), and its own
 * {@link PageToolbar}.
 *
 * Coming back to a tab invalidates the query prefixes its kind names in
 * `lib/workspace/tab-refetch.ts`, so a kept-alive view does not show the world
 * as it stood when the person left.
 */
@Component({
  selector: 'qt-tab-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgComponentOutlet, NotPortedPane, ErrorAlert],
  providers: [
    { provide: WorkspaceTabRef, useExisting: forwardRef(() => TabView) },
    { provide: DialogPaneScopeSource, useExisting: forwardRef(() => TabView) },
    { provide: WORKSPACE_TAB_VISIBLE, useFactory: () => inject(TabView).visible },
    { provide: PageToolbar, useClass: TabPageToolbar },
  ],
  host: {
    class: 'qt-tab-pane',
    '[class.hidden]': '!visible()',
    '[attr.data-pane]': 'pane()',
    '[attr.data-tab-kind]': 'tab().kind',
    '[attr.data-qt-workspace-pane]': 'pane()',
    '[attr.aria-hidden]': '!visible()',
    '[style.grid-column]': 'column()',
    '[style.grid-row]': '2',
    '[style.display]': 'visible() ? null : "none"',
  },
  template: `
    @if (everActive()) {
      @if (view(); as component) {
        <ng-container [ngComponentOutlet]="component" />
      } @else if (loadError(); as message) {
        <qt-error-alert [message]="message" retryable (retried)="load()" />
      } @else if (!ported()) {
        <qt-not-ported-pane [tab]="tab()" />
      }
    }
  `,
})
export class TabView implements WorkspaceTabRef, DialogPaneScopeSource {
  readonly tab = input.required<WorkspaceTab>();
  /** The pane the tab is in: its dialogs cover that pane. */
  readonly pane = input.required<PaneId>();
  /** The pane's grid column. */
  readonly column = input.required<number>();
  /**
   * Whether the view should exist: the tab is on screen, or it is a Salon
   * whose child (terminal or document) tab is, so it can draw that pane into
   * the child while hidden itself.
   */
  readonly active = input.required<boolean>();
  /** Whether the tab is on screen (`isTabShown`). */
  readonly visible = input.required<boolean>();
  /** A press anywhere in the cell: the host focuses the pane. */
  readonly pressed = output<PaneId>();

  /** The view is created on first activation and kept after. */
  protected readonly everActive = linkedSignal<boolean, boolean>({
    source: this.active,
    computation: (active, previous) => active || (previous?.value ?? false),
  });

  private readonly views = inject(WORKSPACE_VIEW_MAP);
  private readonly queryClient = inject(QueryClient);
  protected readonly view = signal<Type<unknown> | null>(null);
  protected readonly loadError = signal<string | null>(null);
  /** Whether a lane has given this kind a view. A tab's kind never changes. */
  protected readonly ported = computed(() => Boolean(this.views[this.tab().kind]));
  private loading = false;

  readonly scope: Signal<DialogPaneScope> = computed(() => ({ pane: this.pane(), shown: this.visible() }));

  get id(): string {
    return this.tab().id;
  }

  constructor() {
    const element = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    // Capture, so the pane takes focus before anything in the view answers the press.
    const onPress = () => this.pressed.emit(this.pane());
    element.addEventListener('mousedown', onPress, true);
    inject(DestroyRef).onDestroy(() => element.removeEventListener('mousedown', onPress, true));

    effect(() => {
      if (this.everActive()) untracked(() => this.load());
    });

    // Coming back to the tab (hidden to visible, never the first showing).
    // Counted from when the view exists, as React's invalidator mounts with it.
    let previous: boolean | null = null;
    effect(() => {
      if (!this.everActive()) return;
      const visible = this.visible();
      const was = previous;
      previous = visible;
      if (!visible || was !== false) return;
      untracked(() => {
        for (const queryKey of tabActivationQueryKeys(this.tab())) {
          void this.queryClient.invalidateQueries({ queryKey });
        }
      });
    });
  }

  /** Load the kind's view once; a failed load can be tried again. */
  protected load(): void {
    if (this.view() || this.loading) return;
    const loader = this.views[this.tab().kind];
    if (!loader) return;
    this.loading = true;
    this.loadError.set(null);
    loader().then(
      (component) => {
        this.loading = false;
        this.view.set(component);
      },
      (error: unknown) => {
        this.loading = false;
        console.error('[Workspace] A tab view failed to load', { kind: this.tab().kind, error });
        this.loadError.set('This tab could not be fetched from the server.');
      },
    );
  }
}
