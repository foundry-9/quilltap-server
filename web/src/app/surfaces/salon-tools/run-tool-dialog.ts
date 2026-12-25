import { ChangeDetectionStrategy, Component, DestroyRef, computed, effect, inject, linkedSignal, signal, untracked } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import type { AvailableTool, ToolListResponse } from '@/lib/api/contract/responses/tools';
import { jsonEqual } from '@/lib/query/draft';
import { apiErrorMessage, apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { toolFormFields, toolFormLabels } from '@/lib/tools/operator-form/fields';
import type { ToolFormChoices } from '@/lib/tools/operator-form/types';
import { CATEGORY_INFO, parameterSchema } from '@/lib/ui/salon/run-tool';
import { cleanArgs, runBuiltInTool } from '@/lib/ui/salon/run-tool-request';
import { buildArguments, isObjectValid, schemaDefaults } from '@/lib/ui/salon/run-tool-schema';

import { Autofocus } from '../../ui/autofocus';
import { ErrorAlert } from '../../ui/error-alert';
import { Icon } from '../../ui/icon';
import { Modal, ModalFooter } from '../../ui/modal';
import { Spinner } from '../../ui/spinner';
import { ToastService } from '../../ui/toast.service';
import { SalonDialogRef } from '../salon/salon-dialogs';
import { SalonSession } from '../salon/salon-session';
import { AgentRunLog } from './agent-run-log';
import { SchemaForm } from './schema-form';

const NO_CHOICES: ToolFormChoices = {};
const NOTHING_PENDING: ReadonlySet<string> = new Set();

/** The parameter a field path belongs to: `operations` of `operations[].item_id`. */
const topLevel = (path: string): string => path.split(/[[.]/)[0];

let nextRunToolId = 0;

/**
 * Run Tool: the operator runs one of the tools a character has. Opened by name
 * with `SalonDialogs.open('run-tool', { toolId })`: straight onto that tool's
 * form, or onto the list when there is no `toolId`.
 *
 * Where the house knows what a built-in tool's field may be, the server
 * resolves the list for the character the tool runs as
 * (`?action=run-tool-choices`); another character asks again, and so does a
 * change to a field some list was made from.
 */
@Component({
  selector: 'qt-run-tool-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [AgentRunLog, Autofocus, ErrorAlert, Icon, Modal, ModalFooter, SchemaForm, Spinner],
  host: { class: 'contents' },
  template: `
    <qt-modal [title]="tool() ? 'Run Tool: ' + tool()!.name : 'Run Tool'" maxWidth="xl" [showCloseButton]="true" [dirty]="dirty()" (closed)="dialog.close()">
      <!-- An answerer or a researching custom tool runs a loop of its own: its work is shown while the run is out. -->
      @if (running()) {
        <qt-agent-run-log [scope]="session.chatId()" variant="header" />
      }
      @if (loading()) {
        <div class="qt-loading-state"><qt-spinner svgClass="h-6 w-6 qt-text-secondary" /></div>
      } @else if (tool(); as chosen) {
        <div class="space-y-4">
          <div class="text-sm qt-text-secondary">{{ chosen.description }}</div>

          @if (characters().length > 0) {
            <div class="border-t qt-border pt-3">
              <label [attr.for]="id + '-character'" class="block text-sm font-medium qt-text mb-1">Run as character</label>
              <p class="text-xs qt-text-secondary mb-1.5">
                The tool acts for this character: the lists below are theirs — their own objects, wardrobe, letters and reach.
              </p>
              <select #character [id]="id + '-character'" class="qt-input w-full text-sm" (change)="runAs(character.value)">
                @for (one of characters(); track one.seat) {
                  <option [value]="one.id" [selected]="one.id === characterId()">{{ one.name }}</option>
                }
              </select>
            </div>
          }

          <div class="border-t qt-border pt-3">
            <label class="flex items-start gap-2 cursor-pointer">
              <input #whisper type="checkbox" class="mt-0.5" [checked]="isPrivate()" (change)="isPrivate.set(whisper.checked)" />
              <div class="flex-1">
                <div class="text-sm font-medium qt-text">Private (whisper)</div>
                <div class="text-xs qt-text-secondary">
                  Excluded from every character's context — the run stays between you and Prospero, and remains in your own view of the salon.
                </div>
              </div>
            </label>
          </div>

          @if (schema(); as parameters) {
            <div class="border-t qt-border pt-3" [attr.aria-busy]="pending().size > 0">
              <h4 class="text-sm font-medium qt-text mb-3">Parameters</h4>
              <qt-schema-form
                [schema]="parameters"
                [values]="values()"
                [choices]="choices()"
                [pending]="pending()"
                [labels]="labels()"
                (changed)="values.set($event)"
              />
            </div>
            <details class="border-t qt-border pt-3">
              <summary class="text-xs qt-text-secondary cursor-pointer select-none">Arguments preview {{ valid() ? '(valid)' : '(incomplete)' }}</summary>
              <pre class="mt-2 text-xs qt-bg-muted p-2 rounded overflow-x-auto font-mono max-h-32">{{ preview() }}</pre>
            </details>
          } @else {
            <p class="text-sm qt-text-secondary italic">This tool requires no parameters.</p>
          }
        </div>
      } @else {
        <div class="space-y-3">
          <div class="relative">
            <qt-icon name="search" class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 qt-text-secondary" />
            <input
              #term
              type="text"
              aria-label="Search tools"
              placeholder="Search tools..."
              class="qt-input w-full pl-9 text-sm"
              qtAutofocus
              [value]="search()"
              (input)="search.set(term.value)"
            />
          </div>
          @for (group of groups(); track group.category) {
            <div>
              <div class="text-xs font-semibold qt-text-secondary uppercase tracking-wide mb-1.5 flex items-center gap-1.5">
                <span>{{ group.icon }}</span>
                <span>{{ group.label }}</span>
              </div>
              <div class="space-y-1">
                @for (one of group.tools; track one.id) {
                  <button
                    type="button"
                    class="w-full text-left px-3 py-2 rounded-md text-sm transition-colors qt-bg-surface"
                    [class]="one.available === false ? 'opacity-50 cursor-not-allowed' : 'hover:qt-bg-surface-hover cursor-pointer'"
                    [disabled]="one.available === false"
                    [attr.title]="one.available === false ? one.unavailableReason : one.description"
                    (click)="choose(one)"
                  >
                    <div class="font-medium qt-text">{{ one.name }}</div>
                    <div class="text-xs qt-text-secondary mt-0.5">
                      @if (one.available === false) {
                        <span class="qt-text-warning">{{ one.unavailableReason }}</span>
                      } @else {
                        {{ one.description }}
                      }
                    </div>
                    @if (one.source === 'plugin') {
                      <span class="inline-block mt-1 text-[10px] px-1.5 py-0.5 rounded qt-bg-muted qt-text-secondary">plugin{{ one.pluginName ? ': ' + one.pluginName : '' }}</span>
                    }
                  </button>
                }
              </div>
            </div>
          } @empty {
            @if (unread(); as reason) {
              <qt-error-alert [message]="reason" retryable (retried)="load()" />
            } @else {
              <p class="text-sm qt-text-secondary text-center py-4">{{ search() ? 'No tools match your search.' : 'No tools available.' }}</p>
            }
          }
        </div>
      }

      <ng-container qtModalFooter>
        @if (tool()) {
          <div class="flex justify-between items-center w-full">
            <button type="button" class="qt-button qt-button-secondary" [disabled]="running()" (click)="back()">Back</button>
            <div class="flex gap-2">
              <button type="button" class="qt-button qt-button-secondary" [disabled]="running()" (click)="dialog.close()">Cancel</button>
              <button type="button" class="qt-button qt-button-primary" [disabled]="running() || !valid()" (click)="run()">
                @if (running()) {
                  <span class="flex items-center gap-2"><qt-spinner svgClass="h-4 w-4" />Running...</span>
                } @else {
                  Run Tool
                }
              </button>
            </div>
          </div>
        } @else {
          <div class="flex justify-end">
            <button type="button" class="qt-button qt-button-secondary" (click)="dialog.close()">Cancel</button>
          </div>
        }
      </ng-container>
    </qt-modal>
  `,
})
export class RunToolDialog {
  protected readonly session = inject(SalonSession);
  protected readonly dialog = inject<SalonDialogRef<{ toolId?: string | null } | undefined>>(SalonDialogRef);
  private readonly toasts = inject(ToastService);
  private readonly queryClient = inject(QueryClient);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly id = `qt-run-tool-${++nextRunToolId}`;
  protected readonly loading = signal(true);
  private readonly tools = signal<readonly AvailableTool[]>([]);
  /** Why the list could not be read, when it could not. */
  protected readonly unread = signal<string | null>(null);
  protected readonly search = signal('');
  protected readonly tool = signal<AvailableTool | null>(null);
  protected readonly values = signal<Record<string, unknown>>({});
  protected readonly isPrivate = signal(false);
  protected readonly running = signal(false);

  protected readonly characters = computed(() =>
    (this.session.chat()?.participants ?? [])
      .filter((p) => p.type === 'CHARACTER' && p.isActive && !p.removedAt)
      .map((p) => ({ seat: p.id, id: p.character?.id ?? '', name: p.character?.name || 'Unknown' })),
  );
  /** Whom the tool runs as: the first seated until one is chosen, and again if the chosen one leaves. */
  protected readonly characterId = linkedSignal<string[], string | null>({
    source: () => this.characters().flatMap((one) => (one.id ? [one.id] : [])),
    computation: (ids, previous) => (previous?.value && ids.includes(previous.value) ? previous.value : (ids[0] ?? null)),
  });

  protected readonly groups = computed(() => {
    const term = this.search().toLowerCase();
    const groups = new Map<string, AvailableTool[]>();
    for (const tool of this.tools()) {
      if (term && ![tool.name, tool.description, tool.id].some((words) => words.toLowerCase().includes(term))) continue;
      const category = tool.category || 'other';
      groups.set(category, [...(groups.get(category) ?? []), tool]);
    }
    return [...groups].map(([category, tools]) => ({
      category,
      tools,
      ...(CATEGORY_INFO[category] ?? { label: category.charAt(0).toUpperCase() + category.slice(1), icon: '⚙️' }),
    }));
  });

  protected readonly schema = computed(() => parameterSchema(this.tool()));
  protected readonly valid = computed(() => {
    const schema = this.schema();
    return !schema || isObjectValid(schema, this.values());
  });
  /** What a run would send. */
  private readonly args = computed(() => this.argumentsFor(this.values()));
  protected readonly preview = computed(() => JSON.stringify(this.args(), null, 2));
  protected readonly dirty = computed(() => {
    const schema = this.schema();
    return !!schema && !jsonEqual(this.args(), this.argumentsFor(schemaDefaults(schema)));
  });

  // --- the lists the house can offer -------------------------------------------------------

  /** The fields of this tool the house keeps a list for, among those it declares. */
  private readonly listed = computed(() => {
    const tool = this.tool();
    const schema = this.schema();
    if (!tool || !schema || tool.source !== 'built-in') return [];
    return Object.keys(toolFormFields(tool.id)).filter((path) => topLevel(path) in schema.properties);
  });
  protected readonly labels = computed(() => {
    const tool = this.tool();
    return tool?.source === 'built-in' ? toolFormLabels(tool.id) : undefined;
  });
  private readonly asked = computed(() => (this.listed().length > 0 ? (this.tool()?.id ?? null) : null));
  /** The parameters some list was made from: a change to one of them, and to no other, asks again. */
  private readonly dependsOn = signal<readonly string[]>([], { equal: jsonEqual });
  private readonly given = computed(() => {
    const values = this.values();
    const picked = Object.fromEntries(
      this.dependsOn().filter((key) => values[key] !== undefined && values[key] !== '').map((key) => [key, values[key]]),
    );
    return Object.keys(picked).length > 0 ? JSON.stringify(picked) : '';
  });
  private readonly lists = injectQuery(() => {
    const chatId = this.session.chatId();
    const tool = this.asked();
    const characterId = this.characterId();
    const args = this.given();
    return {
      queryKey: queryKeys.tools.choices(chatId, tool ?? '', characterId, args),
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const params = new URLSearchParams({ action: 'run-tool-choices', tool: tool ?? '' });
        if (characterId) params.set('characterId', characterId);
        if (args) params.set('args', args);
        const answer = await apiFetch<{ fields?: ToolFormChoices }>(`/api/v1/chats/${chatId}?${params.toString()}`, { signal });
        return answer?.fields ?? NO_CHOICES;
      },
      enabled: tool !== null,
      // The lists are of this moment (what is carried, what is open): an old answer is never used again.
      staleTime: 0,
      gcTime: 0,
      // The lists stay while a dependent one is read again, but never another tool's or character's.
      placeholderData: (previous: ToolFormChoices | undefined, query: { queryKey: readonly unknown[] } | undefined) =>
        query?.queryKey[3] === tool && query?.queryKey[4] === characterId ? previous : undefined,
    };
  });
  protected readonly choices = computed<ToolFormChoices>(() => (this.asked() ? (this.lists.data() ?? NO_CHOICES) : NO_CHOICES));
  protected readonly pending = computed(() => (this.asked() && this.lists.isLoading() ? new Set(this.listed()) : NOTHING_PENDING));

  constructor() {
    effect(() => {
      const parameters = new Set(Object.values(this.choices()).flatMap((list) => list.dependsOn ?? []));
      untracked(() => this.dependsOn.set([...parameters].sort()));
    });
    void this.load();
  }

  /** Read afresh at each opening, into the entry the composer's `/` menu reads. */
  protected async load(): Promise<void> {
    const chatId = this.session.chatId();
    this.loading.set(true);
    this.unread.set(null);
    try {
      const answer = await this.queryClient.fetchQuery({
        queryKey: queryKeys.tools.byChat(chatId),
        queryFn: ({ signal }) => apiFetch<ToolListResponse>(`/api/v1/tools?chatId=${chatId}&includeSchemas=true`, { signal }),
        staleTime: 0,
      });
      const tools = (answer.tools ?? []).filter((tool) => tool.userInvocable !== false);
      this.tools.set(tools);
      const wanted = this.dialog.payload?.toolId;
      if (!wanted) return;
      const tool = tools.find((one) => one.id === wanted);
      if (!tool) this.toasts.error(`No tool named "${wanted}" is available in this chat`);
      else if (tool.available === false) this.toasts.error(tool.unavailableReason || `"${tool.name}" is not available in this chat`);
      else this.choose(tool);
    } catch (error) {
      this.unread.set(`The list of tools could not be read. ${apiErrorMessage(error, '')}`.trim());
    } finally {
      this.loading.set(false);
    }
  }

  protected choose(tool: AvailableTool): void {
    const schema = parameterSchema(tool);
    this.values.set(schema ? schemaDefaults(schema) : {});
    this.tool.set(tool);
  }

  protected back(): void {
    this.tool.set(null);
    this.values.set({});
  }

  /** What was picked from the last character's lists is not this one's to use. */
  protected runAs(characterId: string): void {
    const listed = new Set(Object.keys(this.choices()).map(topLevel));
    this.characterId.set(characterId || null);
    if (listed.size > 0) {
      this.values.update((values) => Object.fromEntries(Object.entries(values).filter(([key]) => !listed.has(key))));
    }
  }

  protected async run(): Promise<void> {
    const tool = this.tool();
    if (!tool) return;
    this.running.set(true);
    try {
      await runBuiltInTool(this.session.chatId(), {
        toolName: tool.id,
        arguments: this.args(),
        characterId: this.characterId(),
        private: this.isPrivate(),
      });
      void this.session.data.fetchChat();
      // One closed meanwhile has nothing to close, and must not close the next.
      if (!this.destroyRef.destroyed) this.dialog.close();
    } catch (error) {
      this.toasts.error(apiErrorMessage(error, '') || 'Tool execution failed');
    } finally {
      this.running.set(false);
    }
  }

  private argumentsFor(values: Record<string, unknown>): Record<string, unknown> {
    const schema = this.schema();
    return schema ? buildArguments(schema, values) : cleanArgs(values);
  }
}
