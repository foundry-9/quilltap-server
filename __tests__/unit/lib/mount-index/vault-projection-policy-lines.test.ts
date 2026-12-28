/**
 * A record rendered again from its fields keeps the policy lines its file had:
 * `character_read: false` and its siblings are no field of any record, so a
 * projection that wrote the render alone opened a file the person had closed.
 */
jest.mock('@/lib/logger', () => {
  const makeLogger = (): Record<string, unknown> => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(), child: jest.fn(() => makeLogger()),
  });
  return { logger: makeLogger() };
});

import { withPolicyLinesOf } from '@/lib/mount-index/vault-projection';
import { policyFor } from '@/lib/doc-edit/document-policy';

const rendered = '---\nid: lighthouse\nname: Lighthouse\n---\n\nIt has stood since the storm.\n';
const policyOf = (text: string) => policyFor('Atlas/Lighthouse.md', 'markdown', text);

describe('withPolicyLinesOf', () => {
  it('keeps each policy line of the file before, and the render is otherwise as it was', () => {
    const before = '---\nid: lighthouse\nname: Old name\ncharacter_read: false\n---\n\nOld text.\n';
    const kept = withPolicyLinesOf(before, rendered);
    expect(policyOf(kept)).toEqual({ embed: false, characterRead: false, characterWrite: false });
    expect(kept).toContain('name: Lighthouse');
    expect(kept.endsWith('\n\nIt has stood since the storm.\n')).toBe(true);

    const readOnly = withPolicyLinesOf('---\nid: lighthouse\ncharacter_write: false\nembed: false\n---\n', rendered);
    expect(policyOf(readOnly)).toEqual({ embed: false, characterRead: true, characterWrite: false });
  });

  it('changes nothing where the file before had no policy line, no frontmatter, or was not there', () => {
    for (const before of ['---\nid: lighthouse\nname: Old name\n---\nText.\n', 'No frontmatter here.\n', '', null, undefined]) {
      expect(withPolicyLinesOf(before, rendered)).toBe(rendered);
    }
  });

  it('leaves a key the render sets itself to the render, and gives a render without frontmatter the lines', () => {
    const own = '---\nid: lighthouse\ncharacter_read: true\n---\nBody.\n';
    expect(withPolicyLinesOf('---\ncharacter_read: false\n---\n', own)).toBe(own);
    const bare = withPolicyLinesOf('---\ncharacter_read: false\n---\nOld.\n', 'Body only.\n');
    expect(policyOf(bare).characterRead).toBe(false);
    expect(bare.endsWith('Body only.\n')).toBe(true);
  });
});
