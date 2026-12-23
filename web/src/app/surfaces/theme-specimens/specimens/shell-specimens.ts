import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, viewChildren } from '@angular/core';

import { Icon } from '../../../ui/icon';
import { SpecimenElement, SpecimenGroup, SpecimenTemplate } from '../specimen';

/**
 * Specimens: the app shell, the workspace, the home page and the left rail.
 * The port of `components/theme-specimens/specimens/shell.tsx`.
 *
 * Markup throughout: every one of these is drawn by a component that reads
 * the workspace, the router or the server. The structure follows the real
 * components so a theme's descendant selectors land as they would in the app.
 */
@Component({
  selector: 'qt-shell-specimens',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, NgTemplateOutlet, SpecimenElement, SpecimenTemplate],
  host: { class: 'hidden' },
  template: `
    <!-- Pieces several specimens are made of. Each takes the part that is hooked (slot) and its instance (el). -->
    <ng-template #placeholder><p class="qt-text-small p-3">Content invented for the gallery.</p></ng-template>

    <ng-template #tab let-active="active" let-label="label">
      <div class="qt-tab" [class.qt-tab-active]="active" data-tab-kind="home">
        <button type="button" class="qt-tab-select" role="tab" [attr.aria-selected]="active ? 'true' : 'false'">
          <qt-icon name="themes" class="qt-tab-icon w-4 h-4" />
          <span class="qt-tab-label">{{ label ?? 'A specimen tab' }}</span>
        </button>
        <button type="button" class="qt-tab-close" [attr.aria-label]="'Close ' + (label ?? 'A specimen tab')">
          <qt-icon name="close" class="w-3 h-3" />
        </button>
      </div>
    </ng-template>

    <ng-template #homeSection let-slot="slot" let-el="el" let-section="section">
      @let shown = (slot === 'section' && el?.['data-section']) || section || 'chats';
      <section class="qt-homepage-section" [attr.data-section]="shown" [qtEl]="slot === 'section' && el">
        <div class="qt-homepage-section-header" [qtEl]="slot === 'header' && el">
          <p class="qt-homepage-section-title" [qtEl]="slot === 'title' && el">Recent chats</p>
          <a href="#specimen" class="qt-homepage-section-link" [qtEl]="slot === 'link' && el">View all</a>
        </div>
        <div class="qt-homepage-section-content" [qtEl]="slot === 'content' && el">
          <div class="qt-homepage-row" [qtEl]="slot === 'row' && el">A conversation invented for the gallery</div>
          <div class="qt-homepage-row">Another, equally fictitious</div>
        </div>
      </section>
    </ng-template>

    <ng-template #homeHeader let-slot="slot" let-el="el">
      <div class="qt-homepage-container">
        <div class="qt-homepage-header" [qtEl]="slot === 'header' && el">
          <div class="qt-homepage-welcome" [qtEl]="slot === 'welcome' && el">
            <p class="qt-heading-2">Good evening, Specimen.</p>
          </div>
          <div class="qt-quick-actions" [qtEl]="slot === 'actions' && el">
            <button type="button" class="qt-button qt-button-primary">Start a chat</button>
            <button type="button" class="qt-button qt-button-secondary">New project</button>
          </div>
        </div>
      </div>
    </ng-template>

    <ng-template #resumeCard let-slot="slot" let-el="el">
      <section class="qt-homepage-section" data-section="resume">
        <div class="qt-homepage-resume-picture" [qtEl]="slot === 'picture' && el">
          <span class="qt-text-small qt-text-secondary">A story background would hang here</span>
        </div>
        <div class="qt-homepage-resume-body">
          <div class="qt-homepage-section-header">
            <p class="qt-homepage-section-title">Where you left off</p>
            <span class="qt-meta">an hour ago</span>
          </div>
          <div class="qt-homepage-section-content">
            <p class="qt-homepage-resume-title" [qtEl]="slot === 'title' && el">A Conversation Invented for the Gallery, With a Title Long Enough to Wrap</p>
            <p class="qt-card-subtitle">Miss Specimen + Mr Example</p>
          </div>
        </div>
      </section>
    </ng-template>

    <!-- One invented progression row; el hooks it, isPrivate gives it the lock. -->
    <ng-template #progressionRow let-el="el" let-label="label" let-percent="percent" let-line="line" let-isPrivate="isPrivate">
      @let private = el?.['data-private'] ?? (isPrivate ? 'true' : null);
      <li class="qt-character-card-progression" [attr.data-private]="private" [qtEl]="el">
        <span class="qt-tooltip-anchor">
          <span class="qt-character-card-progression-body">
            <span class="qt-character-card-progression-name">
              @if (private) {
                <qt-icon name="lock" class="qt-character-card-progression-lock w-3 h-3 shrink-0" />
              }
              <span>{{ label }}</span>
            </span>
            <span class="qt-progress qt-progress-sm" role="progressbar" [attr.aria-label]="label" [attr.aria-valuenow]="percent" aria-valuemin="0" aria-valuemax="100">
              <span class="qt-progress-fill" [style.width.%]="percent"></span>
            </span>
            <span class="qt-text-xs qt-text-secondary">{{ line }}</span>
          </span>
        </span>
      </li>
    </ng-template>

    <!-- A portrait card. Its popover is drawn when a part of it is hooked, or with open. -->
    <ng-template #characterCard let-slot="slot" let-el="el" let-name="name" let-open="open">
      <div class="qt-character-card" [qtEl]="slot === 'card' && el">
        <button type="button" class="qt-character-card-button">
          <span class="qt-character-card-portrait">
            <span class="qt-avatar-image inline-flex items-center justify-center w-20 h-20 rounded-full qt-bg-muted">{{ (name ?? 'Miss Specimen').slice(0, 1) }}</span>
          </span>
          <span class="qt-character-card-name">{{ name ?? 'Miss Specimen' }}</span>
        </button>
        @if (open) {
          <div class="qt-character-card-popover" [qtEl]="slot === 'popover' && el" data-align="start" data-placement="below">
            <p class="qt-card-title">{{ name ?? 'Miss Specimen' }}</p>
            <p class="qt-card-subtitle italic">A title invented for the gallery</p>
            <span class="qt-model-badge-wrap qt-text-secondary text-xs">
              <qt-icon name="sparkles" class="h-3.5 w-3.5 shrink-0" />
              <span class="qt-model-badge-wrap-name">An Invented Connection Profile, Named at Some Length</span>
            </span>
            <div class="qt-character-card-groups" [qtEl]="slot === 'groups' && el">
              <a class="qt-group-badge" href="#specimen">
                <span class="qt-group-badge-swatch" aria-hidden="true">🎭</span>
                <span class="qt-group-badge-name">The Specimen Society</span>
              </a>
              <a class="qt-group-badge" href="#specimen">
                <span class="qt-group-badge-swatch" aria-hidden="true">🎩</span>
                <span class="qt-group-badge-name">The Invented Club</span>
              </a>
            </div>
            <div class="qt-character-card-progressions" [qtEl]="slot === 'progressions' && el">
              <p class="qt-character-card-progressions-label">Under way</p>
              <ul>
                <ng-container
                  [ngTemplateOutlet]="progressionRow"
                  [ngTemplateOutletContext]="{
                    el: slot === 'progression' && el ? el : undefined,
                    label: 'Restoring the clockwork aviary',
                    percent: 40,
                    line: '3 days, 4 hours to go · 40%',
                  }"
                />
                <ng-container
                  [ngTemplateOutlet]="progressionRow"
                  [ngTemplateOutletContext]="{ label: 'An invented secret errand', percent: 75, line: '6 hours, 10 minutes to go', isPrivate: true }"
                />
              </ul>
            </div>
            <div class="qt-character-card-links">
              <a href="#specimen" class="qt-character-card-link">Open {{ name ?? 'Miss Specimen' }}’s page</a>
            </div>
          </div>
        }
      </div>
    </ng-template>

    <!-- The card above with its popover open, in a grid tall enough for it. -->
    <ng-template #characterCardOpen let-slot="slot" let-el="el">
      <div class="qt-characters-grid" style="min-height: 22rem">
        <ng-container [ngTemplateOutlet]="characterCard" [ngTemplateOutletContext]="{ slot: slot, el: el, open: true }" />
      </div>
    </ng-template>

    <ng-template #rail let-slot="slot" let-el="el">
      <aside class="qt-left-sidebar" [qtEl]="slot === 'rail' && el" qtElPlain="qt-left-sidebar-collapsed" style="position: relative; height: 16rem" aria-label="Specimen rail">
        <div class="qt-left-sidebar-content" [qtEl]="slot === 'content' && el">
          <nav class="qt-collapsed-nav" [qtEl]="slot === 'nav' && el" aria-label="Specimen navigation">
            <a class="qt-collapsed-nav-button" data-nav="home" aria-current="page" href="#specimen" aria-label="Home"><qt-icon name="brand" class="w-5 h-5" /></a>
            <button type="button" class="qt-collapsed-nav-button" data-nav="library" aria-haspopup="menu" aria-expanded="false" aria-label="Library"><qt-icon name="scriptorium" class="w-5 h-5" /></button>
          </nav>
        </div>
        <div class="qt-left-sidebar-footer" [qtEl]="slot === 'footer' && el">
          <div class="qt-left-sidebar-footer-actions" [qtEl]="slot === 'actions' && el">
            <button type="button" class="qt-left-sidebar-item" data-nav="settings" aria-label="Settings"><qt-icon name="settings" class="qt-left-sidebar-item-icon w-5 h-5" /></button>
          </div>
          <button type="button" class="qt-left-sidebar-profile" aria-label="The profile menu" aria-expanded="false"><span class="qt-left-sidebar-profile-avatar">SP</span></button>
        </div>
      </aside>
    </ng-template>

    <ng-template #flyout let-slot="slot" let-el="el">
      <div style="position: relative; min-height: 11rem">
        <div
          class="qt-left-sidebar-popout"
          data-nav-menu="library"
          [qtEl]="slot === 'popout' && el"
          qtElPlain="qt-bg-popover border qt-border-default rounded-lg qt-shadow-lg"
          style="position: absolute; left: 0.5rem; top: 0.5rem; width: 15rem"
        >
          <p class="qt-left-sidebar-menu-heading" [qtEl]="slot === 'heading' && el">Library</p>
          <div class="qt-left-sidebar-menu" [qtEl]="slot === 'menu' && el" role="menu" aria-label="Specimen menu">
            <a role="menuitem" data-nav="projects" href="#specimen" class="qt-left-sidebar-menu-item" [qtEl]="slot === 'item' && el">
              <qt-icon name="projects" class="qt-left-sidebar-menu-item-icon w-5 h-5" [qtEl]="slot === 'icon' && el" />
              <span class="qt-left-sidebar-menu-item-text" [qtEl]="slot === 'text' && el">
                <span class="qt-left-sidebar-menu-item-label" [qtEl]="slot === 'label' && el">Projects</span>
              </span>
            </a>
            <button type="button" class="qt-left-sidebar-menu-item" role="menuitem" data-nav="brahma" aria-disabled="true">
              <qt-icon name="brahma-console" class="qt-left-sidebar-menu-item-icon w-5 h-5" />
              <span class="qt-left-sidebar-menu-item-text">
                <span class="qt-left-sidebar-menu-item-label">Console</span>
                <span class="qt-left-sidebar-menu-item-reason" [qtEl]="slot === 'reason' && el">Needs a connection profile that allows tools</span>
              </span>
            </button>
          </div>
        </div>
      </div>
    </ng-template>

    <!-- App shell -->
    <ng-template qtSpecimen="qt-app-layout" note="Drawn at a fixed height; in the app it fills the window." let-el>
      <div class="qt-app-layout" [qtEl]="el" style="height: 10rem; min-height: 0">
        <div class="qt-app-main" style="min-height: 0">
          <div class="qt-app-content"><ng-container [ngTemplateOutlet]="placeholder" /></div>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-skip-link" note="Hidden until it has keyboard focus: Tab to it to see it." let-el>
      <a class="qt-skip-link" [qtEl]="el" href="#specimen">Skip to the content</a>
    </ng-template>
    <ng-template qtSpecimen="qt-app-main" let-el>
      <div class="qt-app-layout" style="height: 8rem; min-height: 0">
        <div class="qt-app-main" [qtEl]="el" style="min-height: 0"><ng-container [ngTemplateOutlet]="placeholder" /></div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-app-content" let-el>
      <div class="qt-app-content" [qtEl]="el"><ng-container [ngTemplateOutlet]="placeholder" /></div>
    </ng-template>
    <ng-template qtSpecimen="qt-app-scroll" let-el>
      <div class="qt-app-content">
        <div class="qt-app-scroll" [qtEl]="el" style="max-height: 6rem"><ng-container [ngTemplateOutlet]="placeholder" /></div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-page-toolbar" let-el>
      <div class="qt-page-toolbar" [qtEl]="el">
        <div class="qt-page-toolbar-left"><span class="qt-text-small">Left</span></div>
        <div class="qt-page-toolbar-center"><span class="qt-text-small">Centre</span></div>
        <div class="qt-page-toolbar-right"><span class="qt-text-small">Right</span></div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-page-toolbar-left" let-el>
      <div class="qt-page-toolbar">
        <div class="qt-page-toolbar-left" [qtEl]="el"><button type="button" class="qt-button qt-button-ghost qt-button-sm">Back</button></div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-narrow-menu-button" note="Drawn only on a narrow screen (below 640 pixels): narrow the window to see it." let-el>
      <div class="qt-page-toolbar">
        <div class="qt-page-toolbar-left">
          <button type="button" class="qt-narrow-menu-button" [qtEl]="el">Menu</button>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-narrow-drawer-scrim" note="Drawn only behind the open drawer on a narrow screen (below 640 pixels), where it covers the window." let-el>
      <div style="position: relative; height: 6rem; overflow: hidden">
        <ng-container [ngTemplateOutlet]="placeholder" />
        <div class="qt-narrow-drawer-scrim" [qtEl]="el" aria-hidden="true"></div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-page-toolbar-center" let-el>
      <div class="qt-page-toolbar">
        <div class="qt-page-toolbar-center" [qtEl]="el"><span class="qt-text-small">A page title</span></div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-page-toolbar-right" let-el>
      <div class="qt-page-toolbar">
        <div class="qt-page-toolbar-right" [qtEl]="el"><button type="button" class="qt-button qt-button-primary qt-button-sm">Act</button></div>
      </div>
    </ng-template>

    <!-- Workspace -->
    <ng-template qtSpecimen="qt-workspace" note="Drawn at a fixed height." let-el>
      <div class="qt-workspace" [qtEl]="el" style="height: 9rem">
        <div class="qt-workspace-pane-chrome" data-pane="left">
          <div class="qt-tab-strip" data-pane="left"><ng-container [ngTemplateOutlet]="tab" [ngTemplateOutletContext]="{ active: true }" /></div>
        </div>
        <div class="qt-tab-pane" data-pane="left" data-tab-kind="home"><ng-container [ngTemplateOutlet]="placeholder" /></div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-workspace-backdrop" note="Shows a picture only when a subsystem or chat background is set." let-el>
      <div class="qt-workspace" style="height: 6rem; position: relative">
        <div class="qt-workspace-backdrop" [qtEl]="el"><div class="qt-workspace-backdrop-layer"></div></div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-workspace-backdrop-layer" let-el>
      <div class="qt-workspace" style="height: 6rem; position: relative">
        <div class="qt-workspace-backdrop"><div class="qt-workspace-backdrop-layer" [qtEl]="el"></div></div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-narrow-pane-switch" note="Drawn only when the workspace is split and the screen is narrow (below 640 pixels)." let-el>
      <div class="qt-workspace">
        <div class="qt-workspace-pane-chrome" data-pane="left">
          <div class="qt-tab-strip" data-pane="left"><ng-container [ngTemplateOutlet]="tab" [ngTemplateOutletContext]="{ active: true }" /></div>
          <button type="button" class="qt-narrow-pane-switch" [qtEl]="el">Other pane · 2 tabs</button>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-workspace-pane-chrome" let-el>
      @let pane = el['data-pane'] ?? 'left';
      <div class="qt-workspace">
        <div class="qt-workspace-pane-chrome" [qtEl]="el">
          <div class="qt-tab-strip" [attr.data-pane]="pane">
            <ng-container [ngTemplateOutlet]="tab" [ngTemplateOutletContext]="{ active: true }" />
            <ng-container [ngTemplateOutlet]="tab" />
          </div>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-tab-strip" let-el>
      @let pane = el['data-pane'] ?? 'left';
      <div class="qt-workspace-pane-chrome" [attr.data-pane]="pane">
        <div class="qt-tab-strip" [qtEl]="el" role="tablist" aria-label="Specimen tabs">
          <ng-container [ngTemplateOutlet]="tab" [ngTemplateOutletContext]="{ active: true }" />
          <ng-container [ngTemplateOutlet]="tab" [ngTemplateOutletContext]="{ label: 'Another tab' }" />
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-tab-select" let-el>
      <div class="qt-tab-strip" role="tablist" aria-label="Specimen tabs">
        <div class="qt-tab" data-tab-kind="home">
          <button type="button" class="qt-tab-select" [qtEl]="el" role="tab">
            <qt-icon name="themes" class="qt-tab-icon w-4 h-4" />
            <span class="qt-tab-label">A specimen tab</span>
          </button>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-tab-icon" let-el>
      <div class="qt-tab-strip" role="tablist" aria-label="Specimen tabs">
        <div class="qt-tab qt-tab-active" data-tab-kind="home">
          <button type="button" class="qt-tab-select" role="tab" aria-selected="true">
            <qt-icon name="themes" class="qt-tab-icon w-4 h-4" [qtEl]="el" />
            <span class="qt-tab-label">A specimen tab</span>
          </button>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-tab-label" let-el>
      <div class="qt-tab-strip" role="tablist" aria-label="Specimen tabs">
        <div class="qt-tab qt-tab-active" data-tab-kind="home">
          <button type="button" class="qt-tab-select" role="tab" aria-selected="true">
            <span class="qt-tab-label" [qtEl]="el">A specimen tab</span>
          </button>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-tab-close" let-el>
      <div class="qt-tab-strip" role="tablist" aria-label="Specimen tabs">
        <div class="qt-tab qt-tab-active" data-tab-kind="home">
          <button type="button" class="qt-tab-select" role="tab" aria-selected="true">
            <span class="qt-tab-label">A specimen tab</span>
          </button>
          <button type="button" class="qt-tab-close" [qtEl]="el" aria-label="Close the specimen tab"><qt-icon name="close" class="w-3 h-3" /></button>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-tab-pane" let-el>
      <div class="qt-workspace" style="height: 4rem">
        <div class="qt-tab-pane" [qtEl]="el" style="position: relative; inset: auto"><ng-container [ngTemplateOutlet]="placeholder" /></div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-workspace-divider" let-el>
      <div class="qt-workspace flex" style="height: 5rem">
        <div class="flex-1"><ng-container [ngTemplateOutlet]="placeholder" /></div>
        <div class="qt-workspace-divider" [qtEl]="el" role="separator" aria-orientation="vertical" aria-label="Specimen divider" style="position: relative">
          <div class="qt-workspace-divider-grip"></div>
        </div>
        <div class="flex-1"><ng-container [ngTemplateOutlet]="placeholder" /></div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-workspace-divider-grip" let-el>
      <div class="qt-workspace flex" style="height: 5rem">
        <div class="flex-1"></div>
        <div class="qt-workspace-divider" style="position: relative"><div class="qt-workspace-divider-grip" [qtEl]="el"></div></div>
        <div class="flex-1"></div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-workspace-empty" let-el>
      <div class="qt-workspace" style="height: 6rem">
        <div class="qt-workspace-empty" [qtEl]="el"><p class="qt-text-small">No tab is open in this pane.</p></div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-tab-drop-zone" note="Appears while a tab is dragged towards the right edge." let-el>
      <div class="qt-workspace" style="height: 6rem; position: relative">
        <div class="qt-tab-drop-zone" [qtEl]="el" style="position: absolute; inset: 0.5rem 0.5rem 0.5rem 50%"></div>
      </div>
    </ng-template>

    <!-- Home -->
    <ng-template qtSpecimen="qt-homepage-container" let-el>
      <div class="qt-homepage-container" [qtEl]="el">
        <div class="qt-homepage-header">
          <div class="qt-homepage-welcome">
            <p class="qt-heading-2">Good evening, Specimen.</p>
          </div>
          <div class="qt-quick-actions">
            <button type="button" class="qt-button qt-button-primary">Start a chat</button>
            <button type="button" class="qt-button qt-button-secondary">New project</button>
          </div>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-homepage-header" let-el>
      <ng-container [ngTemplateOutlet]="homeHeader" [ngTemplateOutletContext]="{ slot: 'header', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-homepage-welcome" let-el>
      <ng-container [ngTemplateOutlet]="homeHeader" [ngTemplateOutletContext]="{ slot: 'welcome', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-quick-actions" let-el>
      <ng-container [ngTemplateOutlet]="homeHeader" [ngTemplateOutletContext]="{ slot: 'actions', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-homepage-grid" let-el>
      <div class="qt-homepage-container">
        <div class="qt-homepage-grid" [qtEl]="el">
          <ng-container [ngTemplateOutlet]="homeSection" [ngTemplateOutletContext]="{ section: 'chats' }" />
          <ng-container [ngTemplateOutlet]="homeSection" [ngTemplateOutletContext]="{ section: 'projects' }" />
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-homepage-section" let-el>
      <ng-container [ngTemplateOutlet]="homeSection" [ngTemplateOutletContext]="{ slot: 'section', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-homepage-section-header" let-el>
      <ng-container [ngTemplateOutlet]="homeSection" [ngTemplateOutletContext]="{ slot: 'header', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-homepage-section-title" let-el>
      <ng-container [ngTemplateOutlet]="homeSection" [ngTemplateOutletContext]="{ slot: 'title', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-homepage-section-link" let-el>
      <ng-container [ngTemplateOutlet]="homeSection" [ngTemplateOutletContext]="{ slot: 'link', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-homepage-section-content" let-el>
      <ng-container [ngTemplateOutlet]="homeSection" [ngTemplateOutletContext]="{ slot: 'content', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-homepage-row" let-el>
      <ng-container [ngTemplateOutlet]="homeSection" [ngTemplateOutletContext]="{ slot: 'row', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-homepage-empty" let-el>
      <div class="qt-homepage-section" data-section="projects">
        <div class="qt-homepage-section-header"><p class="qt-homepage-section-title">Projects</p></div>
        <div class="qt-homepage-section-content"><p class="qt-homepage-empty" [qtEl]="el">Nothing here yet.</p></div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-homepage-resume-picture" let-el>
      <ng-container [ngTemplateOutlet]="resumeCard" [ngTemplateOutletContext]="{ slot: 'picture', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-homepage-resume-title" let-el>
      <ng-container [ngTemplateOutlet]="resumeCard" [ngTemplateOutletContext]="{ slot: 'title', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-characters-grid" let-el>
      <div class="qt-homepage-section" data-section="characters">
        <div class="qt-homepage-section-content">
          <div class="qt-characters-grid" [qtEl]="el">
            <ng-container [ngTemplateOutlet]="characterCard" [ngTemplateOutletContext]="{ name: 'Miss Specimen' }" />
            <ng-container [ngTemplateOutlet]="characterCard" [ngTemplateOutletContext]="{ name: 'Mr Example' }" />
          </div>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-character-card" let-el>
      <div class="qt-characters-grid">
        <ng-container [ngTemplateOutlet]="characterCard" [ngTemplateOutletContext]="{ slot: 'card', el: el }" />
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-character-card-popover" note="Drawn open; in the app it appears when a portrait is rested on or focused." let-el>
      <div class="qt-characters-grid" style="min-height: 15rem">
        <ng-container [ngTemplateOutlet]="characterCard" [ngTemplateOutletContext]="{ slot: 'popover', el: el, open: true }" />
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-character-card-groups" let-el>
      <ng-container [ngTemplateOutlet]="characterCardOpen" [ngTemplateOutletContext]="{ slot: 'groups', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-character-card-progressions" let-el>
      <ng-container [ngTemplateOutlet]="characterCardOpen" [ngTemplateOutletContext]="{ slot: 'progressions', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-character-card-progression" let-el>
      <ng-container [ngTemplateOutlet]="characterCardOpen" [ngTemplateOutletContext]="{ slot: 'progression', el: el }" />
    </ng-template>

    <!-- Left rail -->
    <ng-template qtSpecimen="qt-left-sidebar" note="Drawn in place; in the app it is fixed to the left edge." let-el>
      <ng-container [ngTemplateOutlet]="rail" [ngTemplateOutletContext]="{ slot: 'rail', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-left-sidebar-content" let-el>
      <ng-container [ngTemplateOutlet]="rail" [ngTemplateOutletContext]="{ slot: 'content', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-collapsed-nav" let-el>
      <ng-container [ngTemplateOutlet]="rail" [ngTemplateOutletContext]="{ slot: 'nav', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-collapsed-nav-button" let-el>
      <nav class="qt-collapsed-nav" aria-label="Specimen navigation">
        <a class="qt-collapsed-nav-button" [qtEl]="el" href="#specimen" aria-label="A navigation item"><qt-icon name="characters" class="w-5 h-5" /></a>
      </nav>
    </ng-template>
    <ng-template qtSpecimen="qt-collapsed-nav-label" note="Shown only in the drawer on a narrow screen (below 640 pixels); elsewhere the name is in the tooltip." let-el>
      <nav class="qt-collapsed-nav" aria-label="Specimen navigation">
        <a class="qt-collapsed-nav-button" data-nav="characters" href="#specimen">
          <qt-icon name="characters" class="w-5 h-5" />
          <span class="qt-collapsed-nav-label" [qtEl]="el">Characters</span>
        </a>
      </nav>
    </ng-template>
    <ng-template qtSpecimen="qt-left-sidebar-footer" let-el>
      <ng-container [ngTemplateOutlet]="rail" [ngTemplateOutletContext]="{ slot: 'footer', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-left-sidebar-footer-actions" let-el>
      <ng-container [ngTemplateOutlet]="rail" [ngTemplateOutletContext]="{ slot: 'actions', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-left-sidebar-item" let-el>
      <div class="qt-left-sidebar-footer">
        <div class="qt-left-sidebar-footer-actions">
          <button type="button" class="qt-left-sidebar-item" [qtEl]="el" aria-label="A rail button"><qt-icon name="help" class="qt-left-sidebar-item-icon w-5 h-5" /></button>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-left-sidebar-item-icon" let-el>
      <div class="qt-left-sidebar-footer">
        <div class="qt-left-sidebar-footer-actions">
          <button type="button" class="qt-left-sidebar-item" data-nav="help" aria-label="A rail button"><qt-icon name="help" class="qt-left-sidebar-item-icon w-5 h-5" [qtEl]="el" /></button>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-left-sidebar-popout" note="In the app it is portalled beside its rail button, or along the bottom of a phone screen." let-el>
      <ng-container [ngTemplateOutlet]="flyout" [ngTemplateOutletContext]="{ slot: 'popout', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-left-sidebar-menu-heading" let-el>
      <ng-container [ngTemplateOutlet]="flyout" [ngTemplateOutletContext]="{ slot: 'heading', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-left-sidebar-menu" let-el>
      <ng-container [ngTemplateOutlet]="flyout" [ngTemplateOutletContext]="{ slot: 'menu', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-left-sidebar-menu-item" let-el>
      <ng-container [ngTemplateOutlet]="flyout" [ngTemplateOutletContext]="{ slot: 'item', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-left-sidebar-menu-item-icon" let-el>
      <ng-container [ngTemplateOutlet]="flyout" [ngTemplateOutletContext]="{ slot: 'icon', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-left-sidebar-menu-item-text" let-el>
      <ng-container [ngTemplateOutlet]="flyout" [ngTemplateOutletContext]="{ slot: 'text', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-left-sidebar-menu-item-label" let-el>
      <ng-container [ngTemplateOutlet]="flyout" [ngTemplateOutletContext]="{ slot: 'label', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-left-sidebar-menu-item-reason" note="Shown only on a row that cannot be chosen now." let-el>
      <ng-container [ngTemplateOutlet]="flyout" [ngTemplateOutletContext]="{ slot: 'reason', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-left-sidebar-profile" let-el>
      <div class="qt-left-sidebar-footer">
        <button type="button" class="qt-left-sidebar-profile" [qtEl]="el" aria-label="The profile menu"><span class="qt-left-sidebar-profile-avatar">SP</span></button>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-left-sidebar-profile-avatar" let-el>
      <div class="qt-left-sidebar-footer">
        <button type="button" class="qt-left-sidebar-profile" aria-label="The profile menu"><span class="qt-left-sidebar-profile-avatar" [qtEl]="el">SP</span></button>
      </div>
    </ng-template>

    <!-- Added in Spec I -->
    <ng-template qtSpecimen="qt-footer" let-el>
      <footer class="qt-footer" [qtEl]="el">
        <div class="qt-footer-container">
          <span>v0.0.0-specimen</span>
          <span class="qt-footer-separator">•</span>
          <span class="qt-footer-path">/an/invented/data/directory</span>
          <span class="qt-footer-separator">•</span>
          <a href="#specimen" class="qt-footer-link">© A specimen year</a>
        </div>
      </footer>
    </ng-template>
  `,
})
export class ShellSpecimens extends SpecimenGroup {
  readonly specimens = viewChildren(SpecimenTemplate);
}
