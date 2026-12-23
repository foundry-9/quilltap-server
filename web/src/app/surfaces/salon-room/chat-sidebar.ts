import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  ElementRef,
  afterNextRender,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';

import { NARROW_MAX_WIDTH } from '@/lib/layout/breakpoints';
import { shouldDismissSidebarOverlay } from '@/lib/ui/salon/sidebar-overlay-dismiss';

import { CollapsibleCard, CollapsibleCardBody } from '../../ui/collapsible-card';
import { windowContainer } from '../../ui/dialog-layer';
import { Icon } from '../../ui/icon';
import { SalonSession } from '../salon/salon-session';
import { ChatSection } from './chat-section';
import { ConceptsNamed } from './concepts-named';
import { EditContentSection, OrganizeSection } from './organize-section';
import { ParticipantsSection } from './participants-section';
import { RoomDrawer } from './room-drawer';
import { SeatStrip } from './seat-strip';
import { TurnOrder } from './turn-order';
import { VisibilitySection } from './visibility-section';

const MIN_WIDTH = 240;
const MAX_WIDTH = 560;
/** What a drag leaves the chat, at the least. */
const MIN_CHAT_WIDTH = 360;
const WIDTH_KEY_STEP = 16;

type SectionId = 'participants' | 'concepts' | 'chat' | 'visibility' | 'organize' | 'edit';

function maxWidth(): number {
  return Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, window.innerWidth - MIN_CHAT_WIDTH));
}

function clampWidth(width: number): number {
  return Math.round(Math.max(MIN_WIDTH, Math.min(maxWidth(), width)));
}

/**
 * The drawer at the chat's side: the port of `ChatSidebar`. One of its sections
 * is open at a time. Folded, it is a strip of faces ({@link SeatStrip}).
 *
 * In a narrow pane it would starve the chat, so it starts folded and opens
 * over the chat, until a press outside or Escape. In a narrow window it has no
 * strip either: the toolbar's Participants button opens it.
 */
@Component({
  selector: 'qt-chat-sidebar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ChatSection,
    CollapsibleCard,
    CollapsibleCardBody,
    ConceptsNamed,
    EditContentSection,
    Icon,
    OrganizeSection,
    ParticipantsSection,
    SeatStrip,
    VisibilitySection,
  ],
  host: { class: 'contents' },
  template: `
    @if (!isOpen()) {
      @if (!drawer.narrowWindow()) {
        <qt-seat-strip (expanded)="setOpen(true)" />
      }
    } @else {
      <div #panel class="qt-chat-sidebar" [class.qt-chat-sidebar-overlay]="narrow()" [style.width.px]="drawer.narrowWindow() ? null : width()">
        <div
          class="qt-chat-sidebar-resizer"
          [class.qt-chat-sidebar-resizer-active]="resizing()"
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize chat sidebar"
          [attr.aria-valuenow]="width()"
          [attr.aria-valuemin]="minWidth"
          [attr.aria-valuemax]="maxWidth"
          tabindex="0"
          title="Drag to resize"
          (mousedown)="startResize($event)"
          (keydown)="resizeByKey($event)"
        >
          <div class="qt-chat-sidebar-resizer-grip"><span></span><span></span><span></span></div>
        </div>
        <div class="qt-chat-sidebar-header">
          <div class="flex items-center justify-between">
            <h3 class="qt-chat-sidebar-heading">Chat</h3>
            <button type="button" class="qt-chat-sidebar-toggle" title="Collapse chat sidebar" aria-label="Collapse chat sidebar" (click)="setOpen(false)">
              <qt-icon name="chevron-right" class="w-5 h-5" />
            </button>
          </div>
        </div>

        <div class="qt-chat-sidebar-list">
          <!-- The list spaces its children, and a card's host has no box: each card carries the space. -->
          <qt-collapsible-card cardClass="mb-2" title="Participants" [description]="castDescription()" [open]="section() === 'participants'" (openChange)="show('participants', $event)">
            <ng-template qtCollapsibleCardBody><qt-participants-section /></ng-template>
          </qt-collapsible-card>
          @if (conceptsDescription(); as description) {
            <qt-collapsible-card cardClass="mb-2" title="Concepts Named" [description]="description" [open]="section() === 'concepts'" (openChange)="show('concepts', $event)">
              <ng-template qtCollapsibleCardBody><qt-concepts-named (revealed)="narrow() && setOpen(false)" /></ng-template>
            </qt-collapsible-card>
          }
          <qt-collapsible-card cardClass="mb-2" title="Chat" [open]="section() === 'chat'" (openChange)="show('chat', $event)">
            <ng-template qtCollapsibleCardBody><qt-chat-section /></ng-template>
          </qt-collapsible-card>
          <qt-collapsible-card cardClass="mb-2" title="Visibility" [open]="section() === 'visibility'" (openChange)="show('visibility', $event)">
            <ng-template qtCollapsibleCardBody><qt-visibility-section /></ng-template>
          </qt-collapsible-card>
          <qt-collapsible-card cardClass="mb-2" title="Organize" [open]="section() === 'organize'" (openChange)="show('organize', $event)">
            <ng-template qtCollapsibleCardBody><qt-organize-section /></ng-template>
          </qt-collapsible-card>
          <qt-collapsible-card title="Edit Content" [open]="section() === 'edit'" (openChange)="show('edit', $event)">
            <ng-template qtCollapsibleCardBody><qt-edit-content-section /></ng-template>
          </qt-collapsible-card>
        </div>

        @if (session.turnSelection(); as selection) {
          @if (selection.debug; as debug) {
            <div class="qt-chat-sidebar-debug">
              <details>
                <summary class="cursor-pointer hover:qt-text">Turn Debug Info</summary>
                <div class="mt-2 space-y-1">
                  <div>Reason: {{ selection.reason }}</div>
                  <div>Cycle Complete: {{ selection.cycleComplete ? 'Yes' : 'No' }}</div>
                  @if (debug.eligibleSpeakers.length > 0) {
                    <div>Eligible: {{ debug.eligibleSpeakers.length }}</div>
                  }
                </div>
              </details>
            </div>
          }
        }
      </div>
    }
  `,
})
export class ChatSidebar {
  protected readonly session = inject(SalonSession);
  protected readonly drawer = inject(RoomDrawer);
  private readonly order = inject(TurnOrder);
  private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');

  protected readonly section = signal<SectionId | null>('participants');

  protected readonly castDescription = computed(() => {
    const count = this.order.answering();
    return `${count} character${count === 1 ? '' : 's'}`;
  });
  protected readonly conceptsDescription = computed(() => {
    const people = this.session.mentions.absent().length;
    const things = this.session.mentions.atlas().length;
    return [people > 0 ? `${people} character${people === 1 ? '' : 's'} not here` : null, things > 0 ? `${things} from the Atlas` : null]
      .filter(Boolean)
      .join(' · ');
  });

  // --- open, folded, or over the chat ------------------------------------------------------

  /** The chat's own width: a narrow pane of a wide window is narrow too. Null until it has been measured. */
  private readonly paneWidth = signal<number | null>(null);
  protected readonly narrow = computed(() => {
    const width = this.paneWidth();
    return this.drawer.narrowWindow() || (width !== null && width <= NARROW_MAX_WIDTH);
  });
  protected readonly isOpen = computed(() => (this.narrow() ? this.drawer.overlayOpen() : !this.drawer.folded()));

  protected setOpen(open: boolean): void {
    if (this.narrow()) this.drawer.overlayOpen.set(open);
    else this.drawer.folded.set(!open);
  }

  protected show(section: SectionId, open: boolean): void {
    this.section.set(open ? section : null);
  }

  // --- its width -------------------------------------------------------------------------------

  protected readonly minWidth = MIN_WIDTH;
  protected readonly maxWidth = MAX_WIDTH;
  /** What is drawn: what was kept, within what the window has room for. Kept when a drag ends, or at a key. */
  protected readonly width = linkedSignal(() => clampWidth(this.drawer.width()));
  protected readonly resizing = signal(false);
  private stopResize: () => void = () => {};

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    const destroyRef = inject(DestroyRef);
    destroyRef.onDestroy(() => this.stopResize());

    afterNextRender(() => {
      const pane = host.closest('.qt-chat-layout');
      if (!pane) return;
      // A tab that is not in front has no width, and says nothing of the pane's.
      const measure = () => {
        const { width } = pane.getBoundingClientRect();
        if (width > 0) this.paneWidth.set(width);
      };
      measure();
      if (typeof ResizeObserver === 'undefined') return;
      const observer = new ResizeObserver(measure);
      observer.observe(pane);
      destroyRef.onDestroy(() => observer.disconnect());
    });

    // A pane with room for both again starts from what was kept.
    effect(() => {
      if (!this.narrow()) this.drawer.overlayOpen.set(false);
    });
    effect((onCleanup) => {
      if (!this.narrow() || !this.isOpen()) return;
      const onPointerDown = (event: PointerEvent) => {
        if (shouldDismissSidebarOverlay(this.panel()?.nativeElement ?? null, event.target)) this.setOpen(false);
      };
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') this.setOpen(false);
      };
      document.addEventListener('pointerdown', onPointerDown, true);
      document.addEventListener('keydown', onKeyDown);
      onCleanup(() => {
        document.removeEventListener('pointerdown', onPointerDown, true);
        document.removeEventListener('keydown', onKeyDown);
      });
    });
  }

  /** Dragged by its inner edge: toward the chat is wider. */
  protected startResize(event: MouseEvent): void {
    event.preventDefault();
    const right = this.panel()?.nativeElement.getBoundingClientRect().right;
    if (right === undefined) return;
    const page = windowContainer();
    const onMove = (move: MouseEvent) => this.width.set(clampWidth(right - move.clientX));
    const stop = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
      if (page) {
        page.style.cursor = '';
        page.style.userSelect = '';
      }
      this.resizing.set(false);
    };
    const onUp = () => {
      stop();
      this.drawer.width.set(this.width());
    };
    this.stopResize = stop;
    this.resizing.set(true);
    if (page) {
      page.style.cursor = 'col-resize';
      page.style.userSelect = 'none';
    }
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  }

  protected resizeByKey(event: KeyboardEvent): void {
    const width = this.width();
    const next = { ArrowLeft: width + WIDTH_KEY_STEP, ArrowRight: width - WIDTH_KEY_STEP, Home: MIN_WIDTH, End: MAX_WIDTH }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    this.width.set(clampWidth(next));
    this.drawer.width.set(this.width());
  }
}
