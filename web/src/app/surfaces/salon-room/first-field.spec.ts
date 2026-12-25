import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearBody } from '../../testing/dom';
import { Modal } from '../../ui/modal';
import { FirstField } from './first-field';

@Component({
  selector: 'qt-late-field',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [FirstField, Modal],
  template: `
    <qt-modal title="Callers" [dirty]="false">
      @if (read()) {
        <input qtFirstField aria-label="Name" />
      }
      <button type="button">Cancel</button>
    </qt-modal>
  `,
})
class LateField {
  readonly read = signal(false);
}

const find = (selector: string) => document.querySelector<HTMLElement>(selector)!;

describe('The first field of a dialog', () => {
  afterEach(clearBody);

  async function open(read: boolean) {
    const fixture = TestBed.createComponent(LateField);
    fixture.componentInstance.read.set(read);
    document.body.append(fixture.nativeElement as HTMLElement);
    await fixture.whenStable();
    await vi.waitFor(() => expect(find('[role="dialog"]').contains(document.activeElement)).toBe(true));
    return fixture;
  }

  it('has the focus where it is there as the dialog opens', async () => {
    await open(true);
    expect(document.activeElement).toBe(find('input'));
  });

  it('takes it as it is drawn, where the dialog itself still has it', async () => {
    const fixture = await open(false);
    expect(document.activeElement).toBe(find('[role="dialog"]'));
    fixture.componentInstance.read.set(true);
    await fixture.whenStable();
    expect(document.activeElement).toBe(find('input'));
  });

  it('leaves it where it was put while something was read', async () => {
    const fixture = await open(false);
    find('button').focus();
    fixture.componentInstance.read.set(true);
    await fixture.whenStable();
    expect(find('input')).toBeTruthy();
    expect(document.activeElement).toBe(find('button'));
  });
});
