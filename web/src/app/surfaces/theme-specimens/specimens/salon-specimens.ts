import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, viewChildren } from '@angular/core';

import type { HookElementProps } from '@/lib/ui/theme/specimen-instances';

import { Icon } from '../../../ui/icon';
import { QuillAnimation } from '../../../ui/quill-animation';
import { SpecimenElement, SpecimenGroup, SpecimenTemplate } from '../specimen';

/**
 * Specimens: the Salon. The port of
 * `components/theme-specimens/specimens/salon.tsx`.
 *
 * Markup, following the Salon's own components: each of those reads the chat,
 * its participants or the server. The thinking mark is the real
 * `qt-quill-animation`. A bubble is always drawn inside its row and body
 * column, so a theme's `.qt-chat-message-row-user .qt-chat-message-user`
 * selectors land as they would.
 */
@Component({
  selector: 'qt-salon-specimens',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, NgTemplateOutlet, QuillAnimation, SpecimenElement, SpecimenTemplate],
  host: { class: 'hidden' },
  template: `
    <!-- Pieces several specimens are made of. Each takes the part that is hooked (slot) and its instance (el). -->
    <ng-template #actionBar let-el="el">
      <div class="qt-chat-message-action-bar" [qtEl]="el">
        <div class="qt-chat-message-action-bar-icons">
          <button type="button" class="qt-chat-message-action-icon" aria-label="Copy the specimen message"><qt-icon name="copy" class="w-4 h-4" /></button>
          <button type="button" class="qt-chat-message-action-icon qt-chat-message-action-icon-danger" aria-label="Delete the specimen message"><qt-icon name="trash" class="w-4 h-4" /></button>
        </div>
        <span class="qt-chat-message-action-timestamp">9:41 pm</span>
      </div>
    </ng-template>

    <!-- A whole message row: side is 'user' or the assistant's; body replaces the bubble. -->
    <ng-template #row let-slot="slot" let-el="el" let-side="side" let-body="body" let-courier="courier">
      @let role = (slot === 'row' && el?.['data-role']) || (side === 'user' ? 'user' : 'assistant');
      <div
        class="qt-chat-message-row"
        [class.qt-chat-message-row-user]="side === 'user'"
        [class.qt-chat-message-row-assistant]="side !== 'user'"
        [class.qt-chat-message-row-courier]="courier"
        [attr.data-role]="role"
        [qtEl]="slot === 'row' && el"
      >
        @if (side !== 'user') {
          <div class="qt-chat-desktop-avatar" [qtEl]="slot === 'avatar' && el" style="flex-shrink: 0">
            <div class="flex flex-col items-center w-20 gap-1">
              <span class="qt-avatar-image inline-flex items-center justify-center w-12 h-12 rounded-full qt-bg-muted" role="img" aria-label="Miss Specimen">M</span>
              <span class="qt-avatar-labels"><span class="qt-avatar-name">Miss Specimen</span></span>
            </div>
          </div>
        }
        <div class="qt-chat-message-body" [qtEl]="slot === 'body' && el">
          @if (body) {
            <ng-container [ngTemplateOutlet]="body" />
          } @else {
            <div class="chat-message" [class.qt-chat-message-user]="side === 'user'" [class.qt-chat-message-assistant]="side !== 'user'" [qtEl]="slot === 'bubble' && el">
              <p>{{ PROSE }}</p>
            </div>
          }
          <ng-container [ngTemplateOutlet]="actionBar" />
        </div>
      </div>
    </ng-template>

    <ng-template #chip let-el="el" let-staff="staff">
      @let author = el?.['data-staff'] ?? staff ?? 'lantern';
      <button type="button" aria-expanded="false" [attr.data-staff]="author" class="qt-chat-announcement-chip" [qtEl]="el">
        <qt-icon name="sparkles" class="w-3 h-3" />
        <span>The Lantern hung a specimen backdrop</span>
      </button>
    </ng-template>

    <!-- A Call Board entry header (the chip's furniture as a bar). -->
    <ng-template #boardEntryHeader let-el="el" let-staff="staff" let-open="open" let-label="label">
      @let author = el?.['data-staff'] ?? staff ?? 'lantern';
      <button
        type="button"
        [attr.aria-expanded]="el?.['aria-expanded'] ?? (open ? 'true' : 'false')"
        [attr.data-staff]="author"
        class="qt-call-board-entry-header"
        [qtEl]="el"
      >
        <span class="qt-chat-announcement-dot qt-chat-announcement-dot-medium" aria-hidden="true"></span>
        <span class="qt-chat-system-bar-sender">The Lantern</span>
        <span class="qt-chat-system-bar-kind">{{ label ?? 'Backdrop' }}</span>
        <span class="qt-chat-system-bar-time">9:41 pm</span>
        <qt-icon [name]="open ? 'chevron-down' : 'chevron-right'" class="qt-chat-system-bar-chevron" />
      </button>
    </ng-template>

    <!-- A wide chat with the Call Board: displayed with a capped stack and one open entry, or folded with a count. -->
    <ng-template #callBoard let-slot="slot" let-el="el" let-collapsed="collapsed">
      <div class="qt-chat-messages qt-chat-messages-with-board" [class.qt-chat-messages-board-collapsed]="collapsed" style="overflow: visible">
        <div class="qt-call-board-header" [qtEl]="slot === 'header' && el">
          @if (!collapsed) {
            <h2 class="qt-call-board-title">The Call Board</h2>
          }
          <button type="button" class="qt-call-board-toggle" [attr.aria-label]="collapsed ? 'Show the Call Board (a specimen)' : 'Fold the Call Board away (a specimen)'">
            <qt-icon [name]="collapsed ? 'chevron-left' : 'chevron-right'" class="w-4 h-4" />
          </button>
        </div>
        <div class="qt-chat-messages-list">
          <div class="qt-call-board-row">
            <div class="qt-call-board-cell">
              @if (collapsed) {
                <button type="button" aria-label="6 announcements before Miss Specimen’s message (a specimen)" class="qt-call-board-pip" [qtEl]="slot === 'pip' && el" qtElPlain="qt-call-board-pip-medium">6</button>
              } @else {
                <div role="group" aria-label="Announcements before Miss Specimen’s message (a specimen)" class="qt-call-board-stack" [qtEl]="slot === 'stack' && el">
                  <div class="qt-call-board-entry" [qtEl]="slot === 'entry' && el" qtElPlain="qt-call-board-entry-open">
                    <ng-container [ngTemplateOutlet]="boardEntryHeader" [ngTemplateOutletContext]="{ el: slot === 'entryHeader' && el ? el : undefined, open: true }" />
                    <div class="qt-call-board-entry-body" role="region" aria-label="The open specimen announcement">
                      <div class="qt-chat-message-row qt-chat-message-row-assistant" data-role="staff" data-staff="lantern">
                        <div class="qt-chat-message-body">
                          <div class="chat-message qt-chat-message-assistant"><p>The Lantern hung a specimen backdrop.</p></div>
                        </div>
                      </div>
                    </div>
                  </div>
                  <div class="qt-call-board-entry">
                    <ng-container [ngTemplateOutlet]="boardEntryHeader" [ngTemplateOutletContext]="{ staff: 'aurora', label: 'Outfit' }" />
                  </div>
                  <div class="qt-call-board-entry qt-call-board-entry-whisper">
                    <ng-container [ngTemplateOutlet]="boardEntryHeader" [ngTemplateOutletContext]="{ staff: 'host', label: 'Scenario' }" />
                  </div>
                  <div class="qt-call-board-entry">
                    <ng-container [ngTemplateOutlet]="boardEntryHeader" [ngTemplateOutletContext]="{ staff: 'prospero', label: 'Project context' }" />
                  </div>
                  <button type="button" aria-expanded="false" class="qt-call-board-more" [qtEl]="slot === 'more' && el">and 2 more</button>
                </div>
              }
            </div>
            <div class="qt-call-board-row-main">
              <ng-container [ngTemplateOutlet]="row" />
            </div>
          </div>
        </div>
      </div>
    </ng-template>

    <ng-template #toolCall let-el="el" let-tool="tool">
      @let name = el?.['data-tool'] ?? tool ?? 'generate_image';
      <div [attr.data-tool]="name" class="qt-chat-tool-call" [qtEl]="el" style="padding: 0.75rem 1rem; border-radius: 0.5rem">
        <p class="qt-text-small font-medium">{{ name }}</p>
        <p class="qt-text-xs">A tool result invented for the gallery.</p>
      </div>
    </ng-template>

    <ng-template #composer let-slot="slot" let-el="el">
      <div class="qt-chat-composer" [qtEl]="slot === 'composer' && el">
        <div class="qt-chat-composer-content">
          <div class="qt-chat-composer-inner flex items-end gap-2">
            <div
              class="qt-chat-composer-input"
              [qtEl]="slot === 'input' && el"
              role="textbox"
              aria-label="A specimen composer (it does not send)"
              aria-multiline="true"
              tabindex="0"
              style="flex: 1; min-height: 2.5rem"
            >Something the specimen meant to say…</div>
            <div class="qt-chat-composer-actions" [qtEl]="slot === 'actions' && el">
              <button type="button" class="qt-chat-composer-send" [qtEl]="slot === 'send' && el" aria-label="Send (a specimen; it sends nothing)">
                <qt-icon name="send" class="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </ng-template>

    <ng-template #participant let-slot="slot" let-el="el">
      <div class="qt-participant-card" [qtEl]="slot === 'card' && el" style="position: relative; max-width: 18rem">
        <div class="flex items-center gap-2 p-2">
          <div class="qt-participant-turn-dot" [qtEl]="slot === 'dot' && el"></div>
          <span class="qt-avatar-image inline-flex items-center justify-center w-8 h-8 rounded-full qt-bg-muted">M</span>
          <span class="qt-participant-card-name" [qtEl]="slot === 'name' && el">Miss Specimen</span>
        </div>
      </div>
    </ng-template>

    <ng-template #storyteller let-slot="slot" let-el="el">
      <section class="qt-storyteller-board" [qtEl]="slot === 'board' && el" aria-label="A specimen storyteller's board">
        <div class="qt-storyteller-board-header"><span>This round</span></div>
        <div class="qt-storyteller-cards">
          <div class="qt-storyteller-card" [qtEl]="slot === 'card' && el" qtElPlain="qt-storyteller-card-selected">
            <div class="qt-storyteller-card-head">
              <span class="qt-storyteller-card-order">1</span>
              <span class="qt-storyteller-card-name">Miss Specimen</span>
            </div>
            <div class="qt-storyteller-plan">Means to say something invented.</div>
          </div>
        </div>
      </section>
    </ng-template>

    <ng-template #formatting let-slot="slot" let-el="el">
      <div class="qt-formatting-toolbar" [qtEl]="slot === 'toolbar' && el" role="toolbar" aria-label="Specimen formatting">
        <div class="qt-formatting-toolbar-section">
          <button type="button" class="qt-formatting-button" [qtEl]="slot === 'button' && el" aria-label="Bold (a specimen)"><strong>B</strong></button>
          <button type="button" class="qt-formatting-button" aria-label="Italic (a specimen)"><em>I</em></button>
        </div>
      </div>
    </ng-template>

    <ng-template #typeahead let-slot="slot" let-el="el">
      <div class="qt-typeahead-menu" [qtEl]="slot === 'menu' && el" role="listbox" aria-label="Specimen mentions" style="position: relative; max-width: 16rem">
        <div class="qt-typeahead-option" [qtEl]="slot === 'option' && el" qtElPlain="qt-typeahead-option-active" role="option" aria-selected="true">
          <span class="qt-typeahead-option-label">Miss Specimen</span>
        </div>
        <div class="qt-typeahead-option" role="option" aria-selected="false">
          <span class="qt-typeahead-option-label">Mr Example</span>
        </div>
      </div>
    </ng-template>

    <ng-template #docPane let-slot="slot" let-el="el">
      <div class="qt-doc-pane" [qtEl]="slot === 'pane' && el" style="min-height: 8rem">
        <div class="qt-doc-header" [qtEl]="slot === 'header' && el">
          <span class="qt-doc-title">specimen-notes.md</span>
        </div>
        <div class="p-3"><p>A document invented for the gallery.</p></div>
      </div>
    </ng-template>

    <ng-template qtSpecimen="qt-chat-message-row" let-el>
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ slot: 'row', el: el, side: el['data-role'] === 'user' ? 'user' : 'assistant' }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-message-row-user" let-el>
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ slot: 'row', el: el, side: 'user' }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-message-row-assistant" let-el>
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ slot: 'row', el: el, side: 'assistant' }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-message-row-courier">
      <ng-template #body><div class="chat-message qt-chat-message-assistant"><p>Copy this prompt to another app and paste the answer back. (Invented.)</p></div></ng-template>
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ body: body, courier: true }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-established-fact-row" let-el>
      <div class="qt-chat-message-row qt-chat-established-fact-row" [qtEl]="el" data-role="staff">
        <div class="qt-chat-message-body">
          <div class="chat-message qt-chat-message-assistant qt-chat-established-fact-band"><p>It is, and always was, raining. (Invented.)</p></div>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-chat-message-row-tool" let-el>
      <div data-role="tool" class="qt-chat-message-row-tool" [qtEl]="el"><ng-container [ngTemplateOutlet]="toolCall" /></div>
    </ng-template>
    <ng-template qtSpecimen="qt-chat-desktop-avatar" let-el>
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ slot: 'avatar', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-avatar-carried" let-el>
      <div class="qt-chat-desktop-avatar">
        <ul class="qt-chat-avatar-carried" [qtEl]="el" aria-label="Carrying" style="display: flex; gap: 0.25rem">
          <li class="qt-badge qt-badge-outline">A specimen umbrella</li>
        </ul>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-chat-message-body" let-el>
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ slot: 'body', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-message-user" let-el>
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ slot: 'bubble', el: el, side: 'user' }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-message-assistant" let-el>
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ slot: 'bubble', el: el, side: 'assistant' }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-message-streaming" let-el>
      <ng-template #body>
        <div class="qt-chat-message-streaming" [qtEl]="el" style="padding: 0.75rem 1rem; border-radius: 0.5rem">
          <p>A sentence still being written <qt-quill-animation size="sm" class="inline-block ml-2 qt-text-secondary" [label]="null" /></p>
        </div>
      </ng-template>
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ body: body }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-whisper-label" let-el>
      <ng-template #body>
        <div class="chat-message qt-chat-message-assistant qt-chat-message-whisper">
          <div class="qt-chat-whisper-label" [qtEl]="el">whispered to Mr Example</div>
          <p>{{ PROSE }}</p>
        </div>
      </ng-template>
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ body: body }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-silent-label" let-el>
      <ng-template #body>
        <div class="chat-message qt-chat-message-assistant qt-chat-message-silent">
          <div class="qt-chat-silent-label" [qtEl]="el">silent</div>
          <p>{{ PROSE }}</p>
        </div>
      </ng-template>
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ body: body }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-message-established-fact" let-el>
      <ng-template #body>
        <div class="chat-message qt-chat-message-user">
          <div class="qt-chat-message-established-fact" [qtEl]="el">Established fact</div>
          <p>The clock in the hall has stopped. (Invented.)</p>
        </div>
      </ng-template>
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ side: 'user', body: body }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-established-fact-band" let-el>
      <div class="qt-chat-message-row qt-chat-established-fact-row" data-role="staff">
        <div class="qt-chat-message-body">
          <div class="chat-message qt-chat-message-assistant qt-chat-established-fact-band" [qtEl]="el"><p>It is, and always was, raining. (Invented.)</p></div>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-chat-system-bar" let-el>
      <div class="qt-chat-message-row qt-chat-message-row-assistant" data-role="staff" data-staff="lantern">
        <div class="qt-chat-message-body">
          <button type="button" class="qt-chat-system-bar" [qtEl]="el">
            <qt-icon name="sparkles" class="w-4 h-4" />
            <span>The Lantern hung a specimen backdrop</span>
          </button>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-chat-announcement-group" let-el>
      <div class="qt-chat-announcement-group" [qtEl]="el">
        <span class="qt-chat-announcement-chip-wrap"><ng-container [ngTemplateOutlet]="chip" /></span>
        <span class="qt-chat-announcement-chip-wrap"><ng-container [ngTemplateOutlet]="chip" [ngTemplateOutletContext]="{ staff: 'aurora' }" /></span>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-chat-announcement-chip" let-el>
      <div class="qt-chat-announcement-group">
        <span class="qt-chat-announcement-chip-wrap"><ng-container [ngTemplateOutlet]="chip" [ngTemplateOutletContext]="{ el: el }" /></span>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-call-board-header" let-el>
      <ng-container [ngTemplateOutlet]="callBoard" [ngTemplateOutletContext]="{ slot: 'header', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-call-board-stack" let-el>
      <ng-container [ngTemplateOutlet]="callBoard" [ngTemplateOutletContext]="{ slot: 'stack', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-call-board-entry" let-el>
      <ng-container [ngTemplateOutlet]="callBoard" [ngTemplateOutletContext]="{ slot: 'entry', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-call-board-entry-header" let-el>
      <ng-container [ngTemplateOutlet]="callBoard" [ngTemplateOutletContext]="{ slot: 'entryHeader', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-call-board-more" let-el>
      <ng-container [ngTemplateOutlet]="callBoard" [ngTemplateOutletContext]="{ slot: 'more', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-call-board-pip" note="The Call Board folded: a count beside each message that has announcements." let-el>
      <ng-container [ngTemplateOutlet]="callBoard" [ngTemplateOutletContext]="{ slot: 'pip', el: el, collapsed: true }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-message-action-bar" note="In the app it shows on hover over the message." let-el>
      <div class="qt-chat-message-row qt-chat-message-row-assistant" data-role="assistant">
        <div class="qt-chat-message-body">
          <div class="chat-message qt-chat-message-assistant"><p>{{ PROSE }}</p></div>
          <ng-container [ngTemplateOutlet]="actionBar" [ngTemplateOutletContext]="{ el: el }" />
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-chat-message-tools" let-el>
      <ng-template #body>
        <div class="chat-message qt-chat-message-assistant">
          <div class="qt-chat-message-tools" [qtEl]="el">
            <details open>
              <summary class="qt-text-small">One tool call</summary>
              <div class="qt-chat-tool-embedded"><ng-container [ngTemplateOutlet]="toolCall" /></div>
            </details>
          </div>
          <p>{{ PROSE }}</p>
        </div>
      </ng-template>
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ body: body }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-pending-tools" let-el>
      <div class="qt-chat-message-row qt-chat-message-row-assistant" data-role="tool">
        <div class="qt-chat-message-body">
          <details class="qt-chat-pending-tools" [qtEl]="el" open>
            <summary class="qt-text-small">Calling one tool…</summary>
            <ng-container [ngTemplateOutlet]="toolCall" [ngTemplateOutletContext]="{ tool: 'wardrobe_wear' }" />
          </details>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-chat-tool-call" let-el>
      <div class="qt-chat-message-row-tool" data-role="tool"><ng-container [ngTemplateOutlet]="toolCall" [ngTemplateOutletContext]="{ el: el }" /></div>
    </ng-template>
    <ng-template qtSpecimen="qt-chat-tool-embedded" let-el>
      <div class="qt-chat-message-tools">
        <div class="qt-chat-tool-embedded" [qtEl]="el"><ng-container [ngTemplateOutlet]="toolCall" /></div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-chat-composer" let-el>
      <ng-container [ngTemplateOutlet]="composer" [ngTemplateOutletContext]="{ slot: 'composer', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-composer-input" let-el>
      <ng-container [ngTemplateOutlet]="composer" [ngTemplateOutletContext]="{ slot: 'input', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-composer-send" let-el>
      <ng-container [ngTemplateOutlet]="composer" [ngTemplateOutletContext]="{ slot: 'send', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-toolbar" let-el>
      <div class="qt-chat-toolbar" [qtEl]="el" role="toolbar" aria-label="Specimen Salon toolbar">
        <button type="button" class="qt-chat-toolbar-button" aria-label="Attach (a specimen)"><qt-icon name="paperclip" class="w-4 h-4" /></button>
        <button type="button" class="qt-chat-toolbar-button qt-chat-toolbar-button-active" aria-label="Document mode (a specimen)"><qt-icon name="file" class="w-4 h-4" /></button>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-chat-toolbar-button" let-el>
      <div class="qt-chat-toolbar" role="toolbar" aria-label="Specimen Salon toolbar">
        <button type="button" class="qt-chat-toolbar-button" [qtEl]="el" aria-label="A toolbar button (a specimen)"><qt-icon name="paperclip" class="w-4 h-4" /></button>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-participant-card" let-el>
      <ng-container [ngTemplateOutlet]="participant" [ngTemplateOutletContext]="{ slot: 'card', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-participant-turn-dot" let-el>
      <ng-container [ngTemplateOutlet]="participant" [ngTemplateOutletContext]="{ slot: 'dot', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-participant-card-name" let-el>
      <ng-container [ngTemplateOutlet]="participant" [ngTemplateOutletContext]="{ slot: 'name', el: el }" />
    </ng-template>

    <!-- Added in Spec I -->
    <ng-template qtSpecimen="qt-chat-layout" note="Drawn small: in the app it fills the pane." let-el>
      <div class="qt-chat-layout" [qtEl]="el" style="display: flex; min-height: 14rem">
        <div class="qt-chat-main" style="flex: 1; min-width: 0">
          <div class="qt-chat-messages-list"><ng-container [ngTemplateOutlet]="row" /></div>
          <ng-container [ngTemplateOutlet]="composer" />
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-chat-messages-list" let-el>
      <div class="qt-chat-messages">
        <div class="qt-chat-messages-list" [qtEl]="el">
          <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ side: 'user' }" />
          <ng-container [ngTemplateOutlet]="row" />
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-chat-message-content" let-el>
      <ng-template #body>
        <div class="chat-message qt-chat-message-assistant">
          <div class="qt-chat-message-content" [qtEl]="el"><p>{{ PROSE }}</p></div>
        </div>
      </ng-template>
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ body: body }" />
    </ng-template>

    <!-- A run of roleplay text, after a line of narration. -->
    <ng-template qtSpecimen="qt-chat-dialogue" let-el>
      <ng-template #run><span class="qt-chat-dialogue" [qtEl]="el">“Nothing happened,” she said.</span></ng-template>
      <ng-container [ngTemplateOutlet]="roleplay" [ngTemplateOutletContext]="{ run: run, narrated: true }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-narration" let-el>
      <ng-template #run><span class="qt-chat-narration" [qtEl]="el">The clock went on not ticking.</span></ng-template>
      <ng-container [ngTemplateOutlet]="roleplay" [ngTemplateOutletContext]="{ run: run, narrated: false }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-ooc" let-el>
      <ng-template #run><span class="qt-chat-ooc" [qtEl]="el">((an aside, out of character))</span></ng-template>
      <ng-container [ngTemplateOutlet]="roleplay" [ngTemplateOutletContext]="{ run: run, narrated: true }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-inner-monologue" let-el>
      <ng-template #run><span class="qt-chat-inner-monologue" [qtEl]="el">Did anything happen?</span></ng-template>
      <ng-container [ngTemplateOutlet]="roleplay" [ngTemplateOutletContext]="{ run: run, narrated: true }" />
    </ng-template>
    <ng-template #roleplay let-run="run" let-narrated="narrated">
      <ng-template #body>
        <div class="chat-message qt-chat-message-assistant">
          <div class="qt-chat-message-content">
            <p>@if (narrated) {<span class="qt-chat-narration">She set down the specimen cup.</span>&ngsp;}<ng-container [ngTemplateOutlet]="run" /></p>
          </div>
        </div>
      </ng-template>
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ body: body }" />
    </ng-template>
    <ng-template qtSpecimen="qt-roleplay-emphasis" let-el>
      <ng-template #body>
        <div class="chat-message qt-chat-message-assistant">
          <div class="qt-chat-message-content">
            <p><span class="qt-chat-dialogue">“I said I would <span class="qt-roleplay-emphasis" [qtEl]="el">try</span>,” she said.</span>&ngsp;<span class="qt-rp-italic">Aboard the <span class="qt-roleplay-emphasis">Specimen</span>, nothing stirred.</span></p>
          </div>
        </div>
      </ng-template>
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ body: body }" />
    </ng-template>
    <ng-template qtSpecimen="qt-roleplay-quiet" let-el>
      <ng-template #body>
        <div class="chat-message qt-chat-message-assistant">
          <div class="qt-chat-message-content">
            <p><span class="qt-roleplay-quiet" [qtEl]="el">She set down the specimen cup.</span>&ngsp;<span class="qt-chat-dialogue">“Nothing happened,” she said.</span></p>
          </div>
        </div>
      </ng-template>
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ body: body }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-composer-actions" let-el>
      <ng-container [ngTemplateOutlet]="composer" [ngTemplateOutletContext]="{ slot: 'actions', el: el }" />
    </ng-template>
    <!-- Inside a chat layout held under 640 pixels, so the container query that draws the button applies here too. -->
    <ng-template qtSpecimen="qt-narrow-composer-tools-button" note="Drawn only in a chat narrower than 640 pixels (a phone, or a narrow pane of a split)." let-el>
      <div class="qt-chat-layout" style="max-width: 22rem">
        <div class="qt-chat-composer" style="width: 100%">
          <div class="qt-chat-composer-inner">
            <button type="button" class="qt-narrow-composer-tools-button" [qtEl]="el" aria-label="Tools (a specimen)">
              <qt-icon name="wrench" class="w-5 h-5" />
            </button>
            <div class="qt-chat-composer-input" style="flex: 1; min-height: 2.5rem">Something the specimen meant to say…</div>
          </div>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-narrow-composer-tools-sheet" note="Opened by the Tools button in a narrow chat, at the foot of the window." let-el>
      <div class="qt-dialog qt-narrow-composer-tools-sheet" [qtEl]="el" role="dialog" aria-label="A specimen Tools sheet" style="max-width: 28rem; width: 100%">
        <div class="qt-dialog-header">
          <p class="qt-dialog-title">Tools</p>
        </div>
        <div class="qt-dialog-body qt-dialog-body-default">
          <div class="qt-composer-gutter-tools">
            <button type="button" class="qt-composer-gutter-button" aria-label="Insert announcement (a specimen)"><qt-icon name="megaphone" class="w-5 h-5" /></button>
            <button type="button" class="qt-composer-gutter-button" aria-label="Post a letter (a specimen)"><qt-icon name="mail" class="w-5 h-5" /></button>
            <button type="button" class="qt-composer-gutter-button" aria-label="Attach file (a specimen)"><qt-icon name="paperclip" class="w-5 h-5" /></button>
            <button type="button" class="qt-composer-gutter-button" aria-label="Roll the dice (a specimen)"><qt-icon name="dice" class="w-5 h-5" /></button>
          </div>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-chat-stop-button" let-el>
      <div class="qt-chat-composer-actions">
        <button type="button" class="qt-chat-composer-send qt-chat-stop-button" [qtEl]="el" aria-label="Stop (a specimen; it stops nothing)">
          <qt-icon name="stop-sign" class="w-5 h-5" />
        </button>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-chat-attachment-chip" let-el>
      <div class="qt-chat-composer">
        <div class="qt-chat-attachment-list">
          <div class="qt-chat-attachment-chip" [qtEl]="el">
            <span class="qt-chat-attachment-chip-icon"><qt-icon name="file" class="w-4 h-4" /></span>
            <span class="qt-text-xs">specimen-notes.txt</span>
            <button type="button" class="qt-chat-attachment-chip-remove" aria-label="Remove the specimen file"><qt-icon name="close" class="w-3 h-3" /></button>
          </div>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-chat-attachment-image" let-el>
      <ng-template #body>
        <div class="chat-message qt-chat-message-assistant">
          <p>A picture, invented for the gallery:</p>
          <span class="qt-chat-attachment-image block w-20 h-20" [qtEl]="el" role="img" aria-label="A specimen picture" style="background: linear-gradient(135deg, var(--color-primary), var(--color-accent))"></span>
        </div>
      </ng-template>
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ body: body }" />
    </ng-template>
    <ng-template qtSpecimen="qt-chat-thinking" let-el>
      <div class="qt-chat-thinking" [qtEl]="el">
        <details class="qt-chat-thinking-details" open>
          <summary class="qt-chat-thinking-summary">
            <span class="qt-chat-thinking-label">Reasoning</span>
          </summary>
          <div class="qt-chat-thinking-body">
            <p>First the specimen considered nothing, then it considered it again.</p>
          </div>
        </details>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-chat-sidebar" let-el>
      <aside class="qt-chat-sidebar" [qtEl]="el" aria-label="Specimen participants" style="position: relative" [style.width]="wears(el, 'collapsed') ? '4rem' : '18rem'">
        <div class="qt-chat-sidebar-header"><span class="qt-chat-sidebar-heading">Participants</span></div>
        @if (wears(el, 'collapsed')) {
          <div class="qt-chat-sidebar-collapsed-avatars">
            <span class="qt-avatar-image inline-flex items-center justify-center w-8 h-8 rounded-full qt-bg-muted">M</span>
          </div>
        } @else {
          <ng-container [ngTemplateOutlet]="participant" />
        }
      </aside>
    </ng-template>
    <ng-template qtSpecimen="qt-courier-bubble" let-el>
      <ng-template #body>
        <div class="qt-courier-bubble" [qtEl]="el">
          <div class="qt-courier-bubble-header"><span class="qt-courier-bubble-title">Courier: a manual turn</span></div>
          <div class="qt-courier-bubble-prompt"><div class="qt-courier-bubble-prompt-body">Copy this invented prompt to another app.</div></div>
          <p class="qt-courier-bubble-hint">Then paste the answer below.</p>
          <textarea class="qt-courier-bubble-textarea" aria-label="The pasted answer (a specimen)" rows="2" readonly></textarea>
        </div>
      </ng-template>
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ body: body, courier: true }" />
    </ng-template>
    <ng-template qtSpecimen="qt-green-room" let-el>
      <div class="qt-card qt-green-room" [qtEl]="el">
        <div class="qt-green-room-header">
          <div class="qt-green-room-headline" role="status">
            <span class="qt-green-room-pulse" aria-hidden="true"></span>
            <span class="qt-green-room-title">The green room</span>
            <span class="qt-green-room-status">Setting the specimen stage…</span>
          </div>
        </div>
      </div>
    </ng-template>
    <ng-template qtSpecimen="qt-storyteller-board" let-el>
      <ng-container [ngTemplateOutlet]="storyteller" [ngTemplateOutletContext]="{ slot: 'board', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-storyteller-card" let-el>
      <ng-container [ngTemplateOutlet]="storyteller" [ngTemplateOutletContext]="{ slot: 'card', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-formatting-toolbar" let-el>
      <ng-container [ngTemplateOutlet]="formatting" [ngTemplateOutletContext]="{ slot: 'toolbar', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-formatting-button" let-el>
      <ng-container [ngTemplateOutlet]="formatting" [ngTemplateOutletContext]="{ slot: 'button', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-typeahead-menu" let-el>
      <ng-container [ngTemplateOutlet]="typeahead" [ngTemplateOutletContext]="{ slot: 'menu', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-typeahead-option" let-el>
      <ng-container [ngTemplateOutlet]="typeahead" [ngTemplateOutletContext]="{ slot: 'option', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-mention-chip" note="In the app a chip shows its card on hover." let-el>
      <ng-template #body>
        <div class="chat-message qt-chat-message-assistant">
          <p>Ask <span class="qt-mention-chip" [qtEl]="el">{{ wears(el, 'thing') ? 'the Specimen Lamp' : 'Mr Example' }}</span> about it.</p>
        </div>
      </ng-template>
      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ body: body }" />
    </ng-template>
    <ng-template qtSpecimen="qt-doc-pane" let-el>
      <ng-container [ngTemplateOutlet]="docPane" [ngTemplateOutletContext]="{ slot: 'pane', el: el }" />
    </ng-template>
    <ng-template qtSpecimen="qt-doc-header" let-el>
      <ng-container [ngTemplateOutlet]="docPane" [ngTemplateOutletContext]="{ slot: 'header', el: el }" />
    </ng-template>
  `,
})
export class SalonSpecimens extends SpecimenGroup {
  readonly specimens = viewChildren(SpecimenTemplate);

  protected readonly PROSE = 'A line of dialogue invented for the gallery, saying nothing to anyone.';

  /** Whether the instance wears a class state whose name holds `word`. */
  protected wears(el: HookElementProps, word: string): boolean {
    return el.className.includes(word);
  }
}
