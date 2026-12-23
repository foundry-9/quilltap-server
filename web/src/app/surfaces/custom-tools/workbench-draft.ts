import { Injectable, computed, linkedSignal, signal, untracked } from '@angular/core';

import {
  defaultWardrobeVantage,
  draftIsValid,
  issuesAt,
  newDraft,
  validateDraft,
  type DraftIssue,
  type ToolDraft,
} from '@/lib/pascal/tool-draft';
import type { WardrobeVantage } from '@/lib/pascal/wardrobe-vantage.types';

import { injectCustomToolDestinations } from './destinations';

/**
 * The definition on the bench: the draft every section of the form reads and
 * changes, what is wrong with it, and whose wardrobe is being browsed. One
 * for each editor. React hands these down as props; here a section changes
 * the draft as it stands now, so two changes made in one breath (a field left
 * by pressing a button) both stay.
 */
@Injectable()
export class WorkbenchDraft {
  private readonly held = signal<ToolDraft | null>(null);
  /** Nothing while a file that will not read is being mended as text. */
  readonly loaded = this.held.asReadonly();
  private readonly blank = newDraft();
  /** The draft, for a section drawn only while there is one. */
  readonly draft = computed(() => this.held() ?? this.blank);
  /** How many changes have been made. A save lands the count it was sent at. */
  readonly changes = signal(0);

  readonly issues = computed(() => {
    const draft = this.held();
    return draft ? validateDraft(draft) : [];
  });
  readonly valid = computed(() => {
    const draft = this.held();
    return draft !== null && draftIsValid(draft);
  });

  /** The store the file is kept in. */
  readonly keptIn = signal<string | null>(null);
  /** The store a new definition is headed for, when a link named one. */
  readonly headedFor = signal<string | null>(null);
  private readonly home = computed(() => this.keptIn() ?? this.headedFor());
  private readonly destinationsQuery = injectCustomToolDestinations();
  readonly destinations = computed(() => this.destinationsQuery.data());
  readonly vantageChosen = signal(false);
  /**
   * Whose wardrobe the side effects and the bench look through. It is the
   * editor's alone, never the file's. It opens on the store the file lives in
   * and follows the file, until one is chosen by hand.
   */
  readonly vantage = linkedSignal<string | null, WardrobeVantage>({
    source: () => (this.destinations() ? `loaded|${this.home() ?? ''}` : null),
    computation: (seed, previous) =>
      untracked(() => {
        const destinations = this.destinations();
        if (seed === null || !destinations || this.vantageChosen()) return previous?.value ?? { kind: 'none' };
        return defaultWardrobeVantage(this.home(), destinations);
      }),
  });

  /** The outcome a bench roll has just landed on, lit for a moment. */
  readonly litOutcomeId = signal<string | null>(null);

  load(draft: ToolDraft | null): void {
    this.held.set(draft);
  }

  change(edit: (draft: ToolDraft) => ToolDraft): void {
    const draft = this.held();
    if (!draft) return;
    this.held.set(edit(draft));
    this.changes.update((count) => count + 1);
  }

  patch(partial: Partial<ToolDraft>): void {
    this.change((draft) => ({ ...draft, ...partial }));
  }

  chooseVantage(vantage: WardrobeVantage): void {
    this.vantageChosen.set(true);
    this.vantage.set(vantage);
  }

  messages(severity: DraftIssue['severity'], where: (place: DraftIssue['where']) => boolean): string[] {
    return issuesAt(this.issues(), severity, where).map((issue) => issue.message);
  }

  /** The first fault at a place, or nothing. */
  fault(where: (place: DraftIssue['where']) => boolean): string | null {
    return this.messages('error', where)[0] ?? null;
  }
}
