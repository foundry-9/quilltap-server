import { TAB_KINDS } from '@/lib/workspace/types';

import { WORKSPACE_VIEWS } from './views';

describe('WORKSPACE_VIEWS', () => {
  it('has a view for every tab kind, and for nothing else', () => {
    expect(Object.keys(WORKSPACE_VIEWS).sort()).toEqual([...TAB_KINDS].sort());
  });

  it.each(TAB_KINDS)('loads the view of a %s tab', async (kind) => {
    expect(typeof (await WORKSPACE_VIEWS[kind]())).toBe('function');
  }, 60_000);
});
