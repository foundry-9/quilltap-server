import { Injectable, computed, inject, signal } from '@angular/core';
import { QueryClient } from '@tanstack/angular-query';

import type { CharacterResponse } from '@/lib/api/contract/responses/characters';
import type { CharacterPageSection } from '@/lib/characters/page-sections';
import { queryKeys } from '@/lib/query/keys';
import type { Character } from '@/lib/ui/character/types';

import { injectCharacterAutosave } from './character-autosave';
import { injectCharacterPageSupport, injectCharacterStats } from './character-data';

/** What the page is made with: it hands these to its context once, as it is made. */
export interface CharacterPageSource {
  characterId: () => string;
  character: () => Character;
  goToSection: (section: CharacterPageSection, anchor?: string) => void;
}

/**
 * What every section of the character page shares: the row, the save model,
 * the reference data and the page's own commands. The port of
 * `CharacterPageContext` (`app/aurora/[id]/CharacterPageContext.tsx`).
 * Provided by the loaded page, so a section (or a card another lane draws in
 * one) takes it with `inject(CharacterPageContext)`.
 */
@Injectable()
export class CharacterPageContext {
  private readonly queryClient = inject(QueryClient);
  private source!: CharacterPageSource;

  readonly characterId = computed(() => this.source.characterId());
  /** The character as last read, with any optimistic change. */
  readonly character = computed(() => this.source.character());
  readonly name = computed(() => this.character().name);
  /** True for an archived character: everything is drawn, nothing writes. */
  readonly readOnly = computed(() => Boolean(this.character().archivedAt));

  readonly autosave = injectCharacterAutosave(this.characterId);
  private readonly counts = injectCharacterStats(this.characterId);
  readonly stats = this.counts.stats;
  readonly groups = this.counts.groups;
  readonly vault = this.counts.vault;
  readonly refetchStats = this.counts.refetch;

  private readonly support = injectCharacterPageSupport();
  readonly profiles = this.support.profiles;
  readonly userControlledCharacters = this.support.userControlledCharacters;
  readonly defaultPartnerId = computed(() => this.character().defaultPartnerId ?? null);
  readonly defaultPartnerName = computed(
    () => this.userControlledCharacters().find((one) => one.id === this.defaultPartnerId())?.name ?? null,
  );

  private readonly rewrites = signal(0);
  /** Goes up after a generator or a bulk tool rewrote the row: the editors take it afresh. */
  readonly externalToken = this.rewrites.asReadonly();

  connect(source: CharacterPageSource): void {
    this.source = source;
  }

  goToSection(section: CharacterPageSection, anchor?: string): void {
    this.source.goToSection(section, anchor);
  }

  /** Read the row and its counts again, then have the editors take them. */
  async reload(): Promise<void> {
    await Promise.all([
      this.queryClient.invalidateQueries({ queryKey: queryKeys.characters.detail(this.characterId()) }),
      this.refetchStats(),
    ]);
    this.rewrites.update((n) => n + 1);
  }

  /** The row as the cache holds it now: after a flush, what the page last drew may be older. */
  latest(): Character {
    return (
      this.queryClient.getQueryData<CharacterResponse>(queryKeys.characters.detail(this.characterId()))?.character ?? this.character()
    );
  }
}
