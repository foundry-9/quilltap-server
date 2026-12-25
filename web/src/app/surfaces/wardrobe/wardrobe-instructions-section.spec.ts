import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import type { ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';

import { FIXED_PATH_OCCUPIED_CODE, FixedPathOccupiedError } from '@/lib/mount-index/fixed-path-occupied-error';
import type { WardrobeContainer } from '@/lib/wardrobe/wardrobe-container';

import '../../editor/spec-harness';
import { clearBody, mount, settle } from '../../testing/dom';
import { configureQueryTestBed, createTestQueryClient, jsonResponse, type RecordedRequest } from '../../testing/query-harness';
import { MarkdownField } from '../../ui/markdown-field';
import { ToastService } from '../../ui/toast.service';
import { CanChooseOutfitToggle } from './can-choose-outfit-toggle';
import { button, field, person, wardrobeFetch } from './wardrobe-fixtures';
import { WardrobeInstructionsSection } from './wardrobe-instructions-section';

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [WardrobeInstructionsSection],
  template: `<qt-wardrobe-instructions-section [container]="container()" />`,
})
class Host {
  readonly container = signal<WardrobeContainer | null>({ scope: 'character', id: 'c1' });
}

const toasts = { success: vi.fn(), error: vi.fn() };
let fixture: ComponentFixture<Host>;
let element: HTMLElement;
let server: ReturnType<typeof wardrobeFetch>;
const { click } = person(() => fixture);
const text = () => element.querySelector('[contenteditable]')!.textContent;
const header = () => element.querySelector<HTMLButtonElement>('[aria-expanded]')!;
const write = async (words: string) => {
  (fixture.debugElement.query(By.directive(MarkdownField)).componentInstance as MarkdownField).changed.emit(words);
  await settle(fixture);
};

async function show(answers: Record<string, unknown> = {}) {
  server = wardrobeFetch({
    'GET /api/v1/characters/c1/wardrobe?action=instructions': { instructions: 'You favour stout boots.' },
    'POST /api/v1/characters/c1/wardrobe?action=instructions': ({ body }: RecordedRequest) => body,
    ...answers,
  });
  vi.stubGlobal('fetch', server.fetchImpl);
  configureQueryTestBed(createTestQueryClient(), [{ provide: ToastService, useValue: toasts }]);
  ({ fixture, element } = mount(Host));
  await settle(fixture);
  await settle(fixture);
}

afterEach(() => {
  clearBody();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('dressing instructions', () => {
  it('says whether there are any, folded, and shows them when opened', async () => {
    await show();
    expect(header().textContent).toContain('On file');
    expect(element.querySelector('[contenteditable]')).toBeNull();
    await click(header());
    expect(text()).toBe('You favour stout boots.');
    expect(button('Save Instructions', element).disabled).toBe(true);
  });

  it('saves what is written, and clears the file when it is emptied', async () => {
    await show();
    await click(header());
    await write('You favour slippers.');
    await click(button('Save Instructions', element));
    await vi.waitFor(() => expect(toasts.success).toHaveBeenCalledWith('Dressing instructions saved'));
    await settle(fixture);
    expect(button('Save Instructions', element).disabled).toBe(true);
    await write('  ');
    await click(button('Save Instructions', element));
    await vi.waitFor(() => expect(toasts.success).toHaveBeenLastCalledWith('Dressing instructions cleared'));
    expect(server.writes().map(({ body }) => body)).toEqual([{ instructions: 'You favour slippers.' }, { instructions: null }]);
    await settle(fixture);
    expect(header().textContent).toContain('None on file');
  });

  it('keeps what was written when it cannot be saved', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await show({ 'POST /api/v1/characters/c1/wardrobe?action=instructions': () => jsonResponse({}, 500) });
    await click(header());
    await write('You favour slippers.');
    await click(button('Save Instructions', element));
    await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith('Failed to save dressing instructions'));
    await settle(fixture);
    expect(button('Save Instructions', element).disabled).toBe(false);
  });

  it('says why a save or a clear was refused, in the words that name the file', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const refusal = new FixedPathOccupiedError('store-1', 'Wardrobe/instructions.md').message;
    await show({
      'POST /api/v1/characters/c1/wardrobe?action=instructions': () =>
        jsonResponse({ error: refusal, code: FIXED_PATH_OCCUPIED_CODE }, 409),
    });
    await click(header());
    for (const words of ['You favour slippers.', '']) {
      toasts.error.mockClear();
      await write(words);
      await click(button('Save Instructions', element));
      await vi.waitFor(() => expect(toasts.error).toHaveBeenCalledWith(expect.stringContaining('"Wardrobe/instructions.md"')));
      await settle(fixture);
    }
    expect(server.writes().map(({ body }) => body)).toEqual([{ instructions: 'You favour slippers.' }, { instructions: null }]);
    expect(toasts.success).not.toHaveBeenCalled();
  });

  it('shows each wardrobe its own', async () => {
    await show();
    await click(header());
    await write('Half a thought');
    fixture.componentInstance.container.set({ scope: 'general', id: null });
    await settle(fixture);
    await settle(fixture);
    expect(text()).toBe('');
    fixture.componentInstance.container.set(null);
    await settle(fixture);
    expect(element.querySelector('button')).toBeNull();
  });
});

describe('the opening-outfit switch', () => {
  it('tells its page what was asked for', async () => {
    @Component({
      changeDetection: ChangeDetectionStrategy.OnPush,
      imports: [CanChooseOutfitToggle],
      template: `<qt-can-choose-outfit-toggle [checked]="false" (changed)="asked($event)" />`,
    })
    class Toggle {
      readonly asked = vi.fn();
    }
    const { fixture: toggle, element: shown } = mount(Toggle);
    field('Let this character choose their opening outfit', shown).click();
    expect(toggle.componentInstance.asked).toHaveBeenCalledWith(true);
  });
});
