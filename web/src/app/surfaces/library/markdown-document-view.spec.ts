import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';

import type { FileInfo } from '@/lib/library/preview-file';

import { DOCUMENT_EMBEDS, type DocumentEmbed } from './doors';
import { MarkdownDocumentView, type DocumentNavigation } from './markdown-document-view';

const listed = { id: 'f1', originalFilename: 'Garden.md', mimeType: 'text/markdown' } as FileInfo;

async function draw(content: string, embeds: DocumentEmbed[] = []) {
  TestBed.configureTestingModule({ providers: embeds.map((useValue) => ({ provide: DOCUMENT_EMBEDS, useValue, multi: true })) });
  const fixture = TestBed.createComponent(MarkdownDocumentView);
  fixture.componentRef.setInput('content', content);
  fixture.componentRef.setInput('files', [listed]);
  const went: DocumentNavigation[] = [];
  fixture.componentInstance.navigated.subscribe((to) => went.push(to));
  let drawn = false;
  fixture.componentInstance.drawn.subscribe(() => (drawn = true));
  fixture.detectChanges();
  await vi.waitFor(() => expect(drawn).toBe(true));
  return { fixture, element: fixture.nativeElement as HTMLElement, went };
}

describe('MarkdownDocumentView', () => {
  it('makes a wikilink to a listed file a button that opens it at its heading, and marks any other broken', async () => {
    const { element, went } = await draw('See [[garden#The Pond|the pond]], [[Nowhere]] and [this](../Garden.md).');
    const buttons = [...element.querySelectorAll('button')];
    const named = (name: string) => buttons.find((b) => b.textContent === name)!;
    named('the pond').click();
    named('this').click();
    named('Nowhere').click();
    expect(went).toEqual([{ file: listed, heading: 'The Pond' }, { file: listed, heading: undefined }]);
    expect(named('Nowhere').className).toContain('qt-wikilink-broken');
    expect(named('Nowhere').title).toBe('File not found');
  });

  it('opens a web link in a new tab and shows raw HTML as its text', async () => {
    const { element } = await draw('[out](https://example.com) <b>bold</b>\n\n[bad](javascript:x())');
    const [out] = element.querySelectorAll('a');
    expect([out.target, out.rel]).toEqual(['_blank', 'noopener noreferrer']);
    expect(element.textContent).toContain('<b>bold</b>');
    expect(element.innerHTML).not.toContain('javascript:');
  });

  it('draws a diagram link as its label and a qtap link as an inert mark, and lets the embeds at them', async () => {
    const undo = vi.fn();
    const embed = vi.fn(() => undo);
    const { fixture, element } = await draw('![Flow](../flow.mmd)\n\n[A note](qtap://self/note.md)\n\n```mermaid\ngraph TD\n```', [embed]);
    expect(element.querySelector('.qt-diagram-link--unread')!.textContent).toBe('Flow');
    expect(element.querySelector('.qt-qtap-doc--inert')!.textContent).toBe('A note');
    expect(element.querySelector('pre code.language-mermaid')).not.toBeNull();
    expect(embed).toHaveBeenCalledTimes(1);
    fixture.destroy();
    expect(undo).toHaveBeenCalled();
  });
});
