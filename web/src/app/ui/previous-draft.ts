import { ChangeDetectionStrategy, Component, booleanAttribute, input, signal, type WritableSignal } from '@angular/core';

/**
 * The drafts that came before a revision, kept while the revision may be
 * missing its ending (#1112).
 *
 * A dialog that reviews an agent run's draft holds one beside its draft signal
 * and gives every finished run to `take`, which shows the new draft. When that
 * draft may be cut short, the draft it replaced is kept as it stood, hand edits
 * and all, along with any kept before it: a cut-off revision of a cut-off
 * revision loses neither. `<qt-previous-draft-notice>` steps through them. A
 * revision that arrives whole replaces them all, as it does with nothing kept.
 */
export class PreviousDraft<T> {
  /**
   * The drafts in order, the latest revision last and the one it replaced
   * before it. The slot at `at` is stale: the draft on show is in `draft`.
   */
  private readonly trail = signal<readonly T[]>([]);
  private readonly at = signal(0);

  /** There is another draft to go to. */
  readonly offered = () => this.trail().length > 1;
  /** The draft on show is an earlier one, and the latest revision is among the kept. */
  readonly showing = () => this.at() < this.trail().length - 1;
  /** There is a draft before the one on show. */
  readonly hasEarlier = () => this.at() > 0;
  /** The drafts not on show. */
  readonly kept = (): readonly T[] => this.trail().filter((_, index) => index !== this.at());

  constructor(private readonly draft: WritableSignal<T | null>) {}

  /** Show a finished run's draft; keep the one it replaces if the new one may be cut short. */
  take(next: T, endedWithoutReason: boolean): void {
    const before = this.draft();
    const trail = endedWithoutReason && before !== null ? [...this.kept(), before, next] : [next];
    this.trail.set(trail);
    this.at.set(trail.length - 1);
    this.draft.set(next);
  }

  /** Show the draft before this one, or the latest revision again from the earliest. */
  step(): void {
    const shown = this.draft();
    if (shown === null || !this.offered()) return;
    const from = this.at();
    const trail = this.trail().map((one, index) => (index === from ? shown : one));
    const to = this.hasEarlier() ? from - 1 : trail.length - 1;
    this.trail.set(trail);
    this.at.set(to);
    this.draft.set(trail[to]);
  }
}

/**
 * Says that a revision may be missing its ending, and steps between it and the
 * drafts that came before it. Draws nothing while no draft is kept.
 *
 * @example
 * <qt-previous-draft-notice [previous]="previous" />
 */
@Component({
  selector: 'qt-previous-draft-notice',
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (previous().offered()) {
      <div class="qt-alert-warning text-sm flex flex-wrap items-center justify-between gap-2">
        <p role="status">{{
          previous().showing()
            ? 'This is an earlier draft. The latest revision, which may be missing its ending, is kept close at hand.'
            : 'This revision may be missing its ending. What came before it has been kept, in case you should prefer it.'
        }}</p>
        <button type="button" class="qt-button-secondary qt-button-sm" [disabled]="disabled()" (click)="previous().step()">{{
          previous().hasEarlier() ? 'Show the previous draft' : 'Show the revision'
        }}</button>
      </div>
    }
  `,
})
export class PreviousDraftNotice {
  readonly previous = input.required<Pick<PreviousDraft<unknown>, 'offered' | 'showing' | 'hasEarlier' | 'step'>>();
  readonly disabled = input(false, { transform: booleanAttribute });
}
