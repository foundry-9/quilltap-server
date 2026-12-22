import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, TemplateRef, contentChild, input, output } from '@angular/core';

import type { IconName } from '@/lib/icons/registry';

import { Icon } from '../ui/icon';

/** One tab of an entity page. */
export interface EntityTab {
  id: string;
  label: string;
  /** The tab's icon, by name. */
  icon?: IconName;
}

/**
 * The tab strip of an entity page (a character, a project), with its content
 * below: the port of `EntityTabs` (`components/tabs/entity-tabs.tsx`). The
 * owner holds the active tab; `tabChange` reports clicks. The content is one
 * template, given the active tab's id:
 *
 * @example
 * <qt-entity-tabs [tabs]="tabs" [activeTab]="tab()" (tabChange)="tab.set($event)">
 *   <ng-template let-active>
 *     @if (active === 'details') { <my-details /> }
 *   </ng-template>
 * </qt-entity-tabs>
 */
@Component({
  selector: 'qt-entity-tabs',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgTemplateOutlet, Icon],
  template: `
    <div>
      <!-- Tab navigation -->
      <div class="mb-6">
        <!-- Scrolls sideways rather than wrapping or overflowing the page at phone width. -->
        <nav class="qt-tab-group overflow-x-auto" [attr.aria-label]="ariaLabel()">
          @for (tab of tabs(); track tab.id) {
            <button
              type="button"
              (click)="tabChange.emit(tab.id)"
              class="qt-tab flex-shrink-0"
              [class.qt-tab-active]="activeTab() === tab.id"
              [attr.aria-current]="activeTab() === tab.id ? 'page' : null"
            >
              <span class="qt-tab-icon">
                @if (tab.icon; as icon) {
                  <qt-icon [name]="icon" class="w-4 h-4" />
                }
              </span>
              <span>{{ tab.label }}</span>
            </button>
          }
        </nav>
        <div class="qt-tab-divider"></div>
      </div>

      <!-- Tab content -->
      <div [class]="contentClass()">
        @if (content(); as content) {
          <ng-container *ngTemplateOutlet="content; context: { $implicit: activeTab() }" />
        }
      </div>
    </div>
  `,
})
export class EntityTabs {
  readonly tabs = input.required<readonly EntityTab[]>();
  /** Extra class name(s) for the tab content wrapper. */
  readonly contentClass = input('');
  readonly activeTab = input.required<string>();
  /** Accessible name of the tab strip. */
  readonly ariaLabel = input('Tabs');
  readonly tabChange = output<string>();
  protected readonly content = contentChild(TemplateRef);
}
