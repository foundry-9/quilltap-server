import { ChangeDetectionStrategy, Component, signal } from '@angular/core';

import { clearBody, mount, settle } from '../../testing/dom';
import { HighlightedText, highlightParts } from './highlighted-text';

describe('highlightParts', () => {
  it('marks every occurrence of the query, whatever its case', () => {
    expect(highlightParts('The Lamp and the lamplighter', 'lamp')).toEqual([
      { text: 'The ', match: false },
      { text: 'Lamp', match: true },
      { text: ' and the ', match: false },
      { text: 'lamp', match: true },
      { text: 'lighter', match: false },
    ]);
  });

  it('reads the query as plain text, not as a pattern', () => {
    expect(highlightParts('cost (a.b) today', '(a.b)').filter((part) => part.match)).toEqual([
      { text: '(a.b)', match: true },
    ]);
    expect(highlightParts('cost aXb today', 'a.b').some((part) => part.match)).toBe(false);
  });

  it('gives the text unmarked for an empty query or an empty text', () => {
    expect(highlightParts('Plain', '')).toEqual([{ text: 'Plain', match: false }]);
    expect(highlightParts('', 'lamp')).toEqual([{ text: '', match: false }]);
  });
});

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HighlightedText],
  template: `<p data-testid="line"><qt-highlighted-text [text]="text()" [query]="query()" /></p>`,
})
class Host {
  readonly text = signal('A fine morning, a FINE evening');
  readonly query = signal('fine');
}

describe('qt-highlighted-text', () => {
  afterEach(() => clearBody());

  it('draws the matches as marks and adds no space of its own', () => {
    const { element } = mount(Host);
    const line = element.querySelector('[data-testid="line"]') as HTMLElement;
    expect(line.textContent).toBe('A fine morning, a FINE evening');
    const marks = [...line.querySelectorAll('mark.qt-highlight')].map((mark) => mark.textContent);
    expect(marks).toEqual(['fine', 'FINE']);
  });

  it('follows the query', async () => {
    const { fixture, element } = mount(Host);
    fixture.componentInstance.query.set('');
    await settle(fixture);
    expect(element.querySelectorAll('mark')).toHaveLength(0);
    expect(element.textContent).toBe('A fine morning, a FINE evening');
  });
});
