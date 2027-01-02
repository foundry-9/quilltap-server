import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  Directive,
  TemplateRef,
  computed,
  contentChild,
  input,
  output,
} from '@angular/core';

import { DeleteConfirmPopover } from './delete-confirm-popover';
import { mintDialogId } from './dialog-focus';

/** Badge configuration for settings cards. */
export interface SettingsCardBadge {
  /** Badge text content. */
  text: string;
  /** Visual variant; maps to the `qt-badge-*` classes. */
  variant: 'default' | 'cheap' | 'cheapDefault' | 'success' | 'warning' | 'info' | 'muted' | 'destructive';
  /** Optional icon drawn before the text. */
  icon?: TemplateRef<unknown>;
}

/** Metadata row configuration for settings cards. */
export interface SettingsCardMetadata {
  /** Label for the metadata row. */
  label: string;
  /** Value to display: plain text, or a template for anything richer. */
  value: string | TemplateRef<unknown>;
  /** If true, show in small text style. */
  small?: boolean;
}

/** Action button configuration for settings cards. */
export interface SettingsCardAction {
  /** Button label. */
  label: string;
  /** The button's accessible name, when several cards in a list offer the same label. It begins with the label. */
  name?: string;
  /** What a click does. */
  run: () => void;
  /** Visual variant. */
  variant?: 'primary' | 'secondary';
  /** Whether the button is disabled. */
  disabled?: boolean;
  /** The label while loading. */
  loadingLabel?: string;
  /** Whether the action is loading. */
  loading?: boolean;
}

/** Status message configuration for cards with test results or status indicators. */
export interface SettingsCardStatusMessage {
  /** Status message text. */
  text: string;
  /** Visual variant for styling. */
  variant: 'success' | 'error' | 'info' | 'warning';
  /** Optional additional details (e.g., latency). */
  details?: string;
}

/**
 * Delete confirmation configuration. The card asks to open or close the
 * confirmation through `deleteConfirmingChange`, and reports the confirmed
 * delete through `deleteConfirmed`.
 */
export interface SettingsCardDeleteConfig {
  /** Whether the delete confirmation is showing. */
  confirming: boolean;
  /** Confirmation message; "Delete this item?" by default. */
  message?: string;
  /** The red button's plain verb (+ noun): "Delete profile", "Delete key". */
  confirmLabel: string;
  /** Whether the delete is in progress. */
  deleting?: boolean;
}

/** Marks extra content for the header area (a health badge): `<span qtSettingsCardHeaderExtra>…</span>`. */
@Directive({ selector: '[qtSettingsCardHeaderExtra]' })
export class SettingsCardHeaderExtra {}

/** Maps badge variant to its `qt-badge-*` class. */
const BADGE_CLASSES: Record<SettingsCardBadge['variant'], string> = {
  default: 'qt-badge-success',
  success: 'qt-badge-success',
  cheap: 'qt-badge-warning',
  warning: 'qt-badge-warning',
  cheapDefault: 'qt-badge-info',
  info: 'qt-badge-info',
  destructive: 'qt-badge-destructive',
  muted: 'qt-badge-secondary',
};

/** Maps action variant to its `qt-button-*` classes. */
const ACTION_CLASSES: Record<NonNullable<SettingsCardAction['variant']>, string> = {
  primary: 'qt-button-primary qt-button-sm',
  secondary: 'qt-button-secondary qt-button-sm',
};

/** Maps status variant to its alert class. */
const STATUS_CLASSES: Record<SettingsCardStatusMessage['variant'], string> = {
  success: 'qt-alert-success',
  error: 'qt-alert-error',
  warning: 'qt-alert-warning',
  info: 'qt-alert-info',
};

/** Maps metadata columns to the grid class. */
const METADATA_GRID_CLASSES: Record<1 | 2 | 3 | 4, string> = {
  1: 'grid-cols-1',
  2: 'grid-cols-2',
  3: 'grid-cols-3',
  4: 'grid-cols-4',
};

/**
 * A comprehensive card for settings pages. Provides consistent styling across
 * all settings tabs with support for badges, metadata grids, action buttons,
 * status messages, and delete confirmation. Uses `qt-*` utility classes for
 * consistent theming.
 *
 * Custom content after the metadata is the projected content; extra header
 * content is `[qtSettingsCardHeaderExtra]`. A badge's icon and a rich
 * metadata value are templates.
 *
 * @example
 * <qt-settings-card
 *   title="My Profile"
 *   subtitle="OPENAI - gpt-4"
 *   [badges]="[{ text: 'Default', variant: 'success' }]"
 *   [metadata]="[{ label: 'Model', value: 'gpt-4' }]"
 *   [actions]="[{ label: 'Edit', run: edit, variant: 'secondary' }]"
 *   [deleteConfig]="{ confirming: deleteId() === id, confirmLabel: 'Delete profile', deleting: deleting() }"
 *   (deleteConfirmingChange)="deleteId.set($event ? id : null)"
 *   (deleteConfirmed)="remove()"
 * />
 */
@Component({
  selector: 'qt-settings-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [DeleteConfirmPopover, NgTemplateOutlet],
  // `title` is an input here, so a caller's plain attribute must not stay on
  // the host as a native tooltip.
  host: { class: 'contents', '[attr.title]': 'null' },
  template: `
    <!-- The action buttons, drawn inline or in the footer. -->
    <ng-template #actionButtons>
      @for (action of actions(); track $index) {
        <button [disabled]="action.disabled || action.loading" [attr.aria-label]="action.loading ? null : action.name" [class]="actionClass(action)" (click)="action.run()">
          {{ action.loading ? action.loadingLabel || 'Loading...' : action.label }}
        </button>
      }

      <!-- Delete button with confirmation popover -->
      @if (deleteConfig(); as del) {
        <div class="relative">
          <!-- Quiet: only the popover's own button deletes, so only it is red. -->
          <button
            class="qt-button-secondary qt-button-sm hover:qt-text-destructive"
            [attr.aria-expanded]="del.confirming"
            [attr.aria-controls]="deleteConfirmId"
            (click)="deleteConfirmingChange.emit(!del.confirming)"
          >
            Delete
          </button>

          <qt-delete-confirm-popover
            [popoverId]="deleteConfirmId"
            [open]="del.confirming"
            [message]="del.message || 'Delete this item?'"
            [confirmLabel]="del.confirmLabel"
            [deleting]="del.deleting ?? false"
            (cancelled)="deleteConfirmingChange.emit(false)"
            (confirmed)="deleteConfirmed.emit()"
          />
        </div>
      }
    </ng-template>

    <div class="qt-border rounded-lg p-4 qt-bg-card qt-shadow-sm space-y-3">
      <!-- Header -->
      <div class="flex items-start justify-between">
        <div class="flex-1 min-w-0">
          <!-- Title row with badges -->
          <div class="flex items-center gap-2 flex-wrap">
            <h3 class="qt-card-title truncate">{{ title() }}</h3>
            @for (badge of badges(); track $index) {
              <span [class]="badgeClass(badge) + ' flex items-center gap-1'">
                @if (badge.icon; as icon) {
                  <ng-container [ngTemplateOutlet]="icon" />
                }
                {{ badge.text }}
              </span>
            }
          </div>

          @if (subtitle()) {
            <p class="qt-card-description mt-1">{{ subtitle() }}</p>
          }
        </div>

        <!-- Header extra (e.g., health badge) -->
        @if (headerExtra()) {
          <div class="flex-shrink-0 ml-2"><ng-content select="[qtSettingsCardHeaderExtra]" /></div>
        }

        @if (hasActions() && actionsPosition() === 'inline') {
          <div class="flex gap-2 ml-4 flex-shrink-0">
            <ng-container [ngTemplateOutlet]="actionButtons" />
          </div>
        }
      </div>

      <!-- Metadata grid -->
      @if (metadata().length > 0) {
        <div [class]="'grid ' + metadataGridClass() + ' gap-4 qt-text-small'">
          @for (item of metadata(); track $index) {
            <div>
              <p class="qt-text-xs uppercase">{{ item.label }}</p>
              <p [class]="item.small ? 'qt-text-small' : 'text-sm qt-text'">
                @if (isText(item.value)) {
                  {{ item.value }}
                } @else {
                  <ng-container [ngTemplateOutlet]="item.value" />
                }
              </p>
            </div>
          }
        </div>
      }

      <!-- Custom content -->
      <ng-content />

      <!-- Status message (e.g., test results) -->
      @if (statusMessage(); as status) {
        <div [class]="'p-2 rounded text-sm ' + statusClass(status)">
          {{ status.text }}
          @if (status.details) {
            <span class="ml-2 text-xs">({{ status.details }})</span>
          }
        </div>
      }

      @if (hasActions() && actionsPosition() === 'footer') {
        <div class="flex flex-wrap gap-2 mt-4 pt-4 border-t qt-border-default">
          <ng-container [ngTemplateOutlet]="actionButtons" />
        </div>
      }
    </div>
  `,
})
export class SettingsCard {
  /** Card title. */
  readonly title = input.required<string>();
  /** Subtitle shown below the title. */
  readonly subtitle = input<string>();
  /** Badges to display after the title. */
  readonly badges = input<readonly SettingsCardBadge[]>([]);
  /** Metadata rows displayed in a grid. */
  readonly metadata = input<readonly SettingsCardMetadata[]>([]);
  /** Number of columns for the metadata grid. */
  readonly metadataColumns = input<1 | 2 | 3 | 4>(2);
  /** Action buttons. */
  readonly actions = input<readonly SettingsCardAction[]>([]);
  /** Where the action buttons sit: `inline` (right-aligned in the header) or `footer` (bottom). */
  readonly actionsPosition = input<'inline' | 'footer'>('inline');
  /** Status message to display (e.g., test results). */
  readonly statusMessage = input<SettingsCardStatusMessage>();
  /** Delete confirmation; when given, shows a Delete button with a popover. */
  readonly deleteConfig = input<SettingsCardDeleteConfig>();

  /** The card asks to show (true) or hide (false) the delete confirmation. */
  readonly deleteConfirmingChange = output<boolean>();
  /** The delete was confirmed in the popover. */
  readonly deleteConfirmed = output<void>();

  protected readonly headerExtra = contentChild(SettingsCardHeaderExtra);
  protected readonly deleteConfirmId = mintDialogId();
  protected readonly hasActions = computed(() => this.actions().length > 0 || this.deleteConfig() !== undefined);
  protected readonly metadataGridClass = computed(() => METADATA_GRID_CLASSES[this.metadataColumns()] ?? 'grid-cols-2');

  protected badgeClass(badge: SettingsCardBadge): string {
    return BADGE_CLASSES[badge.variant] ?? 'qt-badge-secondary';
  }

  protected actionClass(action: SettingsCardAction): string {
    return ACTION_CLASSES[action.variant ?? 'secondary'] ?? 'qt-button-secondary qt-button-sm';
  }

  protected statusClass(status: SettingsCardStatusMessage): string {
    return STATUS_CLASSES[status.variant] ?? 'qt-alert-info';
  }

  protected isText(value: string | TemplateRef<unknown>): value is string {
    return typeof value === 'string';
  }
}
