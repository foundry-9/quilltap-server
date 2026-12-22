import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  computed,
  effect,
  inject,
  signal,
} from '@angular/core';

import { DEFAULT_SPLIT_RATIO, type PaneId, type WorkspaceTab } from '@/lib/workspace/types';
import { focusedPaneId, isActiveInItsPane, isTabShown, paneOfTab } from '@/lib/workspace/workspace-reducer';

import { DialogLayerService, PaneDialogHost, dialogLayoutOf } from '../ui/dialog-layer';
import { injectNarrowLayout } from '../ui/narrow-layout';
import { DocumentTitleService } from './document-title.service';
import { TabStrip } from './tab-strip';
import { TabView } from './tab-view';
import { WorkspaceBackdrop } from './workspace-backdrop';
import { WorkspaceDivider } from './workspace-divider';
import { workspaceShortcuts } from './workspace-shortcuts';
import { WorkspaceService } from './workspace.service';

/** Divider column thickness (px). */
const DIVIDER_PX = 8;

/** What the host draws for one tab. */
interface TabCell {
  tab: WorkspaceTab;
  pane: PaneId;
  column: number;
  /** On screen. */
  visible: boolean;
  /** Its view should exist (on screen, or a Salon whose child tab is). */
  mounted: boolean;
}

/**
 * The two-pane tab host: the port of `WorkspaceHost`
 * (`components/workspace/WorkspaceHost.tsx`).
 *
 * It draws every open tab's view at once, as flat siblings in one CSS grid;
 * each sits in its pane's column and is hidden, never destroyed, while it is
 * not its pane's active tab. A view never changes its parent (moving a tab to
 * the other pane only changes a grid column), so the keep-alive rule holds
 * and a streaming Salon survives every tab switch and the split.
 *
 * On a narrow viewport a split shows one pane at a time: the grid has one
 * column holding the focused pane's chrome and tabs, the other pane's are
 * `display: none` (still alive), and the focused strip ends with the pane
 * switch. The saved layout is untouched, so widening the window brings the
 * split back as it was.
 *
 * Each drawn pane has a dialog host over its content cell: a dialog opened in
 * that pane is placed in it and covers only that pane, under its tab strip
 * (#645). The host also tells the dialog layer the layout, owns the
 * workspace's shortcuts, and provides the one writer of the browser's title.
 */
@Component({
  selector: 'qt-workspace-host',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TabStrip, TabView, WorkspaceDivider, WorkspaceBackdrop, PaneDialogHost],
  providers: [DocumentTitleService],
  host: {
    class: 'qt-workspace',
    '[style.grid-template-columns]': 'gridTemplateColumns()',
    '[style.grid-template-rows]': '"auto minmax(0, 1fr)"',
  },
  template: `
    <!-- One arbitrated background behind both panes -->
    <qt-workspace-backdrop />

    <!-- Left pane chrome (strip, and the pane switch when narrow and split) -->
    <div
      class="qt-workspace-pane-chrome"
      data-pane="left"
      data-qt-workspace-pane="left"
      [style.grid-column]="1"
      [style.grid-row]="1"
      [style.display]="paneDrawn('left') ? null : 'none'"
    >
      <qt-tab-strip
        pane="left"
        [paneState]="state().panes.left"
        [tabs]="state().tabs"
        [draggingId]="draggingId()"
        (dragStarted)="draggingId.set($event)"
        (dragEnded)="draggingId.set(null)"
        (selected)="workspace.setActive('left', $event)"
        (closed)="closeTab($event)"
        (moved)="workspace.moveTab($event.id, 'left', $event.toIndex)"
      />
      @if (onePane() && shownPane() === 'left') {
        <button type="button" class="qt-narrow-pane-switch" [attr.aria-label]="switchLabel()" (click)="showOtherPane()">
          Other pane · {{ otherTabs() }}
        </button>
      }
    </div>

    <!-- Divider and right pane chrome (only when split) -->
    @if (state().panes.right; as right) {
      <div
        class="qt-workspace-divider-cell"
        [style.grid-column]="2"
        [style.grid-row]="'1 / 3'"
        [style.display]="onePane() ? 'none' : null"
      >
        <qt-workspace-divider
          [container]="grid"
          [ratio]="state().splitRatio"
          (ratioChange)="workspace.setSplitRatio($event)"
          (reset)="resetRatio()"
        />
      </div>
      <div
        class="qt-workspace-pane-chrome"
        data-pane="right"
        data-qt-workspace-pane="right"
        [style.grid-column]="columnOf('right')"
        [style.grid-row]="1"
        [style.display]="paneDrawn('right') ? null : 'none'"
      >
        <qt-tab-strip
          pane="right"
          [paneState]="right"
          [tabs]="state().tabs"
          [draggingId]="draggingId()"
          (dragStarted)="draggingId.set($event)"
          (dragEnded)="draggingId.set(null)"
          (selected)="workspace.setActive('right', $event)"
          (closed)="closeTab($event)"
          (moved)="workspace.moveTab($event.id, 'right', $event.toIndex)"
        />
        @if (onePane() && shownPane() === 'right') {
          <button type="button" class="qt-narrow-pane-switch" [attr.aria-label]="switchLabel()" (click)="showOtherPane()">
            Other pane · {{ otherTabs() }}
          </button>
        }
      </div>
    }

    <!-- Every open tab, always alive -->
    @for (cell of cells(); track cell.tab.id) {
      <qt-tab-view
        [tab]="cell.tab"
        [pane]="cell.pane"
        [column]="cell.column"
        [active]="cell.mounted"
        [visible]="cell.visible"
        (pressed)="focusPane($event)"
      />
    }

    <!-- Each drawn pane's dialog host, over its content cell (#645) -->
    <qt-pane-dialog-host
      pane="left"
      [column]="columnOf('left')"
      [drawn]="paneDrawn('left')"
      [focused]="shownPane() === 'left'"
      (press)="focusPane($event)"
    />
    @if (split()) {
      <qt-pane-dialog-host
        pane="right"
        [column]="columnOf('right')"
        [drawn]="paneDrawn('right')"
        [focused]="shownPane() === 'right'"
        (press)="focusPane($event)"
      />
    }

    <!-- An empty pane (defensive: the reducer keeps a home tab) -->
    @for (pane of emptyPanes(); track pane) {
      <div class="qt-workspace-empty" [style.grid-column]="columnOf(pane)" [style.grid-row]="2">
        <p class="qt-workspace-empty-hint">
          This half of the desk is clear. Drag a tab across, or summon one from the rail.
        </p>
      </div>
    }

    <!-- Split drop zone: drag a tab here, unsplit, to open the right pane -->
    @if (!split() && draggingId()) {
      <div
        class="qt-tab-drop-zone"
        [style.grid-column]="1"
        [style.grid-row]="2"
        (dragover)="$event.preventDefault()"
        (drop)="dropToSplit($event)"
      >
        <span class="qt-tab-drop-zone-hint">Release here to split the workspace</span>
      </div>
    }
  `,
})
export class WorkspaceHost {
  protected readonly workspace = inject(WorkspaceService);
  protected readonly state = this.workspace.state;
  protected readonly grid = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly narrow = injectNarrowLayout();

  protected readonly draggingId = signal<string | null>(null);

  protected readonly split = computed(() => this.state().panes.right != null);
  /** Narrow and split: one pane on screen, in the grid's only column. */
  protected readonly onePane = computed(() => this.narrow() && this.split());
  protected readonly shownPane = computed<PaneId>(() => focusedPaneId(this.state()));

  protected readonly gridTemplateColumns = computed(() => {
    if (!this.split() || this.onePane()) return '1fr';
    const ratio = this.state().splitRatio;
    return `minmax(0, ${ratio}fr) ${DIVIDER_PX}px minmax(0, ${1 - ratio}fr)`;
  });

  /** The other pane's tab count, in words, for the pane switch. */
  protected readonly otherTabs = computed(() => {
    const state = this.state();
    const other = this.shownPane() === 'left' ? state.panes.right : state.panes.left;
    const count = other?.order.length ?? 0;
    return `${count} ${count === 1 ? 'tab' : 'tabs'}`;
  });
  protected readonly switchLabel = computed(() => `Show the other pane (${this.otherTabs()})`);

  protected readonly cells = computed<TabCell[]>(() => {
    const state = this.state();
    const narrow = this.narrow();
    const allTabs = Object.values(state.tabs);
    return allTabs.map((tab) => {
      const pane: PaneId = paneOfTab(state, tab.id) ?? 'left';
      const visible = isTabShown(state, tab.id, narrow);
      // Keep a Salon's view alive (not shown) whenever one of its child
      // (terminal or document) tabs is its pane's active tab, so it can draw
      // that pane into the child even while the Salon tab itself is hidden.
      const childActive =
        tab.kind === 'salon' && allTabs.some((t) => t.parentTabId === tab.id && isActiveInItsPane(state, t.id));
      return { tab, pane, column: this.columnOf(pane), visible, mounted: visible || childActive };
    });
  });

  /** Drawn panes with no view to show. */
  protected readonly emptyPanes = computed<PaneId[]>(() => {
    const state = this.state();
    return (['left', 'right'] as PaneId[]).filter((pane) => {
      const ps = pane === 'left' ? state.panes.left : state.panes.right;
      if (!ps || !this.paneDrawn(pane)) return false;
      return !(ps.activeTabId != null && state.tabs[ps.activeTabId] != null);
    });
  });

  constructor() {
    workspaceShortcuts();
    inject(DocumentTitleService);

    // Tell the dialog layer where each tab and pane is (#645).
    const dialogs = inject(DialogLayerService);
    effect(() => dialogs.setLayout(dialogLayoutOf(this.state(), this.narrow())));
    inject(DestroyRef).onDestroy(() => dialogs.setLayout(null));
  }

  /** A pane's grid column; a pane not on screen keeps its column but is not drawn. */
  protected columnOf(pane: PaneId): number {
    return this.onePane() || pane === 'left' ? 1 : 3;
  }

  /** Whether a pane is drawn at all (both are, unless narrow and split). */
  protected paneDrawn(pane: PaneId): boolean {
    return !this.onePane() || pane === this.shownPane();
  }

  /** A person's close goes through the tabs' close guards (#222). */
  protected closeTab(id: string): void {
    void this.workspace.requestCloseTab(id);
  }

  protected resetRatio(): void {
    this.workspace.setSplitRatio(DEFAULT_SPLIT_RATIO);
  }

  /** A press in a pane's view, or in a dialog over it, focuses that pane. */
  protected focusPane(pane: PaneId): void {
    if (this.state().focusedPane !== pane) this.workspace.setFocusedPane(pane);
  }

  protected showOtherPane(): void {
    this.workspace.setFocusedPane(this.shownPane() === 'left' ? 'right' : 'left');
  }

  protected dropToSplit(event: DragEvent): void {
    event.preventDefault();
    const dragging = this.draggingId();
    if (dragging) this.workspace.splitTo(dragging, 'right');
    this.draggingId.set(null);
  }
}
