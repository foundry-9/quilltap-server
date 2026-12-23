import { ChangeDetectionStrategy, Component, ElementRef, computed, input, output, signal, viewChild } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import { withArchivedParam } from '@/lib/ui/scenario/archived-query';
import {
  SCOPE_SECTIONS,
  browserResults,
  isInHierarchy,
  pickToSelection,
  rowKey,
  sourceKey,
  type BrowserResult,
  type BrowserSource,
  type ScenarioHierarchy,
  type ScenarioOwnerScope,
} from '@/lib/ui/scenario/scenario-browser';
import type { ScenarioSelection } from '@/lib/ui/scenario/scenario-selection';

import { MarkdownView } from '../../editor/markdown/markdown-view';
import { Modal, ModalFooter } from '../../ui/modal';
import { plainMarkdown } from '../../ui/plain-markdown';
import { injectScenarioRefBody, type ScenarioFileRef } from './scenario-ref-body';

const NO_SOURCES: BrowserSource[] = [];

/**
 * The scenario browser, "Every scene on every shelf": the port of
 * `ScenarioBrowserDialog` (`components/scenario/ScenarioBrowserDialog.tsx`).
 * It lists every scenario in the instance by owner, searches across every
 * shelf, and previews the highlighted scene. The New Chat dialog and the
 * Salon's in-chat control open it from the dropdown's "Browse all scenarios…"
 * (`qt-scenario-select`'s `browseAsked`). Mount it while it is wanted (`@if`).
 *
 * A pick inside the chat's own `hierarchy` comes back as its native kind, so
 * the dropdown shows it under its usual heading; any other is a `store`
 * selection labelled `Owner › Name`.
 *
 * The list is read afresh on each opening; nothing polls.
 *
 * @example
 * @if (browsing()) {
 *   <qt-scenario-browser-dialog [hierarchy]="hierarchy()" (picked)="select($event)" (closed)="browsing.set(false)" />
 * }
 */
@Component({
  selector: 'qt-scenario-browser-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [MarkdownView, Modal, ModalFooter],
  host: { class: 'contents' },
  template: `
    <qt-modal
      title="Every scene on every shelf"
      maxWidth="4xl"
      [showCloseButton]="true"
      [dirty]="false"
      (closed)="closed.emit()"
    >
      <!-- The arrows and Enter work from the search box, which keeps the focus. -->
      <!-- eslint-disable-next-line @angular-eslint/template/interactive-supports-focus -->
      <div class="flex flex-col gap-3" (keydown)="onKeydown($event)">
        <div class="flex flex-col sm:flex-row sm:items-center gap-2">
          <input
            #searchField
            data-autofocus
            type="search"
            class="qt-input flex-1"
            placeholder="Search every shelf…"
            aria-label="Search scenarios"
            [value]="search()"
            (input)="search.set(searchField.value)"
          />
          <label class="flex items-center gap-2 qt-text-secondary text-sm">
            <input
              #archived
              type="checkbox"
              class="qt-checkbox"
              [checked]="showArchived()"
              (change)="showArchived.set(archived.checked)"
            />
            Show archived
          </label>
        </div>

        @if (catalogue.error(); as failed) {
          <p class="qt-text-destructive text-sm">The shelves could not be reached: {{ failed.message }}</p>
        } @else if (catalogue.isLoading()) {
          <p class="qt-text-secondary text-sm">Dusting the shelves…</p>
        } @else {
          <div class="flex flex-col sm:flex-row gap-3 min-h-0">
            <nav aria-label="Scenario owners" class="sm:w-56 shrink-0 max-h-48 sm:max-h-[55cqh] overflow-y-auto">
              <button
                type="button"
                class="w-full text-left text-sm px-2 py-1 rounded"
                [class]="shelfKey() === null ? 'qt-bg-surface-hover font-medium' : ''"
                (click)="shelfKey.set(null)"
              >Every shelf</button>
              @for (section of sections(); track section.scope) {
                <div class="mt-2">
                  <button
                    type="button"
                    class="w-full text-left text-xs uppercase tracking-wide qt-text-secondary px-2 py-1"
                    [attr.aria-expanded]="!folded()[section.scope]"
                    (click)="fold(section.scope)"
                  >{{ folded()[section.scope] ? '▸' : '▾' }} {{ section.label }}</button>
                  @if (!folded()[section.scope]) {
                    <ul>
                      @for (owner of section.owners; track owner.key) {
                        <li>
                          <button
                            type="button"
                            class="w-full text-left text-sm px-2 py-1 rounded flex items-center gap-1"
                            [class]="owner.look"
                            [attr.title]="owner.count === 0 ? 'Nothing filed here yet.' : null"
                            (click)="shelfKey.set(owner.key)"
                          >
                            <span class="truncate flex-1">{{ owner.name }}</span>
                            @if (owner.inChat) {
                              <span class="qt-badge qt-badge-outline text-xs">in this chat</span>
                            }
                            <span class="qt-text-secondary text-xs">{{ owner.count }}</span>
                          </button>
                        </li>
                      }
                    </ul>
                  }
                </div>
              }
            </nav>

            <div class="flex-1 min-w-0 flex flex-col gap-3">
              @if (results().length === 0) {
                <p class="qt-text-secondary text-sm px-2 py-4">
                  @if (search().trim()) {
                    Nothing on that shelf answers to the name.
                  } @else {
                    Nothing filed here yet.
                  }
                </p>
              } @else {
                <ul
                  #list
                  role="listbox"
                  aria-label="Scenarios"
                  class="max-h-60 sm:max-h-[30cqh] overflow-y-auto border qt-border-default rounded-lg"
                >
                  @for (row of results(); track keyOf(row)) {
                    <!-- eslint-disable-next-line @angular-eslint/template/click-events-have-key-events, @angular-eslint/template/interactive-supports-focus -->
                    <li
                      role="option"
                      class="px-3 py-2 cursor-pointer border-b qt-border-default last:border-b-0"
                      [class]="row === highlighted() ? 'qt-bg-surface-hover' : ''"
                      [attr.data-row]="keyOf(row)"
                      [attr.aria-selected]="row === highlighted()"
                      (click)="highlight(row)"
                      (dblclick)="pick(row)"
                    >
                      <div class="flex items-center gap-2 flex-wrap">
                        <span class="font-medium text-sm">{{ row.scenario.name }}</span>
                        @if (row.scenario.isDefault) {
                          <span class="qt-badge qt-badge-secondary text-xs">default</span>
                        }
                        @if (row.scenario.archived) {
                          <span class="qt-badge qt-badge-warning text-xs">archived</span>
                        }
                        @if (showOwners()) {
                          <span class="qt-text-secondary text-xs ml-auto">{{ row.source.name }}</span>
                        }
                      </div>
                      @if (row.scenario.description; as description) {
                        <div class="qt-text-secondary text-xs mt-0.5">{{ description }}</div>
                      }
                    </li>
                  }
                </ul>
              }

              @if (highlighted(); as chosen) {
                <div class="border qt-border-default rounded-lg qt-bg-muted/30 p-3 max-h-60 sm:max-h-[25cqh] overflow-y-auto">
                  <div class="qt-text-secondary text-xs mb-2">{{ chosen.source.name }} › {{ chosen.scenario.name }}</div>
                  @if (preview.isLoading()) {
                    <p class="qt-text-secondary text-sm">{{ chosen.scenario.excerpt }}</p>
                  } @else {
                    <qt-markdown-view class="prose prose-sm qt-prose-auto max-w-none" [html]="previewHtml()" />
                  }
                </div>
              }
            </div>
          </div>
        }
      </div>

      <ng-container qtModalFooter>
        <div class="flex gap-2 justify-end">
          <button type="button" class="qt-button-secondary" (click)="closed.emit()">Cancel</button>
          <button type="button" class="qt-button-primary" [disabled]="!highlighted()" (click)="use()">Use this scenario</button>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class ScenarioBrowserDialog {
  /** The owners the chat's dropdown already offers. */
  readonly hierarchy = input.required<ScenarioHierarchy>();

  readonly picked = output<ScenarioSelection>();
  readonly closed = output<void>();

  protected readonly search = signal('');
  protected readonly showArchived = signal(false);
  /** The one shelf being looked at; null is every shelf. */
  protected readonly shelfKey = signal<string | null>(null);
  protected readonly folded = signal<Partial<Record<ScenarioOwnerScope, boolean>>>({});
  private readonly marked = signal<ScenarioFileRef | null>(null);
  private readonly list = viewChild<ElementRef<HTMLUListElement>>('list');

  protected readonly catalogue = injectQuery(() => {
    const archived = this.showArchived();
    return {
      queryKey: queryKeys.scenarios.everywhere(archived),
      queryFn: ({ signal: aborted }: { signal: AbortSignal }) =>
        apiFetch<{ sources: BrowserSource[] }>(withArchivedParam('/api/v1/scenarios?action=everywhere', archived), {
          signal: aborted,
        }),
      staleTime: 0,
    };
  });
  private readonly sources = computed(() => this.catalogue.data()?.sources ?? NO_SOURCES);

  protected readonly sections = computed(() => {
    const hierarchy = this.hierarchy();
    const chosen = this.shelfKey();
    return SCOPE_SECTIONS.map(({ scope, label }) => ({
      scope,
      label,
      owners: this.sources()
        .filter((source) => source.scope === scope)
        .map((source) => {
          const key = sourceKey(source);
          const count = source.scenarios.length;
          return {
            key,
            count,
            name: source.name,
            inChat: isInHierarchy(source, hierarchy),
            look: `${chosen === key ? 'qt-bg-surface-hover font-medium' : ''} ${count === 0 ? 'qt-text-secondary opacity-60' : ''}`,
          };
        }),
    })).filter((section) => section.owners.length > 0);
  });

  protected readonly results = computed(() => browserResults(this.sources(), this.search(), this.shelfKey()));
  /** The highlighted row, while it is listed: one the search has filtered away reads as none. */
  protected readonly highlighted = computed(() => {
    const marked = this.marked();
    return (
      (marked &&
        this.results().find((r) => r.source.mountPointId === marked.mountPointId && r.scenario.path === marked.path)) ||
      null
    );
  });
  protected readonly showOwners = computed(() => this.search().trim().length > 0 || this.shelfKey() === null);

  protected readonly preview = injectScenarioRefBody(() => (this.highlighted() ? this.marked() : null));
  protected readonly previewHtml = plainMarkdown(
    () => this.preview.data()?.scenario.body ?? this.highlighted()?.scenario.excerpt ?? '',
  );

  protected keyOf({ source, scenario }: BrowserResult): string {
    return rowKey(source.mountPointId, scenario.path);
  }

  protected fold(scope: ScenarioOwnerScope): void {
    this.folded.update((folded) => ({ ...folded, [scope]: !folded[scope] }));
  }

  protected highlight({ source, scenario }: BrowserResult): void {
    this.marked.set({ mountPointId: source.mountPointId, path: scenario.path });
  }

  protected pick({ source, scenario }: BrowserResult): void {
    this.picked.emit(pickToSelection(source, scenario, this.hierarchy()));
    this.closed.emit();
  }

  protected use(): void {
    const chosen = this.highlighted();
    if (chosen) this.pick(chosen);
  }

  protected onKeydown(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      this.move(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      this.move(-1);
    } else if (event.key === 'Enter' && this.highlighted()) {
      event.preventDefault();
      this.use();
    }
  }

  private move(delta: number): void {
    const results = this.results();
    if (results.length === 0) return;
    const chosen = this.highlighted();
    const at = chosen ? results.indexOf(chosen) : -1;
    const next = results[Math.min(results.length - 1, Math.max(0, at + delta))];
    this.highlight(next);
    this.list()
      ?.nativeElement.querySelector(`[data-row="${CSS.escape(this.keyOf(next))}"]`)
      ?.scrollIntoView({ block: 'nearest' });
  }
}
