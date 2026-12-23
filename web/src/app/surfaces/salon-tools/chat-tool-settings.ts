import { ChangeDetectionStrategy, Component, computed, effect, inject } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import type { ToolListResponse } from '@/lib/api/contract/responses/tools';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { ToastService } from '../../ui/toast.service';
import { SalonDialogRef } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { toolSettingsDraft } from './tool-settings-draft';
import { ToolSettingsDialog } from './tool-settings-dialog';

/**
 * Which tools this chat offers its characters, opened by name:
 * `SalonDialogs.open('tool-settings')`. The port of `ChatToolSettingsModal`
 * (`components/chat/ChatToolSettingsModal.tsx`). A tool the last turn's model
 * had no room for says so.
 */
@Component({
  selector: 'qt-chat-tool-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ToolSettingsDialog],
  host: { class: 'contents' },
  template: `
    <qt-tool-settings-dialog
      title="LLM Tool Settings"
      savedWords="Tool settings saved"
      footerNote="Disabled tools will not be available to the AI for this chat. Changes take effect on the next message."
      [tools]="list.data()?.tools ?? []"
      [loading]="list.isLoading()"
      [draft]="draft"
      [save]="save"
      (closed)="dialog.close()"
    >
      @if (profileRefusesTools()) {
        <div class="qt-warning-box mb-4">
          <p class="qt-label">Tools disabled by connection profile</p>
          <p class="text-xs mt-1">
            The current connection profile has &ldquo;Allow tool use&rdquo; turned off. No tools will be sent to the LLM regardless of the settings below. To re-enable tools, edit the connection profile in The Forge.
          </p>
        </div>
      }
    </qt-tool-settings-dialog>
  `,
})
export class ChatToolSettings {
  private readonly session = inject(SalonSession);
  private readonly toasts = inject(ToastService);
  protected readonly dialog = inject(SalonDialogRef);

  protected readonly list = injectQuery(() => {
    const chatId = this.session.chatId();
    return {
      queryKey: queryKeys.tools.availability(chatId),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<ToolListResponse>(`/api/v1/tools?chatId=${encodeURIComponent(chatId)}`, { signal }),
      // The "no room" marks are the last turn's, which may have just ended.
      staleTime: 0,
    };
  });
  protected readonly draft = toolSettingsDraft(
    () => this.session.chat()?.disabledTools ?? [],
    () => this.session.chat()?.disabledToolGroups ?? [],
  );
  protected readonly profileRefusesTools = computed(
    () =>
      this.session.chat()?.participants?.some((p) => p.controlledBy === 'llm' && p.connectionProfile?.allowToolUse === false) ?? false,
  );

  constructor() {
    effect(() => {
      if (this.list.error()) this.toasts.error('Failed to load available tools');
    });
  }

  protected readonly save = async (disabledTools: string[], disabledToolGroups: string[]): Promise<void> => {
    await apiFetch(`/api/v1/chats/${this.session.chatId()}?action=update-tool-settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ disabledTools, disabledToolGroups }),
    });
    this.session.data.chat.update((chat) => (chat ? { ...chat, disabledTools, disabledToolGroups } : chat));
  };
}
