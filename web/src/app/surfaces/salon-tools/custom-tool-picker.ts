import { ChangeDetectionStrategy, Component, computed, input, model, output } from '@angular/core';

import {
  SEARCH_THRESHOLD,
  searchHaystack,
  toolKey,
  type CustomTool,
  type CustomToolError,
} from '@/lib/ui/custom-tools/run-dialog';
import type { CustomToolsTabPayload } from '@/lib/workspace/types';

import { Icon } from '../../ui/icon';

/** Pascal's roster, to choose from, with the definitions that would not read (`ToolPicker` in React's `CustomToolRunDialog`). */
@Component({
  selector: 'qt-custom-tool-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'block space-y-4' },
  template: `
    @if (loading()) {
      <p class="text-sm qt-text-secondary px-1 py-2">Consulting Pascal&rsquo;s ledger&hellip;</p>
    }
    @if (error()) {
      <p class="text-sm qt-text-destructive px-1 py-2">{{ error() }}</p>
    }
    @if (tools().length > threshold) {
      <div class="relative">
        <qt-icon name="search" class="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 qt-text-secondary" />
        <input #term type="text" aria-label="Search the table" placeholder="Search the table…" class="qt-input w-full pl-9 text-sm" [value]="search()" (input)="search.set(term.value)" />
      </div>
    }
    @if (!loading() && !error() && tools().length === 0) {
      <p class="text-sm qt-text-secondary px-1 py-2">
        {{ failures().length === 0 ? 'No custom tools are laid out on the table.' : 'Nothing is runnable — the table was set, but the cards below would not read.' }}
      </p>
    }
    @if (!loading() && tools().length > 0 && found().length === 0) {
      <p class="text-sm qt-text-secondary px-1 py-2">Nothing on the table answers to that.</p>
    }

    <div class="space-y-2">
      @for (tool of found(); track keyOf(tool)) {
        <div class="flex items-stretch gap-1 rounded-lg qt-bg-surface hover:qt-bg-surface-hover">
          <button type="button" class="flex-1 min-w-0 text-left px-4 py-3 rounded-lg" (click)="chosen.emit(tool)">
            <span class="block text-sm font-medium qt-text">{{ tool.title }}@if (tool.characterLabel) {<span class="ml-2 text-xs qt-text-secondary font-normal">as {{ tool.characterLabel }}</span>}</span>
            @if (tool.description) {
              <span class="block text-xs qt-text-secondary mt-1">{{ tool.description }}</span>
            }
            <span class="block text-[10px] qt-text-secondary mt-1.5 font-mono">{{ tool.mountName }} · {{ tool.definitionPath }}</span>
          </button>
          @if (tool.mountPointId) {
            <button
              type="button"
              class="px-4 qt-text-secondary hover:opacity-70 rounded-lg"
              title="Open on Pascal's Workbench"
              [attr.aria-label]="'Open ' + tool.title + onWorkbench"
              (click)="workbench.emit({ mountPointId: tool.mountPointId, path: tool.definitionPath })"
            >
              <qt-icon name="wrench" class="w-4 h-4" />
            </button>
          }
        </div>
      }
    </div>

    @if (failures().length > 0) {
      <div class="rounded-lg qt-border p-4 space-y-2">
        <h4 class="text-xs font-semibold qt-text-secondary uppercase tracking-wide">Would not read</h4>
        @for (failure of failures(); track failure.mountName + ':' + failure.definitionPath) {
          <button
            type="button"
            class="w-full px-3 py-2 text-xs qt-text-destructive text-left rounded-md hover:qt-bg-surface-hover disabled:hover:bg-transparent"
            [disabled]="!failure.mountPointId"
            [attr.title]="failure.mountPointId ? toRepair : null"
            (click)="workbench.emit({ mountPointId: failure.mountPointId, path: failure.definitionPath })"
          >
            <span class="block break-all font-mono">{{ failure.definitionPath }}</span>
            <span class="block">{{ failure.reason }}</span>
          </button>
        }
      </div>
    }

    @if (leftOff().length > 0) {
      <p class="text-xs qt-text-destructive rounded-lg qt-border p-4 leading-relaxed">
        Too many tools on the table; these were left off: {{ leftOff().join(', ') }}
      </p>
    }
  `,
})
export class CustomToolPicker {
  readonly tools = input.required<readonly CustomTool[]>();
  /** The definitions that would not read. */
  readonly failures = input<readonly CustomToolError[]>([]);
  readonly leftOff = input<readonly string[]>([]);
  readonly loading = input(false);
  readonly error = input<string | null>(null);
  readonly search = model('');
  readonly chosen = output<CustomTool>();
  readonly workbench = output<CustomToolsTabPayload>();

  protected readonly onWorkbench = " on Pascal's Workbench";
  protected readonly toRepair = "Open in Pascal's Workbench to repair";
  protected readonly threshold = SEARCH_THRESHOLD;
  protected readonly keyOf = toolKey;
  protected readonly found = computed(() => {
    const term = this.search().trim().toLowerCase();
    return term === '' ? this.tools() : this.tools().filter((tool) => searchHaystack(tool).includes(term));
  });
}
