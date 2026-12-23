import {
  ChangeDetectionStrategy,
  Component,
  DestroyRef,
  Directive,
  ElementRef,
  afterRenderEffect,
  computed,
  effect,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';

import { eventReachesDialog } from '@/lib/ui/dialog-routing';

import { DialogFocus } from './dialog-focus';
import { injectDialogPlacement } from './dialog-layer';
import { Icon } from './icon';
import { injectNarrowLayout } from './narrow-layout';

/** Marks extra controls for the header, before the close button: `<ng-container qtSlideOverActions>`. */
@Directive({ selector: '[qtSlideOverActions]' })
export class SlideOverActions {}

/**
 * A reusable slide-over panel that slides in from the right edge of the pane
 * it was opened from (inside the workspace, #645) or of the viewport (outside
 * it): the port of `SlideOverPanel` (`components/ui/SlideOverPanel.tsx`).
 * Placed as `qt-modal` is (`injectDialogPlacement`). On a narrow viewport
 * (below 640 pixels, `injectNarrowLayout()`) it takes the full width, whatever
 * `width` the caller asks for. The default width reads the container: the
 * pane's host, or the viewport on the body.
 *
 * Uses the qt-slide-over-overlay / qt-slide-over-panel / qt-slide-over-header
 * CSS classes for full theme compatibility.
 *
 * The panel stays drawn while closed, parked off-screen so it can slide, and
 * its projected content is created with it. Extra header controls are
 * `<ng-container qtSlideOverActions>…</ng-container>`.
 *
 * @example
 * <qt-slide-over-panel [open]="inspecting()" (closed)="inspecting.set(false)" title="Inspector" width="720px">
 *   <p>The inspector.</p>
 * </qt-slide-over-panel>
 */
@Component({
  selector: 'qt-slide-over-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DialogFocus, Icon],
  // `title` is an input here, so a caller's plain attribute must not stay on
  // the host as a native tooltip.
  host: { class: 'contents', '[attr.title]': 'null' },
  template: `
    @if (placement().container) {
      <!-- Scrim backdrop -->
      <div
        #scrim
        class="qt-slide-over-overlay"
        [attr.data-open]="shown()"
        aria-hidden="true"
        (click)="onScrimClick($event)"
      ></div>

      <!-- Closed, the panel stays mounted (parked off-screen so it can slide)
           but must be neither focusable nor announced: without inert its
           controls sat in the Tab order beyond the viewport edge, and the
           focus trap held keyboard users there (WCAG 2.1.2, 2.4.3). Nor is it
           modal: a floating dialog leaves an Escape to whatever is. -->
      <div
        #panel
        class="qt-slide-over-panel"
        [class]="panelClass()"
        [attr.data-open]="shown()"
        [style.width]="narrow() ? '100%' : width()"
        role="dialog"
        [attr.aria-modal]="shown() ? 'true' : null"
        [attr.aria-label]="ariaLabel() || title()"
        tabindex="-1"
        [attr.inert]="shown() ? null : ''"
        [qtDialogFocus]="shown()"
      >
        <div class="qt-slide-over-header">
          <h2 class="text-base font-semibold qt-text truncate">{{ title() }}</h2>
          <div class="flex items-center gap-2">
            <ng-content select="[qtSlideOverActions]" />
            <button
              type="button"
              class="qt-text-secondary hover:qt-text transition-colors p-1"
              aria-label="Close panel"
              (click)="closed.emit()"
            >
              <qt-icon name="close" class="w-5 h-5" />
            </button>
          </div>
        </div>

        <ng-content />
      </div>
    }
  `,
})
export class SlideOverPanel {
  /** Whether the panel is open. */
  readonly open = input.required<boolean>();
  /** The heading, and the panel's accessible name unless `ariaLabel` is given. */
  readonly title = input.required<string>();
  /** The panel's width on a wide viewport (any CSS width). */
  readonly width = input('min(480px, 85cqw)');
  /** Extra classes for the panel. */
  readonly panelClass = input('');
  /** The panel's accessible name, when the title will not do. */
  readonly ariaLabel = input<string>();

  /** The panel asks to close: Escape, the scrim, or the close button. */
  readonly closed = output<void>();

  // Placed in its pane's dialog host (or the body), so a panel opened in a
  // kept-alive workspace tab would float over whichever tab the user moved
  // to. While its tab is hidden it stands down (Escape included); the
  // caller's state is untouched (#278).
  protected readonly placement = injectDialogPlacement(() => this.open());
  protected readonly shown = computed(() => this.placement().shown);
  protected readonly narrow = injectNarrowLayout();

  private readonly scrim = viewChild<ElementRef<HTMLElement>>('scrim');
  private readonly panel = viewChild<ElementRef<HTMLElement>>('panel');
  /** The scrim and panel as last placed: they live outside this component's element, so they are removed by hand. */
  private placed: HTMLElement[] = [];

  constructor() {
    // Place the scrim and the panel in the container, the scrim first.
    afterRenderEffect(() => {
      const scrim = this.scrim()?.nativeElement;
      const panel = this.panel()?.nativeElement;
      const container = this.placement().container;
      const drawn = scrim && panel ? [scrim, panel] : [];
      for (const element of this.placed) {
        if (!drawn.includes(element)) element.remove();
      }
      this.placed = drawn;
      if (!scrim || !panel || !container) return;
      if (scrim.parentNode !== container || panel.parentNode !== container) {
        container.appendChild(scrim);
        container.appendChild(panel);
      }
    });
    // Angular removes only the host element when the component is destroyed,
    // and the two are no longer inside it.
    inject(DestroyRef).onDestroy(() => {
      for (const element of this.placed) element.remove();
    });

    // Escape closes the panel.
    effect((onCleanup) => {
      if (!this.shown()) return;
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key !== 'Escape') return;
        // In a pane, only an Escape pressed in that pane (#645).
        if (!eventReachesDialog(this.panel()?.nativeElement ?? null, event)) return;
        event.stopPropagation();
        this.closed.emit();
      };
      document.addEventListener('keydown', onKeyDown);
      onCleanup(() => document.removeEventListener('keydown', onKeyDown));
    });
  }

  /** A click on the scrim itself closes; one that bubbled out of something else does not. */
  protected onScrimClick(event: MouseEvent): void {
    if (event.target === event.currentTarget) this.closed.emit();
  }
}
