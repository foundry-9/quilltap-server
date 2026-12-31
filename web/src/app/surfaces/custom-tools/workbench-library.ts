import { ChangeDetectionStrategy, Component, computed, inject, output, signal } from '@angular/core';
import { QueryClient, injectQuery } from '@tanstack/angular-query';

import { buildMountFileItemUrl } from '@/lib/files/mount-file-url';
import { MAX_ROSTER_SIZE } from '@/lib/pascal/custom-tool.types';
import type { CustomToolLibraryEntry, CustomToolLibraryResponse, MountAttachment } from '@/lib/pascal/workbench.types';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import {
  TIER_ADVISORY,
  attachmentBadgeClass,
  attachmentLabel,
  collidingToolNames,
  groupToolsByStore,
  searchLibraryErrors,
  searchLibraryTools,
  storesOverRoster,
} from '@/lib/ui/custom-tools/library';

import { DialogService } from '../../ui/dialog.service';
import { Icon } from '../../ui/icon';
import { PageTitle, PageTitleLeading } from '../../ui/page-title';
import { ToastService } from '../../ui/toast.service';
import { StoredFileDelete } from '../library/stored-file-delete';
import { workbenchError } from './workbench-words';

interface Badge {
  text: string;
  className: string;
  title?: string;
}

const counted = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`;
const attachmentBadges = (attachments: readonly MountAttachment[]): Badge[] =>
  attachments.map((attachment) => ({ text: attachmentLabel(attachment), className: attachmentBadgeClass(attachment.kind) }));

/** What a tool's badges say, in order. */
function badgesOf(tool: CustomToolLibraryEntry, places: number | undefined): Badge[] {
  const outline = 'qt-badge qt-badge-outline';
  const warning = 'qt-badge qt-badge-warning';
  const badges: Array<Badge | false> = [
    { text: tool.mountName, className: outline, title: tool.definitionPath },
    ...attachmentBadges(tool.attachments),
    tool.disabled && {
      text: 'disabled',
      className: 'qt-badge qt-badge-disabled',
      title: 'A tombstone: suppresses this name at this tier and every farther one',
    },
    !!tool.gate && {
      text: 'gated',
      className: warning,
      title:
        tool.gate === 'available'
          ? 'Only offered to a character whose metadata passes this tool’s “only show if” test'
          : 'Withheld from a character whose metadata passes this tool’s “do not show if” test',
    },
    tool.defaultVisibility === 'whisper' && {
      text: 'whisper',
      className: 'qt-badge qt-badge-secondary',
      title: 'Results whisper by default',
    },
    { text: tool.rollForm === 'inventory' ? 'object dice' : tool.rollForm, className: outline },
    !!tool.llm && { text: 'oracle', className: outline, title: 'Consults an LLM mid-run; outcomes may test its answer' },
    tool.triggerCount > 0 && {
      text: `✦ ${counted(tool.triggerCount, 'phrase')}`,
      className: outline,
      title: 'Listens for trigger phrases — said in a chat with the setting on, they run this tool',
    },
    tool.effect === 'write'
      ? {
          text: tool.effect,
          className: warning,
          title: 'Has side effects (state, wardrobe, inventory or the log): a write. Storyteller turns need an Act bid to run it.',
        }
      : {
          text: tool.effect,
          className: 'qt-badge qt-badge-info',
          title: 'No side effects — rolling and announcing only: a read. A Lookup bid may run it.',
        },
    tool.parameterCount > 0 && { text: counted(tool.parameterCount, 'param'), className: outline },
    { text: counted(tool.outcomeCount, 'outcome'), className: outline },
    places !== undefined && { text: `this name is defined in ${places} places`, className: warning, title: TIER_ADVISORY },
  ];
  return badges.filter((badge) => badge !== false);
}

/**
 * The Workbench's first page: every definition in every store that may be read, valid or
 * not.
 */
@Component({
  selector: 'qt-workbench-library',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, PageTitle, PageTitleLeading],
  host: { class: 'contents' },
  template: `
    <div class="h-full overflow-y-auto">
      <div class="max-w-4xl mx-auto p-4 space-y-4">
        <div class="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <qt-page-title kind="custom-tools" headingClass="qt-card-title flex items-center gap-2">
              <qt-icon qtPageTitleLeading name="wrench" class="w-5 h-5" />
            </qt-page-title>
            <p class="text-xs qt-text-secondary mt-1">Every contrivance on the premises, face up — whichever store it calls home.</p>
          </div>
          <button type="button" class="qt-button qt-button-primary" (click)="createAsked.emit()"><qt-icon name="plus" class="w-4 h-4" /> New contrivance</button>
        </div>

        <div class="flex items-center gap-3 flex-wrap">
          <input
            #term
            type="search"
            class="qt-input flex-1 min-w-48"
            [value]="search()"
            placeholder="Search by name, title, or description…"
            aria-label="Search custom tools"
            (input)="search.set(term.value)"
          />
          <label class="flex items-center gap-2 text-sm">
            <input #grouped type="checkbox" class="qt-checkbox" [checked]="groupByStore()" (change)="groupByStore.set(grouped.checked)" />
            Group by store
          </label>
        </div>

        @if (query.isLoading()) {
          <div class="text-sm qt-text-secondary py-8 text-center">Consulting Pascal’s ledger…</div>
        } @else if (query.error(); as error) {
          <div class="text-sm qt-text-destructive py-4">{{ wordsOf(error) }}</div>
        } @else if (tools().length === 0 && errors().length === 0) {
          <div class="qt-card p-6 text-center space-y-2">
            <p class="text-sm">The baize is bare — not a single contrivance on the table.</p>
            <p class="text-xs qt-text-secondary">
              A custom tool is a small JSON file in any document store’s <code>Tools/</code> folder. Build your first one here, and Pascal will deal it into every chat that can see its store.
            </p>
          </div>
        }

        @for (store of crowded(); track $index) {
          <div class="text-xs qt-text-secondary">
            {{ store.mountName }} holds {{ store.count }} tools — more than the {{ rosterSize }} a single chat’s roster seats; the surplus is left off the table at deal time.
          </div>
        }

        @for (group of groups(); track group.id) {
          <div [class]="group.name === null ? 'space-y-4' : 'space-y-2'">
            @if (group.name !== null) {
              <h2 class="text-sm font-medium mt-2">{{ group.name }}</h2>
            }
            @for (row of group.rows; track row.key) {
              <div class="qt-card p-3">
                <div class="flex items-start justify-between gap-3">
                  <button type="button" class="min-w-0 text-left flex-1" title="Open on the workbench" (click)="open(row.tool)">
                    <span class="flex items-center gap-1 text-sm font-medium">
                      <span class="truncate">{{ row.tool.title }}</span>
                      @if (row.tool.intervention) {
                        <qt-icon name="hand-raised" class="qt-intervention-mark w-3.5 h-3.5" title="Holds each roll for you" />
                      }
                    </span>
                    <span class="block text-xs font-mono qt-text-secondary truncate">{{ row.tool.name }}</span>
                    @if (row.tool.description) {
                      <span class="block text-xs qt-text-secondary mt-1 line-clamp-2">{{ row.tool.description }}</span>
                    }
                  </button>
                  <div class="flex items-center gap-1 flex-shrink-0">
                    <button type="button" class="qt-button qt-button-ghost qt-button-sm" title="Open on the workbench" aria-label="Open on the workbench" (click)="open(row.tool)">
                      <qt-icon name="pencil" class="w-4 h-4" />
                    </button>
                    <button type="button" class="qt-button qt-button-ghost qt-button-sm" title="Duplicate as a new contrivance" aria-label="Duplicate as a new contrivance" (click)="duplicate(row.tool)">
                      <qt-icon name="copy" class="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      class="qt-button qt-button-ghost qt-button-sm"
                      title="Delete the definition file"
                      aria-label="Delete the definition file"
                      [disabled]="deleting()"
                      (click)="remove(row.tool, row.tool.title)"
                    ><qt-icon name="trash" class="w-4 h-4" /></button>
                  </div>
                </div>
                <div class="flex flex-wrap items-center gap-1 mt-2">
                  @for (badge of row.badges; track $index) {
                    <span [class]="badge.className" [attr.title]="badge.title">{{ badge.text }}</span>
                  }
                  <a [href]="'/scriptorium/' + row.tool.mountPointId" class="text-xs qt-text-secondary underline ml-auto" title="Reveal this store in the Scriptorium">reveal in Scriptorium</a>
                </div>
              </div>
            }
          </div>
        }

        @if (broken().length > 0) {
          <div class="space-y-2">
            <h2 class="text-sm font-medium mt-4">Cards that would not read</h2>
            @for (row of broken(); track row.key) {
              <div class="qt-card p-3 border qt-input-error">
                <div class="flex items-start justify-between gap-3">
                  <button type="button" class="min-w-0 text-left flex-1" title="Open in repair mode" (click)="open(row.file)">
                    <span class="block text-sm font-mono break-all">{{ row.file.definitionPath }}</span>
                    <span class="block text-xs qt-text-destructive mt-1">{{ row.file.reason }}</span>
                  </button>
                  <div class="flex items-center gap-1 flex-shrink-0">
                    <button type="button" class="qt-button qt-button-warning qt-button-sm" (click)="open(row.file)">Repair</button>
                    <button
                      type="button"
                      class="qt-button qt-button-ghost qt-button-sm"
                      title="Delete the definition file"
                      aria-label="Delete the definition file"
                      [disabled]="deleting()"
                      (click)="remove(row.file, row.file.definitionPath)"
                    ><qt-icon name="trash" class="w-4 h-4" /></button>
                  </div>
                </div>
                <div class="flex flex-wrap items-center gap-1 mt-2">
                  @for (badge of row.badges; track $index) {
                    <span [class]="badge.className">{{ badge.text }}</span>
                  }
                </div>
              </div>
            }
          </div>
        }
      </div>
    </div>
  `,
})
export class WorkbenchLibrary {
  readonly openAsked = output<{ mountPointId: string; path: string }>();
  readonly createAsked = output<void>();
  /** A definition's text, to begin a new one from. */
  readonly duplicateAsked = output<string>();

  private readonly queryClient = inject(QueryClient);
  private readonly dialogs = inject(DialogService);
  private readonly deletes = inject(StoredFileDelete);
  private readonly toasts = inject(ToastService);

  protected readonly rosterSize = MAX_ROSTER_SIZE;
  protected readonly search = signal('');
  protected readonly groupByStore = signal(false);
  protected readonly deleting = signal(false);

  protected readonly query = injectQuery(() => ({
    queryKey: queryKeys.customTools.library(),
    queryFn: ({ signal }: { signal: AbortSignal }) => apiFetch<CustomToolLibraryResponse>('/api/v1/custom-tools', { signal }),
  }));
  protected readonly tools = computed(() => this.query.data()?.tools ?? []);
  protected readonly errors = computed(() => this.query.data()?.errors ?? []);
  protected readonly crowded = computed(() => storesOverRoster(this.tools()));

  /** The rows, under their stores when asked; otherwise in one group with no name. */
  protected readonly groups = computed(() => {
    const places = collidingToolNames(this.tools());
    const rowsOf = (tools: readonly CustomToolLibraryEntry[]) =>
      tools.map((tool) => ({ key: `${tool.mountPointId}:${tool.definitionPath}`, tool, badges: badgesOf(tool, places.get(tool.name)) }));
    const found = searchLibraryTools(this.tools(), this.search());
    if (!this.groupByStore()) return found.length > 0 ? [{ id: '', name: null, rows: rowsOf(found) }] : [];
    return groupToolsByStore(found).map(([id, { mountName, tools }]) => ({ id, name: mountName, rows: rowsOf(tools) }));
  });
  protected readonly broken = computed(() =>
    searchLibraryErrors(this.errors(), this.search()).map((file) => ({
      key: `${file.mountPointId}:${file.definitionPath}`,
      file,
      badges: [
        { text: file.mountName, className: 'qt-badge qt-badge-outline' },
        ...attachmentBadges(file.attachments),
        { text: 'will not read', className: 'qt-badge qt-badge-destructive' },
      ],
    })),
  );

  protected open({ mountPointId, definitionPath }: { mountPointId: string; definitionPath: string }): void {
    this.openAsked.emit({ mountPointId, path: definitionPath });
  }

  protected async duplicate(tool: CustomToolLibraryEntry): Promise<void> {
    try {
      const file = await apiFetch<{ content: string }>(buildMountFileItemUrl(tool.mountPointId, tool.definitionPath));
      this.duplicateAsked.emit(file.content);
    } catch (error) {
      this.toasts.error(workbenchError(error, 'The definition could not be read.'));
    }
  }

  protected async remove({ mountPointId, definitionPath }: { mountPointId: string; definitionPath: string }, title: string): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: `Clear ${title} from the table? The file ${definitionPath} will be deleted, and it cannot be undone.`,
      confirmLabel: 'Delete tool',
      tone: 'danger',
    });
    if (!confirmed) return;
    this.deleting.set(true);
    try {
      // One attached to a chat comes back with its uses; this asks again, listing them.
      const fileName = definitionPath.slice(definitionPath.lastIndexOf('/') + 1);
      if ((await this.deletes.request(buildMountFileItemUrl(mountPointId, definitionPath), fileName)) === 'kept') return;
      this.toasts.success(`${title} has been cleared from the table.`);
      void this.queryClient.invalidateQueries({ queryKey: queryKeys.customTools.all });
    } catch (error) {
      this.toasts.error(workbenchError(error, 'The contrivance would not be removed.'));
    } finally {
      this.deleting.set(false);
    }
  }

  protected wordsOf(error: unknown): string {
    return workbenchError(error, 'The library could not be read.');
  }
}
