import { ChangeDetectionStrategy, Component, inject } from '@angular/core';

import type { ProsperoTabPayload } from '@/lib/workspace/types';

import { DialogService } from '../../ui/dialog.service';
import { WorkspaceTabRef, inTabDrilldown, onTabActivated } from '../../workspace/workspace-tab';
import { ProjectDetail } from './project-detail';
import { injectProsperoProjects } from './projects-data';
import { ProsperoList } from './prospero-list';

/**
 * The Projects tab: the list, or one project drawn in its place. The port of
 * `ProsperoView` (`app/prospero/ProsperoView.tsx`).
 *
 * The tab's payload may ask for a project (`/prospero/<id>`). Coming back to
 * the tab reads the list again without taking it, or an open project, off the
 * screen.
 */
@Component({
  selector: 'qt-prospero-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProjectDetail, ProsperoList],
  host: { class: 'contents' },
  template: `
    @if (list.loading()) {
      <div class="flex min-h-screen items-center justify-center">
        <p class="text-lg qt-text">Loading projects...</p>
      </div>
    } @else if (list.error(); as message) {
      <div class="flex min-h-screen items-center justify-center">
        <p class="text-lg qt-text-destructive">Error: {{ message }}</p>
      </div>
    } @else if (drilldown.selectedId()) {
      <!-- Tracked by its id, so a deep link to another project makes a new page: a kept one
           would hold the last project's draft, and Save would write it to this one. -->
      @for (projectId of [drilldown.selectedId()]; track projectId) {
        @defer (on immediate) {
          <qt-project-detail [projectId]="projectId ?? ''" (closed)="drilldown.selectedId.set(null)" />
        } @placeholder {
          <p class="qt-section-title p-6">Loading project…</p>
        }
      }
    } @else {
      <qt-prospero-list
        [projects]="list.projects()"
        (opened)="drilldown.selectedId.set($event)"
        (deleteAsked)="deleteProject($event)"
      />
    }
  `,
})
export class ProsperoView {
  private readonly dialogs = inject(DialogService);
  private readonly tab = inject(WorkspaceTabRef, { optional: true });

  protected readonly list = injectProsperoProjects();
  protected readonly drilldown = inTabDrilldown(
    () => (this.tab?.tab().payload as ProsperoTabPayload | undefined)?.projectId,
  );

  constructor() {
    onTabActivated(() => void this.list.refresh());
  }

  protected async deleteProject(id: string): Promise<void> {
    const confirmed = await this.dialogs.confirm({
      body: 'Strike this project from the ledger? Its chats and files are set loose, not deleted, but the project itself cannot be brought back.',
      confirmLabel: 'Delete project',
      tone: 'danger',
    });
    if (confirmed) await this.list.deleteProject(id);
  }
}
