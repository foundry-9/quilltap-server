import { ChangeDetectionStrategy, Component } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';

import { clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse } from '../../testing/query-harness';
import { ToastService } from '../../ui/toast.service';
import { ImagePromptOptimizerModal } from './image-prompt-optimizer-modal';
import { button, field, person, wardrobeFetch } from './wardrobe-fixtures';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ImagePromptOptimizerModal],
  template: `
    <qt-image-prompt-optimizer-modal
      [container]="{ scope: 'character', id: 'c1' }"
      ownerName="Cosima"
      (closed)="closed()"
      (applied)="applied()"
    />
  `,
})
class Host {
  readonly closed = vi.fn();
  readonly applied = vi.fn();
}

const cue = (itemId: string, title: string, currentPrompt: string | null) => ({
  itemId,
  title,
  types: ['top'],
  kind: currentPrompt ? 'revise' : 'fill',
  currentPrompt,
  proposedPrompt: `a ${title.toLowerCase()}`,
  reason: 'It said nothing.',
});
const REVIEW = {
  examined: 5,
  recommendations: [cue('hat', 'Hat', null), cue('coat', 'Coat', 'an umbrella')],
  failedItemIds: ['x'],
  provider: 'openai',
  model: 'cheap',
};
const AT = 'POST /api/v1/characters/c1/wardrobe?action=';
const toasts = { success: vi.fn(), error: vi.fn(), warning: vi.fn() };
let server: ReturnType<typeof wardrobeFetch>;
let fixture: ComponentFixture<Host>;
const { click, type } = person(() => fixture);

async function show(answers: Record<string, unknown> = {}) {
  server = wardrobeFetch({
    [`${AT}optimize-image-prompts`]: REVIEW,
    [`${AT}apply-image-prompts`]: { updated: 1 },
    ...answers,
  });
  vi.stubGlobal('fetch', server.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [{ provide: ToastService, useValue: toasts }]);
  ({ fixture } = mount(Host));
  await settle(fixture);
}
const reviewed = async () => {
  await click(button('Begin the review'));
  await vi.waitFor(() => expect(document.body.textContent).toContain('Reviewed by'));
  await settle(fixture);
};

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('Polish the Portrait Cues', () => {
  it('says whose wardrobe it will read and what it leaves out', async () => {
    await show();
    const words = document.querySelector('[role="dialog"]')!.textContent!;
    expect(words).toContain("go through Cosima's wardrobe");
    expect(words).toContain("compare each portrait cue — the short phrase whispered to the portraitist and the Lantern — with the piece's description.");
    expect(server.writes()).toEqual([]);
  });

  it('shows each cue before and after, and makes them all', async () => {
    await show();
    await reviewed();
    const words = document.querySelector('[role="dialog"]')!.textContent!;
    expect(words).toContain('5 garments examined; 2 recommended for change.');
    expect(words).toContain('1 garment could not be read this time');
    expect(words).toContain('Blank — filled in');
    expect(words).toContain('(blank)');
    expect(words).toContain('an umbrella');
    await type(document.querySelectorAll<HTMLInputElement>('li input')[1], ' a tall coat ');
    await click(button('Make all 2'));
    await vi.waitFor(() => expect(fixture.componentInstance.applied).toHaveBeenCalled());
    expect(server.writes()[1].body).toEqual({
      changes: [
        { itemId: 'hat', imagePrompt: 'a hat' },
        { itemId: 'coat', imagePrompt: 'a tall coat' },
      ],
    });
    expect(toasts.success).toHaveBeenCalledWith('One portrait cue freshly inked.');
    expect(fixture.componentInstance.closed).toHaveBeenCalledTimes(1);
  });

  it('makes only the ones chosen', async () => {
    await show();
    await reviewed();
    await click(button('Let me choose'));
    await click(button('Untick all'));
    expect(button('Apply 0 chosen').disabled).toBe(true);
    await click(field('Apply the new cue for Coat'));
    await click(button('Apply 1 chosen'));
    await vi.waitFor(() => expect(server.writes()).toHaveLength(2));
    expect(server.writes()[1].body).toEqual({ changes: [{ itemId: 'coat', imagePrompt: 'a coat' }] });
  });

  it('stays up, with what was chosen, when they cannot be saved', async () => {
    await show({ [`${AT}apply-image-prompts`]: () => jsonResponse({ error: 'The ink ran' }, 500) });
    await reviewed();
    await click(button('Make all 2'));
    await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith('The ink ran'));
    await settle(fixture);
    expect(button('Make all 2').disabled).toBe(false);
  });

  it('says when nothing needs changing, and when the review failed', async () => {
    await show({ [`${AT}optimize-image-prompts`]: { ...REVIEW, recommendations: [], failedItemIds: [] } });
    await reviewed();
    expect(document.body.textContent).toContain('All 5 garments passed inspection; not a cue out of place.');
    await click(button('Close', document.querySelector('.qt-dialog-footer-default')!));
    expect(fixture.componentInstance.closed).toHaveBeenCalled();
    clearBody();
    await show({ [`${AT}optimize-image-prompts`]: () => jsonResponse({ error: 'No cheap model' }, 400) });
    await click(button('Begin the review'));
    await vi.waitFor(() => expect(document.querySelector('.qt-alert-error')?.textContent).toBe('No cheap model'));
    expect(button('Begin the review').disabled).toBe(false);
  });
});
