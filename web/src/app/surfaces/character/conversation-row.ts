import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';

import type { ScriptoriumStatus } from '@/lib/scriptorium/status';

import { Icon } from '../../ui/icon';

/** A chat as `?action=chats` lists it, as far as a row reads one. */
export interface CharacterChat {
  id: string;
  title: string | null;
  summaryExcerpt?: string | null;
  tags?: Array<{ tag: { id: string; name: string } }>;
  scriptoriumStatus?: ScriptoriumStatus;
  _count?: { messages: number };
}

/**
 * One of a character's conversations, in a plain form: its name, how many
 * messages, where things stand, its place in the search index, and Delete.
 * React draws `ChatCard` here (`components/chat/ChatCard.tsx`), which is lane
 * L2's: when the Angular one lands it takes this row's place, and the outputs
 * have its names.
 */
@Component({
  selector: 'qt-conversation-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'block' },
  template: `
    @let one = chat();
    <div class="qt-entity-card flex items-center justify-between gap-4">
      <div class="min-w-0 flex-1">
        <h3 class="qt-card-title truncate"><a [href]="'/salon/' + one.id">{{ title() }}</a></h3>
        <p class="qt-text-small qt-text-secondary">{{ one._count?.messages ?? 0 }} messages</p>
        @if (one.summaryExcerpt; as excerpt) {
          <p class="qt-text-small qt-text-secondary line-clamp-1 mt-2">{{ excerpt }}</p>
        }
      </div>
      <div class="flex flex-shrink-0 items-center gap-1">
        <button type="button" class="qt-button-icon qt-button-ghost" [class]="indexClass()" [attr.aria-label]="indexWords()" [title]="indexWords()" (click)="renderPressed.emit(one.id)">
          <qt-icon name="file" class="w-4 h-4" />
        </button>
        <button type="button" class="qt-button-icon qt-button-ghost hover:qt-text-destructive" aria-label="Delete chat" title="Delete chat" (click)="deleted.emit(one.id)">
          <qt-icon name="trash" class="w-4 h-4" />
        </button>
      </div>
    </div>
  `,
})
export class ConversationRow {
  readonly chat = input.required<CharacterChat>();
  /** Names an untitled chat after the character. */
  readonly characterName = input.required<string>();
  /** Delete was pressed; carries the chat's id. */
  readonly deleted = output<string>();
  /** The search index was pressed: transcribe this chat again. */
  readonly renderPressed = output<string>();

  protected readonly title = computed(() => this.chat().title || `Chat with ${this.characterName()}`);
  private readonly status = computed(() => this.chat().scriptoriumStatus ?? 'none');
  protected readonly indexWords = computed(() => {
    switch (this.status()) {
      case 'embedded':
        return 'Search index: transcribed and indexed, every word findable — click to re-render';
      case 'rendered':
        return 'Search index: transcribed, the indexing still under way — click to re-render';
      default:
        return 'Search index: not yet transcribed — click to render and index';
    }
  });
  protected readonly indexClass = computed(() => {
    switch (this.status()) {
      case 'embedded':
        return 'qt-text-success';
      case 'rendered':
        return 'qt-text-warning';
      default:
        return 'qt-text-destructive';
    }
  });
}
