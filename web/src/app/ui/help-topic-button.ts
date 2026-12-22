import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';

import { Icon } from './icon';

/**
 * The door from a help button to the Help dialog. The dialog belongs to the
 * help chat (lane L31), which provides this class at the app's root once it is
 * ported; there is no default provider. Where nothing provides it (a spec, a
 * page with no help), `qt-help-topic-button` draws nothing, as React's button
 * does outside its help provider.
 */
export abstract class HelpTopics {
  /**
   * Open the Help dialog's Guide on one help page: the one way to open a
   * given help page from the app. `slug` is a file name in `help/` without
   * `.md`.
   */
  abstract openHelpTopic(slug: string): void;
}

/**
 * The small help icon beside a page heading or a settings card's toggle: the
 * port of `HelpTopicButton` (`components/help-chat/HelpTopicButton.tsx`). A
 * click opens the Help dialog's Guide on one help page, through
 * {@link HelpTopics.openHelpTopic}. With no {@link HelpTopics} provided it
 * draws nothing.
 *
 * It is a plain click target: no shortcut, and nothing global, so a copy in a
 * hidden workspace tab stays quiet.
 *
 * @example
 * <qt-help-topic-button slug="api-keys-settings" topic="API Keys" />
 */
@Component({
  selector: 'qt-help-topic-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    @if (help) {
      <button
        type="button"
        class="qt-button-icon qt-button-ghost flex-shrink-0"
        [attr.aria-label]="name()"
        [attr.title]="name()"
        (click)="help.openHelpTopic(slug())"
      >
        <qt-icon name="help" class="w-4 h-4" />
      </button>
    }
  `,
})
export class HelpTopicButton {
  /** Help page to open: a file name in `help/` without `.md`. */
  readonly slug = input.required<string>();
  /** What the help is about, for the accessible name "Help: <topic>". */
  readonly topic = input.required<string>();

  protected readonly help = inject(HelpTopics, { optional: true });
  protected readonly name = computed(() => `Help: ${this.topic()}`);
}
