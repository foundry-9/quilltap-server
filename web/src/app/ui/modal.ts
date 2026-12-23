import {
  ApplicationRef,
  ChangeDetectionStrategy,
  Component,
  Directive,
  DestroyRef,
  ElementRef,
  Injector,
  afterRenderEffect,
  computed,
  contentChild,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';

import { eventReachesDialog } from '@/lib/ui/dialog-routing';
import { anotherDialogOwns, moveToTop, type ModalNestNode } from '@/lib/ui/dialog-stack';

import { clickOutside } from './click-outside';
import { DialogFocus, mintDialogId } from './dialog-focus';
import { injectDialogPlacement, windowContainer } from './dialog-layer';
import { Icon } from './icon';

/** Size variants for the modal. */
export type ModalSize = 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '4xl' | '5xl' | '6xl' | '7xl' | 'wide' | 'full';

const MAX_WIDTH_CLASSES: Record<ModalSize, string> = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-lg',
  xl: 'max-w-xl',
  '2xl': 'max-w-2xl',
  '3xl': 'max-w-3xl',
  '4xl': 'max-w-4xl',
  '5xl': 'max-w-5xl',
  '6xl': 'max-w-6xl',
  '7xl': 'max-w-7xl',
  wide: 'qt-dialog-wide',
  full: 'max-w-full',
};

/** The discard question's body: what is lost, and that it stays lost. */
export const DISCARD_BODY =
  'There are changes here not yet saved. Close this dialog now and they are lost for good; there is no fetching them back.';

/** What a modal tells the pieces drawn inside it. */
export abstract class ModalFrame {
  /** The id the dialog's `aria-labelledby` points at. */
  abstract readonly titleId: string;
}

/**
 * The accessible title of a `headerless` modal, drawn wherever the dialog's
 * own header puts it: `<qt-modal-title>Words</qt-modal-title>`. The port of
 * `ModalTitle`.
 */
@Component({
  selector: 'qt-modal-title',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `<h2 [id]="titleId" [class]="titleClass()"><ng-content /></h2>`,
})
export class ModalTitle {
  /** The heading's classes; the dialog title's by default. */
  readonly titleClass = input('qt-dialog-title');
  protected readonly titleId = inject(ModalFrame, { optional: true })?.titleId ?? null;
}

/** Marks a modal's footer content: `<ng-container qtModalFooter>…</ng-container>`. */
@Directive({ selector: '[qtModalFooter]' })
export class ModalFooter {}

/** Marks an icon drawn before the title: `<span qtModalTitleIcon><qt-icon name="trash" /></span>`. */
@Directive({ selector: '[qtModalTitleIcon]' })
export class ModalTitleIcon {}

/** Marks extra controls for the header, beside the close button: `<ng-container qtModalHeaderActions>`. */
@Directive({ selector: '[qtModalHeaderActions]' })
export class ModalHeaderActions {}

/**
 * The one dialog shell: the port of `BaseModal` (`components/ui/BaseModal.tsx`).
 * Every modal in the app is a `qt-modal` (or `qt-wizard-modal`);
 * `web/scripts/check-modal-shell.ts` holds it. The shell owns:
 *
 * - the placement: inside the workspace, in the dialog host of the pane it was
 *   opened from, which covers that pane under its tab strip (#645); outside
 *   it, on the window (`injectDialogPlacement` decides). Never in place;
 * - focus: in on open, Tab trapped, back to the opener on close;
 * - the stack: only the topmost dialog of its pane (or of the window) answers
 *   Escape or an outside click, so a child dialog is never "outside" its
 *   parent; Escape goes to the pane that holds focus;
 * - the backdrop, the `busy` guard and the one z-index (`qt-dialog-overlay`);
 * - the `dirty` guard: typed work survives a stray click, and Escape or the
 *   close button asks before discarding it (#516).
 *
 * The body is the projected content. The footer is
 * `<ng-container qtModalFooter>…</ng-container>`, and extra header controls
 * `<ng-container qtModalHeaderActions>…</ng-container>`; an icon before the title
 * is `<span qtModalTitleIcon>…</span>`. A `headerless` modal
 * draws its own header and puts a `<qt-modal-title>` in it.
 *
 * Projected content is created when the modal is, not when it opens: mount a
 * heavy dialog with `@if`, as the React callers do.
 *
 * @example
 * <qt-modal [open]="editing()" (closed)="editing.set(false)" title="Edit Profile" [dirty]="draft.dirty()">
 *   <input class="qt-input" aria-label="Name" />
 *   <ng-container qtModalFooter>
 *     <button type="button" class="qt-button qt-button-primary" (click)="save()">Save</button>
 *   </ng-container>
 * </qt-modal>
 */
@Component({
  selector: 'qt-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DialogFocus, Icon],
  providers: [{ provide: ModalFrame, useExisting: Modal }],
  // `role` and `title` are inputs here, so a caller's plain attribute must
  // not stay on the host as an ARIA role or a native tooltip.
  host: { class: 'contents', '[attr.role]': 'null', '[attr.title]': 'null' },
  template: `
    @if (shown() && placement().container) {
      <!-- p-4 keeps a margin round the dialog on narrow screens. The height
           reads the container: the pane's host, or the viewport on the body. -->
      <div
        #overlay
        class="qt-dialog-overlay p-4"
        [class]="overlayClass()"
        [attr.data-qt-window-layer]="onWindow() ? '' : null"
      >
        <div
          #dialog
          class="qt-dialog qt-dialog-max-height flex flex-col"
          [class]="dialogClasses()"
          [attr.role]="role()"
          aria-modal="true"
          [attr.aria-labelledby]="titleId"
          [attr.aria-describedby]="subtitle() && !headerless() ? subtitleId : null"
          [attr.aria-busy]="busy() ? 'true' : null"
          [attr.data-testid]="testId() ?? null"
          tabindex="-1"
          data-qt-modal=""
          qtDialogFocus
        >
          @if (!headerless()) {
            <div class="qt-dialog-header flex items-start justify-between gap-4">
              <div class="min-w-0">
                <!-- Kept on one line: a break would put spaces round the title. -->
                <h2 [id]="titleId" class="qt-dialog-title">@if (titleIcon()) {<span class="flex items-center gap-3"><ng-content select="[qtModalTitleIcon]" /><span class="qt-text">{{ title() }}</span></span>} @else {<ng-container>{{ title() }}</ng-container>}</h2>
                @if (subtitle()) {
                  <p [id]="subtitleId" class="qt-dialog-description">{{ subtitle() }}</p>
                }
              </div>
              @if (headerActions() || showCloseButton()) {
                <div class="flex items-center gap-2 shrink-0">
                  <ng-content select="[qtModalHeaderActions]" />
                  @if (showCloseButton()) {
                    <button
                      type="button"
                      class="qt-dialog-close qt-text-secondary hover:qt-text transition-colors disabled:opacity-50"
                      aria-label="Close"
                      [disabled]="busy()"
                      (click)="requestClose()"
                    >
                      <qt-icon name="close" class="w-5 h-5" />
                    </button>
                  }
                </div>
              }
            </div>
          }

          <!-- The identity classes are theme hooks and carry no styling; the
               look is the -default modifier (or whatever the caller passed). -->
          <div class="qt-dialog-body" [class]="bodyClass()"><ng-content /></div>

          @if (footer() && !hideFooter()) {
            <div class="qt-dialog-footer" [class]="footerClass()"><ng-content select="[qtModalFooter]" /></div>
          }
        </div>
      </div>
    }
  `,
})
export class Modal extends ModalFrame {
  /** Whether the modal is open. */
  readonly open = input(true);
  /**
   * The title in the header. A `headerless` modal still needs a name: draw it
   * with `<qt-modal-title>` inside the body.
   */
  readonly title = input('');
  /** A line under the title (`qt-dialog-description`). */
  readonly subtitle = input('');
  /** Maximum width; `lg` by default. */
  readonly maxWidth = input<ModalSize>('lg');
  /**
   * `alertdialog` for destructive confirmations; `dialog` (the default) for
   * everything else. An open `alertdialog` owns Escape and outside clicks even
   * when it has not taken focus.
   */
  readonly role = input<'dialog' | 'alertdialog'>('dialog');
  /** While true, Escape, an outside click and the header close button do nothing. */
  readonly busy = input(false);
  /**
   * The dialog holds typed work that closing would throw away. While true, a
   * backdrop click is ignored, and Escape and the header close button ask
   * "Discard changes" / "Keep editing" first. The dialog's own Cancel is not
   * the shell's and still discards; `busy` wins over this. Bind
   * `[dirty]="false"` to say a modal's inputs hold nothing worth guarding (a
   * picker, a search); `npm run lint` holds every modal with an input to one
   * or the other.
   */
  readonly dirty = input(false);
  /** The modal draws its own header; put a `<qt-modal-title>` in the content. */
  readonly headerless = input(false);
  /** Additional classes on the dialog. */
  readonly dialogClass = input('');
  /**
   * Classes for the body wrapper, replacing the default padding and scroll,
   * for a body that is a split pane or a full-bleed list. The `qt-dialog-body`
   * hook is always applied; pass `qt-dialog-body-default` to keep its padding.
   */
  readonly bodyClass = input('qt-dialog-body-default flex-1 overflow-y-auto');
  /** Classes for the footer, replacing the default. The `qt-dialog-footer` hook is always applied. */
  readonly footerClass = input('qt-dialog-footer-default');
  /** Additional classes for the overlay, such as a raised `z-[…]` over a viewer above the dialog layer. */
  readonly overlayClass = input('');
  /** Draw no footer even when footer content is given (a wizard step with none). */
  readonly hideFooter = input(false);
  /** Whether to show the close button in the header. */
  readonly showCloseButton = input(false);
  /**
   * Whether a press on the backdrop closes the dialog. A form passes `dirty`
   * instead, which ignores the backdrop only while there is something to lose.
   */
  readonly closeOnClickOutside = input(true);
  /** Whether Escape closes the modal. */
  readonly closeOnEscape = input(true);
  /** Forwarded to the dialog element as `data-testid`. */
  readonly testId = input<string>();

  /** The modal asks to close: Escape, the backdrop, the close button, or a confirmed discard. */
  readonly closed = output<void>();

  readonly titleId = mintDialogId();
  protected readonly subtitleId = mintDialogId();

  // Where the dialog is placed, and whether it is drawn. A dialog opened in a
  // kept-alive workspace tab stands down while its tab is hidden (Escape
  // included); the caller's state is untouched, so it comes back with the tab.
  protected readonly placement = injectDialogPlacement(() => this.open());
  protected readonly shown = computed(() => this.placement().shown);
  /** A dialog on the window marks itself, so one opened over it opens on the window too. */
  protected readonly onWindow = computed(() => this.placement().container === windowContainer());

  protected readonly titleIcon = contentChild(ModalTitleIcon);
  protected readonly footer = contentChild(ModalFooter);
  protected readonly headerActions = contentChild(ModalHeaderActions);
  protected readonly dialogClasses = computed(() => `${MAX_WIDTH_CLASSES[this.maxWidth()]} ${this.dialogClass()}`);

  private readonly overlay = viewChild<ElementRef<HTMLElement>>('overlay');
  private readonly dialog = viewChild<ElementRef<HTMLElement>>('dialog');
  private readonly injector = inject(Injector);
  private readonly app = inject(ApplicationRef);
  private readonly parentModal = inject(Modal, { skipSelf: true, optional: true });

  /**
   * This modal's place in the tree of open modals: its overlay and the open
   * modals declared inside it. The stack is the order of the overlays in
   * their container, so a nested modal placed before its parent is lifted
   * above it (#351).
   */
  private readonly nest: ModalNestNode = (() => {
    const overlay = this.overlay;
    return {
      overlay: {
        get current() {
          return overlay()?.nativeElement ?? null;
        },
      },
      children: new Set<ModalNestNode>(),
    };
  })();

  /** The discard question is asked once at a time. */
  private asking = false;
  /** The overlay as last placed: it lives outside this component's element, so it is removed by hand. */
  private placed: HTMLElement | null = null;

  constructor() {
    super();

    // Place the overlay in its container once it is drawn, then lift any
    // nested modal that was placed first.
    afterRenderEffect((onCleanup) => {
      const overlay = this.overlay()?.nativeElement;
      const container = this.placement().container;
      this.placed = overlay ?? null;
      if (!overlay || !container) return;
      if (overlay.parentNode !== container) container.appendChild(overlay);
      const parent = this.parentModal?.nest;
      parent?.children.add(this.nest);
      for (const child of this.nest.children) {
        const theirs = child.overlay.current;
        if (theirs && theirs.compareDocumentPosition(overlay) & Node.DOCUMENT_POSITION_FOLLOWING) {
          moveToTop(child);
        }
      }
      onCleanup(() => parent?.children.delete(this.nest));
    });

    // Angular removes the overlay when the modal closes, but not when the
    // whole modal is destroyed while open: it removes only the host element,
    // and the overlay is no longer inside it.
    inject(DestroyRef).onDestroy(() => this.placed?.remove());

    // Only the dialog on top of its pane's stack answers an outside click or
    // Escape, only when the event is that pane's, and a busy one answers
    // neither. A dirty dialog ignores the backdrop: a stray click is the
    // accident the guard is for.
    const element = () => this.dialog()?.nativeElement;
    const backdropCloses = () => this.closeOnClickOutside() && !this.dirty();
    const closeIfOnTop = (event?: Event) => this.closeIfOnTop(event);
    clickOutside({
      element,
      onClickOutside: closeIfOnTop,
      enabled: () => this.shown() && backdropCloses(),
      onEscape: () => (this.closeOnEscape() ? closeIfOnTop : undefined),
    });
    // Escape still needs a listener when outside clicks are off.
    clickOutside({
      element,
      onClickOutside: () => {},
      enabled: () => this.shown() && !backdropCloses() && this.closeOnEscape(),
      onEscape: () => closeIfOnTop,
    });
  }

  /**
   * `dirty` and `busy` are bound by the caller's template, which is drawn a
   * frame after what it reads has changed. A key can come sooner (an Escape on
   * the heels of a paste), and must not find a dialog that still looks empty.
   */
  private catchUp(): void {
    this.app.tick();
  }

  private closeIfOnTop(event?: Event): void {
    this.catchUp();
    if (this.busy()) return;
    // A press outside is the accident `dirty` guards against, however new the words are.
    if (event?.type === 'mousedown' && this.dirty()) return;
    const dialog = this.dialog()?.nativeElement ?? null;
    if (event && !eventReachesDialog(dialog, event)) return;
    if (anotherDialogOwns(dialog, event?.target ?? null)) return;
    this.requestClose();
  }

  /**
   * Escape and the close button (a `headerless` modal's own one calls this
   * too): a busy dialog stays, a clean one closes, a dirty one asks first
   * (#516).
   */
  requestClose(): void {
    this.catchUp();
    if (this.busy()) return;
    if (!this.dirty()) {
      this.closed.emit();
      return;
    }
    if (this.asking) return;
    this.asking = true;
    const origin = this.dialog()?.nativeElement ?? null;
    // The dialog service draws its dialogs with this shell, so it is reached
    // at the moment of asking rather than imported at the top of the file.
    void import('./dialog.service')
      .then(({ DialogService }) =>
        this.injector.get(DialogService).confirm({
          body: DISCARD_BODY,
          confirmLabel: 'Discard changes',
          cancelLabel: 'Keep editing',
          tone: 'danger',
          origin,
        }),
      )
      .then((discard) => {
        this.asking = false;
        if (discard) {
          this.closed.emit();
          return;
        }
        // Keep editing: the confirmation hands focus back to what held it; if
        // that was nothing inside this dialog, the dialog itself takes it.
        const modal = this.dialog()?.nativeElement;
        if (modal && !modal.contains(document.activeElement)) modal.focus();
      });
  }
}
