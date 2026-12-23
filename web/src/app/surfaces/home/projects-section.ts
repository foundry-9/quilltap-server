import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import type { HomepageProject } from '@/lib/services/home-data.types';

import { ProjectItem } from './project-item';

/**
 * The projects shelf: one tile per project, as many rows as it takes. The port
 * of `ProjectsSection` (`components/homepage/ProjectsSection.tsx`). A
 * household with no projects gets no shelf at all rather than an empty one:
 * New Project lives among the quick actions.
 */
@Component({
  selector: 'qt-home-projects',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ProjectItem],
  host: { class: 'contents' },
  template: `
    @if (projects().length > 0) {
      <section class="qt-homepage-section" data-section="projects">
        <div class="qt-homepage-section-header">
          <h2 class="qt-homepage-section-title">Projects</h2>
          <a href="/prospero" class="qt-homepage-section-link">View all &rarr;</a>
        </div>
        <div class="qt-homepage-section-content">
          @for (project of projects(); track project.id) {
            <qt-home-project [project]="project" />
          }
        </div>
      </section>
    }
  `,
})
export class ProjectsSection {
  readonly projects = input.required<HomepageProject[]>();
}
