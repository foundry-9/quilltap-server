/** What the character page's specs share: a character held by a pretend server, and the page over it. Imported by `*.spec.ts` files only. */

import type { DebugElement } from '@angular/core';
import { By } from '@angular/platform-browser';
import { expect } from 'vitest';

import type { Character } from '@/lib/ui/character/types';

import '../../editor/spec-harness';
import { RichEditor } from '../../editor/rich-editor';
import { jsonResponse, type RouteAnswer } from '../../testing/query-harness';
import { mountAurora, text, type AuroraBed } from '../aurora/spec-harness';
import { CharacterPage } from './character-page';

export const ID = 'c1';
export const DETAIL = `/api/v1/characters/${ID}`;

/** A character with nothing written: only a name and a vault. */
export function blank(fields: Partial<Character> = {}): Character {
  return {
    id: ID,
    name: 'Ada',
    title: null,
    identity: null,
    description: null,
    manifesto: null,
    personality: null,
    firstMessage: null,
    exampleDialogues: null,
    aliases: [],
    pronouns: null,
    birthday: null,
    isFavorite: false,
    npc: false,
    controlledBy: 'llm',
    kind: 'roleplay',
    scenarios: [],
    systemPrompts: [],
    metadata: {},
    characterDocumentMountPointId: 's1',
    physicalDescription: null,
    archivedAt: null,
    tags: [],
    createdAt: '2026-01-02T00:00:00.000Z',
    updatedAt: '2026-01-02T00:00:00.000Z',
    ...fields,
  } as unknown as Character;
}

export interface PretendServer {
  routes: Record<string, RouteAnswer>;
  character: () => Character;
  /** Change the row as something other than the page would. */
  rewrite: (fields: Partial<Character>) => void;
}

/** A server that holds one character: what is PUT is what the next GET answers. */
export function server(fields: Partial<Character> = {}, routes: Record<string, RouteAnswer> = {}): PretendServer {
  let row = blank(fields);
  return {
    character: () => row,
    rewrite: (change) => (row = { ...row, ...change }),
    routes: {
      [`GET ${DETAIL}`]: () => ({ character: row }),
      [`PUT ${DETAIL}`]: ({ body }) => ({ character: (row = { ...row, ...(body as Partial<Character>) }) }),
      [`GET ${DETAIL}?action=stats`]: { stats: null, groups: [], vault: null },
      [`GET ${DETAIL}/prompts`]: { prompts: [] },
      [`GET ${DETAIL}/subprompts`]: { subprompts: [] },
      'GET /api/v1/characters?controlledBy=user': { characters: [] },
      ...routes,
    },
  };
}

/** The whole page over `routes`, once the character is drawn. */
export async function openPage(routes: Record<string, RouteAnswer>, inputs: Record<string, unknown> = {}): Promise<AuroraBed<CharacterPage>> {
  const bed = await mountAurora(CharacterPage, { routes, inputs: { characterId: ID, ...inputs } });
  await bed.until(() => expect(text(bed.element.querySelector('h1'))).not.toBe(''));
  return bed;
}

/** The writes asked for, as `METHOD url` and body, in order. */
export const writes = (bed: Pick<AuroraBed<unknown>, 'requests'>) =>
  bed.requests.filter(({ method }) => method !== 'GET').map(({ method, url, body }) => ({ asked: `${method} ${url}`, body }));

/** The bodies of the character's own PUTs. */
export const puts = (bed: Pick<AuroraBed<unknown>, 'requests'>) =>
  writes(bed)
    .filter(({ asked }) => asked === `PUT ${DETAIL}`)
    .map(({ body }) => body);

/** The card titled `title`. */
export function card(title: string): HTMLElement {
  const found = [...document.querySelectorAll<HTMLElement>('section')].find((one) => text(one.querySelector('h2'))?.startsWith(title));
  if (!found) throw new Error(`No card titled ${title}`);
  return found;
}

/** The editor whose accessible name is `label`. */
export function editor(root: DebugElement, label: string): RichEditor {
  const found = root.queryAll(By.directive(RichEditor)).find((one) => (one.componentInstance as RichEditor).ariaLabel() === label);
  if (!found) throw new Error(`No editor named ${label}`);
  return found.componentInstance as RichEditor;
}

/** Choose an option by its value, as a person would. */
export function choose(select: HTMLSelectElement, value: string): void {
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

export const saveState = () => document.querySelector('[data-save-state]')?.getAttribute('data-save-state');

export const refusal = (error: string, status = 400) => jsonResponse({ error }, status);

