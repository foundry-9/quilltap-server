import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { clearBody, mount, settle } from '../../../testing/dom';
import { type } from '../../settings/spec-harness';
import { CONTROLLED } from './controlled';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [CONTROLLED],
  template: `
    @if (drawn()) {
      <input aria-label="left" [disabled]="saving()" (qtCommit)="heard.push('left')" />
      <input aria-label="entered" enterCommits [disabled]="saving()" (qtCommit)="heard.push('entered')" />
    }
  `,
})
class Saver {
  readonly drawn = signal(true);
  readonly saving = signal(false);
  readonly heard: string[] = [];
}

describe('a field saved when it is left', () => {
  let saver: ComponentFixture<Saver>;
  const named = (name: string) => saver.nativeElement.querySelector(`[aria-label="${name}"]`) as HTMLInputElement;
  const saving = async (on: boolean) => {
    saver.componentInstance.saving.set(on);
    await settle(saver);
  };
  const heard = () => saver.componentInstance.heard;

  beforeEach(async () => {
    saver = mount(Saver).fixture;
    await settle(saver);
  });
  afterEach(() => clearBody());

  it('commits on leaving it', async () => {
    named('left').focus();
    named('left').blur();
    await settle(saver);
    expect(heard()).toEqual(['left']);
  });

  it('stays open under the person typing in it while a save is under way, and commits after that save', async () => {
    named('left').focus();
    await saving(true);
    expect([named('left').disabled, named('entered').disabled]).toEqual([false, true]);
    expect(document.activeElement).toBe(named('left'));

    named('left').blur();
    await settle(saver);
    expect(heard()).toEqual([]);
    expect(named('left').disabled).toBe(true);

    await saving(false);
    expect(heard()).toEqual(['left']);
    expect(named('left').disabled).toBe(false);
  });

  it('commits on Enter where that is asked for, unless the typing goes on before the save is done', async () => {
    const enter = (name: string) => named(name).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    enter('left');
    enter('entered');
    await settle(saver);
    expect(heard()).toEqual(['entered']);

    named('entered').focus();
    await saving(true);
    enter('entered');
    type(named('entered'), 'more');
    await saving(false);
    expect(heard()).toEqual(['entered']);
  });

  it('is not lost when the card closes before the save is done', async () => {
    named('left').focus();
    await saving(true);
    named('left').blur();
    await settle(saver);
    saver.componentInstance.drawn.set(false);
    await settle(saver);
    expect(heard()).toEqual(['left']);
  });
});
