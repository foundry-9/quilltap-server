import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, Directive, TemplateRef, contentChild, inject, input } from '@angular/core';

import type { ChatSettings } from '../../data/chat-settings';
import { ChatSettingsState } from './chat-settings-state';

/** What the loaded template is given: the row itself. */
export interface ChatSettingsLoadedContext {
  $implicit: ChatSettings;
}

/** Marks what a card draws once the row has loaded: `<ng-template qtChatSettingsLoaded let-settings>`. */
@Directive({ selector: 'ng-template[qtChatSettingsLoaded]' })
export class ChatSettingsLoaded {
  readonly template = inject<TemplateRef<ChatSettingsLoadedContext>>(TemplateRef);

  static ngTemplateContextGuard(_directive: ChatSettingsLoaded, _context: unknown): _context is ChatSettingsLoadedContext {
    return true;
  }
}

/**
 * The loading and failed branches every chat-settings-backed card shares: the
 * port of `WithChatSettings` (`components/settings/cards/with-chat-settings.tsx`).
 * The row and the profile lists come from the page's one
 * {@link ChatSettingsState}, so a card never fetches them itself; a card that
 * needs the profiles injects it.
 *
 * @example
 * <qt-with-chat-settings>
 *   <ng-template qtChatSettingsLoaded let-settings>
 *     <p>{{ settings.timezone }}</p>
 *   </ng-template>
 * </qt-with-chat-settings>
 */
@Component({
  selector: 'qt-with-chat-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet],
  host: { class: 'contents' },
  template: `
    @if (state.loading()) {
      <div class="qt-loading-state">
        <div class="qt-text-secondary">Loading settings...</div>
      </div>
    } @else if (state.settings(); as settings) {
      @if (state.profilesError(); as message) {
        <div role="alert" class="qt-alert-error mb-3">{{ message }}</div>
      }
      <ng-container [ngTemplateOutlet]="loaded().template" [ngTemplateOutletContext]="{ $implicit: settings }" />
    } @else {
      <div class="qt-alert-error">{{ failure() }}</div>
    }
  `,
})
export class WithChatSettings {
  /** What the card says when the row could not be read. */
  readonly failure = input('Failed to load settings');

  protected readonly state = inject(ChatSettingsState);
  protected readonly loaded = contentChild.required(ChatSettingsLoaded);
}
