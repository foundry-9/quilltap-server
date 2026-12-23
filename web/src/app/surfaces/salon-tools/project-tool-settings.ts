import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import type { ToolListResponse } from '@/lib/api/contract/responses/tools';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';

import { toolSettingsDraft } from './tool-settings-draft';
import { ToolSettingsDialog } from './tool-settings-dialog';

/**
 * Which tools a new chat in a project starts with: the port of
 * `ProjectToolSettingsModal` (`components/tools/tool-settings/`). Mounted
 * while it is open; the project is read again when it is saved.
 */
@Component({
  selector: 'qt-project-tool-settings',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ToolSettingsDialog],
  host: { class: 'contents' },
  template: `
    <qt-tool-settings-dialog
      title="Default Tool Settings"
      savedWords="Default tool settings saved"
      footerNote="Configure which tools are enabled by default for new chats in this project. Existing chats are not affected."
      [tools]="list.data()?.tools ?? []"
      [loading]="list.isLoading()"
      [showAvailability]="false"
      [draft]="draft"
      [save]="save"
      (closed)="closed.emit()"
    />
  `,
})
export class ProjectToolSettings {
  readonly projectId = input.required<string>();
  readonly disabledTools = input<readonly string[]>([]);
  readonly disabledToolGroups = input<readonly string[]>([]);
  readonly closed = output<void>();

  private readonly queryClient = inject(QueryClient);
  protected readonly list = injectQuery(() => ({
    queryKey: queryKeys.tools.all,
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<ToolListResponse>('/api/v1/tools', { signal }),
  }));
  protected readonly draft = toolSettingsDraft(this.disabledTools, this.disabledToolGroups);

  protected readonly save = async (tools: string[], groups: string[]): Promise<void> => {
    await apiFetch(`/api/v1/projects/${this.projectId()}?action=update-tool-settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ defaultDisabledTools: tools, defaultDisabledToolGroups: groups }),
    });
    await this.queryClient.invalidateQueries({ queryKey: queryKeys.projects.detail(this.projectId()) });
  };
}
