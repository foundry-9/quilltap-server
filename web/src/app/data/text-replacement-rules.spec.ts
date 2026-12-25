import { configureQueryTestBed, createTestQueryClient, inContext, routedFetch } from '../testing/query-harness';
import { injectTextReplacementRules } from './text-replacement-rules';

describe('the text-replacement rules', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('are compiled once they load, and do nothing before', async () => {
    const rule = { id: 'one', fromText: 'teh', toText: 'the', caseSensitive: false, enabled: true };
    vi.stubGlobal('fetch', routedFetch({ 'GET /api/v1/settings/text-replacements': { rules: [rule] } }).fetchImpl);
    configureQueryTestBed(createTestQueryClient());
    const rules = inContext(() => injectTextReplacementRules());
    const empty = rules.compiled();
    expect(rules.rules()).toBeUndefined();
    await vi.waitFor(() => expect(rules.rules()).toEqual([rule]));
    expect(rules.compiled()).not.toBe(empty);
  });
});
