import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';

import { formatMessageTime } from '@/lib/format-time';
import type { HomepageProject } from '@/lib/services/home-data.types';

import { Icon } from '../../ui/icon';

/** One project on the home page's shelf. The port of `ProjectItem` (`components/homepage/ProjectItem.tsx`). */
@Component({
  selector: 'qt-home-project',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Icon],
  host: { class: 'contents' },
  template: `
    <div class="qt-homepage-row">
      <a
        [attr.href]="'/prospero/' + project().id"
        class="flex items-center gap-3 flex-1 min-w-0"
        [attr.title]="project().description || null"
      >
        <div class="shrink-0 w-8 h-8 flex items-center justify-center rounded-md qt-bg-muted">
          <qt-icon name="folder" class="w-5 h-5" [style.color]="project().color || null" />
        </div>
        <div class="flex-1 min-w-0">
          <p class="qt-card-title truncate">{{ project().name }}</p>
          <p class="qt-meta truncate">
            <span class="qt-text-brand">{{ project().chatCount }} {{ project().chatCount === 1 ? 'chat' : 'chats' }}</span>
            <span aria-hidden="true"> &middot; </span>
            <span>{{ time() }}</span>
          </p>
        </div>
      </a>
      <a
        [attr.href]="'/salon/new?projectId=' + project().id"
        class="shrink-0 qt-button-success qt-button-sm !px-2"
        [attr.title]="'Start a new chat in ' + project().name"
        [attr.aria-label]="'Start a new chat in ' + project().name"
      >
        <qt-icon name="chat" class="w-4 h-4" />
      </a>
    </div>
  `,
})
export class ProjectItem {
  readonly project = input.required<HomepageProject>();

  protected readonly time = computed(() => formatMessageTime(this.project().lastActivity));
}
