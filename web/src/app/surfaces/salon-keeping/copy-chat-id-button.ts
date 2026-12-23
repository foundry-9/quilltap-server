import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import { copyToClipboard } from '../../ui/copy-to-clipboard';
import { Icon } from '../../ui/icon';

/**
 * Copies a conversation's id, for the CLI or a bug report: the port of
 * `CopyChatIdButton` in its palette dress, for the drawer's Organize section
 * (L4). The header's icon-only one is in `salon/chat-breadcrumb.ts`.
 */
@Component({
  selector: 'qt-copy-chat-id-button',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <button
      type="button"
      class="qt-tool-palette-button"
      title="Copy this conversation's ID ({{ chatId() }}) to the clipboard"
      (click)="clipboard.copy(chatId())"
    >
      <qt-icon [name]="clipboard.copied() ? 'check' : 'copy'" class="w-4 h-4" />
      <span>{{ clipboard.copied() ? 'ID Copied' : 'Copy ID' }}</span>
    </button>
  `,
})
export class CopyChatIdButton {
  readonly chatId = input.required<string>();
  protected readonly clipboard = copyToClipboard();
}
