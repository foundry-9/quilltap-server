import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';

import type { AvailableTool } from '@/lib/api/contract/responses/tools';
import {
  buildToolHierarchy,
  getGroupCheckState,
  makePluginGroupPattern,
  makeSubgroupPattern,
  type ToolGroup,
  type ToolSubgroup,
} from '@/lib/ui/tool-settings';

import { Icon } from '../../ui/icon';
import type { ToolSettingsDraft } from './tool-settings-draft';
import { ToolGroupBox, ToolToggle } from './tool-toggle';

/**
 * The tools in their groups, each with a switch: the port of
 * `ToolSettingsContent` (`components/tools/tool-settings/`), the body of a
 * chat's and of a project's tool settings. A plugin's group is switched off by
 * a pattern, so tools it gains later are off too; a built-in group is its
 * tools, one by one.
 */
@Component({
  selector: 'qt-tool-settings-content',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon, ToolGroupBox, ToolToggle],
  host: { class: 'block' },
  template: `
    @if (loading()) {
      <div class="flex justify-center py-8">
        <div class="animate-spin w-8 h-8 border-2 border-muted-foreground border-t-primary rounded-full"></div>
      </div>
    } @else {
      <div class="space-y-4">
        <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <p class="text-sm qt-text-secondary">{{ count(tools()) }} of {{ countable(tools()).length }} tools enabled</p>
          <div class="flex gap-2">
            <button type="button" class="qt-button-secondary qt-button-sm" (click)="enableAll()">Enable All</button>
            <button type="button" class="qt-button-secondary qt-button-sm" (click)="disableAll()">Disable All</button>
          </div>
        </div>

        <div class="space-y-2">
          @for (group of groups(); track group.id) {
            <div class="border qt-border-default rounded-lg overflow-hidden">
              <div class="flex items-center gap-2 p-3 qt-bg-muted/30 hover:qt-bg-muted/50 transition-colors">
                <button type="button" class="flex items-center gap-2 flex-1 text-left" (click)="fold(group.id)">
                  <qt-icon [name]="folded().has(group.id) ? 'chevron-right' : 'chevron-down'" class="w-4 h-4 qt-text-secondary shrink-0" />
                  <span class="font-medium text-sm">{{ group.displayName }}</span>
                  <span class="text-xs qt-text-secondary">({{ count(toolsOf(group)) }}/{{ countable(toolsOf(group)).length }})</span>
                </button>
                <qt-tool-group-box [state]="stateOf(toolsOf(group))" [label]="'Toggle all ' + group.displayName" (toggled)="toggleGroup(group)" />
              </div>

              @if (!folded().has(group.id)) {
                <div class="p-2 space-y-1">
                  @for (tool of group.tools; track tool.id) {
                    <qt-tool-toggle [tool]="tool" [enabled]="isOn(tool)" [blocked]="whyBlocked(tool)" [showAvailability]="showAvailability()" (toggled)="toggleTool(tool)" />
                  }
                  @for (part of group.subgroups; track part.id) {
                    <div class="ml-4 border-l-2 qt-border-default/50">
                      <div class="flex items-center gap-2 p-2 pl-3 hover:qt-bg-muted/30 rounded-r transition-colors">
                        <button type="button" class="flex items-center gap-2 flex-1 text-left" (click)="fold(patternOf(part))">
                          <qt-icon [name]="folded().has(patternOf(part)) ? 'chevron-right' : 'chevron-down'" class="w-3 h-3 qt-text-secondary shrink-0" />
                          <span class="qt-label qt-text/80">{{ part.displayName }}</span>
                          <span class="text-xs qt-text-secondary">({{ count(part.tools) }}/{{ countable(part.tools).length }})</span>
                        </button>
                        <qt-tool-group-box
                          [state]="stateOf(part.tools)"
                          [label]="'Toggle all ' + part.displayName"
                          [blocked]="whyPluginBlocked(group.pluginName)"
                          (toggled)="toggleSubgroup(part)"
                        />
                      </div>
                      @if (!folded().has(patternOf(part))) {
                        <div class="pl-3 space-y-0.5">
                          @for (tool of part.tools; track tool.id) {
                            <qt-tool-toggle [tool]="tool" [enabled]="isOn(tool)" [blocked]="whyBlocked(tool)" [nested]="true" [showAvailability]="showAvailability()" (toggled)="toggleTool(tool)" />
                          }
                        </div>
                      }
                    </div>
                  }
                </div>
              }
            </div>
          }
        </div>

        @if (tools().length === 0) {
          <div class="text-center py-4 qt-text-secondary">No tools available</div>
        }
        <p class="text-xs qt-text-secondary pt-2 border-t qt-border-default">{{ footerNote() }}</p>
      </div>
    }
  `,
})
export class ToolSettingsContent {
  readonly tools = input.required<readonly AvailableTool[]>();
  readonly draft = input.required<ToolSettingsDraft>();
  readonly footerNote = input.required<string>();
  /** The dialog is a chat's: what the chat cannot use is greyed and not counted. */
  readonly showAvailability = input(true);
  readonly loading = input(false);

  protected readonly groups = computed(() => buildToolHierarchy([...this.tools()]));
  /** What a person has folded; everything starts open. */
  protected readonly folded = signal<ReadonlySet<string>>(new Set());

  protected readonly toolsOf = (group: ToolGroup): AvailableTool[] => [...group.tools, ...group.subgroups.flatMap((part) => part.tools)];
  protected readonly patternOf = (part: ToolSubgroup): string => makeSubgroupPattern(part.pluginName, part.id);

  protected isOn(tool: AvailableTool): boolean {
    return !this.draft().disabledTools().has(tool.id) && !this.whyBlocked(tool);
  }

  /** Why a switch in a group that is off cannot change anything (#323). */
  protected whyBlocked(tool: AvailableTool): string | null {
    const whole = this.whyPluginBlocked(tool.pluginName);
    if (whole) return whole;
    return tool.pluginName && tool.subgroupId && this.draft().disabledGroups().has(makeSubgroupPattern(tool.pluginName, tool.subgroupId))
      ? 'Turn on this subgroup to choose individual tools.'
      : null;
  }

  protected whyPluginBlocked(pluginName: string | undefined): string | null {
    return pluginName && this.draft().disabledGroups().has(makePluginGroupPattern(pluginName))
      ? 'Turn on the whole group above to choose individual tools.'
      : null;
  }

  protected countable(tools: readonly AvailableTool[]): readonly AvailableTool[] {
    return this.showAvailability() ? tools.filter((tool) => tool.available !== false) : tools;
  }

  protected count(tools: readonly AvailableTool[]): number {
    return this.countable(tools).filter((tool) => this.isOn(tool)).length;
  }

  protected stateOf(tools: readonly AvailableTool[]) {
    return getGroupCheckState(tools.filter((tool) => this.isOn(tool)).length, tools.length);
  }

  protected fold(id: string): void {
    this.folded.update((folded) => {
      const next = new Set(folded);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  protected toggleTool(tool: AvailableTool): void {
    if (this.whyBlocked(tool)) return;
    this.switchTools([tool], this.draft().disabledTools().has(tool.id));
  }

  protected toggleGroup(group: ToolGroup): void {
    const tools = this.toolsOf(group);
    const on = !tools.every((tool) => this.isOn(tool));
    if (group.type === 'built-in') {
      this.switchTools(tools, on);
    } else if (group.pluginName) {
      const whole = makePluginGroupPattern(group.pluginName);
      this.switchPatterns(on ? [whole, ...group.subgroups.map(this.patternOf)] : [whole], on);
      if (on) this.switchTools(tools, true);
    }
  }

  protected toggleSubgroup(part: ToolSubgroup): void {
    if (this.whyPluginBlocked(part.pluginName)) return;
    const on = !part.tools.every((tool) => this.isOn(tool));
    this.switchPatterns([this.patternOf(part)], on);
    if (on) this.switchTools(part.tools, true);
  }

  protected enableAll(): void {
    this.draft().setTools([]);
    this.draft().setGroups([]);
  }

  protected disableAll(): void {
    const groups = this.groups();
    this.draft().setTools(groups.filter((group) => group.type === 'built-in').flatMap((group) => group.tools.map((tool) => tool.id)));
    this.draft().setGroups(groups.flatMap((group) => (group.type === 'plugin' && group.pluginName ? [makePluginGroupPattern(group.pluginName)] : [])));
  }

  private switchTools(tools: readonly AvailableTool[], on: boolean): void {
    const off = new Set(this.draft().disabledTools());
    for (const tool of tools) if (on) off.delete(tool.id); else off.add(tool.id);
    this.draft().setTools(off);
  }

  private switchPatterns(patterns: readonly string[], on: boolean): void {
    const off = new Set(this.draft().disabledGroups());
    for (const pattern of patterns) if (on) off.delete(pattern); else off.add(pattern);
    this.draft().setGroups(off);
  }
}
