import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, viewChildren } from '@angular/core';

import { CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon } from '../../../ui/collapsible-card';
import { Icon } from '../../../ui/icon';
import { SpecimenElement, SpecimenGroup, SpecimenTemplate } from '../specimen';

/**
 * Specimens: the character page, dialogs and settings. The port of
 * `components/theme-specimens/specimens/pages.tsx`.
 *
 * The settings card is the real `qt-collapsible-card` (it renders from
 * inputs); each `data-card` value is drawn as markup, since the real card
 * would write its section id as a DOM id and collide with an open Settings
 * tab. The rest is markup following the character page, `qt-modal` (which
 * moves itself out of its place, so it cannot be shown in one) and the
 * Settings page. The dialog is drawn inside its frame: the gallery's stages
 * contain fixed positioning.
 */
@Component({
  selector: 'qt-page-specimens',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CollapsibleCard, CollapsibleCardBody, CollapsibleCardIcon, Icon, NgTemplateOutlet, SpecimenElement, SpecimenTemplate],
  host: { class: 'hidden' },
  template: `
    <!-- Pieces several specimens are made of. Each takes the part that is hooked (slot) and its instance (el). -->
    <ng-template #characterHeader let-slot="slot" let-el="el">
      <div class="qt-character-header" [qtEl]="slot === 'header' && el">
        <span class="qt-character-avatar" [qtEl]="slot === 'avatar' && el" role="img" aria-label="Miss Specimen" style="display: inline-flex; width: 4rem; height: 4rem; align-items: center; justify-content: center">M</span>
        <div class="qt-character-identity" [qtEl]="slot === 'identity' && el">
          <p class="qt-heading-2">Miss Specimen</p>
          <div class="qt-character-tags" [qtEl]="slot === 'tags' && el">
            <span class="qt-badge qt-badge-tag">invented</span>
            <span class="qt-badge qt-badge-tag">fictitious</span>
          </div>
          <div class="qt-character-stats" [qtEl]="slot === 'stats' && el">
            <span class="qt-text-xs">12 chats</span>&ngsp;<span class="qt-text-xs">3 memories</span>
          </div>
        </div>
        <div class="qt-character-actions" [qtEl]="slot === 'actions' && el">
          <button type="button" class="qt-button qt-button-primary qt-button-sm">Chat</button>
          <button type="button" class="qt-button qt-button-ghost qt-button-sm">Edit</button>
        </div>
      </div>
    </ng-template>

    <!-- The header above, on its page. -->
    <ng-template #characterPart let-slot="slot" let-el="el">
      <div class="qt-character-page">
        <ng-container [ngTemplateOutlet]="characterHeader" [ngTemplateOutletContext]="{ slot: slot, el: el }" />
      </div>
    </ng-template>

    <ng-template #sectionCard let-slot="slot" let-el="el">
      <section class="qt-card qt-section-card" data-section="facts" [qtEl]="slot === 'card' && el">
        <div class="qt-section-card-header" [qtEl]="slot === 'header' && el">
          <p class="qt-heading-4">Facts</p>
          <p class="qt-text-small">What everyone knows of her. (Invented.)</p>
        </div>
        <div class="qt-section-card-body" [qtEl]="slot === 'body' && el">
          <p class="qt-text-small">She keeps a specimen umbrella and never opens it.</p>
        </div>
      </section>
    </ng-template>

    <ng-template #sectionPart let-slot="slot" let-el="el">
      <div class="qt-character-page">
        <ng-container [ngTemplateOutlet]="sectionCard" [ngTemplateOutletContext]="{ slot: slot, el: el }" />
      </div>
    </ng-template>

    <!-- A whole dialog, in a frame that holds it. -->
    <ng-template #dialog let-slot="slot" let-el="el">
      <div style="position: relative; height: 16rem">
        <div class="qt-dialog-overlay" [qtEl]="slot === 'overlay' && el" style="position: absolute; inset: 0; padding: 1rem">
          <div class="qt-dialog" [qtEl]="slot === 'dialog' && el" role="dialog" aria-label="A specimen dialog" data-qt-modal="" style="max-width: 28rem; width: 100%">
            <div class="qt-dialog-header" [qtEl]="slot === 'header' && el">
              <div class="min-w-0">
                <p class="qt-dialog-title" [qtEl]="slot === 'title' && el">A specimen dialog</p>
                <p class="qt-dialog-description" [qtEl]="slot === 'description' && el">Its subtitle, equally invented</p>
              </div>
              <button type="button" class="qt-dialog-close" [qtEl]="slot === 'close' && el" aria-label="Close the specimen dialog">
                <qt-icon name="close" class="w-5 h-5" />
              </button>
            </div>
            <div class="qt-dialog-body" [qtEl]="slot === 'body' && el" qtElPlain="qt-dialog-body-default">
              <p class="qt-text-small">The body of a dialog that asks nothing.</p>
            </div>
            <div class="qt-dialog-footer" [qtEl]="slot === 'footer' && el" qtElPlain="qt-dialog-footer-default">
              <button type="button" class="qt-button qt-button-secondary">Cancel</button>
              <button type="button" class="qt-button qt-button-primary">Very well</button>
            </div>
          </div>
        </div>
      </div>
    </ng-template>

    <ng-template #settingsLayout let-slot="slot" let-el="el">
      <div class="qt-settings-layout" [qtEl]="slot === 'layout' && el">
        <nav class="qt-settings-rail" [qtEl]="slot === 'rail' && el" aria-label="Specimen settings groups">
          <a href="#specimen" class="qt-settings-rail-item" data-group="connections" aria-current="page">Connections <span class="qt-settings-rail-count">3</span></a>
          <a href="#specimen" class="qt-settings-rail-item" data-group="appearance">Appearance</a>
        </nav>
        <div class="qt-settings-panel" [qtEl]="slot === 'panel' && el">
          <p class="qt-text-small">A settings card would sit here.</p>
          <div class="qt-settings-advanced-divider" [qtEl]="slot === 'divider' && el" role="separator">Advanced</div>
        </div>
      </div>
    </ng-template>

    <!-- A settings card as markup, for the data-card values and the class states. -->
    <ng-template #cardMarkup let-slot="slot" let-el="el" let-open="open" let-chevronOpen="chevronOpen">
      <div class="qt-collapsible-card" [qtEl]="slot === 'card' && el">
        <button type="button" [attr.aria-expanded]="(slot === 'header' && el?.['aria-expanded']) || (open ? 'true' : 'false')" class="qt-collapsible-card-header" [qtEl]="slot === 'header' && el">
          <span class="flex items-center gap-3 min-w-0">
            <span class="qt-collapsible-card-icon" [qtEl]="slot === 'icon' && el"><qt-icon name="settings" class="w-4 h-4" /></span>
            <span class="qt-card-title">{{ el?.['data-card'] ?? 'specimen' }}</span>
          </span>
          <qt-icon name="chevron-down" class="qt-collapsible-card-chevron" [qtEl]="slot === 'chevron' && el" [qtElPlain]="chevronOpen ? 'qt-collapsible-card-chevron-open' : ''" />
        </button>
        @if (open) {
          <div class="qt-collapsible-card-body" [qtEl]="slot === 'body' && el"><p class="qt-text-small">A setting that sets nothing.</p></div>
        }
      </div>
    </ng-template>

    <!-- Character page -->
    <ng-template qtSpecimen="qt-character-page" let-el>
      <div class="qt-character-page" [qtEl]="el">
        <ng-container [ngTemplateOutlet]="characterHeader" />
        <ng-container [ngTemplateOutlet]="sectionCard" />
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-character-header" let-el>
      <ng-container [ngTemplateOutlet]="characterPart" [ngTemplateOutletContext]="{ slot: 'header', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-character-avatar" let-el>
      <ng-container [ngTemplateOutlet]="characterPart" [ngTemplateOutletContext]="{ slot: 'avatar', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-character-identity" let-el>
      <ng-container [ngTemplateOutlet]="characterPart" [ngTemplateOutletContext]="{ slot: 'identity', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-character-tags" let-el>
      <ng-container [ngTemplateOutlet]="characterPart" [ngTemplateOutletContext]="{ slot: 'tags', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-character-stats" let-el>
      <ng-container [ngTemplateOutlet]="characterPart" [ngTemplateOutletContext]="{ slot: 'stats', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-character-actions" let-el>
      <ng-container [ngTemplateOutlet]="characterPart" [ngTemplateOutletContext]="{ slot: 'actions', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-character-archived-banner" let-el>
      <div class="qt-character-page">
        <div class="qt-character-archived-banner" [qtEl]="el" role="status">This specimen has been archived. (Not really.)</div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-section-card" let-el>
      <ng-container [ngTemplateOutlet]="sectionPart" [ngTemplateOutletContext]="{ slot: 'card', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-section-card-header" let-el>
      <ng-container [ngTemplateOutlet]="sectionPart" [ngTemplateOutletContext]="{ slot: 'header', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-section-card-body" let-el>
      <ng-container [ngTemplateOutlet]="sectionPart" [ngTemplateOutletContext]="{ slot: 'body', el: el }" />
    </ng-template>

    <!-- Dialogs -->
    <ng-template qtSpecimen="qt-dialog-overlay" note="Drawn inside its frame; in the app it covers the window." let-el>
      <ng-container [ngTemplateOutlet]="dialog" [ngTemplateOutletContext]="{ slot: 'overlay', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-dialog" let-el>
      <ng-container [ngTemplateOutlet]="dialog" [ngTemplateOutletContext]="{ slot: 'dialog', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-dialog-header" let-el>
      <ng-container [ngTemplateOutlet]="dialog" [ngTemplateOutletContext]="{ slot: 'header', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-dialog-title" let-el>
      <ng-container [ngTemplateOutlet]="dialog" [ngTemplateOutletContext]="{ slot: 'title', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-dialog-description" let-el>
      <ng-container [ngTemplateOutlet]="dialog" [ngTemplateOutletContext]="{ slot: 'description', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-dialog-close" let-el>
      <ng-container [ngTemplateOutlet]="dialog" [ngTemplateOutletContext]="{ slot: 'close', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-dialog-body" let-el>
      <ng-container [ngTemplateOutlet]="dialog" [ngTemplateOutletContext]="{ slot: 'body', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-dialog-footer" let-el>
      <ng-container [ngTemplateOutlet]="dialog" [ngTemplateOutletContext]="{ slot: 'footer', el: el }" />
    </ng-template>

    <!-- Settings -->
    <ng-template qtSpecimen="qt-settings-header" let-el>
      <div class="qt-settings-header" [qtEl]="el">
        <p class="qt-page-title">Settings</p>
        <p class="qt-text-small">Every knob in the house, invented for the gallery.</p>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-settings-persona-row" let-el>
      <div class="qt-settings-persona-row" [qtEl]="el" role="group" aria-label="Specimen staff lenses">
        <button type="button" class="qt-settings-persona-chip" aria-pressed="true">The Lantern</button>
        <button type="button" class="qt-settings-persona-chip" aria-pressed="false">Aurora</button>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-settings-persona-chip" let-el>
      <div class="qt-settings-persona-row" role="group" aria-label="Specimen staff lenses">
        <button type="button" class="qt-settings-persona-chip" [qtEl]="el">The Lantern</button>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-settings-search" let-el>
      <div class="qt-settings-search" [qtEl]="el">
        <input type="search" class="qt-input" aria-label="Search the specimen settings" placeholder="Search the settings" />
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-settings-lens-banner" let-el>
      <div class="qt-settings-lens-banner" [qtEl]="el">
        <p class="qt-text-small">Seen through the Lantern’s eyes. (A specimen lens.)</p>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-settings-layout" let-el>
      <ng-container [ngTemplateOutlet]="settingsLayout" [ngTemplateOutletContext]="{ slot: 'layout', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-settings-rail" let-el>
      <ng-container [ngTemplateOutlet]="settingsLayout" [ngTemplateOutletContext]="{ slot: 'rail', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-settings-rail-item" let-el>
      <div class="qt-settings-layout">
        <nav class="qt-settings-rail" aria-label="Specimen settings groups">
          <a href="#specimen" class="qt-settings-rail-item" [qtEl]="el">{{ el['data-group'] ?? 'A group' }}</a>
        </nav>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-settings-rail-count" let-el>
      <nav class="qt-settings-rail" aria-label="Specimen settings groups">
        <a href="#specimen" class="qt-settings-rail-item" data-group="connections">Connections <span class="qt-settings-rail-count" [qtEl]="el">3</span></a>
      </nav>
    </ng-template>
    <ng-template qtSpecimen="qt-settings-panel" let-el>
      <ng-container [ngTemplateOutlet]="settingsLayout" [ngTemplateOutletContext]="{ slot: 'panel', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-settings-advanced-divider" let-el>
      <ng-container [ngTemplateOutlet]="settingsLayout" [ngTemplateOutletContext]="{ slot: 'divider', el: el }" />
    </ng-template>

    <ng-template
      qtSpecimen="qt-collapsible-card"
      component="CollapsibleCard"
      note="The first instance is the real card; open it to see its body. Each data-card value is drawn as markup."
      let-el
      let-instance="instance"
    >
      @if (instance.kind === 'base') {
        <qt-collapsible-card title="A specimen card" description="It opens and closes, and sets nothing.">
          <qt-icon qtCollapsibleCardIcon name="settings" class="w-4 h-4" />
          <ng-template qtCollapsibleCardBody><p class="qt-text-small">A setting that sets nothing.</p></ng-template>
        </qt-collapsible-card>
      } @else {
        <ng-container [ngTemplateOutlet]="cardMarkup" [ngTemplateOutletContext]="{ slot: 'card', el: el }" />
      }
    </ng-template>
    <ng-template qtSpecimen="qt-collapsible-card-header" let-el let-instance="instance">
      <ng-container [ngTemplateOutlet]="cardMarkup" [ngTemplateOutletContext]="{ slot: 'header', el: el, open: instance.attributes['aria-expanded'] === 'true' }" />
    </ng-template>
    <ng-template qtSpecimen="qt-collapsible-card-icon" let-el>
      <ng-container [ngTemplateOutlet]="cardMarkup" [ngTemplateOutletContext]="{ slot: 'icon', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-collapsible-card-chevron" let-el let-instance="instance">
      <ng-container [ngTemplateOutlet]="cardMarkup" [ngTemplateOutletContext]="{ slot: 'chevron', el: el, open: instance.kind === 'state' }" />
    </ng-template>
    <ng-template qtSpecimen="qt-collapsible-card-body" let-el>
      <ng-container [ngTemplateOutlet]="cardMarkup" [ngTemplateOutletContext]="{ slot: 'body', el: el, open: true, chevronOpen: true }" />
    </ng-template>

    <!-- Added in Spec I -->
    <ng-template qtSpecimen="qt-floating-dialog" note="Drawn in place: in the app it floats over the page and can be dragged." let-el>
      <div class="qt-floating-dialog" [qtEl]="el" role="dialog" aria-label="A specimen floating dialog" style="position: relative; max-width: 24rem">
        <div class="qt-floating-dialog-header">
          <div class="qt-floating-dialog-title">A floating dialog</div>
          <div class="qt-floating-dialog-actions">
            <button type="button" class="qt-floating-dialog-close" aria-label="Close (a specimen)">
              <qt-icon name="close" class="w-4 h-4" />
            </button>
          </div>
        </div>
        <div class="qt-floating-dialog-body"><p>It floats, and asks nothing of anyone.</p></div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-slide-over-panel" note="Drawn in place: in the app it slides in from the edge of the window." let-el>
      <div class="qt-slide-over-panel" [qtEl]="el" role="dialog" aria-label="A specimen slide-over panel" style="position: relative; width: 20rem; max-width: 100%; height: auto">
        <div class="qt-slide-over-header"><p class="qt-heading-4">A slide-over panel</p></div>
        <div class="p-4"><p>It slid in from the edge, as panels do.</p></div>
      </div>
    </ng-template>
  `,
})
export class PageSpecimens extends SpecimenGroup {
  readonly specimens = viewChildren(SpecimenTemplate);
}
