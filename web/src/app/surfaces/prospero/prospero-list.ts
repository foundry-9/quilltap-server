import { ChangeDetectionStrategy, Component, inject, input, output } from '@angular/core';

import type { ProjectSummary } from '@/lib/projects/project-page';

import { SUBSYSTEM_BACKDROP_REPORTER, injectSubsystemBackgroundStyle } from '../../theme/subsystem-info';
import { EmptyStatePanel } from '../../ui/empty-state';
import { PageTitle } from '../../ui/page-title';
import { reportWorkspaceBackdrop } from '../../workspace/workspace-backdrop';
import { NewProjectDialog } from './new-project-dialog';
import { ProjectCard } from './project-card';

/**
 * The list of projects and its page: the ports of `ProsperoListShell`
 * (`app/prospero/ProsperoView.tsx`) and `ProjectsGrid`
 * (`app/prospero/components/ProjectsGrid.tsx`).
 *
 * A component of its own because it reports Prospero's picture to the
 * workspace's backdrop, which keeps one picture for each tab: it must be gone
 * while a project, which reports its own, is drawn in the same tab (bug 80).
 */
@Component({
  selector: 'qt-prospero-list',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [EmptyStatePanel, PageTitle, ProjectCard],
  providers: [
    { provide: SUBSYSTEM_BACKDROP_REPORTER, useValue: (url: () => string | null) => reportWorkspaceBackdrop(url, () => false) },
  ],
  host: { class: 'contents' },
  template: `
    <div class="qt-page-container qt-text" [style]="backgroundStyle()">
      <div class="flex flex-wrap items-center justify-between gap-4 border-b qt-border-default/60 pb-6">
        <qt-page-title kind="prospero" headingClass="qt-heading-1 leading-tight" />
        <button type="button" class="qt-button qt-button-primary" (click)="newProject.open()">Create Project</button>
      </div>

      @if (projects().length === 0) {
        <qt-empty-state-panel>
          <p class="mb-4 text-lg qt-text-secondary">No projects yet</p>
          <button type="button" class="qt-text-primary hover:qt-text-brand/80" (click)="newProject.open()">
            Create your first project
          </button>
        </qt-empty-state-panel>
      } @else {
        <div class="mt-8 grid grid-cols-1 gap-6 md:grid-cols-2 lg:grid-cols-3">
          @for (project of projects(); track project.id) {
            <qt-project-card
              [project]="project"
              (opened)="opened.emit(project.id)"
              (deleteAsked)="deleteAsked.emit(project.id)"
            />
          }
        </div>
      }
    </div>
  `,
})
export class ProsperoList {
  readonly projects = input.required<ProjectSummary[]>();
  readonly opened = output<string>();
  readonly deleteAsked = output<string>();

  protected readonly newProject = inject(NewProjectDialog);
  protected readonly backgroundStyle = injectSubsystemBackgroundStyle('prospero');
}
