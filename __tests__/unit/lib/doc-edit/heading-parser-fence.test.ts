/**
 * What a heading of a Markdown document is has one answer, `parseHeadingTree`
 * (`lib/doc-edit/markdown-parser.ts`). A pattern of one's own takes a comment in
 * a code block for a heading, and misses one in a file with Windows line ends.
 */
import { defineFence } from '../../../helpers/fence';

defineFence({
  name: 'only the parser takes the text of a heading out of a line',
  door: 'parseHeadingTree (lib/doc-edit/markdown-parser.ts)',
  roots: ['lib', 'server'],
  sees: ['lib/doc-edit/markdown-parser.ts', 'lib/mount-index/chunker.ts'],
  find: /\^\(?#(?:\+|\{\d,\d?\})?\)?\\s[+*]\(/g,
  allowed: {
    'lib/doc-edit/markdown-parser.ts': 'It is the parser.',
    'lib/help/help-doc-sync.ts': 'The title of a page that ships with Quilltap, whose first line is that heading.',
  },
  // The title of a scenario file without a `name`, and of a garment file without a `title`.
  baseline: { 'lib/characters/vault/parsers.ts': 1, 'lib/wardrobe/vault-parsers.ts': 1 },
  catches: [
    'const HEADING = /^(#{1,6})\\s+(.+)$/;',
    'const title = line.match(/^#\\s+(.+)$/)?.[1];',
    'const title = /^#+\\s*(.*)/m.exec(text);',
  ],
  passes: [
    'const headings = parseHeadingTree(text);',
    'const plain = text.replace(/^#{1,6}\\s+/gm, \'\');',
    'const isHeading = /^#{1,6}\\s/.test(line);',
  ],
});
