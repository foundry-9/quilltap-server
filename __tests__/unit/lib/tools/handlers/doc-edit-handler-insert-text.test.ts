/**
 * doc_insert_text at the start or the end of a file puts the text on lines of
 * its own, whatever the file or the text leaves off, and leaves a byte order mark
 * and front matter where they are. Beside an anchor it is put exactly there.
 */
import { executeDocEditTool } from '@/lib/tools/handlers/doc-edit-handler';
import { readDocumentForEdit, writeDocument } from '@/lib/documents/core';
import { resolveDocEditPath } from '@/lib/doc-edit';

jest.mock('@/lib/doc-edit', () => ({
  ...jest.requireActual('@/lib/doc-edit'),
  resolveDocEditPath: jest.fn(),
}));
jest.mock('@/lib/documents/core', () => ({
  ...jest.requireActual('@/lib/documents/core'),
  readDocumentForEdit: jest.fn(),
  writeDocument: jest.fn(),
}));
jest.mock('@/lib/doc-edit/uri-producers', () => ({
  ...jest.requireActual('@/lib/doc-edit/uri-producers'),
  uriForResolvedPath: jest.fn(async () => 'qtap://notes/quay.md'),
}));
jest.mock('@/lib/services/librarian-notifications/writer', () => ({
  ...jest.requireActual('@/lib/services/librarian-notifications/writer'),
  postLibrarianWriteAnnouncement: jest.fn(),
}));

const BOM = '\uFEFF';

type Position = { at: 'start' | 'end' } | { before: string } | { after: string };

/** The file after the tool has run on it, and the line the tool says the text is on. */
async function insert(file: string, content: string, position: Position, name = 'quay.md') {
  jest.mocked(resolveDocEditPath).mockResolvedValue({
    absolutePath: '', scope: 'document_store', mountPointId: 'store-1', mountPointName: 'Notes',
    mountType: 'database', basePath: '', relativePath: name,
  } as never);
  jest.mocked(readDocumentForEdit).mockResolvedValue({ content: file, mtime: 1, size: file.length } as never);
  jest.mocked(writeDocument).mockReset().mockResolvedValue({ mtime: 2 } as never);

  const outcome = await executeDocEditTool(
    'doc_insert_text',
    { scope: 'document_store', mount_point: 'Notes', path: name, content, position },
    { userId: 'user-1', operatorOverride: true } as never,
  );
  expect(outcome.error).toBeUndefined();
  return {
    text: jest.mocked(writeDocument).mock.calls[0][1],
    line: (outcome.result as { line_number: number }).line_number,
    said: outcome.formattedText,
  };
}

describe.each([['Unix', '\n'], ['Windows', '\r\n']])('in a file with %s line ends', (_what, lineEnd) => {
  const inFile = (...lines: string[]) => lines.join(lineEnd);

  it('text at the end leaves a last line with no line end whole', async () => {
    expect(await insert(inFile('# Quay', 'The tide is out.'), '## Next', { at: 'end' }))
      .toMatchObject({ text: inFile('# Quay', 'The tide is out.', '## Next'), line: 3 });
  });

  it('text at the start leaves the first line whole', async () => {
    expect(await insert(inFile('# Quay', 'The tide is out.', ''), '# Harbour', { at: 'start' }))
      .toMatchObject({ text: inFile('# Harbour', '# Quay', 'The tide is out.', ''), line: 1 });
  });

  it('text that has its line end, or a file that does, gains nothing extra', async () => {
    const file = inFile('# Quay', 'The tide is out.');
    expect((await insert(file, `${lineEnd}## Next`, { at: 'end' })).text).toBe(inFile(file, '## Next'));
    expect((await insert(file + lineEnd, '## Next', { at: 'end' })).text).toBe(inFile(file, '## Next'));
    expect((await insert(file, `# Harbour${lineEnd}`, { at: 'start' })).text).toBe(inFile('# Harbour', file));
  });

  it('text at the start goes below front matter, and the properties stay properties', async () => {
    const block = inFile('---', 'title: The Quay', 'character_write: true', '---');
    expect(await insert(inFile(block, '# Quay', ''), '# Harbour', { at: 'start' })).toMatchObject({
      text: inFile(block, '# Harbour', '# Quay', ''), line: 5, said: expect.stringContaining('below its front matter'),
    });
    expect(await insert(block, '# Harbour', { at: 'start' })).toMatchObject({ text: inFile(block, '# Harbour'), line: 5 });
  });

  it('text at the start goes above what is no set of properties, so a divider can be given a line above it', async () => {
    for (const block of [['It rained all night.'], ['# Quay'], []]) {
      const file = inFile('---', ...block, '---', '# Lamps', '');
      expect(await insert(file, 'Notes', { at: 'start' })).toMatchObject({ text: inFile('Notes', file), line: 1 });
    }
    const unclosed = inFile('---', '# Quay', '');
    expect((await insert(unclosed, 'Notes', { at: 'start' })).text).toBe(inFile('Notes', unclosed));
  });

  it('a byte order mark stays the first thing in the file', async () => {
    const file = inFile('# Quay', 'The tide is out.', '');
    expect(await insert(BOM + file, '# Harbour', { at: 'start' }))
      .toMatchObject({ text: BOM + inFile('# Harbour', file), line: 1 });
    const block = inFile('---', 'title: The Quay', '---', '');
    expect((await insert(BOM + block + file, '# Harbour', { at: 'start' })).text).toBe(BOM + block + inFile('# Harbour', file));
  });

  it('text beside an anchor is put exactly there', async () => {
    const file = inFile('# Quay', 'The tide is out.');
    expect((await insert(file, ' It rains.', { after: 'The tide is out.' })).text).toBe(`${file} It rains.`);
    expect((await insert(file, 'Old ', { before: 'Quay' })).text).toBe(inFile('# Old Quay', 'The tide is out.'));
  });
});

it('an empty file, one that holds only a byte order mark, and empty text gain no line end', async () => {
  for (const at of ['start', 'end'] as const) {
    expect(await insert('', '# Quay', { at })).toMatchObject({ text: '# Quay', line: 1 });
    expect(await insert(BOM, '# Quay', { at })).toMatchObject({ text: `${BOM}# Quay`, line: 1 });
    expect((await insert('The tide is out.', '', { at })).text).toBe('The tide is out.');
  }
});

it('only Markdown has front matter to go below: a YAML file takes text at its very top', async () => {
  const file = '---\ntide: out\n---\nlamps: lit\n';
  expect((await insert(file, '# Settings', { at: 'start' }, 'quay.yaml')).text).toBe(`# Settings\n${file}`);
});
