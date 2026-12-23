/** What Home needs to have something to show, made through the server's API. Names and words are made up. */

import type { Instance } from '../support/instance';

export interface Arranged {
  characterId: string;
  /** The titles, oldest first. */
  titles: readonly string[];
  /** The newest chat: the one the resume card shows. */
  newestId: string;
  projectId: string;
}

const TITLES = ['The Lamp in the Boathouse', 'A Quarrel over Marmalade', 'Supper with the Cartographer'] as const;

export async function arrangeHome(instance: Instance): Promise<Arranged> {
  const { json: made } = await instance.api<{ character: { id: string } }>('/api/v1/characters', {
    method: 'POST',
    body: {
      name: 'Percival Thrupp',
      title: 'Keeper of the Lamp',
      description: 'A made-up lamp keeper.',
      personality: 'Dry, punctual, and kind to moths.',
    },
  });
  const characterId = made!.character.id;
  const { json: project } = await instance.api<{ project: { id: string } }>('/api/v1/projects', {
    method: 'POST',
    body: { name: 'The Lighthouse Papers', description: 'Notes on a lighthouse nobody built.' },
  });

  const { json: profiles } = await instance.api<{ profiles: { id: string }[] }>('/api/v1/connection-profiles');
  const connectionProfileId = profiles!.profiles[0]!.id;

  // A chat needs a character the operator plays: the one first run made.
  const { json: cast } = await instance.api<{ characters: { id: string; controlledBy?: string }[] }>('/api/v1/characters');
  const operatorId = cast!.characters.find((character) => character.controlledBy === 'user')!.id;

  let newestId = '';
  for (const title of TITLES) {
    const { json } = await instance.api<{ chat: { id: string } }>('/api/v1/chats', {
      method: 'POST',
      body: {
        title,
        participants: [
          { type: 'CHARACTER', characterId, connectionProfileId, controlledBy: 'llm' },
          { type: 'CHARACTER', characterId: operatorId, controlledBy: 'user' },
        ],
      },
    });
    newestId = json!.chat.id;
  }
  return { characterId, titles: TITLES, newestId, projectId: project!.project.id };
}
