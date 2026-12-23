import { ChangeDetectionStrategy, Component, computed, input, output, type OnInit } from '@angular/core';

import type { DocumentStore } from '@/lib/groups/group-page';
import { PROJECT_SETTING_SAVES, type HeaderDraft } from '@/lib/projects/project-page';

import { injectOwnerStoreLinks } from '../../data/owner-store-links';
import { injectSubsystemInfo } from '../../theme/subsystem-info';
import { reportWorkspaceBackdrop } from '../../workspace/workspace-backdrop';
import { GroupLinkedStoresCard } from '../aurora/groups/group-linked-stores-card';
import { injectDynamicBackground } from '../home/dynamic-background';
import { HistoryCard } from '../salon-keeping/history-card';
import { ProjectAtlasCard } from './cards/atlas-card';
import { ProjectCharactersCard } from './cards/characters-card';
import { ProjectChatsSection } from './cards/chats-section';
import { ProjectDisguisesCard } from './cards/disguises-card';
import { ProjectFilesCard } from './cards/files-card';
import { ProjectImageGenerationCard } from './cards/image-generation-card';
import { ProjectInventoryCard } from './cards/inventory-card';
import { ProjectModelBehaviorCard } from './cards/model-behavior-card';
import { ProjectHeader } from './cards/project-header';
import { ProjectScenariosCard } from './cards/scenarios-card';
import { ProjectSettingsCard } from './cards/settings-card';
import { ProjectWardrobeCard } from './cards/wardrobe-card';
import { injectProjectBackground } from './project-background';
import { injectProjectCards } from './project-cards';
import { injectProjectChats } from './project-chats-data';
import { injectProjectDetail } from './project-detail-data';

/**
 * A project's page, drawn in place in the Projects tab: its head, a card for
 * each thing that belongs to it, and its chats. The port of
 * `ProjectDetailView` (`app/prospero/[id]/ProjectDetailView.tsx`). The parent
 * makes a new one for each project, so no draft is carried from one to the
 * next.
 *
 * The compact cards flow through the grid's columns; the two that hold an
 * editor span it at the foot.
 */
@Component({
  selector: 'qt-project-detail',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    GroupLinkedStoresCard,
    HistoryCard,
    ProjectAtlasCard,
    ProjectCharactersCard,
    ProjectChatsSection,
    ProjectDisguisesCard,
    ProjectFilesCard,
    ProjectHeader,
    ProjectImageGenerationCard,
    ProjectInventoryCard,
    ProjectModelBehaviorCard,
    ProjectScenariosCard,
    ProjectSettingsCard,
    ProjectWardrobeCard,
  ],
  host: { class: 'contents' },
  template: `
    @if (detail.loading()) {
      <div class="flex min-h-screen items-center justify-center">
        <p class="text-lg qt-text">Loading project...</p>
      </div>
    } @else if (!detail.error() && detail.project(); as project) {
      @let open = cards.open();
      <div class="qt-page-container qt-text" [style.--story-background-url]="backgroundStyle()">
        <qt-project-header
          [project]="project"
          [editing]="detail.editing()"
          [draft]="detail.header.value()"
          [svgError]="detail.headerSvgError()"
          (edited)="editHeader($event)"
          (editAsked)="detail.startEditing()"
          (editCancelled)="detail.cancelEditing()"
          (saved)="detail.saveHeader()"
          (closed)="closed.emit()"
        />

        <div class="mt-6 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4 grid-flow-row-dense">
          <qt-project-files-card [projectId]="project.id" [expanded]="open.files" (toggled)="cards.toggle('files')" />
          <qt-group-linked-stores-card
            [linkedStores]="stores.linkedStores()"
            [allStores]="stores.allStores()"
            [link]="stores.linkStore"
            [unlink]="stores.unlinkStore"
            [expanded]="open.documentStores"
            (expandedChange)="cards.toggle('documentStores')"
          />
          <qt-project-scenarios-card
            [projectId]="project.id"
            [projectName]="project.name"
            [expanded]="open.scenarios"
            (toggled)="cards.toggle('scenarios')"
          />
          <qt-project-wardrobe-card
            [projectId]="project.id"
            [projectName]="project.name"
            [expanded]="open.wardrobe"
            (toggled)="cards.toggle('wardrobe')"
          />
          <qt-project-inventory-card
            [projectId]="project.id"
            [expanded]="open.inventory"
            (toggled)="cards.toggle('inventory')"
          />
          <qt-project-atlas-card [projectId]="project.id" [expanded]="open.atlas" (toggled)="cards.toggle('atlas')" />
          <qt-project-disguises-card
            [projectId]="project.id"
            [expanded]="open.disguises"
            (toggled)="cards.toggle('disguises')"
          />
          <qt-history-card
            ownerKind="project"
            [ownerId]="project.id"
            [ownerName]="project.name"
            [expanded]="open.history"
            (toggled)="cards.toggle('history')"
          />
          <qt-project-characters-card
            [project]="project"
            [add]="detail.addCharacter"
            [expanded]="open.characters"
            (toggled)="cards.toggle('characters')"
            (removed)="detail.removeCharacter($event)"
            (allowAnyToggled)="detail.saveSetting(saves.allowAnyCharacter(!project.allowAnyCharacter))"
          />
          <qt-project-model-behavior-card
            [project]="project"
            [expanded]="open.modelBehavior"
            (toggled)="cards.toggle('modelBehavior')"
            (chosen)="detail.saveSetting($event)"
          />
          <qt-project-settings-card
            [projectId]="project.id"
            [projectName]="project.name"
            [instructions]="detail.instructions.value()"
            [dirty]="detail.instructions.dirty()"
            [expanded]="open.settings"
            (toggled)="cards.toggle('settings')"
            (edited)="detail.instructions.set($event)"
            (saved)="detail.saveInstructions()"
          />
          <qt-project-image-generation-card
            [project]="project"
            [expanded]="open.imageGeneration"
            (toggled)="cards.toggle('imageGeneration')"
            (chosen)="detail.saveSetting($event)"
          />
        </div>

        <qt-project-chats-section [projectId]="project.id" [list]="chats" />
      </div>
    } @else {
      <div class="flex min-h-screen items-center justify-center">
        <div class="text-center">
          <p class="text-lg qt-text-destructive mb-4">{{ detail.error() || 'Project not found' }}</p>
          <button type="button" class="qt-text-primary hover:underline" (click)="closed.emit()">Back to Projects</button>
        </div>
      </div>
    }
  `,
})
export class ProjectDetail implements OnInit {
  readonly projectId = input.required<string>();
  /** The person asked to go back to the list. */
  readonly closed = output<void>();

  protected readonly saves = PROJECT_SETTING_SAVES;
  protected readonly detail = injectProjectDetail(this.projectId);
  protected readonly chats = injectProjectChats(this.projectId);
  protected readonly stores = injectOwnerStoreLinks<DocumentStore>('project', this.projectId);
  protected readonly cards = injectProjectCards();

  private readonly collage = injectDynamicBackground('project', this.projectId);
  private readonly ownBackground = injectProjectBackground(
    this.projectId,
    () => this.detail.project()?.backgroundDisplayMode !== 'theme',
  );
  /** The collage, while there is one, wins over the project's own display mode. */
  private readonly background = computed(() => this.collage() || this.ownBackground());
  protected readonly backgroundStyle = computed(() => {
    const url = this.background();
    return url ? `url('${url}')` : null;
  });

  constructor() {
    // The workspace paints one backdrop, so the picture shows only if it is
    // reported. With none of its own the page keeps Prospero's, as the list has.
    const prospero = injectSubsystemInfo('prospero');
    reportWorkspaceBackdrop(() => this.background() || prospero().backgroundImage || null, () => false);
  }

  ngOnInit(): void {
    this.cards.visit(this.projectId());
  }

  protected editHeader(patch: Partial<HeaderDraft>): void {
    this.detail.header.update((draft) => ({ ...draft, ...patch }));
  }
}
