import { ChangeDetectionStrategy, Component, input } from '@angular/core';

import type { HomepageCharacter, HomepageProject, RecentChat } from '@/lib/services/home-data.types';

import { CharactersSection } from './characters-section';
import { ChatsBand } from './chats-band';
import { ProjectsSection } from './projects-section';
import { QuickActionsRow } from './quick-actions-row';
import { WelcomeSection } from './welcome-section';

/** What the home page shows: the body of `GET /api/v1/system/home`. */
export interface HomeData {
  displayName: string;
  recentChats: RecentChat[];
  projects: HomepageProject[];
  characters: HomepageCharacter[];
  /** Every character the wall could show, the ones in `characters` included. */
  characterTotal?: number;
}

/**
 * The home dashboard: a greeting and quick actions, then three bands sized to
 * what they hold: the conversation last touched beside the ones before it, the
 * company of characters, and the projects shelf. It fetches nothing
 * (`HomeTab` feeds it). The port of `HomeView`
 * (`components/homepage/HomeView.tsx`).
 */
@Component({
  selector: 'qt-home-view',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CharactersSection, ChatsBand, ProjectsSection, QuickActionsRow, WelcomeSection],
  host: { class: 'contents' },
  template: `
    <div
      class="qt-homepage-container"
      [class.qt-homepage-backdrop]="!!backgroundUrl()"
      [style.--story-background-url]="backgroundUrl() ? cssUrl(backgroundUrl()) : null"
    >
      <!-- Greeting and quick actions, on one line -->
      <header class="qt-homepage-header">
        <qt-home-welcome [displayName]="data().displayName" [firstVisit]="data().recentChats.length === 0" />
        <qt-home-quick-actions />
      </header>

      <!-- Bands, each as tall as what it holds; the page scrolls -->
      <div class="qt-homepage-grid">
        <qt-home-chats-band [chats]="data().recentChats" />
        <qt-home-characters [characters]="data().characters" [total]="data().characterTotal ?? data().characters.length" />
        <qt-home-projects [projects]="data().projects" />
      </div>
    </div>
  `,
})
export class HomeView {
  readonly data = input.required<HomeData>();
  /**
   * A dynamic-background collage URL. Marking the root with
   * `--story-background-url` is what tells the theme's page background
   * (`--qt-page-background-image`) to stand aside, as it does for a story
   * background; the workspace backdrop paints the picture itself.
   */
  readonly backgroundUrl = input<string | null>();

  protected cssUrl(url: string | null | undefined): string {
    return `url('${url}')`;
  }
}
