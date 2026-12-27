/**
 * The door for a change to which documents a chat has open (#1165).
 *
 * A row's write publishes the `chatDocuments` hint, and the chat's mode is
 * written after it. Both are made inside `changeOpenDocuments`, which lets no
 * hint out until the change has ended. This fails when a file settles or
 * writes the mode more times than it opens the door.
 */

import { readSourceFiles, stripComments } from '../../../helpers/source-tree';

const DOOR = 'lib/chat-documents/document-mode.ts';

/** A call of the door (not its definition, and not a mention in an import). */
const CHANGE = /(?<!function )\bchangeOpenDocuments\(/g;
/** A call that settles a chat's mode from its open documents. */
const SETTLE = /(?<!function )\brefreshDocumentMode\(/g;
/**
 * A write of a chat's `documentMode` through the chats repository, whatever the
 * id is written as and whichever other fields go with it: the name anywhere in
 * the statement that the call opens.
 */
const WRITE = /\bchats\.update\((?:(?!\bchats\.update\()[^;]){0,400}?\bdocumentMode\b/g;

const count = (text: string, pattern: RegExp): number => text.match(pattern)?.length ?? 0;

/** How many times a source text opens the door, and how many times it would have to. */
function tally(source: string): { changes: number; needed: number } {
  const code = stripComments(source);
  return { changes: count(code, CHANGE), needed: count(code, SETTLE) + count(code, WRITE) };
}

describe('changeOpenDocuments is the door for a chat\'s document mode', () => {
  const sources = readSourceFiles({ roots: ['lib', 'server'], extensions: ['.ts'], exclude: [DOOR] })
    .map(({ rel, text }) => ({ rel, ...tally(text) }))
    .filter(({ needed }) => needed > 0);

  it('finds the callers it is about', () => {
    expect(sources.map(({ rel }) => rel)).toEqual(expect.arrayContaining([
      'server/routes/v1/chats/[id]/actions/documents.ts',
      'lib/tools/handlers/doc-edit/document-ui-handlers.ts',
      'lib/documents/core/delete-closing.ts',
      'lib/services/librarian-notifications/deleted-open-documents.ts',
    ]));
  });

  it('is opened once for each settling and each write of the mode in a file', () => {
    expect(sources.filter(({ changes, needed }) => changes < needed)).toEqual([]);
  });

  describe('counts', () => {
    it('a settling and a direct write together, not each against the whole', () => {
      const text = `
        await changeOpenDocuments(async () => { await refreshDocumentMode(repos, id); });
        await repos.chats.update(id, { documentMode: mode });
      `;
      expect(tally(text)).toEqual({ changes: 1, needed: 2 });
    });

    it('nothing in a comment or an import', () => {
      const text = `
        import { changeOpenDocuments, refreshDocumentMode } from '@/lib/chat-documents/document-mode';
        // changeOpenDocuments( is the door
        /* changeOpenDocuments(() => refreshDocumentMode(repos, id)) */
        await refreshDocumentMode(repos, id);
      `;
      expect(tally(text)).toEqual({ changes: 0, needed: 1 });
    });

    it('a write with a call for the id, other fields first, or the mode by shorthand', () => {
      expect(tally('await repos.chats.update(idOf(chat), { documentMode });').needed).toBe(1);
      expect(tally('await repos.chats.update(id, { title, documentMode: "split" } as Record<string, unknown>);').needed).toBe(1);
      expect(tally('await context.repos.chats.update(id, {\n  dividerPosition,\n  documentMode,\n});').needed).toBe(1);
      expect(tally('await repos.chats.update(a, { title }); const mode = chat.documentMode;').needed).toBe(0);
    });
  });
});
