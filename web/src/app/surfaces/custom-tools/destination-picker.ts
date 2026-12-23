import { NgTemplateOutlet } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import type { DestinationStore } from '@/lib/pascal/workbench.types';
import { allDestinationStores } from '@/lib/ui/custom-tools/library';

import { Modal, ModalTitle } from '../../ui/modal';
import { injectCustomToolDestinations } from './destinations';
import { workbenchError } from './workbench-words';

export interface PickedDestination {
  mountPointId: string;
  mountName: string;
}

interface Shelf {
  /** The project's or group's name, over its stores. */
  name?: string;
  stores: Array<DestinationStore & { note?: string }>;
}

/**
 * "Where shall Pascal keep this contrivance?": every store by tier, with what
 * keeping it there means. A store that already holds the name is refused,
 * with a way to the one it holds. The port of `DestinationPicker`.
 */
@Component({
  selector: 'qt-destination-picker',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Modal, ModalTitle, NgTemplateOutlet],
  host: { class: 'contents' },
  template: `
    <ng-template #row let-store>
      <button
        type="button"
        class="block w-full text-left px-3 py-1.5 rounded text-sm"
        [class]="selected()?.mountPointId === store.mountPointId ? 'qt-bg-muted border' : 'hover:qt-bg-muted'"
        (click)="chosen.set({ mountPointId: store.mountPointId, mountName: store.mountName })"
      >
        <span class="flex items-center gap-2">
          <span class="qt-badge qt-badge-outline">{{ store.mountName }}</span>
          @if (store.note) {
            <span class="text-xs qt-text-secondary">{{ store.note }}</span>
          }
          @if (holds(store)) {
            <span class="qt-badge qt-badge-destructive" [attr.title]="'&quot;' + toolName() + '&quot; is already in this store'">name taken</span>
          }
        </span>
      </button>
    </ng-template>

    <qt-modal
      [headerless]="true"
      maxWidth="lg"
      dialogClass="w-full !max-h-[80cqh]"
      bodyClass="overflow-y-auto p-4 space-y-3"
      [dirty]="false"
      (closed)="cancelled.emit()"
    >
      <qt-modal-title class="*:mb-3" titleClass="qt-card-title text-base">Where shall Pascal keep this contrivance?</qt-modal-title>

      @if (query.isLoading()) {
        <p class="text-sm qt-text-secondary">Surveying the premises…</p>
      }
      @if (query.error(); as error) {
        <p class="text-sm qt-text-destructive">{{ wordsOf(error) }}</p>
      }

      @if (query.data()) {
        <div class="space-y-3">
          @for (tier of tiers(); track tier.heading) {
            <div>
              <p class="text-sm font-medium">{{ tier.heading }} <span class="text-xs qt-text-secondary font-normal">— {{ tier.consequence }}</span></p>
              <div class="mt-1 space-y-0.5">
                @for (shelf of tier.shelves; track $index) {
                  @if (shelf.name) {
                    <div class="pl-2">
                      <p class="text-sm">▸ {{ shelf.name }}</p>
                      @for (store of shelf.stores; track store.mountPointId) {
                        <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ $implicit: store }" />
                      }
                    </div>
                  } @else {
                    @for (store of shelf.stores; track store.mountPointId) {
                      <ng-container [ngTemplateOutlet]="row" [ngTemplateOutletContext]="{ $implicit: store }" />
                    }
                  }
                } @empty {
                  <p class="text-xs qt-text-secondary px-3">Not yet provisioned — the General store appears once first used.</p>
                }
              </div>
            </div>
          }
        </div>
      }

      @if (duplicateHere() && selected(); as store) {
        <div class="text-xs qt-text-destructive space-y-1">
          <p>“{{ toolName() }}” is already on the table in {{ store.mountName }} — two files with one name in one store would both be refused at deal time.</p>
          <button type="button" class="qt-button qt-button-secondary qt-button-sm" (click)="existingAsked.emit(store.mountPointId)">Open the existing one instead</button>
        </div>
      } @else if (elsewhere()) {
        <p class="text-xs qt-text-secondary">This name is also on the table at another store; when both are in reach, the nearest tier wins.</p>
      }

      <div class="flex justify-end gap-2 pt-2">
        <button type="button" class="qt-button qt-button-ghost" (click)="cancelled.emit()">Cancel</button>
        <button type="button" class="qt-button qt-button-primary" [disabled]="!selected() || duplicateHere()" (click)="keep()">Keep it here</button>
      </div>
    </qt-modal>
  `,
})
export class DestinationPicker {
  /** The draft's name, to say where it is taken. */
  readonly toolName = input.required<string>();
  /** The store a deep link names, to begin with; one no list holds is let go. */
  readonly initialMountPointId = input<string | null>(null);

  readonly picked = output<PickedDestination>();
  readonly cancelled = output<void>();
  /** Open the definition a store already has by this name. */
  readonly existingAsked = output<string>();

  protected readonly query = injectCustomToolDestinations();
  protected readonly chosen = signal<PickedDestination | null>(null);

  private readonly stores = computed(() => {
    const data = this.query.data();
    return data ? allDestinationStores(data) : [];
  });
  /** What was clicked, else the deep link's store once the list is in. */
  protected readonly selected = computed<PickedDestination | null>(
    () => this.chosen() ?? this.stores().find((store) => store.mountPointId === this.initialMountPointId()) ?? null,
  );
  protected readonly duplicateHere = computed(() =>
    this.stores().some((store) => store.mountPointId === this.selected()?.mountPointId && this.holds(store)),
  );
  protected readonly elsewhere = computed(() =>
    this.stores().some((store) => store.mountPointId !== this.selected()?.mountPointId && this.holds(store)),
  );

  protected readonly tiers = computed(() => {
    const data = this.query.data();
    if (!data) return [];
    const tier = (heading: string, consequence: string, shelves: Shelf[]) => ({ heading, consequence, shelves });
    const characters = data.characters.map((character) => ({
      mountPointId: character.mountPointId,
      mountName: character.characterName,
      existingToolNames: character.existingToolNames,
      note: 'their vault',
    }));
    return [
      tier('◈ The General Store', 'every chat, every character', data.general ? [{ stores: [data.general] }] : []),
      ...[
        tier(
          '◈ Projects',
          'chats in that project',
          data.projects.map((project) => ({ name: project.projectName, stores: project.stores })),
        ),
        tier(
          '◈ Groups',
          'every member of the group',
          data.groups.map((group) => ({
            name: group.groupName,
            stores: group.stores.map((store) => ({ ...store, note: store.official ? 'Official Store ★' : undefined })),
          })),
        ),
        tier(
          '◈ Character vaults',
          'that character only — shadows every farther tier',
          characters.length > 0 ? [{ stores: characters }] : [],
        ),
        tier('◈ Other stores', 'not attached to anything — inert until linked', data.other.length > 0 ? [{ stores: data.other }] : []),
      ].filter((one) => one.shelves.length > 0),
    ];
  });

  protected holds(store: DestinationStore): boolean {
    return this.toolName() !== '' && store.existingToolNames.includes(this.toolName());
  }

  protected keep(): void {
    const store = this.selected();
    if (store) this.picked.emit({ mountPointId: store.mountPointId, mountName: store.mountName });
  }

  protected wordsOf(error: unknown): string {
    return workbenchError(error, 'The stores could not be listed.');
  }
}
