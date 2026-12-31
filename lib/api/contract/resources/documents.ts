/**
 * The `/api/v1/documents` routes: every verb and the `?action=` names it answers.
 * Part of the API contract (`lib/api/contract/`); see `../define.ts`.
 */
import { defineResource, destructive, read, write } from '../define';

export const documents = defineResource({
  name: 'documents',
  summary: 'Document Mode operations on open documents (here the chat-less editor), not the document stores themselves',
  routes: {
    '/api/v1/documents': {
      GET: {
        actions: {
          'accessible-stores': read('List every document store that may be read and the General library for the document picker'),
        },
      },
      POST: {
        actions: {
          'recent-documents': read('List recently opened documents across all chats'),
          'open-document': write('Open a document, or create a blank one when no path is given, and record it in recent history'),
          'read-document': read("Read a document's content for the editor"),
          'resolve-document': read('Report whether a qtap:// target exists and what kind of thing it is'),
          'read-diagram-source': read('Read the source of a diagram file a Markdown image links to: a qtap:// target as the operator, a path relative to the document that holds the link, or an http(s) URL fetched on the server with a byte cap'),
          'write-document': write("Write a document's content; refused when the file changed since it was read. With createOnly, make a new file, refused when anything holds the name"),
          'rename-document': write("Rename a document's file and update recent history"),
          'delete-document': destructive("Delete a document's file"),
        },
      },
    },
  },
});
