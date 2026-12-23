import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';

import { NewChatStore } from './new-chat-store';

let nextId = 0;

/**
 * The New Chat dialog's mode card, directly below **Select Characters**: the
 * operator either chats as one or more of the selected characters (a tick
 * beside each one they play) or makes the chat an autonomous room and plays
 * nobody. Never both, never neither. The port of `ChatModeCard`
 * (`components/new-chat/ChatModeCard.tsx`).
 */
@Component({
  selector: 'qt-chat-mode-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    <fieldset
      class="new-chat-mode-card rounded-xl border qt-border-default qt-bg-card p-6"
      data-testid="new-chat-mode-card"
    >
      <legend class="sr-only">Your part in this chat</legend>
      <h2 class="mb-4 qt-section-title" aria-hidden="true">Your Part in the Proceedings</h2>

      <div class="space-y-4">
        <div>
          <label class="flex items-start gap-3 cursor-pointer">
            <input
              type="radio"
              [name]="groupName"
              value="chat-as"
              [checked]="!isAutonomous()"
              [disabled]="store.creating()"
              class="qt-radio mt-1"
              (change)="store.setAutonomousEnabled(false)"
            />
            <span>
              <span class="font-medium qt-text">Chat as…</span>
              <span class="block qt-text-xs qt-text-muted mt-1">
                Tick the characters you mean to play. The rest are voiced by the AI.
              </span>
            </span>
          </label>
          @if (!isAutonomous()) {
            <div class="mt-3 ml-7 space-y-2" role="group" aria-label="Characters you play">
              @for (sc of store.selectedCharacters(); track sc.character.id) {
                <label class="flex items-center gap-2 cursor-pointer">
                  <input
                    #tick
                    type="checkbox"
                    [checked]="sc.controlledBy === 'user'"
                    [disabled]="store.creating()"
                    class="qt-checkbox"
                    (change)="store.setSeatPlayed(sc.character.id, tick.checked)"
                  />
                  <span class="qt-text-small">{{ sc.character.name }}</span>
                </label>
              } @empty {
                <p class="qt-text-xs qt-text-muted" data-testid="new-chat-mode-empty-cast">
                  Choose your company above, then tick whoever you intend to play.
                </p>
              }
            </div>
          }
        </div>

        <div>
          <label class="flex items-start gap-3 cursor-pointer">
            <input
              type="radio"
              [name]="groupName"
              value="autonomous"
              [checked]="isAutonomous()"
              [disabled]="store.creating()"
              class="qt-radio mt-1"
              (change)="store.setAutonomousEnabled(true)"
            />
            <span>
              <span class="font-medium qt-text">Autonomous room</span>
              <span class="block qt-text-xs qt-text-muted mt-1">
                The cast carries on without you, on a schedule or when you start them, and pauses for nobody.
                <a href="/help/autonomous-rooms" class="underline hover:no-underline qt-text-primary">Learn more</a>.
              </span>
            </span>
          </label>
        </div>
      </div>
    </fieldset>
  `,
})
export class ChatModeCard {
  protected readonly store = inject(NewChatStore);
  protected readonly isAutonomous = computed(() => this.store.state().autonomous.enabled);
  protected readonly groupName = `qt-new-chat-mode-${++nextId}`;
}
