import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, viewChildren } from '@angular/core';

import { EmptyState, EmptyStateIcon } from '../../../ui/empty-state';
import { Icon } from '../../../ui/icon';
import { QuillAnimation } from '../../../ui/quill-animation';
import { SpecimenElement, SpecimenGroup, SpecimenTemplate } from '../specimen';

/**
 * Specimens: the shared building blocks. The port of
 * `components/theme-specimens/specimens/common.tsx`.
 *
 * Real components where they render from inputs alone: `qt-empty-state` and
 * `qt-quill-animation` (the thinking mark). The rest are utility classes the
 * app writes by hand, so markup is what the app does too.
 */
@Component({
  selector: 'qt-common-specimens',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyState, EmptyStateIcon, Icon, NgTemplateOutlet, QuillAnimation, SpecimenElement, SpecimenTemplate],
  host: { class: 'hidden' },
  template: `
    <!-- Pieces several specimens are made of. Each takes the part that is hooked (slot) and its instance (el). -->
    <ng-template #card let-slot="slot" let-el="el">
      <div class="qt-card" [qtEl]="slot === 'card' && el" style="max-width: 24rem">
        <div class="qt-card-header" [qtEl]="slot === 'header' && el">
          <p class="qt-card-title" [qtEl]="slot === 'title' && el">A specimen card</p>
          <p class="qt-card-subtitle" [qtEl]="slot === 'subtitle' && el">Its subtitle</p>
        </div>
        <p class="qt-card-description" [qtEl]="slot === 'description' && el">A description that describes nothing in particular.</p>
      </div>
    </ng-template>

    <ng-template #avatar let-slot="slot" let-el="el">
      <div class="flex flex-col items-center gap-1" style="width: 8rem">
        <span class="qt-avatar-image" [qtEl]="slot === 'image' && el" role="img" aria-label="Miss Specimen" style="display: inline-flex; width: 3rem; height: 3rem; align-items: center; justify-content: center; border-radius: 9999px">M</span>
        <span class="qt-avatar-labels" [qtEl]="slot === 'labels' && el">
          <span class="qt-avatar-name" [qtEl]="slot === 'name' && el">Miss Specimen</span>
          <span class="qt-avatar-title" [qtEl]="slot === 'title' && el">the invented</span>
        </span>
      </div>
    </ng-template>

    <!-- The real empty state: icon, title, description and action, from inputs alone. -->
    <ng-template #emptyState>
      <qt-empty-state title="Nothing here yet" description="An empty state, invented and empty." actionLabel="Make something">
        <qt-icon qtEmptyStateIcon name="sparkles" class="w-6 h-6" />
      </qt-empty-state>
    </ng-template>

    <!-- A group badge with one of its parts hooked; the swatch wears an invented colour. -->
    <ng-template #groupBadge let-slot="slot" let-el="el">
      <a class="qt-group-badge" href="#specimen">
        <span class="qt-group-badge-swatch" [qtEl]="slot === 'swatch' && el" aria-hidden="true" style="--qt-group-color: #c9a227">🎩</span>
        <span class="qt-group-badge-name" [qtEl]="slot === 'name' && el">The Invented Club</span>
      </a>
    </ng-template>

    <ng-template qtSpecimen="qt-page-container" let-el>
      <div class="qt-page-container" [qtEl]="el"><p class="qt-text-small">A page of nothing, centred.</p></div>
    </ng-template>
    <ng-template qtSpecimen="qt-card" let-el>
      <ng-container [ngTemplateOutlet]="card" [ngTemplateOutletContext]="{ slot: 'card', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-card-header" let-el>
      <ng-container [ngTemplateOutlet]="card" [ngTemplateOutletContext]="{ slot: 'header', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-card-title" let-el>
      <ng-container [ngTemplateOutlet]="card" [ngTemplateOutletContext]="{ slot: 'title', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-card-subtitle" let-el>
      <ng-container [ngTemplateOutlet]="card" [ngTemplateOutletContext]="{ slot: 'subtitle', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-card-description" let-el>
      <ng-container [ngTemplateOutlet]="card" [ngTemplateOutletContext]="{ slot: 'description', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-card-interactive" note="Lifts on hover." let-el>
      <button type="button" class="qt-card qt-card-interactive" [qtEl]="el" style="max-width: 24rem; text-align: left">
        <span class="qt-card-title">A card you may click</span>
        <span class="qt-card-description block">It goes nowhere.</span>
      </button>
    </ng-template>

    <ng-template qtSpecimen="qt-button" let-el>
      <button type="button" class="qt-button qt-button-secondary" [qtEl]="el">A plain button</button>
    </ng-template>
    <!-- A modifier class is drawn on the base it modifies. -->
    <ng-template qtSpecimen="qt-button-primary" let-el>
      <button type="button" class="qt-button qt-button-primary" [qtEl]="el">Primary</button>
    </ng-template>
    <ng-template qtSpecimen="qt-button-secondary" let-el>
      <button type="button" class="qt-button qt-button-secondary" [qtEl]="el">Secondary</button>
    </ng-template>
    <ng-template qtSpecimen="qt-button-ghost" let-el>
      <button type="button" class="qt-button qt-button-ghost" [qtEl]="el">Ghost</button>
    </ng-template>
    <ng-template qtSpecimen="qt-button-destructive" let-el>
      <button type="button" class="qt-button qt-button-destructive" [qtEl]="el">Destructive</button>
    </ng-template>
    <ng-template qtSpecimen="qt-button-success" let-el>
      <button type="button" class="qt-button qt-button-success" [qtEl]="el">Success</button>
    </ng-template>
    <ng-template qtSpecimen="qt-button-warning" let-el>
      <button type="button" class="qt-button qt-button-warning" [qtEl]="el">Warning</button>
    </ng-template>
    <ng-template qtSpecimen="qt-button-sm" let-el>
      <button type="button" class="qt-button qt-button-primary qt-button-sm" [qtEl]="el">Small</button>
    </ng-template>
    <ng-template qtSpecimen="qt-button-icon" let-el>
      <button type="button" class="qt-button qt-button-ghost qt-button-icon" [qtEl]="el" aria-label="An icon button (a specimen)">
        <qt-icon name="star" class="w-4 h-4" />
      </button>
    </ng-template>

    <ng-template qtSpecimen="qt-input" let-el>
      <input type="text" class="qt-input" [qtEl]="el" aria-label="A specimen input" value="Something typed" />
    </ng-template>
    <ng-template qtSpecimen="qt-textarea" let-el>
      <textarea class="qt-textarea" [qtEl]="el" aria-label="A specimen text area" rows="2">Several lines of nothing.</textarea>
    </ng-template>
    <ng-template qtSpecimen="qt-select" let-el>
      <select class="qt-select" [qtEl]="el" aria-label="A specimen select">
        <option value="one">The first choice</option>
        <option value="two">The second</option>
      </select>
    </ng-template>
    <ng-template qtSpecimen="qt-select-sm" let-el>
      <select class="qt-select qt-select-sm" [qtEl]="el" aria-label="A small specimen select">
        <option value="one">Small</option>
      </select>
    </ng-template>

    <ng-template qtSpecimen="qt-badge" let-el><span class="qt-badge" [qtEl]="el">Badge</span></ng-template>
    <ng-template qtSpecimen="qt-badge-primary" let-el><span class="qt-badge qt-badge-primary" [qtEl]="el">Primary</span></ng-template>
    <ng-template qtSpecimen="qt-badge-secondary" let-el><span class="qt-badge qt-badge-secondary" [qtEl]="el">Secondary</span></ng-template>
    <ng-template qtSpecimen="qt-badge-success" let-el><span class="qt-badge qt-badge-success" [qtEl]="el">Success</span></ng-template>
    <ng-template qtSpecimen="qt-badge-warning" let-el><span class="qt-badge qt-badge-warning" [qtEl]="el">Warning</span></ng-template>
    <ng-template qtSpecimen="qt-badge-info" let-el><span class="qt-badge qt-badge-info" [qtEl]="el">Info</span></ng-template>
    <ng-template qtSpecimen="qt-badge-destructive" let-el><span class="qt-badge qt-badge-destructive" [qtEl]="el">Destructive</span></ng-template>
    <ng-template qtSpecimen="qt-badge-outline" let-el><span class="qt-badge qt-badge-outline" [qtEl]="el">Outline</span></ng-template>
    <ng-template qtSpecimen="qt-badge-character" let-el><span class="qt-badge qt-badge-character" [qtEl]="el">Miss Specimen</span></ng-template>
    <ng-template qtSpecimen="qt-badge-user-character" let-el><span class="qt-badge qt-badge-user-character" [qtEl]="el">The operator’s own</span></ng-template>
    <ng-template qtSpecimen="qt-badge-chat" let-el><span class="qt-badge qt-badge-chat" [qtEl]="el">A chat</span></ng-template>
    <ng-template qtSpecimen="qt-badge-tag" let-el><span class="qt-badge qt-badge-tag" [qtEl]="el">invented</span></ng-template>
    <ng-template qtSpecimen="qt-badge-memory" let-el><span class="qt-badge qt-badge-memory" [qtEl]="el">A memory</span></ng-template>
    <ng-template qtSpecimen="qt-badge-project" let-el><span class="qt-badge qt-badge-project" [qtEl]="el">A project</span></ng-template>

    <ng-template qtSpecimen="qt-alert" let-el><p class="qt-alert" [qtEl]="el">A plain alert, alarming no one.</p></ng-template>
    <ng-template qtSpecimen="qt-alert-info" let-el><div class="qt-alert qt-alert-info" [qtEl]="el" role="note">For your information: nothing.</div></ng-template>
    <ng-template qtSpecimen="qt-alert-success" let-el><div class="qt-alert qt-alert-success" [qtEl]="el" role="note">All went well, in theory.</div></ng-template>
    <ng-template qtSpecimen="qt-alert-warning" let-el><div class="qt-alert qt-alert-warning" [qtEl]="el" role="note">A warning about nothing in particular.</div></ng-template>
    <ng-template qtSpecimen="qt-alert-error" let-el><div class="qt-alert qt-alert-error" [qtEl]="el" role="note">Something went wrong, but only here.</div></ng-template>

    <ng-template qtSpecimen="qt-heading-1" let-el><p class="qt-heading-1" [qtEl]="el">Heading one</p></ng-template>
    <ng-template qtSpecimen="qt-heading-2" let-el><p class="qt-heading-2" [qtEl]="el">Heading two</p></ng-template>
    <ng-template qtSpecimen="qt-heading-3" let-el><p class="qt-heading-3" [qtEl]="el">Heading three</p></ng-template>
    <ng-template qtSpecimen="qt-heading-4" let-el><p class="qt-heading-4" [qtEl]="el">Heading four</p></ng-template>
    <ng-template qtSpecimen="qt-page-title" let-el><p class="qt-page-title" [qtEl]="el">A page title</p></ng-template>
    <ng-template qtSpecimen="qt-section-title" let-el><p class="qt-section-title" [qtEl]="el">A section title</p></ng-template>
    <ng-template qtSpecimen="qt-text-section" let-el><p class="qt-text-section" [qtEl]="el">Section heading text</p></ng-template>
    <ng-template qtSpecimen="qt-text-brand" let-el><p class="qt-text-brand" [qtEl]="el">Brand-coloured words</p></ng-template>
    <ng-template qtSpecimen="qt-font-brand" let-el><span class="qt-font-brand" [qtEl]="el">Quilltap</span></ng-template>

    <ng-template qtSpecimen="qt-spinner" let-el>
      <div class="qt-spinner" [qtEl]="el" role="img" aria-label="A specimen spinner"></div>
    </ng-template>
    <ng-template qtSpecimen="qt-thinking-indicator" component="QuillAnimation" let-instance="instance">
      @if (instance.kind === 'base') {
        <qt-quill-animation size="lg" label="Writing (a specimen)" />
      }
    </ng-template>
    <ng-template qtSpecimen="qt-empty-state-title" component="EmptyState">
      <qt-empty-state title="Nothing here yet" description="An empty state, invented and empty.">
        <qt-icon qtEmptyStateIcon name="sparkles" class="w-6 h-6" />
      </qt-empty-state>
    </ng-template>
    <ng-template qtSpecimen="qt-wikilink" let-el>
      <p class="qt-text-small">See <a href="#specimen" class="qt-wikilink" [qtEl]="el">The Specimen Page</a> for nothing at all.</p>
    </ng-template>
    <ng-template qtSpecimen="qt-file-preview-panel" let-el>
      <div class="qt-file-preview-panel" [qtEl]="el" style="max-height: 6rem; overflow: auto">
        <pre class="qt-text-xs">{{ FILE_TEXT }}</pre>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-diagram" let-el>
      <div class="qt-diagram" [qtEl]="el" role="img" aria-label="A specimen diagram">
        <svg viewBox="0 0 160 40" width="160" height="40" aria-hidden="true">
          <rect x="2" y="8" width="56" height="24" rx="4" fill="none" stroke="currentColor" />
          <line x1="58" y1="20" x2="102" y2="20" stroke="currentColor" />
          <rect x="102" y="8" width="56" height="24" rx="4" fill="none" stroke="currentColor" />
        </svg>
      </div>
    </ng-template>

    <ng-template qtSpecimen="qt-avatar-image" let-el>
      <ng-container [ngTemplateOutlet]="avatar" [ngTemplateOutletContext]="{ slot: 'image', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-avatar-labels" let-el>
      <ng-container [ngTemplateOutlet]="avatar" [ngTemplateOutletContext]="{ slot: 'labels', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-avatar-name" let-el>
      <ng-container [ngTemplateOutlet]="avatar" [ngTemplateOutletContext]="{ slot: 'name', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-avatar-title" let-el>
      <ng-container [ngTemplateOutlet]="avatar" [ngTemplateOutletContext]="{ slot: 'title', el: el }" />
    </ng-template>

    <ng-template qtSpecimen="qt-tab-group" let-el>
      <div class="qt-tab-group" [qtEl]="el" role="tablist" aria-label="Specimen in-page tabs">
        <button type="button" role="tab" aria-selected="true" class="qt-tab qt-tab-active">First</button>
        <button type="button" role="tab" aria-selected="false" class="qt-tab">Second</button>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-tab" let-el let-instance="instance">
      @if (instance.attributes['data-tab-kind']; as kind) {
        <div class="qt-tab-strip" role="tablist" aria-label="Specimen workspace tabs">
          <div class="qt-tab" [qtEl]="el">
            <button type="button" class="qt-tab-select" role="tab" aria-selected="false">
              <span class="qt-tab-label">{{ kind }}</span>
            </button>
          </div>
        </div>
      } @else {
        <div class="qt-tab-group" role="tablist" aria-label="Specimen in-page tabs">
          <button type="button" role="tab" [attr.aria-selected]="el['aria-selected'] ?? (el.className.includes('qt-tab-active') ? 'true' : 'false')" class="qt-tab" [qtEl]="el">A tab</button>
        </div>
      }
    </ng-template>

    <!-- Added in Spec I -->
    <ng-template qtSpecimen="qt-empty-state" component="EmptyState"><ng-container [ngTemplateOutlet]="emptyState" /></ng-template>
    <ng-template qtSpecimen="qt-empty-state-icon" component="EmptyState"><ng-container [ngTemplateOutlet]="emptyState" /></ng-template>
    <ng-template qtSpecimen="qt-empty-state-description" component="EmptyState"><ng-container [ngTemplateOutlet]="emptyState" /></ng-template>
    <ng-template qtSpecimen="qt-empty-state-action" component="EmptyState"><ng-container [ngTemplateOutlet]="emptyState" /></ng-template>
    <ng-template qtSpecimen="qt-loading-state" let-el>
      <div class="qt-loading-state" [qtEl]="el"><p class="text-sm qt-text-secondary">Fetching the specimens…</p></div>
    </ng-template>
    <ng-template qtSpecimen="qt-tooltip" note="Drawn in place: in the app it appears on hover or focus." let-el>
      <div class="qt-tooltip" [qtEl]="el" role="tooltip" style="position: relative; display: inline-block">
        <p class="qt-tooltip-title">A tooltip</p>
        <p class="qt-tooltip-body">It explains nothing, helpfully.</p>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-popover" let-el>
      <div class="qt-popover" [qtEl]="el" style="position: relative; max-width: 16rem">
        <p class="qt-text-small">Delete the specimen?</p>
        <div class="flex gap-2 mt-2">
          <button type="button" class="qt-button qt-button-destructive qt-button-sm">Delete</button>
          <button type="button" class="qt-button qt-button-secondary qt-button-sm">Keep</button>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-entity-card" let-el>
      <div class="qt-entity-card" [qtEl]="el" style="max-width: 18rem">
        <p class="font-medium">Miss Specimen</p>
        <p class="qt-text-xs qt-text-secondary">A character invented for the gallery.</p>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-label" let-el>
      <div style="max-width: 18rem">
        <label class="qt-label" [qtEl]="el">A field label<input class="qt-input mt-1" value="" placeholder="Nothing to type here" /></label>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-link" let-el><span class="qt-link" [qtEl]="el">An ordinary link</span></ng-template>
    <ng-template qtSpecimen="qt-checkbox" let-el>
      <label class="inline-flex items-center gap-2 qt-text-small"><input type="checkbox" class="qt-checkbox" [qtEl]="el" checked /> A specimen checkbox</label>
    </ng-template>
    <ng-template qtSpecimen="qt-radio" let-el>
      <label class="inline-flex items-center gap-2 qt-text-small"><input type="radio" class="qt-radio" [qtEl]="el" checked /> A specimen choice</label>
    </ng-template>
    <ng-template qtSpecimen="qt-range" let-el>
      <label class="flex flex-col gap-1 qt-text-small" style="max-width: 18rem">A specimen slider<input type="range" class="qt-range" [qtEl]="el" min="0" max="10" value="4" /></label>
    </ng-template>
    <ng-template qtSpecimen="qt-prose" let-el>
      <div class="qt-prose" [qtEl]="el">
        <p>Rendered Markdown, with <strong>bold</strong>, <em>italics</em> and <code>code</code>.</p>
        <ul><li>One invented point</li><li>Another</li></ul>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-code-block" let-el><pre class="qt-code-block" [qtEl]="el">{{ CODE_TEXT }}</pre></ng-template>
    <ng-template qtSpecimen="qt-code-inline" let-el><span class="qt-code-inline" [qtEl]="el">specimen.md</span></ng-template>
    <ng-template qtSpecimen="qt-progress" let-el>
      <div class="qt-progress" [qtEl]="el" role="progressbar" aria-label="A specimen progress bar" aria-valuenow="40" aria-valuemin="0" aria-valuemax="100" style="max-width: 18rem">
        <div class="qt-progress-fill" style="width: 40%"></div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-progress-fill" let-el>
      <div class="qt-progress" role="progressbar" aria-label="A specimen progress bar" aria-valuenow="60" aria-valuemin="0" aria-valuemax="100" style="max-width: 18rem">
        <div class="qt-progress-fill" [qtEl]="el" style="width: 60%"></div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-model-badge-wrap" note="The provider icon is a stand-in; in the app it is the provider's own." let-el>
      <div style="max-width: 18rem">
        <span class="qt-model-badge-wrap" [qtEl]="el">
          <qt-icon name="sparkles" class="h-3.5 w-3.5 shrink-0" />
          <span class="qt-model-badge-wrap-name">An Invented Connection Profile With a Name Long Enough to Wrap</span>
        </span>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-group-badge" let-el>
      <a class="qt-group-badge" [qtEl]="el" href="#specimen">
        @if (el['data-overflow']) {
          <span class="qt-group-badge-name">+2</span>
        } @else {
          <span class="qt-group-badge-swatch" aria-hidden="true">🎭</span>
          <span class="qt-group-badge-name">The Specimen Society</span>
        }
      </a>
    </ng-template>
    <ng-template qtSpecimen="qt-group-badge-swatch" let-el>
      <ng-container [ngTemplateOutlet]="groupBadge" [ngTemplateOutletContext]="{ slot: 'swatch', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-group-badge-name" let-el>
      <ng-container [ngTemplateOutlet]="groupBadge" [ngTemplateOutletContext]="{ slot: 'name', el: el }" />
    </ng-template>
  `,
})
export class CommonSpecimens extends SpecimenGroup {
  readonly specimens = viewChildren(SpecimenTemplate);

  protected readonly FILE_TEXT = 'A file of invented text.\nLine two.';
  protected readonly CODE_TEXT = 'const specimen = "invented";\nconsole.log(specimen);';
}
