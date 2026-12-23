import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, DestroyRef, Injectable, computed, effect, inject, signal, untracked } from '@angular/core';

import type { RouteAttempt } from '@/lib/schemas/chat.types';
import { initialParamValues, type CustomToolParameterSpec, type ParameterFormValues } from '@/lib/ui/custom-tools/params-form';
import { segmentedButtonClass } from '@/lib/ui/segmented';

import { EditorGallery } from '../../editor/gallery/editor-gallery';

import { ActivateOnKey } from '../activate-on-key';
import { Avatar } from '../avatar';
import { AvatarStack, type AvatarStackEntity } from '../avatar-stack';
import { BrandName } from '../brand-name';
import { CollapsibleCard, CollapsibleCardBadge, CollapsibleCardBody, CollapsibleCardIcon } from '../collapsible-card';
import { CommittedRangeInput, committedRange } from '../committed-range';
import { copyToClipboard } from '../copy-to-clipboard';
import { CustomToolParamsForm } from '../custom-tool-params-form';
import { DeleteConfirmPopover } from '../delete-confirm-popover';
import { DestructiveActions } from '../destructive-actions';
import { DialogLayerService, DialogPane, PaneDialogHost, WindowDialogScope } from '../dialog-layer';
import { DialogService } from '../dialog.service';
import { EmojiField } from '../emoji-field';
import { EmptyState, EmptyStateIcon, EmptyStatePanel } from '../empty-state';
import { ErrorAlert } from '../error-alert';
import { FloatingDialog } from '../floating-dialog';
import { FormActions } from '../form-actions';
import { Glyph, GlyphFallback } from '../glyph';
import { GlyphEditor, type GlyphEditorChange, type GlyphEditorValue } from '../glyph-editor';
import { HelpTopicButton, HelpTopics } from '../help-topic-button';
import { HiddenImageTile } from '../hidden-image-tile';
import { Icon } from '../icon';
import { ListPager } from '../list-pager';
import { LoadingState } from '../loading-state';
import { MemoryCascadeDialog, type MemoryCascadeChoice } from '../memory-cascade-dialog';
import { MissingApiKeyBadge } from '../missing-api-key-badge';
import { Modal, ModalFooter } from '../modal';
import { ModelSelector } from '../model-selector';
import { injectNarrowLayout } from '../narrow-layout';
import { now } from '../now';
import { PageTitle, PageTitleLeading } from '../page-title';
import { booleanCodec, persistentState } from '../persistent-state';
import { ProfileOption, type ProfileOptionProfile } from '../profile-option';
import { ProgressBar, type ProgressSegment } from '../progress-bar';
import { ProviderBadge, ProviderIcon } from '../provider-icon';
import { ProviderModelBadge } from '../provider-model-badge';
import { RouteTrailBadge } from '../route-trail-badge';
import { SeatThumb } from '../seat-thumb';
import { SectionHeader, SectionHeaderIcon } from '../section-header';
import { SectionJump, type SectionJumpOption } from '../section-jump';
import { SegmentedRadioGroup, type SegmentedOption } from '../segmented-radio-group';
import { SettingsCard, SettingsCardHeaderExtra, type SettingsCardAction, type SettingsCardBadge, type SettingsCardMetadata } from '../settings-card';
import { ShareService } from '../share';
import { ShownValue } from '../shown-value';
import { SlideOverPanel } from '../slide-over-panel';
import { Spinner } from '../spinner';
import { ToastService } from '../toast.service';
import { Tooltip, TooltipContent } from '../tooltip';
import { VoiceRewriteReviewPanel } from '../voice-rewrite-review-panel';
import { WizardModal } from '../wizard-modal';
import { WizardStepIndicator, type WizardIndicatorStep } from '../wizard-step-indicator';

/** The overlays the gallery can open, by the name `show` and `hide` take. */
export type GalleryOverlay =
  | 'modal'
  | 'wizard'
  | 'memory-cascade'
  | 'floating'
  | 'slide-over'
  | 'popover'
  | 'card-delete'
  | 'pane'
  | 'pane-modal';

/** The four kinds of toast the gallery can raise. */
export type GalleryToast = 'success' | 'info' | 'warning' | 'error';

/**
 * The gallery's own help door: the Help dialog belongs to the help chat, which
 * is not ported yet, so here a help button says which page it would open.
 * Without a `HelpTopics` the button draws nothing.
 */
@Injectable()
class GalleryHelpTopics extends HelpTopics {
  private readonly toasts = inject(ToastService);

  openHelpTopic(slug: string): void {
    this.toasts.info(`Help page asked for: ${slug}`);
  }
}

/** The sections of the page, for the section jump. */
const SECTIONS: readonly SectionJumpOption[] = [
  { id: 'gallery-icons', label: 'Icons and glyphs' },
  { id: 'gallery-avatars', label: 'Avatars' },
  { id: 'gallery-states', label: 'States' },
  { id: 'gallery-forms', label: 'Form pieces' },
  { id: 'gallery-navigation', label: 'Navigation' },
  { id: 'gallery-badges', label: 'Badges' },
  { id: 'gallery-progress', label: 'Progress' },
  { id: 'gallery-tooltips', label: 'Tooltips and keys' },
  { id: 'gallery-cards', label: 'Cards' },
  { id: 'gallery-editor', label: 'The editor and Markdown' },
  { id: 'gallery-overlays', label: 'Overlays' },
  { id: 'gallery-asks', label: 'Alerts, confirmations and prompts' },
  { id: 'gallery-toasts', label: 'Toasts' },
  { id: 'gallery-signals', label: 'Signal helpers' },
  { id: 'gallery-pane', label: 'Pane dialog host' },
];

/** A small drawing for the glyph specimens: one colour, so it is drawn as a mask. */
const SAMPLE_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M4 20 L20 4 L14 4 L4 14 Z"/></svg>';

/** More than ten, so the model selector draws its search box. */
const MANY_MODELS = Array.from({ length: 14 }, (_, index) => `example-model-${String(index + 1).padStart(2, '0')}`);

const NAME_AT_OPENING = 'Ottoline Vance';

/**
 * The primitives gallery: a development-only page that mounts every primitive
 * of `web/src/app/ui/` at least once, in sensible states. It exists to prove
 * that the primitives render and pass axe (its spec runs axe-core over the
 * page at rest and with each overlay open; `web/e2e/foundation/gallery.a11y.ts`
 * does the same in a real browser). The app shell shows it for `?gallery` in the
 * address. The workspace phase replaces that switch, and cutover deletes this
 * page.
 *
 * Nothing here is faked: a primitive that reads server state (the avatar
 * style, the provider list) falls back as it does on any page with no server.
 *
 * Overlays are opened by the buttons, and by `show(name)` / `hide(name)` for a
 * test. Everything that opens a dialog on the window sits inside one
 * `qtWindowDialogScope`, so the pane specimen at the foot of the page, which
 * registers a real pane dialog host while it is mounted, catches only its own
 * dialog (and the asks of the dialog service, which go to the focused pane).
 */
@Component({
  selector: 'qt-primitives-gallery',
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [{ provide: HelpTopics, useClass: GalleryHelpTopics }],
  imports: [
    ActivateOnKey,
    EditorGallery,
    Avatar,
    AvatarStack,
    BrandName,
    CollapsibleCard,
    CollapsibleCardBadge,
    CollapsibleCardBody,
    CollapsibleCardIcon,
    CommittedRangeInput,
    CustomToolParamsForm,
    DeleteConfirmPopover,
    DestructiveActions,
    DialogPane,
    EmojiField,
    EmptyState,
    EmptyStateIcon,
    EmptyStatePanel,
    ErrorAlert,
    FloatingDialog,
    FormActions,
    Glyph,
    GlyphEditor,
    GlyphFallback,
    HelpTopicButton,
    HiddenImageTile,
    Icon,
    ListPager,
    LoadingState,
    MemoryCascadeDialog,
    MissingApiKeyBadge,
    Modal,
    ModalFooter,
    ModelSelector,
    PageTitle,
    PageTitleLeading,
    PaneDialogHost,
    ProfileOption,
    ProgressBar,
    ProviderBadge,
    ProviderIcon,
    ProviderModelBadge,
    RouteTrailBadge,
    SeatThumb,
    SectionHeader,
    SectionHeaderIcon,
    SectionJump,
    SegmentedRadioGroup,
    SettingsCard,
    SettingsCardHeaderExtra,
    ShownValue,
    SlideOverPanel,
    Spinner,
    Tooltip,
    TooltipContent,
    VoiceRewriteReviewPanel,
    WindowDialogScope,
    WizardModal,
    WizardStepIndicator,
  ],
  host: { class: 'contents' },
  template: `
    <main class="qt-page-container space-y-8" data-testid="primitives-gallery">
      <div class="space-y-8" qtWindowDialogScope>
        <header class="space-y-3">
          <!-- The page's one heading is itself a specimen: qt-page-title for the Settings destination. -->
          <qt-page-title kind="settings" headingClass="qt-heading-1">
            <span qtPageTitleLeading>Primitives gallery: </span>
          </qt-page-title>
          <p class="qt-text-secondary">
            Development only. Every primitive of the Angular app, once each. The heading above is
            <code>qt-page-title</code>; the product name is <qt-brand-name />.
          </p>
          <qt-section-jump label="Go to a section" [options]="sections" (jumped)="jump($event)" />
          <p class="qt-text-small qt-text-secondary" role="status" data-testid="gallery-last">Last event: {{ last() }}</p>
        </header>

        <section id="gallery-icons" class="space-y-3">
          <h2 class="qt-heading-2">Icons and glyphs</h2>
          <div class="flex flex-wrap items-center gap-4">
            <qt-icon name="settings" class="w-5 h-5" />
            <qt-icon name="info" class="w-5 h-5" title="Information" />
            <qt-glyph emoji="🪶" size="md" />
            <qt-glyph [svg]="sampleSvg" size="md" />
            <qt-glyph size="md"><span qtGlyphFallback>?</span></qt-glyph>
            <qt-spinner svgClass="w-5 h-5" />
          </div>
          <div class="space-y-1">
            <label class="qt-label" for="gallery-emoji">Emoji field (type <code>:</code> and a name for the typeahead menu)</label>
            <qt-emoji-field inputId="gallery-emoji" [value]="emoji()" (committed)="emoji.set($event ?? '')" />
          </div>
          <div class="space-y-1">
            <h3 class="qt-heading-3">Glyph editor</h3>
            <qt-glyph-editor [emoji]="glyph().emoji" [svg]="glyph().svg" (changed)="editGlyph($event)" />
          </div>
        </section>

        <section id="gallery-avatars" class="space-y-3">
          <h2 class="qt-heading-2">Avatars</h2>
          <div class="flex flex-wrap items-start gap-4">
            <qt-avatar name="Ottoline Vance" size="sm" />
            <qt-avatar name="Barnaby Quist" title="Cartographer" size="md" [showName]="true" [showTitle]="true" />
            <qt-avatar name="Ottoline Vance" size="md" [active]="true" [queuePosition]="2" />
            <qt-avatar name="Barnaby Quist" size="md" [showName]="true" [clickable]="true" (clicked)="note('avatar pressed')" />
            <qt-avatar-stack [entities]="company" [maxDisplay]="3" size="md" />
            <qt-avatar-stack [entities]="[]" size="md" />
          </div>
        </section>

        <section id="gallery-states" class="space-y-3">
          <h2 class="qt-heading-2">States</h2>
          <qt-empty-state
            title="No specimens found"
            description="An empty state with an icon and an action."
            actionLabel="Add specimen"
            (acted)="note('empty state action')"
          >
            <qt-icon qtEmptyStateIcon name="info" class="w-8 h-8" />
          </qt-empty-state>
          <qt-empty-state title="Dashed" description="The dashed look." variant="dashed" />
          <qt-empty-state title="Muted" variant="muted" />
          <qt-empty-state-panel>An empty-state panel holds a plain sentence.</qt-empty-state-panel>
          <qt-empty-state-panel [spacious]="true">A spacious one.</qt-empty-state-panel>
          <div class="w-24 h-24"><qt-hidden-image-tile label="lamp.webp" tileClass="rounded" /></div>
          <qt-error-alert message="The specimen could not be fetched." retryable (retried)="note('retry')" />
          <qt-error-alert message="An error with no retry." />
          <qt-loading-state message="Loading specimens..." />
        </section>

        <section id="gallery-forms" class="space-y-3">
          <h2 class="qt-heading-2">Form pieces</h2>
          <qt-form-actions submitLabel="Save" (cancelled)="note('form cancelled')" (submitted)="note('form submitted')" />
          <qt-form-actions submitLabel="Saving" loading />
          <qt-destructive-actions
            confirmLabel="Delete chat"
            [focusCancel]="false"
            (confirmed)="note('destructive confirmed')"
            (cancelled)="note('destructive cancelled')"
          />
          <qt-segmented-radio-group
            class="inline-flex rounded overflow-hidden border qt-border-default"
            ariaLabel="Roll kind"
            [options]="kinds"
            [value]="kind()"
            [optionClass]="kindClass"
            (selected)="kind.set($event)"
          />
          <div class="space-y-1">
            <label class="qt-label" for="gallery-model-few">Model (ten or fewer: a select)</label>
            <qt-model-selector id="gallery-model-few" [models]="fewModels" [value]="model()" (changed)="model.set($event)" />
          </div>
          <div class="space-y-1">
            <label class="qt-label" for="gallery-model-many">Model (more than ten: a search box)</label>
            <qt-model-selector
              id="gallery-model-many"
              [models]="manyModels"
              [value]="searchedModel()"
              [showFetchedCount]="true"
              (changed)="searchedModel.set($event)"
            />
          </div>
          <div class="space-y-1">
            <label class="qt-label" for="gallery-profile">Profile options</label>
            <select id="gallery-profile" class="qt-select">
              @for (profile of profiles; track profile.id) {
                <option qtProfileOption [profile]="profile"></option>
              }
            </select>
          </div>
          <div class="space-y-1">
            <label class="qt-label" for="gallery-range">Committed range: {{ volume.value() }} shown, {{ savedVolume() }} saved</label>
            <input id="gallery-range" type="range" min="0" max="100" [qtCommittedRange]="volume" />
          </div>
          <div class="flex flex-col gap-6" role="group" aria-label="A custom tool's parameters">
            <qt-custom-tool-params-form
              idPrefix="gallery-params"
              layout="stacked"
              [parameters]="toolParameters"
              [values]="toolValues()"
              (changed)="setToolValue($event)"
            />
          </div>
          <div class="space-y-1">
            <label class="qt-label" for="gallery-shown-value">A field that shows a reckoned value once it is left: {{ reckoned() }}</label>
            <input #figure id="gallery-shown-value" class="qt-input" inputmode="decimal" [qtShownValue]="reckoned()" (input)="reckon(figure.value)" />
          </div>
          <div class="flex items-center gap-2">
            <qt-seat-thumb sizeClass="w-6 h-6" />
            <span>A seat's thumbnail, with no portrait to show</span>
          </div>
          <!-- Waiting for the proposal. With one to show it holds a Markdown field, which its dialog's audit covers. -->
          <qt-voice-rewrite-review-panel characterName="Ottoline Vance" ariaLabel="What Ottoline Vance will say" value="" [generating]="true" />
        </section>

        <section id="gallery-navigation" class="space-y-3">
          <h2 class="qt-heading-2">Navigation</h2>
          <qt-section-header
            title="Specimens"
            [count]="5"
            actionLabel="Add specimen"
            secondaryActionLabel="Refresh"
            (acted)="note('section action')"
            (secondaryActed)="note('section refresh')"
          >
            <qt-icon qtSectionHeaderIcon name="refresh" class="w-4 h-4" />
          </qt-section-header>
          <qt-list-pager [(page)]="page" [total]="120" [pageSize]="25" noun="specimens" />
          <qt-wizard-step-indicator [steps]="steps" [current]="1" />
          <div class="flex items-center gap-2">
            <span class="qt-text-small">Help topic button:</span>
            <qt-help-topic-button slug="api-keys-settings" topic="API Keys" />
          </div>
        </section>

        <section id="gallery-badges" class="space-y-3">
          <h2 class="qt-heading-2">Badges</h2>
          <div class="flex flex-wrap items-center gap-4">
            <qt-missing-api-key-badge />
            <qt-provider-icon provider="OPENAI" markClass="h-4 w-4" />
            <qt-provider-badge provider="ANTHROPIC" />
            <qt-provider-model-badge provider="OPENAI" modelName="example-model-01" />
            <qt-provider-model-badge provider="ANTHROPIC" modelName="example-model-02" size="sm" wrap>
              <ng-template qtTooltipContent><span class="qt-tooltip-body">A badge with a tooltip of its own.</span></ng-template>
            </qt-provider-model-badge>
          </div>
          <qt-route-trail-badge [routeTrail]="trail" />
        </section>

        <section id="gallery-progress" class="space-y-3">
          <h2 class="qt-heading-2">Progress</h2>
          <qt-progress-bar [segments]="phases" currentKey="sorting" [startedAt]="startedAt" />
          <qt-progress-bar [segments]="phases" currentKey="reading" [startedAt]="null" indeterminate hideLabels />
        </section>

        <section id="gallery-tooltips" class="space-y-3">
          <h2 class="qt-heading-2">Tooltips and keys</h2>
          <div class="flex flex-wrap items-center gap-4">
            <qt-tooltip content="Copy the example text">
              <button type="button" class="qt-button-icon qt-button-ghost" aria-label="Copy the example text" (click)="copyExample()">
                <qt-icon name="copy" class="w-4 h-4" />
              </button>
            </qt-tooltip>
            <qt-tooltip pinnable placement="bottom">
              <button type="button" class="qt-button-secondary qt-button-sm">Pinnable tooltip</button>
              <ng-template qtTooltipContent><p>Click the button to pin this open.</p></ng-template>
            </qt-tooltip>
            <span role="button" tabindex="0" class="qt-text-small" qtActivateOnKey (click)="presses.set(presses() + 1)">
              Activate on Enter or Space: {{ presses() }}
            </span>
          </div>
        </section>

        <section id="gallery-cards" class="space-y-3">
          <h2 class="qt-heading-2">Cards</h2>
          <qt-collapsible-card
            title="Collapsible card"
            description="Open at first, with an icon and a help button."
            sectionId="gallery-card-open"
            helpSlug="settings"
            [defaultOpen]="true"
          >
            <qt-icon qtCollapsibleCardIcon name="settings" class="w-5 h-5" />
            <p class="qt-text-secondary">The body of an open card.</p>
          </qt-collapsible-card>
          <qt-collapsible-card title="Lazy card" description="Its body is built when it first opens." [highlight]="['lazy']">
            <span qtCollapsibleCardBadge class="qt-badge-secondary">New</span>
            <ng-template qtCollapsibleCardBody><p class="qt-text-secondary">Built on opening.</p></ng-template>
          </qt-collapsible-card>
          <qt-settings-card
            title="Daily driver"
            subtitle="A settings card"
            [badges]="cardBadges"
            [metadata]="cardMetadata"
            [actions]="cardActions"
            [statusMessage]="{ text: 'Connection in order', variant: 'success', details: '120 ms' }"
            [deleteConfig]="{ confirming: isShowing('card-delete'), confirmLabel: 'Delete profile' }"
            (deleteConfirmingChange)="set('card-delete', $event)"
            (deleteConfirmed)="hide('card-delete'); note('settings card delete confirmed')"
          >
            <span qtSettingsCardHeaderExtra class="qt-badge-secondary">Healthy</span>
            <p class="qt-text-small qt-text-secondary">Content of the card's own.</p>
          </qt-settings-card>
        </section>

        <section id="gallery-editor" class="space-y-3">
          <h2 class="qt-heading-2">The editor and Markdown</h2>
          <qt-editor-gallery />
        </section>

        <section id="gallery-overlays" class="space-y-3">
          <h2 class="qt-heading-2">Overlays</h2>
          <div class="flex flex-wrap items-center gap-2">
            <button type="button" class="qt-button-secondary" data-testid="gallery-open-modal" (click)="show('modal')">Modal</button>
            <button type="button" class="qt-button-secondary" data-testid="gallery-open-wizard" (click)="show('wizard')">Wizard modal</button>
            <button type="button" class="qt-button-secondary" data-testid="gallery-open-memory-cascade" (click)="show('memory-cascade')">
              Memory cascade dialog
            </button>
            <button type="button" class="qt-button-secondary" data-testid="gallery-open-floating" (click)="show('floating')">Floating dialog</button>
            <button type="button" class="qt-button-secondary" data-testid="gallery-open-slide-over" (click)="show('slide-over')">
              Slide-over panel
            </button>
            <div class="relative inline-block">
              <button
                type="button"
                class="qt-button-secondary"
                data-testid="gallery-open-popover"
                aria-haspopup="dialog"
                [attr.aria-expanded]="isShowing('popover')"
                (click)="set('popover', !isShowing('popover'))"
              >
                Delete-confirm popover
              </button>
              <qt-delete-confirm-popover
                [open]="isShowing('popover')"
                message="Delete this key?"
                confirmLabel="Delete key"
                align="end"
                (cancelled)="hide('popover')"
                (confirmed)="hide('popover'); note('popover confirmed')"
              />
            </div>
          </div>

          <qt-modal
            [open]="isShowing('modal')"
            title="Edit specimen"
            subtitle="A modal with a field and a footer"
            [showCloseButton]="true"
            [dirty]="draftName() !== nameAtOpening"
            testId="gallery-modal"
            (closed)="hide('modal')"
          >
            <div class="space-y-1">
              <label class="qt-label" for="gallery-modal-name">Name</label>
              <input id="gallery-modal-name" class="qt-input" [value]="draftName()" (input)="draftName.set($any($event.target).value)" />
            </div>
            <ng-container qtModalFooter>
              <button type="button" class="qt-button qt-button-secondary" (click)="hide('modal')">Cancel</button>
              <button type="button" class="qt-button qt-button-primary" (click)="hide('modal'); note('modal saved')">Save</button>
            </ng-container>
          </qt-modal>

          <qt-wizard-modal
            [open]="isShowing('wizard')"
            title="Specimen wizard"
            description="Three steps and a Close"
            [dirty]="false"
            [step]="{ current: wizardStep() + 1, total: steps.length }"
            [showBack]="wizardStep() > 0"
            [done]="wizardStep() === steps.length - 1"
            [primary]="{ label: 'Next' }"
            (back)="wizardStep.set(wizardStep() - 1)"
            (primaryClicked)="wizardStep.set(wizardStep() + 1)"
            (closed)="closeWizard()"
            (finished)="closeWizard()"
          >
            <p class="qt-text-secondary">Step {{ wizardStep() + 1 }}: {{ steps[wizardStep()].label }}.</p>
          </qt-wizard-modal>

          <qt-memory-cascade-dialog
            [open]="isShowing('memory-cascade')"
            [memoryCount]="3"
            [isSwipeGroup]="false"
            (closed)="hide('memory-cascade')"
            (confirmed)="cascade($event)"
          />

          <qt-floating-dialog
            [open]="isShowing('floating')"
            title="Floating specimen"
            storageKey="quilltap:gallery-floating-geometry"
            (closed)="hide('floating')"
          >
            <div class="p-4 space-y-2">
              <p class="qt-text-secondary">Drag the header to move it; drag an edge to resize.</p>
              <button type="button" class="qt-button-secondary qt-button-sm" (click)="hide('floating')">Close it</button>
            </div>
          </qt-floating-dialog>

          <qt-slide-over-panel [open]="isShowing('slide-over')" title="Inspector" (closed)="hide('slide-over')">
            <div class="p-4 space-y-2">
              <p class="qt-text-secondary">The body of a slide-over panel.</p>
              <button type="button" class="qt-button-secondary qt-button-sm" (click)="hide('slide-over')">Close it</button>
            </div>
          </qt-slide-over-panel>
        </section>

        <section id="gallery-asks" class="space-y-3">
          <h2 class="qt-heading-2">Alerts, confirmations and prompts</h2>
          <div class="flex flex-wrap items-center gap-2">
            <button type="button" class="qt-button-secondary" data-testid="gallery-open-alert" (click)="askAlert()">Alert</button>
            <button type="button" class="qt-button-secondary" data-testid="gallery-open-alert-buttons" (click)="askAlertWithButtons()">
              Alert with buttons
            </button>
            <button type="button" class="qt-button-secondary" data-testid="gallery-open-confirm" (click)="askConfirm()">Confirmation</button>
            <button type="button" class="qt-button-secondary" data-testid="gallery-open-confirm-danger" (click)="askDangerConfirm()">
              Destructive confirmation
            </button>
            <button type="button" class="qt-button-secondary" data-testid="gallery-open-prompt" (click)="askPrompt()">Prompt</button>
          </div>
        </section>

        <section id="gallery-toasts" class="space-y-3">
          <h2 class="qt-heading-2">Toasts</h2>
          <div class="flex flex-wrap items-center gap-2">
            <button type="button" class="qt-button-secondary" data-testid="gallery-toast-success" (click)="toast('success')">Success</button>
            <button type="button" class="qt-button-secondary" data-testid="gallery-toast-info" (click)="toast('info')">Information</button>
            <button type="button" class="qt-button-secondary" data-testid="gallery-toast-warning" (click)="toast('warning')">Warning</button>
            <button type="button" class="qt-button-secondary" data-testid="gallery-toast-error" (click)="toast('error')">
              Error with an action
            </button>
          </div>
        </section>

        <section id="gallery-signals" class="space-y-3">
          <h2 class="qt-heading-2">Signal helpers</h2>
          <label class="flex items-center gap-2 qt-text-small">
            <input type="checkbox" #kept [checked]="remembered()" (change)="remembered.set(kept.checked)" />
            persistentState: kept across reloads
          </label>
          <p class="qt-text-small">now (one-second ticks): {{ clock() }}</p>
          <p class="qt-text-small">injectNarrowLayout: {{ narrow() ? 'narrow' : 'wide' }}</p>
          <p class="qt-text-small">ShareService.support(): {{ shareSupport }}</p>
          <button type="button" class="qt-button-secondary qt-button-sm" (click)="copyExample()">
            {{ clipboard.copied() ? 'Copied' : 'copyToClipboard: copy the example text' }}
          </button>
        </section>
      </div>

      <section id="gallery-pane" class="space-y-3">
        <h2 class="qt-heading-2">Pane dialog host</h2>
        <p class="qt-text-secondary">
          While the pane is mounted the dialog layer has one host, as in the workspace: the pane's dialog covers the box, not the window.
        </p>
        <button type="button" class="qt-button-secondary" data-testid="gallery-open-pane" (click)="set('pane', !isShowing('pane'))">
          {{ isShowing('pane') ? 'Remove the pane' : 'Mount the pane' }}
        </button>
        @if (isShowing('pane')) {
          <div class="grid h-64 border qt-border-default rounded" [style.grid-template-rows]="'auto minmax(0, 1fr)'" data-testid="gallery-pane">
            <p class="qt-text-xs qt-text-secondary p-2">The tab strip's row: never covered.</p>
            <div class="p-2" [style.grid-row]="2" [style.grid-column]="1" data-qt-workspace-pane="left" qtDialogPane="left">
              <button type="button" class="qt-button-secondary" data-testid="gallery-open-pane-modal" (click)="show('pane-modal')">
                Open a dialog in the pane
              </button>
              <qt-modal [open]="isShowing('pane-modal')" title="Pane dialog" maxWidth="sm" [dirty]="false" (closed)="hide('pane-modal')">
                <p class="qt-text-secondary">It covers the pane.</p>
                <ng-container qtModalFooter>
                  <button type="button" class="qt-button qt-button-primary" (click)="hide('pane-modal')">Close</button>
                </ng-container>
              </qt-modal>
            </div>
            <qt-pane-dialog-host pane="left" [column]="1" [focused]="true" />
          </div>
        }
      </section>
    </main>
  `,
})
export class PrimitivesGallery {
  private readonly document = inject(DOCUMENT);
  private readonly dialogs = inject(DialogService);
  private readonly toasts = inject(ToastService);
  private readonly layer = inject(DialogLayerService);

  /** The overlays open now. Read it, or use `show`, `hide` and `isShowing`. */
  readonly showing = signal<ReadonlySet<GalleryOverlay>>(new Set());
  /** What the last button, dialog or toast action reported. */
  readonly last = signal('nothing yet');

  protected readonly sections = SECTIONS;
  protected readonly sampleSvg = SAMPLE_SVG;
  protected readonly nameAtOpening = NAME_AT_OPENING;

  protected readonly emoji = signal('🪶');
  protected readonly glyph = signal<GlyphEditorValue>({ emoji: '🪶', svg: SAMPLE_SVG });
  protected readonly draftName = signal(NAME_AT_OPENING);
  protected readonly wizardStep = signal(0);
  protected readonly page = signal(0);
  protected readonly presses = signal(0);

  protected readonly company: AvatarStackEntity[] = [
    { id: 'a', name: 'Ottoline Vance' },
    { id: 'b', name: 'Barnaby Quist' },
    { id: 'c', name: 'Philippa Marrow' },
    { id: 'd', name: 'Cornelius Thrup' },
    { id: 'e', name: 'Winifred Alder' },
  ];

  protected readonly kinds: readonly SegmentedOption<'single' | 'pool' | 'table'>[] = [
    { value: 'single', label: 'Single' },
    { value: 'pool', label: 'Pool' },
    { value: 'table', label: 'Table', disabled: true },
  ];
  protected readonly kind = signal<'single' | 'pool' | 'table'>('single');
  protected readonly kindClass = segmentedButtonClass('sm');

  protected readonly fewModels = ['example-model-01', 'example-model-02', 'example-model-03'];
  protected readonly manyModels = MANY_MODELS;
  protected readonly model = signal('example-model-01');
  protected readonly searchedModel = signal('');

  protected readonly profiles: ProfileOptionProfile[] = [
    { id: 'profile-1', name: 'Daily driver', provider: 'OPENAI', modelName: 'example-model-01', apiKey: { id: 'key-1' } },
    { id: 'profile-2', name: 'Spare', provider: 'ANTHROPIC', modelName: 'example-model-02', apiKey: null },
  ];

  protected readonly toolParameters: Record<string, CustomToolParameterSpec> = {
    stake: { type: 'integer', default: 2, min: 0, max: 5, description: 'How much is put on the table.' },
    aloud: { type: 'boolean', default: true, description: 'Whether the wager is announced.' },
    wager: { type: 'string', default: 'Rain before noon' },
  };
  protected readonly toolValues = signal<ParameterFormValues>(initialParamValues(this.toolParameters));
  /** A whole number, whatever is typed: what a field bound to it shows once it is left. */
  protected readonly reckoned = signal('3');

  protected readonly savedVolume = signal(40);
  protected readonly volume = committedRange({
    persisted: () => this.savedVolume(),
    commit: (value) => this.savedVolume.set(value),
  });

  protected readonly steps: WizardIndicatorStep[] = [
    { key: 'choose', label: 'Choose' },
    { key: 'review', label: 'Review' },
    { key: 'finish', label: 'Finish' },
  ];

  protected readonly trail: RouteAttempt[] = [
    {
      profileId: '00000000-0000-4000-8000-000000000001',
      profileName: 'Daily driver',
      provider: 'OPENAI',
      modelName: 'example-model-01',
      via: 'primary',
      outcome: 'failed',
      trigger: 'network',
      detail: 'The line went dead',
    },
    {
      profileId: '00000000-0000-4000-8000-000000000002',
      profileName: 'Spare',
      provider: 'ANTHROPIC',
      modelName: 'example-model-02',
      via: 'understudy',
      outcome: 'refused',
      trigger: 'moderation-refusal',
      evidence: 'finish-reason',
    },
    {
      profileId: '00000000-0000-4000-8000-000000000003',
      profileName: 'Third',
      provider: 'OPENAI',
      modelName: 'example-model-03',
      via: 'tier-pick',
      outcome: 'answered',
    },
  ];

  protected readonly phases: ProgressSegment[] = [
    { key: 'reading', label: 'Reading', estimatedDurationMs: 4_000 },
    { key: 'sorting', label: 'Sorting', estimatedDurationMs: 8_000 },
    { key: 'writing', label: 'Writing', estimatedDurationMs: 4_000 },
  ];
  /** When the page was built: the progress bar counts up from it. */
  protected readonly startedAt = Date.now();

  protected readonly cardBadges: SettingsCardBadge[] = [
    { text: 'Default', variant: 'success' },
    { text: 'Cheap', variant: 'cheap' },
  ];
  protected readonly cardMetadata: SettingsCardMetadata[] = [
    { label: 'Provider', value: 'OPENAI' },
    { label: 'Model', value: 'example-model-01', small: true },
  ];
  protected readonly cardActions: SettingsCardAction[] = [
    { label: 'Test', run: () => this.note('settings card: Test'), variant: 'secondary' },
    { label: 'Edit', run: () => this.note('settings card: Edit'), variant: 'primary' },
  ];

  // The signal helpers.
  protected readonly remembered = persistentState('quilltap:gallery-remembered', false, booleanCodec);
  private readonly tick = now(1_000);
  protected readonly clock = computed(() => new Date(this.tick()).toLocaleTimeString());
  protected readonly narrow = injectNarrowLayout();
  protected readonly clipboard = copyToClipboard();
  protected readonly shareSupport = inject(ShareService).support();

  constructor() {
    // The pane specimen stands in for the workspace: while it is mounted the
    // layer has a layout of one pane, and none once it goes.
    effect(() => {
      const mounted = this.isShowing('pane');
      untracked(() =>
        this.layer.setLayout(
          mounted
            ? { focusedPane: 'left', paneOfTab: () => null, tabShown: () => false, paneShown: (pane) => pane === 'left' }
            : null,
        ),
      );
    });
    inject(DestroyRef).onDestroy(() => this.layer.setLayout(null));
  }

  /** Whether an overlay is open. */
  isShowing(name: GalleryOverlay): boolean {
    return this.showing().has(name);
  }

  protected setToolValue({ name, value }: { name: string; value: string | boolean }): void {
    this.toolValues.update((values) => ({ ...values, [name]: value }));
  }

  protected reckon(typed: string): void {
    this.reckoned.set(String(Math.round(Number(typed)) || 0));
  }

  /** Open an overlay. */
  show(name: GalleryOverlay): void {
    this.set(name, true);
  }

  /** Close an overlay. Removing the pane closes its dialog with it. */
  hide(name: GalleryOverlay): void {
    this.set(name, false);
  }

  /** Open or close an overlay. */
  set(name: GalleryOverlay, open: boolean): void {
    this.showing.update((current) => {
      if (current.has(name) === open) return current;
      const next = new Set(current);
      if (open) next.add(name);
      else {
        next.delete(name);
        if (name === 'pane') next.delete('pane-modal');
      }
      return next;
    });
  }

  /** An alert with its Close and Copy buttons. */
  askAlert(): Promise<void> {
    return this.dialogs.alert('An alert, with Close and Copy.').then((answer) => this.note(`alert: ${answer ?? 'dismissed'}`));
  }

  /** An alert with buttons of the caller's. */
  askAlertWithButtons(): Promise<void> {
    return this.dialogs
      .alert('An alert with three buttons.', ['Later', 'Never', 'Now'])
      .then((answer) => this.note(`alert: ${answer ?? 'dismissed'}`));
  }

  /** A plain confirmation: Cancel and Confirm. */
  askConfirm(): Promise<void> {
    return this.dialogs.confirm('A plain confirmation.').then((answer) => this.note(`confirm: ${answer}`));
  }

  /** A destructive confirmation: Cancel focused, the red button named. */
  askDangerConfirm(): Promise<void> {
    return this.dialogs
      .confirm({ body: 'A destructive confirmation. Nothing is deleted here.', confirmLabel: 'Delete specimen', tone: 'danger' })
      .then((answer) => this.note(`destructive confirm: ${answer}`));
  }

  /** A prompt with a default value. */
  askPrompt(): Promise<void> {
    return this.dialogs
      .prompt('A prompt. Name the specimen.', 'Barnaby Quist')
      .then((answer) => this.note(`prompt: ${answer ?? 'cancelled'}`));
  }

  /** Raise one toast of a kind; the error carries an action. Returns its id. */
  toast(kind: GalleryToast): string {
    switch (kind) {
      case 'success':
        return this.toasts.success('A success toast: gone in four seconds.');
      case 'info':
        return this.toasts.info('An information toast: gone in five seconds.');
      case 'warning':
        return this.toasts.warning('A warning toast: gone in eight seconds.');
      case 'error':
        return this.toasts.error('An error toast: it stays until dismissed.', {
          action: { label: 'Retry', onClick: () => this.note('toast action: Retry') },
        });
    }
  }

  protected note(event: string): void {
    this.last.set(event);
  }

  protected jump(id: string): void {
    this.document.getElementById(id)?.scrollIntoView({ block: 'start' });
  }

  protected editGlyph(change: GlyphEditorChange): void {
    this.glyph.update((value) => ({ ...value, ...change.patch }));
  }

  protected cascade(choice: MemoryCascadeChoice): void {
    this.hide('memory-cascade');
    this.note(`memory cascade: ${choice.action}${choice.rememberChoice ? ', remembered' : ''}`);
  }

  protected closeWizard(): void {
    this.hide('wizard');
    this.wizardStep.set(0);
  }

  protected copyExample(): void {
    void this.clipboard.copy('Ottoline Vance').then((copied) => this.note(copied ? 'copied' : 'copy refused'));
  }
}
