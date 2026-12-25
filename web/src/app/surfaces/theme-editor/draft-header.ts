import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { EditorMode } from '@/lib/themes/editor-model';
import type { DraftDetail, DraftExportForm } from '@/lib/themes/drafts/types';
import { issueHandOffText } from '@/lib/ui/theme-inspect/hand-off';

import { Icon } from '../../ui/icon';
import { InspectToggle } from '../theme-specimens/inspect/inspect-toggle';
import { OpenGalleryButton } from '../theme-specimens/open-gallery-button';
import { CalliopeAvatar } from './calliope/calliope-avatar';

const MODES = [
  { mode: 'light', label: 'Light', icon: 'sun' },
  { mode: 'dark', label: 'Dark', icon: 'moon' },
] as const;

/**
 * The header of an open draft: back, the save status (and Retry, after a failure), the mode, the preview,
 * the gallery, the inspector, Calliope, export and install.
 */
@Component({
  selector: 'qt-draft-header',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CalliopeAvatar, Icon, InspectToggle, OpenGalleryButton],
  host: { class: 'block' },
  template: `
    <div class="flex items-center justify-between gap-3 flex-wrap">
      <button type="button" class="qt-button qt-button-ghost qt-button-sm" (click)="back.emit()">
        <qt-icon name="arrow-left" class="w-4 h-4" />
        <span class="ml-1">All drafts</span>
      </button>
      <div class="flex items-center gap-2 flex-wrap">
        <span class="qt-text-xs qt-text-muted" aria-live="polite">{{ saving() ? 'Saving…' : failed() ? 'Could not save — your changes are kept' : 'All changes saved' }}</span>
        @if (failed() && !saving()) {
          <button type="button" class="qt-button qt-button-secondary qt-button-sm" (click)="retried.emit()">Retry</button>
        }
        <div role="group" aria-label="Mode to edit and show in this tab" class="flex">
          @for (choice of MODES; track choice.mode) {
            <button
              type="button"
              class="qt-button qt-button-sm"
              [class.qt-button-primary]="mode() === choice.mode"
              [class.qt-button-secondary]="mode() !== choice.mode"
              [attr.aria-pressed]="mode() === choice.mode"
              (click)="modeChanged.emit(choice.mode)"
            >
              <qt-icon [name]="choice.icon" class="w-4 h-4" />
              <span class="ml-1">{{ choice.label }}</span>
            </button>
          }
        </div>
        <button type="button" class="qt-button qt-button-secondary qt-button-sm" (click)="previewToggled.emit()">
          <qt-icon [name]="previewing() ? 'eye-off' : 'eye'" class="w-4 h-4" />
          <span class="ml-1">{{ previewing() ? 'Stop preview' : 'Resume preview' }}</span>
        </button>
        <qt-open-gallery-button />
        <qt-inspect-toggle />
        <button
          type="button"
          class="qt-button qt-button-sm"
          [class.qt-button-primary]="calliopeOpen()"
          [class.qt-button-secondary]="!calliopeOpen()"
          [attr.aria-pressed]="calliopeOpen()"
          (click)="calliopeToggled.emit()"
        >
          <qt-calliope-avatar class="w-5 h-5" />
          <span class="ml-1">Calliope</span>
        </button>
        <button
          type="button"
          class="qt-button qt-button-secondary qt-button-sm"
          title="Save this draft as a .qtap-theme file, originals and all, to open again in an Atelier"
          [disabled]="exporting() !== null || blocked()"
          [attr.aria-describedby]="errorsId()"
          (click)="exported.emit('draft')"
        >
          <qt-icon name="download" class="w-4 h-4" />
          <span class="ml-1">{{ exporting() === 'draft' ? 'Exporting…' : 'Export draft' }}</span>
        </button>
        <button
          type="button"
          class="qt-button qt-button-secondary qt-button-sm"
          title="Save the finished theme as a .qtap-theme file: WebP pictures, WOFF2 fonts, nothing unused"
          [disabled]="exporting() !== null || blocked()"
          [attr.aria-describedby]="errorsId()"
          (click)="exported.emit('theme')"
        >
          <qt-icon name="download" class="w-4 h-4" />
          <span class="ml-1">{{ exporting() === 'theme' ? 'Exporting…' : 'Export theme' }}</span>
        </button>
        <button
          type="button"
          class="qt-button qt-button-primary qt-button-sm"
          [disabled]="installing() || blocked()"
          [attr.aria-describedby]="errorsId()"
          (click)="installed.emit()"
        >
          <qt-icon name="download" class="w-4 h-4" />
          <span class="ml-1">{{ installing() ? 'Installing…' : 'Install' }}</span>
        </button>
      </div>
    </div>
  `,
})
export class DraftHeader {
  readonly saving = input.required<boolean>();
  /** The last save failed; what it held is still waiting. */
  readonly failed = input.required<boolean>();
  readonly mode = input.required<EditorMode>();
  readonly previewing = input.required<boolean>();
  readonly calliopeOpen = input.required<boolean>();
  /** The export under way, if any. */
  readonly exporting = input.required<DraftExportForm | null>();
  readonly installing = input.required<boolean>();
  /** The id of the error list, while the draft has errors (export and install wait on them). */
  readonly errorsId = input.required<string | null>();

  /** The failed save is to be tried again now. */
  readonly retried = output<void>();
  readonly back = output<void>();
  readonly modeChanged = output<EditorMode>();
  readonly previewToggled = output<void>();
  readonly calliopeToggled = output<void>();
  readonly exported = output<DraftExportForm>();
  readonly installed = output<void>();

  protected readonly MODES = MODES;
  protected readonly blocked = computed(() => this.errorsId() !== null);
}

/** The last save's issues of one severity, each with "Ask Calliope". */
@Component({
  selector: 'qt-draft-issue-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <ul [class]="listClass()">
      @for (issue of issues(); track $index) {
        <li [class]="itemClass()">{{ issue.message }} <button type="button" class="qt-inline-link qt-text-xs" (click)="asked.emit(handOff(issue))">Ask Calliope</button></li>
      }
    </ul>
  `,
})
export class DraftIssueList {
  readonly issues = input.required<DraftDetail['issues']>();
  readonly listClass = input.required<string>();
  readonly itemClass = input('');
  /** Calliope is to be asked; the value is the message to begin with. */
  readonly asked = output<string>();

  protected readonly handOff = issueHandOffText;
}
