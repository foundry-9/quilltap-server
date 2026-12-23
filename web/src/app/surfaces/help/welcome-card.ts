import { ChangeDetectionStrategy, Component, output } from '@angular/core';

import { Icon } from '../../ui/icon';

const LINKS = [
  { slug: 'startup-wizard', label: 'Getting Started with Quilltap' },
  { slug: 'setup-wizard', label: 'AI Stack Setup Wizard' },
  { slug: 'character-creation', label: 'Creating Characters' },
  { slug: 'chats', label: 'Chats Overview' },
];

/**
 * The Guide's greeting to someone with few chats yet: the port of
 * `HelpWelcomeCard` (`components/help-chat/HelpWelcomeCard.tsx`).
 */
@Component({
  selector: 'qt-help-welcome-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <div class="qt-help-welcome-card">
      <div class="qt-help-welcome-title">Welcome to Quilltap</div>
      <p class="qt-help-welcome-text">
        Ah, a fresh arrival! Splendid. Whether you've come to craft characters of uncommon depth or simply to see what all the fuss is about, these guides shall serve as your faithful valet through the proceedings.
      </p>
      <div class="qt-help-welcome-links">
        @for (link of links; track link.slug) {
          <button type="button" class="qt-help-welcome-link" (click)="chosen.emit(link.slug)">
            <qt-icon name="chevron-right" class="w-3.5 h-3.5 flex-shrink-0" />
            {{ link.label }}
          </button>
        }
      </div>
      <p class="qt-help-welcome-footer">Or browse the topics below, or switch to the <strong>Ask</strong> tab to chat with a help character.</p>
    </div>
  `,
})
export class HelpWelcomeCard {
  readonly chosen = output<string>();
  protected readonly links = LINKS;
}
