import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, signal, untracked } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import type { SlashCustomToolRef } from '@/lib/editor/slash-command-host';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { coerceParamValues, initialParamValues, type ParameterFormValues } from '@/lib/ui/custom-tools/params-form';
import { toolKey, type CustomTool, type CustomToolsRosterResponse } from '@/lib/ui/custom-tools/run-dialog';
import type { CustomToolsTabPayload } from '@/lib/workspace/types';

import { CustomToolParamsForm } from '../../ui/custom-tool-params-form';
import { Icon } from '../../ui/icon';
import { Modal, ModalFooter } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';
import { WorkspaceService } from '../../workspace/workspace.service';
import { SalonDialogRef } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { AgentRunLog } from './agent-run-log';
import { customToolMemory } from './custom-tool-memory';
import { CustomToolPicker } from './custom-tool-picker';
import { ToolPresets } from './tool-presets';
import { ToolReferencePanel } from './tool-reference-panel';

const WOULD_NOT_RUN = 'The tool could not be run.';

/**
 * Pascal's table: the operator chooses a custom tool, sets it and runs it. The
 * port of `CustomToolRunDialog` (`components/chat/CustomToolRunDialog.tsx`),
 * opened by name with `SalonDialogs.open('custom-tool', { tool })`: onto that
 * tool's form, or onto the last one used.
 *
 * What was set on each tool is kept while the chat's tab is open
 * ({@link customToolMemory}), so closing the dialog loses nothing and asks
 * nothing.
 */
@Component({
  selector: 'qt-custom-tool-run-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgentRunLog, CustomToolParamsForm, CustomToolPicker, Icon, Modal, ModalFooter, ToolPresets, ToolReferencePanel],
  host: { class: 'contents' },
  template: `
    <qt-modal [title]="title()" maxWidth="2xl" [showCloseButton]="true" [dirty]="false" (closed)="dialog.close()">
      <!-- A tool that sets a researcher to work can be some minutes about it: what is being done is shown while the run is out. -->
      @if (running()) {
        <qt-agent-run-log [scope]="session.chatId()" variant="header" />
      }
      @if (tool(); as chosen) {
        <div class="space-y-5">
          <div class="flex items-start justify-between gap-4 px-1">
            <div class="min-w-0">
              @if (chosen.description) {
                <p class="text-sm qt-text-secondary">{{ chosen.description }}</p>
              }
              <p class="text-[10px] qt-text-secondary mt-1.5 font-mono break-all">{{ chosen.mountName }} · {{ chosen.definitionPath }}{{ chosen.characterLabel ? ' · as ' + chosen.characterLabel : '' }}</p>
            </div>
            @if (chosen.mountPointId) {
              <button
                type="button"
                class="qt-text-secondary hover:opacity-70 flex-shrink-0"
                title="Open on Pascal's Workbench"
                aria-label="Open on Pascal's Workbench"
                (click)="openWorkbench({ mountPointId: chosen.mountPointId, path: chosen.definitionPath })"
              >
                <qt-icon name="wrench" class="w-4 h-4" />
              </button>
            }
          </div>

          <section class="rounded-lg qt-border p-5">
            <h4 class="text-sm font-medium qt-text mb-4">{{ hasParameters() ? 'What you are setting' : 'Nothing to set' }}</h4>
            @if (hasParameters()) {
              <div class="flex flex-col gap-6">
                <qt-custom-tool-params-form
                  layout="stacked"
                  [parameters]="chosen.parameters"
                  [values]="values()"
                  [disabled]="running()"
                  [idPrefix]="'custom-tool-' + toolKey(chosen)"
                  (changed)="set($event.name, $event.value)"
                />
              </div>
            } @else {
              <p class="text-sm qt-text-secondary">This tool takes no parameters. There is nothing to do but spin.</p>
            }
          </section>

          @if (hasParameters() && chosen.asCharacterId) {
            <!-- One for each tool: a preset's name and its store are not carried to the next. -->
            @for (key of [toolKey(chosen)]; track key) {
              <qt-tool-presets
                [chatId]="session.chatId()"
                [tool]="chosen"
                [asCharacterId]="chosen.asCharacterId"
                [values]="values()"
                [disabled]="running()"
                (replaced)="replace($event)"
              />
            }
          }

          <section class="rounded-lg qt-border p-5">
            <label class="flex items-start gap-3 cursor-pointer">
              <input #privately type="checkbox" class="mt-1" [checked]="isPrivate()" [disabled]="running()" (change)="setPrivate(privately.checked)" />
              <span class="flex-1">
                <span class="block text-sm font-medium qt-text">Roll privately</span>
                <span class="block text-xs qt-text-secondary mt-1">
                  The outcome is whispered to you alone. No character sees it, and it stays out of every character&rsquo;s context.
                </span>
              </span>
            </label>
          </section>

          <qt-tool-reference-panel [tool]="chosen" />
        </div>
      } @else {
        <qt-custom-tool-picker
          [tools]="tools()"
          [failures]="roster.data()?.errors ?? []"
          [leftOff]="roster.data()?.droppedForCap ?? []"
          [loading]="roster.isLoading()"
          [error]="rosterError()"
          [search]="memory.search()"
          (searchChange)="memory.search.set($event)"
          (chosen)="choose($event)"
          (workbench)="openWorkbench($event)"
        />
      }

      <ng-container qtModalFooter>
        <div class="flex items-center justify-between w-full gap-2">
          @if (tool(); as chosen) {
            <button type="button" class="qt-button qt-button-secondary" [disabled]="running()" (click)="memory.chosen.set(null)">
              <qt-icon name="arrow-left" class="w-4 h-4 mr-1.5" />
              Choose another tool
            </button>
            <div class="flex gap-2">
              <button type="button" class="qt-button qt-button-secondary" [disabled]="running()" (click)="dialog.close()">Cancel</button>
              <button type="button" class="qt-button qt-button-primary" [disabled]="running()" (click)="run(chosen)">{{ running() ? 'Running…' : 'Run ' + chosen.title }}</button>
            </div>
          } @else {
            <button type="button" class="qt-button qt-button-secondary" (click)="openWorkbench({ create: true })">
              <qt-icon name="wrench" class="w-4 h-4 mr-1.5" />
              New contrivance&hellip;
            </button>
            <button type="button" class="qt-button qt-button-secondary" (click)="dialog.close()">Cancel</button>
          }
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class CustomToolRunDialog {
  protected readonly session = inject(SalonSession);
  protected readonly dialog = inject<SalonDialogRef<{ tool?: SlashCustomToolRef | null } | undefined>>(SalonDialogRef);
  private readonly workspace = inject(WorkspaceService);
  private readonly queryClient = inject(QueryClient);
  private readonly toasts = inject(ToastService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly memory = customToolMemory(this.session);
  protected readonly toolKey = toolKey;
  protected readonly running = signal(false);

  protected readonly roster = injectQuery(() => {
    const chatId = this.session.chatId();
    return {
      queryKey: queryKeys.customTools.byChat(chatId),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<CustomToolsRosterResponse>(`/api/v1/chats/${chatId}/custom-tools`, { signal }),
      // The definitions are in stores a person edits while the chat goes on.
      refetchOnMount: 'always' as const,
    };
  });
  protected readonly tools = computed(() => this.roster.data()?.tools ?? []);
  protected readonly rosterError = computed(() => {
    const error = this.roster.error();
    return error ? apiErrorMessage(error, WOULD_NOT_RUN) : null;
  });
  /** A tool remembered that is no longer dealt leaves the picker. */
  protected readonly tool = computed(() => this.tools().find((tool) => toolKey(tool) === this.memory.chosen()) ?? null);
  protected readonly title = computed(() => (this.tool() ? `Run ${this.tool()!.title}` : "Pascal's Table"));
  protected readonly hasParameters = computed(() => Object.keys(this.tool()?.parameters ?? {}).length > 0);
  protected readonly values = computed<ParameterFormValues>(() => {
    const tool = this.tool();
    return tool ? (this.memory.values()[toolKey(tool)] ?? initialParamValues(tool.parameters)) : {};
  });
  protected readonly isPrivate = computed(() => {
    const tool = this.tool();
    return !!tool && (this.memory.privately()[toolKey(tool)] ?? tool.defaultVisibility === 'whisper');
  });

  constructor() {
    // A tool asked for by name waits for the roster this opening reads, so one
    // added to a store a moment ago is found.
    let wanted = this.dialog.payload?.tool ?? null;
    effect(() => {
      if (!wanted || !this.roster.isSuccess() || this.roster.isFetching()) return;
      const { name, asCharacterId } = wanted;
      wanted = null;
      const named = this.tools().filter((tool) => tool.name === name);
      const match =
        named.find((tool) => (tool.asCharacterId ?? null) === (asCharacterId ?? null)) ?? (asCharacterId ? undefined : named[0]);
      untracked(() => {
        if (match) {
          this.choose(match);
        } else {
          this.memory.chosen.set(null);
          this.toasts.error(`No tool named "${name}" is on Pascal's table in this chat`);
        }
      });
    });
  }

  protected choose(tool: CustomTool): void {
    this.memory.chosen.set(toolKey(tool));
  }

  protected set(name: string, value: string | boolean): void {
    this.replace({ ...this.values(), [name]: value });
  }

  protected replace(values: ParameterFormValues): void {
    this.memory.values.update((all) => ({ ...all, [this.memory.chosen()!]: values }));
  }

  protected setPrivate(privately: boolean): void {
    this.memory.privately.update((all) => ({ ...all, [this.memory.chosen()!]: privately }));
  }

  protected openWorkbench(payload: CustomToolsTabPayload): void {
    this.dialog.close();
    this.workspace.openTab('custom-tools', payload);
  }

  protected async run(tool: CustomTool): Promise<void> {
    if (this.running()) return;
    const chatId = this.session.chatId();
    this.running.set(true);
    try {
      await apiFetch(`/api/v1/chats/${chatId}/custom-tools?action=run`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tool: tool.name,
          parameters: coerceParamValues(tool.parameters, this.values()),
          private: this.isPrivate(),
          asCharacterId: tool.asCharacterId,
        }),
      });
      this.toasts.success(`Pascal has settled ${tool.title}.`);
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.chats.detail(chatId) });
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.customTools.byChat(chatId) });
      void this.session.data.fetchChat();
      // One closed meanwhile has nothing to close, and must not close the next.
      if (!this.destroyRef.destroyed) this.dialog.close();
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, WOULD_NOT_RUN));
    } finally {
      this.running.set(false);
    }
  }
}
