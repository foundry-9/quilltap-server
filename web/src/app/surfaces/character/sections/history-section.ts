import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import { queryKeys } from '@/lib/query/keys';
import type { SearchReplaceResult } from '@/lib/search-replace/types';

import { Icon } from '../../../ui/icon';
import { Modal } from '../../../ui/modal';
import { MemoryList } from '../../salon-keeping/memory-list';
import { SearchReplaceModal } from '../../salon-keeping/search-replace-modal';
import { ConversationsTab } from '../conversations-tab';
import { CharacterLlmLogsSection } from '../llm-logs-section';
import { CharacterPageContext } from '../page-context';
import { RenameReplace } from '../rename-replace';
import { SECTION_CARD } from '../section-card';

/**
 * History, *What has happened to them?*: conversations and memories, each
 * shut until opened, the two tools that rewrite what has been said, and the
 * model logs. The port of `HistorySection`
 * (`app/aurora/[id]/sections/HistorySection.tsx`).
 */
@Component({
  selector: 'qt-character-history-section',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CharacterLlmLogsSection, ConversationsTab, Icon, MemoryList, Modal, RenameReplace, SECTION_CARD, SearchReplaceModal],
  host: { class: 'block space-y-6' },
  template: `
    @let name = page.name();
    <qt-section-card title="Conversations" anchor="conversations" collapsible [summary]="conversations()">
      <ng-template qtCardBody>
        <qt-character-conversations-tab [characterId]="page.characterId()" [characterName]="name" [refreshKey]="refreshKey()" />
      </ng-template>
    </qt-section-card>

    <qt-section-card title="Memories" anchor="memories" collapsible [summary]="memories()">
      <ng-template qtCardBody>
        <qt-memory-list [characterId]="page.characterId()" [refreshKey]="refreshKey()" />
      </ng-template>
    </qt-section-card>

    <qt-section-card
      title="Bulk edits"
      anchor="bulk-edits"
      description="The two tools that rewrite what has already been said. Each shows you every change before it makes one."
    >
      <div class="grid gap-3 sm:grid-cols-2">
        <button type="button" [class]="toolClass" [disabled]="page.readOnly()" (click)="replacing.set(true)">
          <qt-icon name="search" class="mt-0.5 h-5 w-5 flex-shrink-0" />
          <span>
            <span class="block qt-text-label">Search &amp; Replace</span>
            <span class="block qt-text-small">Find any text across {{ name }}’s chats and memories and replace it.</span>
          </span>
        </button>
        <button type="button" [class]="toolClass" [disabled]="page.readOnly()" (click)="renaming.set(true)">
          <qt-icon name="pencil" class="mt-0.5 h-5 w-5 flex-shrink-0" />
          <span>
            <span class="block qt-text-label">Rename / Replace</span>
            <span class="block qt-text-small">Give {{ name }} a new name everywhere — fields, memories and chats — with aliases replaced alongside.</span>
          </span>
        </button>
      </div>
    </qt-section-card>

    <div id="llm-logs" class="scroll-mt-48">
      <qt-character-llm-logs-section [characterId]="page.characterId()" />
    </div>

    @if (replacing()) {
      <qt-search-replace-modal
        [scope]="{ type: 'character', characterId: page.characterId() }"
        (finished)="onReplaced($event)"
        (closed)="replacing.set(false)"
      />
    }
    @if (renaming()) {
      <!-- Not guarded against a stray click: React's dialog is not either. -->
      <qt-modal [title]="'Rename / Replace — ' + name" maxWidth="3xl" [showCloseButton]="true" [dirty]="false" (closed)="renaming.set(false)">
        <qt-rename-replace [characterId]="page.characterId()" [characterName]="name" (renamed)="onRenamed()" />
      </qt-modal>
    }
  `,
})
export class HistorySection {
  protected readonly page = inject(CharacterPageContext);
  private readonly queryClient = inject(QueryClient);

  protected readonly toolClass =
    'flex items-start gap-3 border qt-border-default rounded-lg p-4 text-left transition hover:qt-bg-muted disabled:opacity-50';
  protected readonly refreshKey = signal(0);
  protected readonly renaming = signal(false);
  protected readonly replacing = signal(false);

  protected readonly conversations = computed(() => {
    const count = this.page.stats()?.conversations;
    return count === undefined ? undefined : `${count} ${count === 1 ? 'conversation' : 'conversations'}`;
  });
  protected readonly memories = computed(() => {
    const count = this.page.stats()?.memories;
    return count === undefined ? undefined : `${count} ${count === 1 ? 'memory' : 'memories'}`;
  });

  /** A replace that failed may have failed part way, so its lists are read again too. */
  protected onReplaced(result: SearchReplaceResult | null): void {
    if (!result || result.messagesUpdated > 0 || result.memoriesUpdated > 0) this.afterBulkEdit();
  }

  protected onRenamed(): void {
    void this.page.reload();
    this.afterBulkEdit();
  }

  /** The chats and memories were rewritten: read the lists and the counts again. */
  protected afterBulkEdit(): void {
    this.refreshKey.update((n) => n + 1);
    void this.queryClient.invalidateQueries({ queryKey: queryKeys.characters.stats(this.page.characterId()) });
  }
}
