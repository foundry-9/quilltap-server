import {
  ChangeDetectionStrategy,
  Component,
  Directive,
  afterRenderEffect,
  computed,
  contentChild,
  input,
  output,
  viewChild,
} from '@angular/core';

import { windowContainer } from './dialog-layer';
import { Modal, ModalFooter, ModalTitleIcon, type ModalSize } from './modal';
import { Spinner } from './spinner';

export { wizardStep } from '@/lib/ui/wizard-step';

/** The primary (forward) action of a wizard step. */
export interface WizardPrimaryAction {
  label: string;
  disabled?: boolean;
  /** Draws a spinner before the label, with these size classes (`w-4 h-4`). */
  spinner?: string;
  /**
   * The action writes over the person's data, so only a press of its own may
   * run it. It is drawn as a button of its own: the Next that led here is gone,
   * and focus goes to the dialog rather than waiting on the new button for a
   * second Enter. The second half of a double click does nothing.
   */
  guarded?: boolean;
}

/** Whether what held focus in `dialog` can no longer answer a key: it was removed, or disabled. */
function focusIsLost(dialog: HTMLElement): boolean {
  const active = document.activeElement;
  return !active || active === windowContainer() || (dialog.contains(active) && active.matches(':disabled'));
}

/** Replaces the wizard's whole standard footer: `<ng-container qtWizardFooter>…</ng-container>`. */
@Directive({ selector: '[qtWizardFooter]' })
export class WizardFooter {}

/**
 * The tools dialogs' shell (export, import, backup, restore, the Almanack, delete
 * data): a `qt-modal` with a step line under the title, a busy guard, and a Back /
 * Cancel / forward footer that turns into one Close button when the wizard is
 * done.
 *
 * `primary` names the forward action and `(primaryClicked)` answers it; Back
 * shows when `showBack` is set. A footer of the wizard's own is
 * `<ng-container qtWizardFooter>…</ng-container>`; `noFooter` shows none. An icon
 * before the title is `<span qtModalTitleIcon>…</span>`.
 */
@Component({
  selector: 'qt-wizard-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalFooter, ModalTitleIcon, Spinner],
  host: { class: 'contents', '[attr.role]': 'null', '[attr.title]': 'null' },
  template: `
    <qt-modal
      [open]="open()"
      [title]="title()"
      [subtitle]="subtitle()"
      [busy]="busy()"
      [dirty]="dirty()"
      [showCloseButton]="true"
      [maxWidth]="maxWidth()"
      dialogClass="w-[90cqw]"
      [bodyClass]="bodyClass()"
      [role]="role()"
      [footerClass]="footerClasses()"
      [hideFooter]="noFooter()"
      (closed)="closed.emit()"
    >
      @if (titleIcon()) {
        <ng-container qtModalTitleIcon><ng-content select="[qtModalTitleIcon]" /></ng-container>
      }
      <ng-content />
      <ng-container qtModalFooter>
          @if (customFooter()) {
            <ng-content select="[qtWizardFooter]" />
          } @else if (done()) {
            <button type="button" class="flex-1 qt-button qt-button-primary" (click)="finish()">Close</button>
          } @else {
            @if (showBack()) {
              <button
                type="button"
                class="qt-button qt-button-secondary"
                [disabled]="backDisabled() || busy()"
                (click)="back.emit()"
              >
                Back
              </button>
            }
            @if (!hideActions()) {
              <button type="button" class="qt-button qt-button-secondary" [disabled]="busy()" (click)="closed.emit()">
                {{ cancelLabel() }}
              </button>
              <!-- Tracked by the guard, so a guarded action never takes over the button before it. -->
              @for (action of forward(); track action.guarded ?? false) {
                <button
                  type="button"
                  class="qt-button qt-button-primary"
                  [disabled]="action.disabled ?? false"
                  (click)="press(action, $event)"
                >
                  @if (action.spinner) {
                    <qt-spinner [svgClass]="action.spinner" />
                  }
                  {{ action.label }}
                </button>
              }
            }
          }
      </ng-container>
    </qt-modal>
  `,
})
export class WizardModal {
  /** Defaults to true: the tools wizards are mounted only while open. */
  readonly open = input(true);
  readonly title = input.required<string>();
  /** A description under the title; ignored when `step` is given. */
  readonly description = input('');
  /** Draws "Step N of M" under the title. */
  readonly step = input<{ current: number; total: number }>();
  /**
   * Work in flight: Escape, the backdrop and the header close button do
   * nothing, and Back and Cancel are disabled.
   */
  readonly busy = input(false);
  /** Typed work to guard, as the modal's `dirty`. */
  readonly dirty = input(false);
  readonly maxWidth = input<ModalSize>('2xl');
  /**
   * The wizard has finished: the footer becomes a single full-width Close
   * button, which emits `finished` when `handleDone` is set and `closed`
   * otherwise.
   */
  readonly done = input(false);
  /** The Close button of a finished wizard emits `finished` instead of `closed`. */
  readonly handleDone = input(false);
  /** Shows a Back button at the left of the footer. */
  readonly showBack = input(false);
  readonly backDisabled = input(false);
  /** The forward action; omit (or null) to show none on this step. */
  readonly primary = input<WizardPrimaryAction | null>();
  /** Hide Cancel (and the forward action), for instance while the work runs. */
  readonly hideActions = input(false);
  readonly cancelLabel = input('Cancel');
  /** Show no footer at all. */
  readonly noFooter = input(false);
  /** Classes for the body wrapper, as the modal's `bodyClass`. */
  readonly bodyClass = input('qt-dialog-body-default flex-1 overflow-y-auto');
  /** `alertdialog` for a destructive wizard (delete data). */
  readonly role = input<'dialog' | 'alertdialog'>('dialog');

  readonly closed = output<void>();
  readonly finished = output<void>();
  readonly back = output<void>();
  /** The forward button was pressed; carries the action it was drawn for. */
  readonly primaryClicked = output<WizardPrimaryAction>();

  protected readonly titleIcon = contentChild(ModalTitleIcon);
  protected readonly customFooter = contentChild(WizardFooter);

  protected readonly subtitle = computed(() => {
    const step = this.step();
    return step ? `Step ${step.current} of ${step.total}` : this.description();
  });

  protected readonly footerClasses = computed(
    () => `qt-dialog-footer-default flex gap-3 flex-shrink-0 ${this.showBack() || this.done() ? 'justify-between' : ''}`,
  );

  protected readonly forward = computed(() => {
    const action = this.primary();
    return action ? [action] : [];
  });
  private readonly modal = viewChild.required(Modal);

  constructor() {
    // A button that is pressed and then hidden, replaced or disabled takes the
    // focus with it, and with focus nowhere Escape reaches no dialog: give it
    // to the dialog. Not as the dialog opens; its shell sees to that.
    let drawn = false;
    afterRenderEffect(() => {
      this.primary();
      this.hideActions();
      this.done();
      this.busy();
      this.backDisabled();
      const dialog = this.open()
        ? document.getElementById(this.modal().titleId)?.closest<HTMLElement>('[data-qt-modal]')
        : null;
      const opening = !drawn;
      drawn = !!dialog;
      if (dialog && !opening && focusIsLost(dialog)) dialog.focus();
    });
  }

  protected press(action: WizardPrimaryAction, event: MouseEvent): void {
    if (action.guarded && event.detail > 1) return;
    this.primaryClicked.emit(action);
  }

  protected finish(): void {
    if (this.handleDone()) this.finished.emit();
    else this.closed.emit();
  }
}
