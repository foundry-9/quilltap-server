import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import { injectChatGallery } from '../../data/chat-gallery';
import { Icon } from '../../ui/icon';
import { RoomControls } from '../salon/room-controls';
import { SalonDialogs } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { ChatUpkeep } from '../salon-keeping/chat-upkeep';
import { CopyChatIdButton } from '../salon-keeping/copy-chat-id-button';

/** The drawer's Organize: naming, moving, merging, exporting. The port of `OrganizeSection`. */
@Component({
  selector: 'qt-organize-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CopyChatIdButton, Icon],
  host: { class: 'qt-chat-sidebar-section qt-chat-sidebar-section-organize flex flex-col gap-2' },
  template: `
    @if (session.isAutonomousRoom()) {
      <button type="button" class="qt-tool-palette-button" title="Edit this enclave’s schedule, budget, and visibility" (click)="session.editingEnclave.set(true)">
        <qt-icon name="settings" class="w-4 h-4" />
        <span>Edit Enclave</span>
      </button>
    }
    <qt-copy-chat-id-button [chatId]="session.chatId()" />
    <button type="button" class="qt-tool-palette-button" title="Rename chat" (click)="dialogs.open('rename')">
      <qt-icon name="pencil" class="w-4 h-4" />
      <span>Rename</span>
    </button>
    <button type="button" class="qt-tool-palette-button" title="View/edit chat state" (click)="dialogs.open('state-editor')">
      <qt-icon name="database" class="w-4 h-4" />
      <span>State…</span>
    </button>
    <button
      type="button"
      class="qt-tool-palette-button"
      title="Continue this conversation in a new chat with a different scenario or project"
      (click)="controls.continueElsewhere()"
    >
      <qt-icon name="arrow-right" class="w-4 h-4" />
      <span>Continue Elsewhere</span>
    </button>
    @if (!session.isAutonomousRoom()) {
      <button type="button" class="qt-tool-palette-button" title="Merge another conversation's characters and summary into this one" (click)="dialogs.open('merge')">
        <qt-icon name="user-plus" class="w-4 h-4" />
        <span>Merge In…</span>
      </button>
    }
    <button type="button" class="qt-tool-palette-button" title="Discard the running summary and rebuild it from the start of the conversation" (click)="upkeep.rebuildSummary()">
      <qt-icon name="refresh" class="w-4 h-4" />
      <span>Rebuild Summary…</span>
    </button>
    <button type="button" class="qt-tool-palette-button" title="Export chat" (click)="upkeep.exportChat()">
      <qt-icon name="download" class="w-4 h-4" />
      <span>Export</span>
    </button>
    <button
      type="button"
      class="qt-tool-palette-button"
      title="Export the conversation as a readable Markdown transcript"
      (click)="upkeep.exportMarkdown()"
    >
      <qt-icon name="file" class="w-4 h-4" />
      <span>Export Markdown</span>
    </button>
    <!-- Always there, whatever the count: hidden at none, it was not found for months (bug 129). -->
    <button type="button" class="qt-tool-palette-button" title="Every image in this conversation" (click)="dialogs.open('gallery')">
      <qt-icon name="image" class="w-4 h-4" />
      <span>Gallery ({{ gallery.total() }})</span>
    </button>
  `,
})
export class OrganizeSection {
  protected readonly session = inject(SalonSession);
  protected readonly controls = inject(RoomControls);
  protected readonly dialogs = inject(SalonDialogs);
  protected readonly upkeep = inject(ChatUpkeep);
  protected readonly gallery = injectChatGallery(() => this.session.chatId());
}

/** The drawer's Edit Content: what rewrites the chat's lines and its memories. The port of `EditContentSection`. */
@Component({
  selector: 'qt-edit-content-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'qt-chat-sidebar-section qt-chat-sidebar-section-edit flex flex-col gap-2' },
  template: `
    <button type="button" class="qt-tool-palette-button" title="Search and replace in chat" (click)="dialogs.open('search-replace')">
      <qt-icon name="search" class="w-4 h-4" />
      <span>Replace</span>
    </button>
    <button type="button" class="qt-tool-palette-button" title="Bulk re-attribute messages between characters" (click)="dialogs.open('bulk-replace')">
      <qt-icon name="swap" class="w-4 h-4" />
      <span>Bulk Replace</span>
    </button>
    <button type="button" class="qt-tool-palette-button" title="Re-extract memories" (click)="upkeep.reextractMemories()">
      <qt-icon name="refresh" class="w-4 h-4" />
      <span>Re-extract Memories</span>
    </button>
    <button
      type="button"
      class="qt-tool-palette-button qt-tool-palette-button-danger"
      [disabled]="memories() === 0"
      [title]="memories() === 0 ? 'This chat has laid down no memories yet' : 'Delete chat memories'"
      (click)="upkeep.deleteMemories()"
    >
      <qt-icon name="trash" class="w-4 h-4" />
      <span>Delete Memories ({{ memories() }})</span>
    </button>
  `,
})
export class EditContentSection {
  protected readonly session = inject(SalonSession);
  protected readonly dialogs = inject(SalonDialogs);
  protected readonly upkeep = inject(ChatUpkeep);
  protected readonly memories = this.session.data.chatMemoryCount;
}
