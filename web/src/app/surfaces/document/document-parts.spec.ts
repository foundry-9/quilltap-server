/** Small pieces of Document Mode: the gutter, the frontmatter table, the file-conflict dialog. */

import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it } from 'vitest';

import { byText, clearBody } from '../../testing/dom';
import { DocumentGutter } from './document-gutter';
import { FileConflictDialog, type ConflictResolution } from './file-conflict-dialog';
import { FrontmatterTable } from './frontmatter-table';

afterEach(clearBody);

describe('the gutter', () => {
  it('marks the changed blocks beside them, and shows the eye only where there is one', async () => {
    const fixture = TestBed.createComponent(DocumentGutter);
    fixture.componentRef.setInput('changedLines', new Set([1]));
    fixture.componentRef.setInput('attentionTop', null);
    fixture.componentRef.setInput('linePositions', [0, 1, 2].map((index) => ({ index, top: index * 20, height: 18 })));
    fixture.componentRef.setInput('totalHeight', 60);
    await fixture.whenStable();
    const element = fixture.nativeElement as HTMLElement;
    const marks = () => [...element.querySelectorAll<HTMLElement>('.qt-doc-gutter-change')].map(({ style }) => [style.top, style.height]);
    expect(marks()).toEqual([['20px', '18px']]);
    expect(element.style.height).toBe('60px');
    expect(element.querySelector('[aria-label="AI attention"]')).toBeNull();
    fixture.componentRef.setInput('attentionTop', 0);
    await fixture.whenStable();
    expect(element.querySelector<HTMLElement>('[aria-label="AI attention"]')!.style.top).toBe('0px');
  });
});

describe('the frontmatter table', () => {
  it('says there is a block even where it holds nothing', async () => {
    const fixture = TestBed.createComponent(FrontmatterTable);
    fixture.componentRef.setInput('data', {});
    await fixture.whenStable();
    expect((fixture.nativeElement as HTMLElement).textContent).toMatch(/Document Info\s*frontmatter\s*—/);
  });
});

describe('the file-conflict dialog', () => {
  it('hands up the choice, then says what is being done and holds still', async () => {
    const fixture = TestBed.createComponent(FileConflictDialog);
    const chosen: ConflictResolution[] = [];
    fixture.componentInstance.resolved.subscribe((resolution) => chosen.push(resolution));
    fixture.componentRef.setInput('conflict', {
      conflictType: 'filename',
      existingFile: { id: '1', filename: 'pears.pdf', size: 2048, createdAt: '2026-01-01T00:00:00.000Z', sha256: 'a' },
      newFile: { filename: 'pears.pdf', size: 1024, sha256: 'b' },
    });
    document.body.append(fixture.nativeElement as HTMLElement);
    await fixture.whenStable();
    expect(document.body.textContent).toContain('A file with this name already exists in the project.');
    expect(document.body.textContent).toContain('2.0 KB • Uploaded');
    byText('Skip Upload').click();
    fixture.componentRef.setInput('resolving', true);
    await fixture.whenStable();
    expect(chosen).toEqual(['skip']);
    expect((byText('Skipping...') as HTMLButtonElement).disabled).toBe(true);
    expect((byText('Keep Both') as HTMLButtonElement).disabled).toBe(true);
    // The upload may hang (#1026).
    let closed = 0;
    fixture.componentInstance.closed.subscribe(() => closed++);
    byText('Cancel').click();
    expect(closed).toBe(1);
  });
});
