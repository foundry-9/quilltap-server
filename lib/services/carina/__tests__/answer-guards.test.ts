/**
 * Unit tests for the Carina answer guards: the Max Tokens cap on the answerer's
 * call and the coherence check on its finished reply.
 *
 * The coherence fixtures are invented. The honest ones cover the text a real
 * answer may carry — other languages, mixed Japanese and Latin, Greek in a
 * technical word, code, URLs, a glossary across several scripts — and must all
 * pass; the broken ones mimic the two shapes a hot sampler produces.
 */

import {
  assessAnswerCoherence,
  capCarinaModelParams,
  CARINA_MAX_ANSWER_TOKENS,
} from '../answer-guards';

describe('capCarinaModelParams', () => {
  it('lowers a Max Tokens above the cap and keeps the other knobs', () => {
    const { params, capped, profileMaxTokens } = capCarinaModelParams({
      max_tokens: 384000,
      temperature: 1.3,
      top_p: 0.95,
      reasoning_effort: 'none',
    });
    expect(params).toEqual({
      max_tokens: CARINA_MAX_ANSWER_TOKENS,
      temperature: 1.3,
      top_p: 0.95,
      reasoning_effort: 'none',
    });
    expect(capped).toBe(true);
    expect(profileMaxTokens).toBe(384000);
  });

  it('keeps a Max Tokens already below the cap', () => {
    const { params, capped } = capCarinaModelParams({ max_tokens: 1200 });
    expect(params).toEqual({ max_tokens: 1200 });
    expect(capped).toBe(false);
  });

  it('sets the cap when the profile has none', () => {
    expect(capCarinaModelParams(undefined).params).toEqual({ max_tokens: CARINA_MAX_ANSWER_TOKENS });
    expect(capCarinaModelParams({}).params).toEqual({ max_tokens: CARINA_MAX_ANSWER_TOKENS });
  });

  it('reads a camelCase maxTokens and replaces it with max_tokens', () => {
    const { params } = capCarinaModelParams({ maxTokens: 50000, temperature: 0.7 });
    expect(params).toEqual({ max_tokens: CARINA_MAX_ANSWER_TOKENS, temperature: 0.7 });
  });

  it('does not change the profile blob it was given', () => {
    const source = { max_tokens: 99999 };
    capCarinaModelParams(source);
    expect(source).toEqual({ max_tokens: 99999 });
  });
});

describe('assessAnswerCoherence', () => {
  const PROSE =
    'The lighthouse keeper on Corran Point logs the weather at dawn and dusk. ' +
    'Her ledger notes wind, swell and visibility, and she has kept it without a gap for eleven years. ';

  describe('honest replies pass', () => {
    it.each([
      ['plain English', PROSE.repeat(4)],
      ['French', 'Bien sûr — je lui porterai le message avant midi, et je reviendrai te dire ce qu\'il en pense. '.repeat(4)],
      ['Russian', 'Конечно, я передам ему записку до полудня и вернусь, чтобы рассказать, что он ответил. '.repeat(4)],
      ['Japanese with Latin inside a run', '了解しました。iPhoneのメモに書いておきますね。Tシャツは明日届きます。'.repeat(6)],
      ['Chinese with Latin inside a run', '我已经用Python写好了脚本，明天早上运行。'.repeat(8)],
      ['Greek inside a technical word', 'A β-blocker slows the heart; the αHelix motif is common in proteins. '.repeat(6)],
      [
        'a glossary across scripts',
        'Water is agua in Spanish, вода in Russian, νερό in Greek, ماء in Arabic, 水 in Japanese and पानी in Hindi. '.repeat(4),
      ],
      ['code and URLs', PROSE + '\n```ts\nconst s = "ab" + "вд" + "μν" + "ש";\n```\nSee https://example.com/ünïcødé/путь/路径 for more. ' + PROSE],
      ['a short reply', 'Paris.'],
      ['an empty reply', ''],
    ])('%s', (_label, text) => {
      expect(assessAnswerCoherence(text)).toEqual({ ok: true });
    });

    it('a list with repeated structure but different entries', () => {
      const rows = Array.from({ length: 60 }, (_, i) => `- Shelf ${i + 1}: ${['maps', 'ledgers', 'letters', 'charts'][i % 4]} from the year ${1890 + i}`);
      expect(assessAnswerCoherence(rows.join('\n'))).toEqual({ ok: true });
    });
  });

  describe('broken replies fail', () => {
    it('script salad partway through a reply', () => {
      const salad =
        'brokeнcrate wilowд ferμnт tonθκ rainsю hollowж bridgeש pondك marble丘ϟ quietЖtoast lanternપ harborதo ' +
        'ribbonд velvetك stoneש ';
      const text = PROSE.repeat(6) + salad.repeat(4);
      const verdict = assessAnswerCoherence(text);
      expect(verdict).toMatchObject({ ok: false, reason: 'script-salad' });
      if (!verdict.ok) expect(verdict.at).toBeGreaterThan(0);
    });

    it('a reply that falls into a loop', () => {
      const text = PROSE + 'and the tide came in again and the bell rang twice '.repeat(40);
      expect(assessAnswerCoherence(text)).toMatchObject({ ok: false, reason: 'repetition-loop' });
    });
  });
});
