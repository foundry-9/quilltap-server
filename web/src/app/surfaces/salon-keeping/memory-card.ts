import { ChangeDetectionStrategy, Component, computed, input, output, signal } from '@angular/core';

import type { MemoryWithTagDetails } from '@/lib/api/contract/responses/memories';
import { formatDate } from '@/lib/format-time';
import { importanceBand } from '@/lib/memory/scoring/importance';

import { TagBadge } from '../../ui/tag-badge';

const IMPORTANCE = {
  high: { label: 'High', colour: 'qt-text-destructive' },
  medium: { label: 'Medium', colour: 'qt-text-warning' },
  low: { label: 'Low', colour: 'qt-text-secondary' },
} as const;

/** Where a memory came from. */
const SOURCES = {
  AUTO: { label: 'Auto', colour: 'qt-bg-info/10 qt-text-info' },
  CONSOLIDATED: { label: 'Digest', colour: 'qt-bg-warning/10 qt-text-warning' },
  MANUAL: { label: 'Manual', colour: 'qt-bg-success/10 qt-text-success' },
} as const;

/** Longer than this, a memory's text is folded. */
const FOLDED_LENGTH = 150;

/**
 * One memory: its summary, its text, and what is known of it. The port of
 * `MemoryCard` (`components/memory/memory-card.tsx`). With `editable` it
 * offers Edit and Delete, and the way to the digest that took its place;
 * without, it is only read.
 */
@Component({
  selector: 'qt-memory-card',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [TagBadge],
  host: { class: 'contents' },
  template: `
    @let one = memory();
    <div class="qt-card" [class.opacity-75]="archived()">
      <div class="flex items-start justify-between gap-2 mb-2">
        <div class="flex-1 min-w-0"><p class="qt-text-label line-clamp-2">{{ one.summary }}</p></div>
        <div class="flex items-center gap-2 flex-shrink-0">
          <span class="qt-text-label-xs" [class]="importance().colour" title="Importance: {{ (one.importance * 100).toFixed(0) }}%">{{ importance().label }}</span>
          @if (one.keystone) {
            <span
              class="text-xs px-2 py-0.5 rounded-full qt-bg-primary/10 qt-text-favorite"
              title="Keystone: a standing fact, always remembered in full and never tidied away"
            >Keystone</span>
          }
          @if (archived()) {
            <span class="text-xs px-2 py-0.5 rounded-full qt-bg-muted qt-text-secondary" title="Archived: out of everyday recall, still on the shelf">Archived</span>
          }
          <span class="text-xs px-2 py-0.5 rounded-full" [class]="source().colour">{{ source().label }}</span>
        </div>
      </div>

      @if (digested() > 0 || digestId()) {
        <p class="qt-text-xs qt-text-muted mb-2">
          @if (digested() > 0) {
            Digested from {{ digested() }} {{ digested() === 1 ? 'note' : 'notes' }}.
          }
          @if (digestId(); as id) {
            @if (editable()) {
              <button type="button" class="qt-link" (click)="digestWanted.emit(id)">Superseded by a newer memory</button>
            } @else {
              Superseded by a newer memory.
            }
          }
        </p>
      }

      <div class="mb-3">
        <p class="qt-text-small" [class.line-clamp-3]="!expanded()">{{ one.content }}</p>
        @if (one.content.length > foldedLength) {
          <button type="button" class="text-xs qt-text-brand hover:underline mt-1" (click)="expanded.set(!expanded())">
            {{ expanded() ? 'Show less' : 'Show more' }}
          </button>
        }
      </div>

      @if (one.keywords.length > 0) {
        <div class="flex flex-wrap gap-1 mb-3">
          @for (keyword of one.keywords; track $index) {
            <span class="qt-text-xs px-2 py-0.5 qt-bg-accent qt-text-on-accent rounded">{{ keyword }}</span>
          }
        </div>
      }
      @if (one.tagDetails?.length) {
        <div class="flex flex-wrap gap-1 mb-3">
          @for (tag of one.tagDetails; track tag.id) {
            <qt-tag-badge [tag]="tag" size="sm" />
          }
        </div>
      }

      <div class="flex items-center justify-between pt-2 border-t qt-border-default">
        <span class="qt-text-xs">{{ created() }}</span>
        @if (editable()) {
          <div class="flex gap-2">
            <button type="button" class="text-xs qt-text-brand hover:underline" (click)="editWanted.emit()">Edit</button>
            <button
              type="button"
              class="text-xs qt-text-destructive hover:underline disabled:opacity-50"
              [disabled]="deleting()"
              (click)="deleteWanted.emit()"
            >
              {{ deleting() ? 'Deleting...' : 'Delete' }}
            </button>
          </div>
        }
      </div>
    </div>
  `,
})
export class MemoryCard {
  readonly memory = input.required<MemoryWithTagDetails>();
  readonly editable = input(false);
  readonly deleting = input(false);

  readonly editWanted = output<void>();
  readonly deleteWanted = output<void>();
  /** The digest that took this memory's place is asked for, by id. */
  readonly digestWanted = output<string>();

  protected readonly foldedLength = FOLDED_LENGTH;
  protected readonly expanded = signal(false);
  protected readonly importance = computed(() => IMPORTANCE[importanceBand(this.memory().importance)]);
  protected readonly source = computed(() => SOURCES[this.memory().source]);
  /** Out of everyday recall, still on the shelf. */
  protected readonly archived = computed(() => this.memory().tier === 'cold');
  /** How many notes a digest was folded from. */
  protected readonly digested = computed(() =>
    this.memory().source === 'CONSOLIDATED' ? (this.memory().consolidatedFrom?.length ?? 0) : 0,
  );
  protected readonly digestId = computed(() => (this.archived() ? (this.memory().supersededById ?? null) : null));
  protected readonly created = computed(() => formatDate(this.memory().createdAt));
}
