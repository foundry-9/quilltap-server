import { ChangeDetectionStrategy, Component, computed, inject, input, linkedSignal, output, signal } from '@angular/core';

import type { ContainerCatalogue } from '@/lib/folder-browser/container-catalogue';
import {
  GENERAL_INVENTORY_NAME,
  decodeInventoryContainer,
  encodeInventoryContainer,
} from '@/lib/inventory/container';

import { Modal, ModalFooter } from '../../ui/modal';
import { ToastService } from '../../ui/toast.service';
import { ContainerSelect } from '../item-browser/container-select';
import { injectInventoryArchetypes, type InventoryMutations } from './inventory-data';
import { InventoryPicture } from './inventory-glyph';
import { describeInventoryRefusal, type InstantiateRequest } from './inventory-item-actions';
import { StarMark } from '../item-browser/star-mark';

/**
 * Make an instance of an archetype, two ways in: from a tier ("+ From
 * archetype"), choose one of the archetypes it can reach, shown with their
 * pictures; from an archetype's row ("Instantiate…"), choose the tier the
 * instance lands in.
 *
 * Instantiating is not copying: `canCopy` does not apply. The instance
 * inherits every field it does not override, and follows later edits to the
 * archetype until it is detached.
 */
@Component({
  selector: 'qt-inventory-instantiate-dialog',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ContainerSelect, InventoryPicture, Modal, ModalFooter, StarMark],
  host: { class: 'contents' },
  template: `
    <qt-modal
      [title]="title()"
      maxWidth="lg"
      [dirty]="false"
      [closeOnClickOutside]="!working()"
      (closed)="closed.emit()"
    >
      <p class="qt-text-xs qt-text-secondary mb-2">
        The instance follows its archetype — later edits reach it — except for whatever you override on it.
      </p>
      @if (request().archetype) {
        <label class="text-sm qt-text" for="inventory-instantiate-target">Into</label>
        <qt-container-select
          selectId="inventory-instantiate-target"
          selectClass="qt-select w-full mt-1"
          [value]="target()"
          [catalogue]="catalogue()"
          [generalName]="generalName"
          placeholder="Choose an inventory"
          (chosen)="target.set($event)"
        />
        <p class="qt-text-xs qt-text-secondary mt-1">
          The destination must be able to reach the archetype (a character reaches their own vault, their groups, a named project and General).
        </p>
      } @else if (reachable.loading()) {
        <div class="text-sm qt-text-secondary">Looking for archetypes…</div>
      } @else if (reachable.archetypes().length === 0) {
        <div class="text-sm qt-text-secondary">No archetypes are within reach of this inventory yet.</div>
      } @else {
        <ul role="listbox" aria-label="Archetypes" class="space-y-1 max-h-[50cqh] overflow-y-auto">
          @for (archetype of reachable.archetypes(); track archetype.id) {
            <li>
              <button
                type="button"
                role="option"
                [attr.aria-selected]="chosenId() === archetype.id"
                (click)="chosenId.set(archetype.id)"
                class="w-full flex items-center gap-2 px-2 py-1 rounded text-left"
                [class]="chosenId() === archetype.id ? 'qt-bg-muted' : ''"
              >
                <qt-inventory-picture [item]="archetype" />
                <qt-star-mark [starred]="archetype.starred" />
                <span class="flex-1 min-w-0">
                  <span class="block text-sm qt-text truncate">{{ archetype.title || archetype.name }}</span>
                  @if (archetype.description) {
                    <span class="block qt-text-xs qt-text-secondary truncate">{{ archetype.description }}</span>
                  }
                </span>
              </button>
            </li>
          }
        </ul>
      }
      <ng-container qtModalFooter>
        <div class="flex justify-end gap-2">
          <button type="button" class="qt-button-secondary qt-button-sm" (click)="closed.emit()" [disabled]="working()">Cancel</button>
          <button
            type="button"
            class="qt-button-primary qt-button-sm"
            (click)="submit()"
            [disabled]="!chosenId() || !target() || working()"
          >{{ working() ? 'Making…' : 'Instantiate' }}</button>
        </div>
      </ng-container>
    </qt-modal>
  `,
})
export class InventoryInstantiateDialog {
  /** An archetype to place, or a destination to choose one for. */
  readonly request = input.required<InstantiateRequest>();
  /** The project tier a character's archetypes may come from. */
  readonly projectId = input<string | null>(null);
  readonly catalogue = input.required<Pick<ContainerCatalogue, 'characters' | 'projects' | 'groups'>>();
  readonly mutations = input.required<Pick<InventoryMutations, 'instantiate'>>();

  readonly closed = output<void>();

  private readonly toasts = inject(ToastService);
  protected readonly generalName = GENERAL_INVENTORY_NAME;

  // An archetype in a project store reaches a character's vault through that project.
  private readonly effectiveProjectId = computed(() => {
    const origin = this.request().archetype?.origin;
    return this.projectId() ?? (origin?.scope === 'project' ? origin.id : null);
  });
  protected readonly reachable = injectInventoryArchetypes(
    () => this.request().destination?.container ?? null,
    () => this.effectiveProjectId(),
  );
  protected readonly chosenId = linkedSignal<string | null>(() => this.request().archetype?.id ?? null);
  protected readonly target = linkedSignal(() => {
    const destination = this.request().destination;
    return destination ? encodeInventoryContainer(destination.container) : '';
  });
  protected readonly working = signal(false);
  protected readonly title = computed(() => {
    const archetype = this.request().archetype;
    return archetype ? `Instantiate "${archetype.title || archetype.name}"` : 'Make an object from an archetype';
  });

  protected async submit(): Promise<void> {
    const to = decodeInventoryContainer(this.target());
    const archetypeId = this.chosenId();
    if (!to || !archetypeId) return;
    this.working.set(true);
    try {
      const made = await this.mutations().instantiate(to, {
        archetypeId,
        folder: this.request().destination?.folder || undefined,
        projectId: this.effectiveProjectId() ?? undefined,
      });
      this.toasts.success(`"${made.title || made.name}" is made from its archetype`);
      this.closed.emit();
    } catch (error) {
      this.toasts.error(describeInventoryRefusal(error, 'The archetype would not be instantiated'));
    } finally {
      this.working.set(false);
    }
  }
}
