/**
 * The character page's reads besides the row itself (`data/character.ts`).
 * The port of `useCharacterStats` and `useCharacterPageSupport`
 * (`components/characters/hooks/useCharacter.ts`). Each is called in an
 * injection context.
 */

import { computed, inject, type Signal } from '@angular/core';
import { injectQuery } from '@tanstack/angular-query';

import { orderProfilesByChatUse } from '@/lib/llm/profile-usage';
import { apiFetch } from '@/lib/query/fetcher';
import { queryKeys } from '@/lib/query/keys';
import type { CharacterStats, CharacterVaultSummary, GroupBadge, UserControlledCharacter } from '@/lib/ui/character/types';

import { injectCharactersList } from '../../data/characters-list';
import { injectConnectionProfiles } from '../../data/profiles';
import { RealtimeService } from '../../data/realtime.service';

interface CharacterStatsResponse {
  stats: CharacterStats | null;
  groups: GroupBadge[];
  vault: CharacterVaultSummary | null;
}

const NO_GROUPS: GroupBadge[] = [];

/** The header's counts, the character's groups and the vault's summary. */
export interface CharacterStatsRead {
  stats: Signal<CharacterStats | null>;
  groups: Signal<GroupBadge[]>;
  vault: Signal<CharacterVaultSummary | null>;
  refetch: () => Promise<unknown>;
}

export function injectCharacterStats(characterId: () => string): CharacterStatsRead {
  const query = injectQuery(() => {
    const id = characterId();
    return {
      queryKey: queryKeys.characters.stats(id),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        apiFetch<CharacterStatsResponse>(`/api/v1/characters/${id}?action=stats`, { signal, cache: 'no-store' }),
    };
  });
  // The counts take in the character's own wardrobe and Inventory shelf, whose
  // topics carry no character id: a write to either reads the counts again.
  const realtime = inject(RealtimeService);
  const refetch = () => query.refetch();
  realtime.onTopic('inventory', () => void refetch());
  realtime.onTopic('wardrobe', () => void refetch());
  return {
    stats: computed(() => query.data()?.stats ?? null),
    groups: computed(() => query.data()?.groups ?? NO_GROUPS),
    vault: computed(() => query.data()?.vault ?? null),
    refetch,
  };
}

/** A connection profile, as far as the page's picker reads one. */
export interface ProfileChoice {
  id: string;
  name: string;
}

const NO_PROFILES: ProfileChoice[] = [];
const NO_PARTNERS: UserControlledCharacter[] = [];

/** The profiles most used for chat first, as every picker for a chat lists them. */
const byChatUse = (rows: Array<Record<string, unknown>>): ProfileChoice[] =>
  orderProfilesByChatUse(rows).map((row) => ({ id: row['id'] as string, name: (row['name'] as string) || '' }));

const toPartners = (rows: Array<{ id: string; name: string; title?: string | null }>): UserControlledCharacter[] =>
  rows.map(({ id, name, title }) => ({ id, name, title: title ?? null }));

/** The connection profiles and the characters the operator plays. */
export function injectCharacterPageSupport(): {
  profiles: Signal<ProfileChoice[]>;
  userControlledCharacters: Signal<UserControlledCharacter[]>;
} {
  const profiles = injectConnectionProfiles<Record<string, unknown>, ProfileChoice[]>({ select: byChatUse, staleTime: Infinity });
  const partners = injectCharactersList<{ id: string; name: string; title?: string | null }, UserControlledCharacter[]>(
    { controlledBy: 'user' },
    { select: toPartners },
  );
  return {
    profiles: computed(() => profiles.data() ?? NO_PROFILES),
    userControlledCharacters: computed(() => partners.data() ?? NO_PARTNERS),
  };
}
