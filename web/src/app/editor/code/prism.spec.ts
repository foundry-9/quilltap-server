import { Prism } from './prism';

describe('the code editor’s Prism', () => {
  it('is loaded in manual mode, so it highlights nothing on the page by itself', () => {
    expect(Prism.manual).toBe(true);
    expect((globalThis as unknown as { Prism: unknown }).Prism).toBe(Prism);
  });

  it('has the two grammars the editor is offered in', () => {
    expect(Prism.languages['css']).toBeDefined();
    expect(Prism.languages['json']).toBeDefined();
  });

  it('does not let a CSS selector start at a quote', () => {
    const selector = Prism.languages['css']['selector'] as { pattern: RegExp };
    expect(selector.pattern.source.startsWith('(^|[{}\\s])[^{}\\s"\'](')).toBe(true);
    const tokens = Prism.tokenize('a { content: "{"; }', Prism.languages['css']);
    const string = tokens.find((token) => typeof token !== 'string' && token.type === 'string');
    expect(typeof string !== 'string' && string?.content).toBe('"{"');
  });
});
