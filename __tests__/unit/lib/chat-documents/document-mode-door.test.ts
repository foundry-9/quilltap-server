/**
 * The door for a change to which documents a chat has open (#1165).
 *
 * A row's write publishes the `chatDocuments` hint, and the chat's mode is
 * written after it. Both are made inside `changeOpenDocuments`, which lets no
 * hint out until the change has ended. This fails when a file settles the mode
 * outside one.
 */

import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';

const ROOT = path.resolve(__dirname, '../../../..');
const DOOR = 'lib/chat-documents/document-mode.ts';

function sourceFiles(): string[] {
  return execFileSync('git', ['ls-files', 'lib', 'server'], { cwd: ROOT, encoding: 'utf8' })
    .split('\n')
    .filter((file) => file.endsWith('.ts') && !file.includes('__tests__') && file !== DOOR);
}

describe('changeOpenDocuments is the door for a chat\'s document mode', () => {
  const sources = sourceFiles().map((file) => ({ file, text: fs.readFileSync(path.join(ROOT, file), 'utf8') }));

  it('finds the callers it is about', () => {
    expect(sources.filter(({ text }) => text.includes('refreshDocumentMode(')).length).toBeGreaterThan(2);
  });

  it('is around every call of refreshDocumentMode', () => {
    const outside = sources
      .filter(({ text }) => text.includes('refreshDocumentMode('))
      .filter(({ text }) => {
        const calls = text.split('refreshDocumentMode(').length - 1;
        const changes = text.split('changeOpenDocuments(').length - 1;
        return changes < calls;
      })
      .map(({ file }) => file);
    expect(outside).toEqual([]);
  });

  it('is around every write of a chat\'s documentMode by the server', () => {
    const writers = sources
      .filter(({ text }) => /chats\.update\([^)]*\{\s*documentMode\b/.test(text))
      .filter(({ text }) => !text.includes('changeOpenDocuments('))
      .map(({ file }) => file);
    expect(writers).toEqual([]);
  });
});
