import { ChangeDetectionStrategy, Component, Directive, computed, contentChild, input, linkedSignal, output } from '@angular/core';

import type { LibraryEntry } from '@/lib/library/source';
import type { LibraryView } from '@/lib/library/views';
import { segmentedButtonClass } from '@/lib/ui/segmented';

import { Modal, ModalFooter, ModalHeaderActions } from '../../ui/modal';
import { SegmentedRadioGroup } from '../../ui/segmented-radio-group';
import { LibraryBrowser } from './library-browser';

/** One view the picker offers, under the label its choice shows. */
export interface LibraryPickerChoice {
  key: string;
  label: string;
  view: LibraryView;
}

/** Marks extra header controls (an Import Image button): `<ng-container qtPickerHeader>`. */
@Directive({ selector: '[qtPickerHeader]' })
export class PickerHeader {}

/** Marks the footer left of Cancel (a Clear Avatar button): `<ng-container qtPickerFooter>`. */
@Directive({ selector: '[qtPickerFooter]' })
export class PickerFooter {}

/**
 * The Library in pick mode, in a dialog: the port of `LibraryPickerModal`
 * (`components/library/LibraryPickerModal.tsx`). The caller hands it the views
 * to choose between; opening a file emits `picked`, and the caller closes the
 * dialog. Each view's ⋮ menus stay, so housekeeping can be done from here.
 *
 * Each opening starts on `initialKey` (or the first choice). Closed, it reads
 * nothing.
 *
 * @example
 * <qt-library-picker-modal [open]="picking()" title="Choose a picture" [choices]="choices()"
 *   (picked)="use($event)" (closed)="picking.set(false)" />
 */
@Component({
  selector: 'qt-library-picker-modal',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LibraryBrowser, Modal, ModalFooter, ModalHeaderActions, SegmentedRadioGroup],
  host: { class: 'contents', '[attr.title]': 'null' },
  template: `
    @if (open()) {
      <qt-modal
        [title]="title()"
        [subtitle]="subtitle()"
        maxWidth="4xl"
        [dirty]="false"
        footerClass="qt-dialog-footer-default flex justify-between items-center gap-3"
        (closed)="closed.emit()"
      >
        @if (header()) {
          <ng-container qtModalHeaderActions><ng-content select="[qtPickerHeader]" /></ng-container>
        }
        <div class="space-y-3">
          @if (choices().length > 1 && chosen(); as choice) {
            <qt-segmented-radio-group
              class="flex flex-wrap gap-1"
              ariaLabel="Show pictures from"
              [options]="options()"
              [value]="choice.key"
              [optionClass]="optionClass"
              (selected)="chosenKey.set($event)"
            />
          }
          @for (choice of shown(); track choice.key) {
            <div class="min-h-[40cqh]">
              <qt-library-browser [view]="choice.view" picking scrollList (picked)="picked.emit($event)" (avatarChanged)="avatarChanged.emit()" />
            </div>
          }
        </div>
        <ng-container qtModalFooter>
          <div><ng-content select="[qtPickerFooter]" /></div>
          <button type="button" class="qt-button qt-button-secondary" (click)="closed.emit()">Cancel</button>
        </ng-container>
      </qt-modal>
    }
  `,
})
export class LibraryPickerModal {
  readonly open = input.required<boolean>();
  readonly title = input.required<string>();
  readonly subtitle = input('');
  /** The views to choose between; the first is shown when the picker opens (unless `initialKey`). */
  readonly choices = input.required<readonly LibraryPickerChoice[]>();
  /** The choice to open on. */
  readonly initialKey = input<string>();

  readonly closed = output<void>();
  /** A file was opened: the pick. */
  readonly picked = output<LibraryEntry>();
  /** A picture here became the character's avatar through a ⋮ menu. */
  readonly avatarChanged = output<void>();

  protected readonly header = contentChild(PickerHeader);
  protected readonly optionClass = segmentedButtonClass('sm');
  private readonly opening = computed(() => `${this.open()}|${this.initialKey() ?? ''}`);
  protected readonly chosenKey = linkedSignal<string, string | null>({
    source: this.opening,
    computation: () => this.initialKey() ?? null,
  });
  protected readonly chosen = computed(() => {
    const key = this.chosenKey();
    return this.choices().find((choice) => choice.key === key) ?? this.choices()[0] ?? null;
  });
  /** The chosen view, one browser per choice. */
  protected readonly shown = computed(() => {
    const chosen = this.chosen();
    return chosen ? [chosen] : [];
  });
  protected readonly options = computed(() => this.choices().map((choice) => ({ value: choice.key, label: choice.label })));
}
