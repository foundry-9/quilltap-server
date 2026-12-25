import { ALL_SEARCH_TYPES } from '@/lib/schemas/search.types';

import { TYPE_ICONS, TYPE_LABELS, TYPE_LABELS_PLURAL } from './types';

describe('the search type labels', () => {
  it('names every search type, singular and plural, with an icon', () => {
    for (const type of ALL_SEARCH_TYPES) {
      expect(TYPE_ICONS[type]).toBeTruthy();
      expect(TYPE_LABELS[type]).toBeTruthy();
      expect(TYPE_LABELS_PLURAL[type]).toBeTruthy();
    }
    expect(Object.keys(TYPE_LABELS).sort()).toEqual([...ALL_SEARCH_TYPES].sort());
  });

  it('keeps the wording of the React labels', () => {
    expect(TYPE_LABELS).toEqual({
      chats: 'Chat',
      characters: 'Character',
      tags: 'Tag',
      memories: 'Memory',
      messages: 'Message',
      documents: 'Document',
    });
    expect(TYPE_LABELS_PLURAL.memories).toBe('Memories');
  });
});
