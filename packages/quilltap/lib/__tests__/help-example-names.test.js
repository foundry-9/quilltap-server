/**
 * Examples use invented instance names (spec 4.17 CLI surface §5.11): every
 * `--instance` / `-i` value in the catalogue's examples, the package README
 * and the help/cli-*.md pages is `Sandbox`, `Novel` or a `<placeholder>`.
 *
 * @jest-environment node
 */

'use strict';

const fs = require('fs');
const path = require('path');

const { loadCatalogue } = require('../cli/catalogue');

const REPO = path.join(__dirname, '..', '..', '..', '..');
// Case-insensitive: a page may show that "--instance sandbox" finds "Sandbox".
const ALLOWED = /^(Sandbox|Novel|<[^>]+>)$/i;

/** Every instance name a line passes with -i / --instance (either spelling). */
function instanceValues(text) {
  const out = [];
  const re = /(?:^|[\s`(])(?:--instance[ =]|-i )(?!-)([^\s`)'"]+)/g;
  let m;
  while ((m = re.exec(text)) !== null) out.push(m[1].replace(/[.,;:]+$/, ''));
  return out;
}

describe('instance names in examples', () => {
  it('the parser of this test finds both spellings', () => {
    expect(instanceValues('quilltap db schema --instance Sandbox; quilltap -i Novel logs; `--instance=<name>`'))
      .toEqual(['Sandbox', 'Novel', '<name>']);
  });

  it('the catalogue', () => {
    const bad = loadCatalogue().entries
      .flatMap((e) => e.examples.flatMap((ex) => instanceValues(ex).map((v) => `${e.name}: ${v}`)))
      .filter((line) => !ALLOWED.test(line.split(': ')[1]));
    expect(bad).toEqual([]);
  });

  const files = [
    'packages/quilltap/README.md',
    ...fs.readdirSync(path.join(REPO, 'help')).filter((f) => /^cli-.*\.md$/.test(f)).map((f) => `help/${f}`),
  ];

  /** The code in a Markdown page: fenced blocks and inline code spans. */
  function codeOf(markdown) {
    const fenced = [...markdown.matchAll(/```[^\n]*\n([\s\S]*?)```/g)].map((m) => m[1]);
    const prose = markdown.replace(/```[\s\S]*?```/g, '');
    const inline = [...prose.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
    return [...fenced, ...inline].join('\n');
  }

  it('code in a page is what the test reads', () => {
    expect(codeOf('Use `--instance` or `-d`.\n\n```bash\nquilltap logs --instance Novel\n```\n'))
      .toBe('quilltap logs --instance Novel\n\n--instance\n-d');
  });

  it.each(files)('%s', (rel) => {
    const bad = instanceValues(codeOf(fs.readFileSync(path.join(REPO, rel), 'utf8'))).filter((v) => !ALLOWED.test(v));
    expect(bad).toEqual([]);
  });
});
