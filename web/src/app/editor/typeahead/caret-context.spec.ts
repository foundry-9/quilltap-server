import { NodeSelection, TextSelection } from 'prosemirror-state';

import { clearBody } from '../../testing/dom';
import { editorSchema } from '../schema';
import { blockLinesText, caretContext, gluedToPreviousRun, inlineText } from './caret-context';
import { mountTypeaheadEditor, type TypeaheadHarness } from './spec-harness';

describe('the caret`s context', () => {
  let h: TypeaheadHarness;
  const { nodes, marks } = editorSchema;

  beforeEach(() => {
    h = mountTypeaheadEditor(() => []);
  });

  afterEach(() => {
    h.destroy();
    clearBody();
  });

  const context = () => caretContext(h.view.state);

  it('reads the caret`s run and where it starts', () => {
    h.seed('hello :smi');

    expect(context()).toEqual({ text: 'hello :smi', start: 1, previousText: null, startsLine: true });
  });

  it('stops at the caret', () => {
    h.seed('hello there');
    h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, 6)));

    expect(context()!.text).toBe('hello');
  });

  it('reads only the caret`s own run, and names the text before it', () => {
    h.seedAfterBoldRun('bold', ':smi');

    expect(context()).toEqual({ text: ':smi', start: 5, previousText: 'bold', startsLine: false });
  });

  it('starts a line after a line break', () => {
    h.seedLines('first', '@ari');

    expect(context()).toEqual({ text: '@ari', start: 7, previousText: '\n', startsLine: true });
  });

  it('reads a document reference before the run as its Markdown', () => {
    h.seedAfterChip(' and');

    expect(context()!.previousText).toBe('#[notes.md](qtap://store/notes.md)');
    expect(context()!.startsLine).toBe(false);
  });

  it('gives the text that opens a link no run before it', () => {
    const link = marks['link'].create({ href: 'https://example.com' });
    h.seedBlock(nodes['paragraph'].create(null, [editorSchema.text('see'), editorSchema.text(':smi', [link])]));

    expect(context()).toEqual({ text: ':smi', start: 4, previousText: null, startsLine: false });
  });

  it('is null in a code block, in inline code, with a range selected, on a chip, and with no text before the caret', () => {
    h.seedCodeBlock(':smi');
    expect(context()).toBeNull();

    h.seedInlineCode(':smi');
    expect(context()).toBeNull();

    h.seed('hello');
    h.view.dispatch(h.view.state.tr.setSelection(TextSelection.create(h.view.state.doc, 2, 4)));
    expect(context()).toBeNull();

    h.seedAfterChip(' and');
    h.view.dispatch(h.view.state.tr.setSelection(NodeSelection.create(h.view.state.doc, 1)));
    expect(context()).toBeNull();

    h.seed('');
    expect(context()).toBeNull();
  });

  it('reads a block line by line', () => {
    const block = nodes['paragraph'].create(null, [
      editorSchema.text('one'),
      nodes['line_break'].create(),
      nodes['doc_ref'].create({ uri: 'qtap://store/a.md', displayName: 'a.md' }),
      editorSchema.text(' two'),
    ]);

    expect(blockLinesText(block)).toBe('one\n#[a.md](qtap://store/a.md) two');
    expect(inlineText(nodes['line_break'].create())).toBe('\n');
  });

  it('calls an opener glued only at the start of a run that follows a word', () => {
    h.seedAfterBoldRun('bold', ':smi');
    expect(gluedToPreviousRun(context()!, 0)).toBe(true);
    // An opener further in is judged by the trigger rule within the run.
    expect(gluedToPreviousRun(context()!, 2)).toBe(false);

    h.seedAfterBoldRun('bold ', ':smi');
    expect(gluedToPreviousRun(context()!, 0)).toBe(false);

    h.seed(':smi');
    expect(gluedToPreviousRun(context()!, 0)).toBe(false);
  });
});
