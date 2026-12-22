import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Directive,
  ElementRef,
  TemplateRef,
  afterRenderEffect,
  booleanAttribute,
  computed,
  contentChild,
  effect,
  inject,
  input,
  signal,
  untracked,
  viewChild,
} from '@angular/core';

import { windowContainer } from './dialog-layer';

export type TooltipPlacement = 'top' | 'bottom';

/** px kept clear of every viewport edge */
const VIEWPORT_MARGIN = 8;
/** px between the trigger and the bubble */
const ANCHOR_GAP = 6;
/** grace period letting the pointer cross the gap into an interactive bubble */
const CLOSE_GRACE_MS = 120;

/** What opened the bubble: it decides what is allowed to keep it open. */
type OpenReason = 'hover' | 'focus';

/**
 * Whether focus arrived by keyboard. A mouse click focuses a button too, and so
 * does a dialog handing focus back to its trigger on close: neither is a
 * request for a tooltip, and a bubble opened that way has nothing to close it
 * until the next blur. Engines without `:focus-visible` count every focus.
 */
function isKeyboardFocus(element: Element): boolean {
  try {
    return element.matches(':focus-visible');
  } catch {
    return true;
  }
}

interface TooltipCoords {
  top: number;
  left: number;
  placement: TooltipPlacement;
}

/**
 * Structured bubble contents, for a tip that is more than a line of text:
 * `<ng-template qtTooltipContent>…</ng-template>` inside the `qt-tooltip`.
 * Created only while the bubble is open.
 */
@Directive({ selector: 'ng-template[qtTooltipContent]' })
export class TooltipContent {
  readonly template = inject<TemplateRef<unknown>>(TemplateRef);
}

/**
 * A tooltip that Quilltap draws itself, rather than deferring to the native
 * `title` attribute: the port of `Tooltip` (`components/ui/Tooltip.tsx`).
 *
 * Native tooltips are an OS/Chromium widget: they demand a second of perfectly
 * still hovering, evaporate at the smallest twitch of the pointer, refuse to
 * return until you leave and re-enter, truncate long text, and cannot be read
 * at leisure. Under the Electron shell that unreliability is glaring. This
 * bubble is ours: themed, positioned, flipped away from viewport edges, and
 * optionally pinnable so a substantial note can be read (and selected) in peace.
 *
 * The element itself is the layout-neutral anchor (`qt-tooltip-anchor`) round
 * the trigger and carries the hover and focus listeners; classes written on it
 * are the anchor's. The wrapped control keeps its own `aria-label` (an
 * icon-only button still needs one: a tooltip is not an accessible name), and
 * should carry no `title`, or the native tooltip will double up on ours.
 *
 * The bubble is placed on the window, so nothing clips it.
 *
 * @example
 * <qt-tooltip content="Copy message"><button type="button" aria-label="Copy message">…</button></qt-tooltip>
 * <qt-tooltip pinnable>
 *   <button type="button">Amended</button>
 *   <ng-template qtTooltipContent><p>What looked off</p></ng-template>
 * </qt-tooltip>
 */
@Component({
  selector: 'qt-tooltip',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet],
  host: {
    class: 'qt-tooltip-anchor',
    '(pointerenter)': 'onAnchorPointerEnter($event)',
    '(pointerleave)': 'onAnchorPointerLeave()',
    '(focusin)': 'onAnchorFocus($event)',
    '(focusout)': 'onAnchorBlur()',
    '(click)': 'onAnchorClick()',
  },
  template: `
    <ng-content />
    @if (open() && hasContent()) {
      <!-- The trigger carries the same words as its accessible name, so the
           bubble itself is decoration as far as assistive tech is concerned. -->
      <div
        #bubble
        role="tooltip"
        aria-hidden="true"
        class="qt-tooltip"
        [class]="bubbleClass()"
        [attr.data-interactive]="bubbleInteractive() ? 'true' : null"
        [attr.data-pinned]="pinned() ? 'true' : null"
        [attr.data-placement]="coords()?.placement ?? placement()"
        [style.top.px]="coords()?.top ?? 0"
        [style.left.px]="coords()?.left ?? 0"
        [style.visibility]="coords() ? 'visible' : 'hidden'"
        (pointerenter)="onBubblePointerEnter()"
        (pointerleave)="onBubblePointerLeave()"
      >@if (contentTemplate(); as structured) {<ng-container [ngTemplateOutlet]="structured.template" />} @else {<ng-container>{{ content() }}</ng-container>}</div>
    }
  `,
})
export class Tooltip {
  /** Bubble contents for a plain tip. A structured one is an `<ng-template qtTooltipContent>`. */
  readonly content = input<string | null>();
  /** Preferred side; flipped automatically when the viewport is tight. */
  readonly placement = input<TooltipPlacement>('top');
  /** ms of hover before the bubble appears. */
  readonly delay = input(200);
  /** Clicking the trigger pins the bubble open until dismissed. */
  readonly pinnable = input(false, { transform: booleanAttribute });
  /** Let the pointer enter the bubble (needed to scroll or select its text). */
  readonly interactive = input(false, { transform: booleanAttribute });
  /** Extra classes for the bubble. */
  readonly bubbleClass = input('');

  protected readonly open = signal(false);
  protected readonly pinned = signal(false);
  protected readonly coords = signal<TooltipCoords | null>(null);

  protected readonly contentTemplate = contentChild(TooltipContent);
  protected readonly hasContent = computed(() => this.contentTemplate() !== undefined || this.content() != null);
  protected readonly bubbleInteractive = computed(() => this.interactive() || this.pinned());

  private readonly anchor = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly bubble = viewChild<ElementRef<HTMLElement>>('bubble');

  private openTimer: ReturnType<typeof setTimeout> | null = null;
  private closeTimer: ReturnType<typeof setTimeout> | null = null;
  private openReason: OpenReason | null = null;
  /** The bubble as last placed: it lives outside this component's element, so it is removed by hand. */
  private placed: HTMLElement | null = null;

  constructor() {
    // Move the bubble to the window and place it in the same pass it is
    // drawn, so it never shows in the wrong spot. Measured again when the
    // preferred side or the words change.
    afterRenderEffect(() => {
      const bubble = this.bubble()?.nativeElement ?? null;
      this.placement();
      this.content();
      if (this.placed && this.placed !== bubble) this.placed.remove();
      this.placed = bubble;
      if (!bubble) return;
      const container = windowContainer();
      if (container && bubble.parentNode !== container) container.appendChild(bubble);
      untracked(() => this.position());
    });

    // Follow the anchor while the page moves under it, and dismiss on Escape,
    // on a press elsewhere, or when the window loses focus.
    //
    // The anchor's own pointerleave/blur are not enough on their own: neither
    // fires when the trigger re-renders or vanishes under the pointer, when an
    // overlay lands on top of it, or when the window is left mid-hover, and a
    // bubble that misses its one cue to close stays up for good. So while it
    // is open, every pointer movement re-checks that something still
    // justifies it.
    effect((onCleanup) => {
      if (!this.open()) return;
      const pinnable = this.pinnable();

      let frame = 0;
      const reposition = () => {
        if (frame) return;
        frame = requestAnimationFrame(() => {
          frame = 0;
          this.position();
        });
      };
      const bubbleElement = () => untracked(this.bubble)?.nativeElement;
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === 'Escape') this.closeNow();
      };
      const isInside = (target: EventTarget | null): boolean => {
        if (!(target instanceof Node)) return false;
        return Boolean(this.anchor.contains(target) || bubbleElement()?.contains(target));
      };
      const stillFocused = () => {
        const active = document.activeElement;
        return this.openReason === 'focus' && Boolean(active && this.anchor.contains(active));
      };
      const onPointerMove = (event: Event) => {
        if (untracked(this.pinned) || isInside(event.target) || stillFocused()) return;
        // Hand off to the grace period rather than closing outright, so the
        // pointer can still cross the gap into an interactive bubble.
        if (!this.closeTimer) this.closeSoon();
      };
      const onPointerDown = (event: Event) => {
        // A press on a pinnable trigger is its pin toggle; let the click decide.
        if (pinnable && this.anchor.contains(event.target as Node)) return;
        if (bubbleElement()?.contains(event.target as Node)) return;
        this.closeNow();
      };
      const onWindowBlur = () => {
        if (!untracked(this.pinned)) this.closeNow();
      };
      const onVisibility = () => {
        if (document.hidden) this.closeNow();
      };

      window.addEventListener('scroll', reposition, true);
      window.addEventListener('resize', reposition);
      document.addEventListener('keydown', onKeyDown);
      document.addEventListener('pointerdown', onPointerDown, true);
      document.addEventListener('pointermove', onPointerMove, { capture: true, passive: true });
      document.addEventListener('visibilitychange', onVisibility);
      window.addEventListener('blur', onWindowBlur);
      onCleanup(() => {
        if (frame) cancelAnimationFrame(frame);
        window.removeEventListener('scroll', reposition, true);
        window.removeEventListener('resize', reposition);
        document.removeEventListener('keydown', onKeyDown);
        document.removeEventListener('pointerdown', onPointerDown, true);
        document.removeEventListener('pointermove', onPointerMove, true);
        document.removeEventListener('visibilitychange', onVisibility);
        window.removeEventListener('blur', onWindowBlur);
      });
    });

    // Angular removes the bubble when it closes, but not when the whole
    // tooltip is destroyed while it is open: the bubble is no longer inside
    // the host element.
    inject(DestroyRef).onDestroy(() => {
      this.clearTimers();
      this.placed?.remove();
      this.placed = null;
    });
  }

  private clearTimers(): void {
    if (this.openTimer) {
      clearTimeout(this.openTimer);
      this.openTimer = null;
    }
    if (this.closeTimer) {
      clearTimeout(this.closeTimer);
      this.closeTimer = null;
    }
  }

  private openNow(reason: OpenReason): void {
    this.clearTimers();
    this.openReason = reason;
    this.open.set(true);
  }

  private openAfterDelay(): void {
    this.clearTimers();
    this.openTimer = setTimeout(() => {
      this.openReason = 'hover';
      this.open.set(true);
    }, this.delay());
  }

  private closeNow(): void {
    this.clearTimers();
    this.openReason = null;
    this.pinned.set(false);
    this.open.set(false);
    this.coords.set(null);
  }

  /** Close unless the pointer arrives in the bubble first, or it is pinned. */
  private closeSoon(): void {
    this.clearTimers();
    this.closeTimer = setTimeout(() => {
      if (this.pinned()) return;
      this.openReason = null;
      this.open.set(false);
      this.coords.set(null);
    }, CLOSE_GRACE_MS);
  }

  protected onAnchorPointerEnter(event: PointerEvent): void {
    // A tap has no "leave" to close on; pinnable triggers open on click.
    if (event.pointerType === 'touch') return;
    if (this.open()) this.clearTimers();
    else this.openAfterDelay();
  }

  protected onAnchorPointerLeave(): void {
    if (!this.pinned()) this.closeSoon();
  }

  protected onAnchorFocus(event: FocusEvent): void {
    if (event.target instanceof Element && isKeyboardFocus(event.target)) this.openNow('focus');
  }

  protected onAnchorBlur(): void {
    if (!this.pinned()) this.closeNow();
  }

  protected onAnchorClick(): void {
    if (!this.pinnable()) return;
    this.clearTimers();
    const next = !this.pinned();
    this.pinned.set(next);
    this.openReason = next ? 'hover' : null;
    this.open.set(next);
    if (!next) this.coords.set(null);
  }

  protected onBubblePointerEnter(): void {
    if (this.bubbleInteractive()) this.clearTimers();
  }

  protected onBubblePointerLeave(): void {
    if (this.bubbleInteractive() && !this.pinned()) this.closeSoon();
  }

  /** Measure the anchor and the (already rendered) bubble, then place it. */
  private position(): void {
    const bubble = this.bubble()?.nativeElement;
    if (!bubble) return;

    const a = this.anchor.getBoundingClientRect();
    const b = bubble.getBoundingClientRect();

    let side = this.placement();
    if (side === 'top' && a.top - b.height - ANCHOR_GAP < VIEWPORT_MARGIN) {
      side = 'bottom';
    } else if (side === 'bottom' && a.bottom + b.height + ANCHOR_GAP > window.innerHeight - VIEWPORT_MARGIN) {
      side = 'top';
    }

    const top = side === 'top' ? a.top - b.height - ANCHOR_GAP : a.bottom + ANCHOR_GAP;
    const centred = a.left + a.width / 2 - b.width / 2;
    const rightmost = Math.max(VIEWPORT_MARGIN, window.innerWidth - b.width - VIEWPORT_MARGIN);
    const left = Math.min(Math.max(centred, VIEWPORT_MARGIN), rightmost);

    const previous = untracked(this.coords);
    if (previous && previous.top === top && previous.left === left && previous.placement === side) return;
    this.coords.set({ top, left, placement: side });
  }
}
