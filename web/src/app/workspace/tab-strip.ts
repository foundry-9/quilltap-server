import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  afterRenderEffect,
  computed,
  inject,
  input,
  output,
} from '@angular/core';

import { matchShortcut } from '@/lib/keyboard/shortcuts';
import type { PaneId, PaneState, WorkspaceTab } from '@/lib/workspace/types';

import { Icon, type IconName } from '../ui/icon';

/**
 * A pane's tab bar: tabs to click (the active one marked), a close cross, and
 * HTML5 drag to reorder within the strip or to bring a tab over from the other
 * pane. The port of `TabStrip` (`components/workspace/TabStrip.tsx`).
 * Splitting and joining by the centre drop zone is the host's.
 *
 * Keyboard (the WAI-ARIA tabs pattern): only the active tab is a Tab stop;
 * arrows, Home and End move focus and select; `tab-strip.close` (Delete, or
 * Backspace, which a Mac's delete key reports, #519) closes the focused tab.
 * A tablist may own only tabs, so the cross is a pointer convenience, hidden
 * from assistive technology and out of the Tab order.
 */
@Component({
  selector: 'qt-tab-strip',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: {
    class: 'qt-tab-strip',
    role: 'tablist',
    '[attr.data-pane]': 'pane()',
    '(dragover)': 'onStripDragOver($event)',
    '(drop)': 'onStripDrop($event)',
  },
  template: `
    @for (tab of shown(); track tab.id; let index = $index) {
      <div
        role="presentation"
        draggable="true"
        class="qt-tab"
        [class.qt-tab-active]="tab.id === paneState().activeTabId"
        [class.qt-tab-dragging]="tab.id === draggingId()"
        [attr.data-tab-kind]="tab.kind"
        (click)="selected.emit(tab.id)"
        (dragstart)="onDragStart($event, tab.id)"
        (dragend)="dragEnded.emit()"
        (dragover)="onTabDragOver($event)"
        (drop)="onTabDrop($event, tab.id)"
      >
        <!-- The tab itself is a real button, so it is reachable and operable
             by keyboard; the close button sits beside it rather than inside
             it. The full title rides along as a tooltip, since a long one is
             cut off. -->
        <button
          type="button"
          role="tab"
          class="qt-tab-select"
          aria-keyshortcuts="Delete Backspace"
          [attr.aria-selected]="tab.id === paneState().activeTabId"
          [attr.tabindex]="tab.id === paneState().activeTabId ? 0 : -1"
          [attr.title]="tab.title"
          (keydown)="onTabKeyDown($event, tab.id)"
        >
          @if (tab.icon) {
            <qt-icon [name]="iconOf(tab)" class="qt-tab-icon" />
          }
          <span class="qt-tab-label">{{ tab.title }}</span>
        </button>
        <button
          type="button"
          class="qt-tab-close"
          tabindex="-1"
          aria-hidden="true"
          [attr.title]="closeTitle(tab)"
          [attr.aria-label]="closeTitle(tab)"
          (click)="onCloseClick($event, tab.id)"
          (pointerdown)="$event.stopPropagation()"
        >
          <qt-icon name="close" class="qt-tab-close-icon" />
        </button>
      </div>
    }
  `,
})
export class TabStrip {
  readonly pane = input.required<PaneId>();
  readonly paneState = input.required<PaneState>();
  readonly tabs = input.required<Record<string, WorkspaceTab>>();
  /** The tab being dragged anywhere in the workspace, or null. */
  readonly draggingId = input<string | null>(null);

  readonly dragStarted = output<string>();
  readonly dragEnded = output<void>();
  readonly selected = output<string>();
  readonly closed = output<string>();
  /** Move the dragged tab into this pane at an index. */
  readonly moved = output<{ id: string; toIndex: number }>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;

  /** The pane's tabs in order, less any id the store no longer holds. */
  protected readonly shown = computed(() => {
    const tabs = this.tabs();
    return this.paneState()
      .order.map((id) => tabs[id])
      .filter((tab): tab is WorkspaceTab => Boolean(tab));
  });

  constructor() {
    // Overflow: keep the active tab in view when the strip scrolls sideways
    // (many tabs in a narrow pane). `block: 'nearest'` avoids a vertical jump.
    afterRenderEffect(() => {
      if (!this.paneState().activeTabId) return;
      const active = this.host.querySelector<HTMLElement>('.qt-tab-active');
      // jsdom has no scrollIntoView.
      if (typeof active?.scrollIntoView === 'function') {
        active.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      }
    });
  }

  protected iconOf(tab: WorkspaceTab): IconName {
    return tab.icon as IconName;
  }

  protected closeTitle(tab: WorkspaceTab): string {
    return `Close ${tab.title}`;
  }

  protected onTabKeyDown(event: KeyboardEvent, id: string): void {
    const order = this.shown().map((tab) => tab.id);
    const index = order.indexOf(id);
    if (index < 0) return;
    let next: number | null = null;
    if (event.key === 'ArrowRight') next = (index + 1) % order.length;
    else if (event.key === 'ArrowLeft') next = (index - 1 + order.length) % order.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = order.length - 1;
    else if (matchShortcut(event, 'tab-strip.close')) {
      event.preventDefault();
      this.closed.emit(order[index]);
      return;
    }
    if (next === null) return;
    event.preventDefault();
    this.selected.emit(order[next]);
    this.host.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();
  }

  protected onCloseClick(event: MouseEvent, id: string): void {
    event.stopPropagation();
    this.closed.emit(id);
  }

  protected onDragStart(event: DragEvent, id: string): void {
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', id);
    }
    this.dragStarted.emit(id);
  }

  protected onTabDragOver(event: DragEvent): void {
    if (this.draggingId() === null) return;
    event.preventDefault();
    event.stopPropagation();
  }

  protected onTabDrop(event: DragEvent, id: string): void {
    const dragging = this.draggingId();
    if (!dragging) return;
    event.preventDefault();
    event.stopPropagation();
    // The index in the pane's own order, as the store counts it.
    this.moved.emit({ id: dragging, toIndex: this.paneState().order.indexOf(id) });
    this.dragEnded.emit();
  }

  protected onStripDragOver(event: DragEvent): void {
    if (this.draggingId() !== null) event.preventDefault();
  }

  protected onStripDrop(event: DragEvent): void {
    const dragging = this.draggingId();
    if (!dragging) return;
    event.preventDefault();
    this.moved.emit({ id: dragging, toIndex: this.paneState().order.length });
    this.dragEnded.emit();
  }
}
