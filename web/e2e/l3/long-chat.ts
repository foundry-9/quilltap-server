/** A chat too long to be drawn whole, for the Salon's specs (5.0 port, lane L3). */

import type { Instance } from '../support/instance';

export const LINES = 240;

/** A chat of many lines, brought in from another program's file, each ending with `more`. */
export async function importLongChat(instance: Instance, title: string, more = ''): Promise<string> {
  const { json: profiles } = await instance.api<{ profiles: Array<{ id: string }> }>('/api/v1/connection-profiles');
  const connectionProfileId = profiles!.profiles[0].id;
  const messages = Array.from({ length: LINES }, (_, index) => ({
    name: index % 2 ? 'Percival Quoin' : 'Ada Thimble',
    is_user: index % 2 === 0,
    is_name: true,
    send_date: Date.UTC(2026, 9, 1, 9, index),
    mes: `Entry ${index + 1} of the log. ${'The tide came in and went out again. '.repeat(1 + (index % 7) * 6)}${more}`,
  }));
  const { json } = await instance.api<{ id: string }>('/api/v1/chats?action=import', {
    method: 'POST',
    body: {
      title,
      chatData: { messages },
      defaultConnectionProfileId: connectionProfileId,
      createMemories: false,
      mappings: [
        { speakerName: 'Ada Thimble', isUser: true, mappingType: 'create_character', entityName: 'Ada Thimble', controlledBy: 'user' },
        { speakerName: 'Percival Quoin', isUser: false, mappingType: 'create_character', entityName: 'Percival Quoin', connectionProfileId, controlledBy: 'llm' },
      ],
    },
  });
  return json!.id;
}
