import { ChangeDetectionStrategy, Component, ElementRef, input, signal, viewChild } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { clearBody, mount, settle } from '../testing/dom';
import { dialogState, dialogStateWithFileInput, type DialogStateOptions } from './dialog-state';

/** An import dialog's body: a file input and a step, reset whenever it closes. */
@Component({
  selector: 'qt-test-import',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <input #file type="file" aria-label="Choose a file" />
    <p data-testid="step">{{ dialog.state().step }}</p>
  `,
})
class ImportBody {
  readonly open = input(false);
  private readonly fileInput = viewChild<ElementRef<HTMLInputElement>>('file');
  readonly dialog = dialogStateWithFileInput({
    isOpen: this.open,
    initialState: { step: 'file' },
    fileInput: this.fileInput,
  });
}

@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ImportBody],
  template: `<qt-test-import [open]="open()" />`,
})
class Host {
  readonly open = signal(true);
  readonly body = viewChild.required(ImportBody);
}

describe('dialogState', () => {
  afterEach(() => clearBody());

  /** The helper, made in an injection context, with its first effect run. */
  function make<T>(options: DialogStateOptions<T>) {
    const made = TestBed.runInInjectionContext(() => dialogState(options));
    TestBed.tick();
    return made;
  }

  describe('initialization', () => {
    it('should initialize with provided state', () => {
      const initialState = { step: 'start', error: null };
      const { state } = make({ isOpen: () => false, initialState });
      expect(state()).toEqual(initialState);
    });

    it('should work with complex state objects', () => {
      const initialState = {
        step: 'file' as const,
        selectedFile: null as File | null,
        options: { includeMemories: true, conflict: 'skip' },
        items: [] as string[],
      };
      const { state } = make({ isOpen: () => true, initialState });
      expect(state()).toEqual(initialState);
    });

    it('should read a function for an initial state made from an input', () => {
      const scope = signal('chat');
      const dialog = make({ isOpen: () => true, initialState: () => ({ scope: scope(), query: '' }) });
      expect(dialog.state()).toEqual({ scope: 'chat', query: '' });
      dialog.setField('query', 'lantern');
      scope.set('project');
      // The state does not follow the input; the next reset does.
      expect(dialog.state()).toEqual({ scope: 'chat', query: 'lantern' });
      dialog.reset();
      expect(dialog.state()).toEqual({ scope: 'project', query: '' });
    });
  });

  describe('state management', () => {
    it('should update state with setState', () => {
      const { state } = make({ isOpen: () => true, initialState: { step: 'start', count: 0 } });
      state.set({ step: 'middle', count: 5 });
      expect(state()).toEqual({ step: 'middle', count: 5 });
    });

    it('should support functional setState', () => {
      const { state } = make({ isOpen: () => true, initialState: { count: 0 } });
      state.update((prev) => ({ count: prev.count + 1 }));
      expect(state().count).toBe(1);
    });

    it('should update single field with setField', () => {
      const { state, setField } = make({ isOpen: () => true, initialState: { step: 'start', loading: false } });
      setField('loading', true);
      expect(state()).toEqual({ step: 'start', loading: true });
    });

    it('should update multiple fields with setFields', () => {
      const { state, setFields } = make({
        isOpen: () => true,
        initialState: { step: 'start', loading: false, error: null as string | null },
      });
      setFields({ step: 'end', loading: true });
      expect(state()).toEqual({ step: 'end', loading: true, error: null });
    });
  });

  describe('error handling', () => {
    it('should clear error with clearError', () => {
      const { state, setField, clearError } = make({
        isOpen: () => true,
        initialState: { step: 'start', error: null as string | null },
      });
      setField('error', 'Something went wrong');
      expect(state().error).toBe('Something went wrong');
      clearError();
      expect(state().error).toBeNull();
      expect(state().step).toBe('start');
    });

    it('should handle state without error field gracefully', () => {
      const { state, clearError } = make({ isOpen: () => true, initialState: { step: 'start' } });
      const before = state();
      expect(() => clearError()).not.toThrow();
      expect(state()).toBe(before);
    });
  });

  describe('reset functionality', () => {
    it('should reset to initial state when reset is called', () => {
      const initialState = { step: 'start', count: 0 };
      const { state, reset } = make({ isOpen: () => true, initialState });
      state.set({ step: 'end', count: 10 });
      expect(state()).toEqual({ step: 'end', count: 10 });
      reset();
      expect(state()).toEqual(initialState);
    });

    it('should call onReset when reset is triggered', () => {
      const onReset = vi.fn();
      const { reset } = make({ isOpen: () => true, initialState: { step: 'start' }, onReset });
      reset();
      expect(onReset).toHaveBeenCalledTimes(1);
    });

    it('should reset state when dialog closes', () => {
      const initialState: { step: string; error: string | null } = { step: 'start', error: null };
      const isOpen = signal(true);
      const { state, setField } = make({ isOpen, initialState });
      setField('step', 'processing');
      expect(state().step).toBe('processing');

      isOpen.set(false);
      TestBed.tick();
      expect(state()).toEqual(initialState);
    });

    it('should not reset when dialog remains open', () => {
      const isOpen = signal(true);
      const { state, setField } = make({ isOpen, initialState: { step: 'start' } });
      setField('step', 'processing');
      isOpen.set(true);
      TestBed.tick();
      expect(state().step).toBe('processing');
    });

    it('should call onReset when dialog closes', () => {
      const onReset = vi.fn();
      const isOpen = signal(true);
      make({ isOpen, initialState: { step: 'start' }, onReset });
      isOpen.set(false);
      TestBed.tick();
      expect(onReset).toHaveBeenCalledTimes(1);
    });

    it('should not reset again for a change made while the dialog is closed', () => {
      const onReset = vi.fn();
      const isOpen = signal(false);
      const { state, setField } = make({ isOpen, initialState: { step: 'start' }, onReset });
      // A dialog that starts closed is reset once, as React's first effect does.
      expect(onReset).toHaveBeenCalledTimes(1);
      setField('step', 'processing');
      TestBed.tick();
      expect(state().step).toBe('processing');
      expect(onReset).toHaveBeenCalledTimes(1);
    });
  });
});

describe('dialogStateWithFileInput', () => {
  afterEach(() => clearBody());

  /** A file input whose value can be watched (jsdom guards the real one). */
  function watchedInput() {
    const element = document.createElement('input');
    element.type = 'file';
    const valueSetter = vi.fn();
    Object.defineProperty(element, 'value', { get: () => '', set: valueSetter });
    return { element, valueSetter };
  }

  describe('initialization', () => {
    it('should include all base dialog state methods', () => {
      const dialog = TestBed.runInInjectionContext(() =>
        dialogStateWithFileInput({ isOpen: () => false, initialState: { step: 'file' }, fileInput: () => null }),
      );
      expect(dialog.state()).toEqual({ step: 'file' });
      expect(typeof dialog.reset).toBe('function');
      expect(typeof dialog.setField).toBe('function');
      expect(typeof dialog.setFields).toBe('function');
      expect(typeof dialog.clearError).toBe('function');
    });
  });

  describe('file input clearing', () => {
    it('should clear file input value on reset', () => {
      const { element, valueSetter } = watchedInput();
      const dialog = TestBed.runInInjectionContext(() =>
        dialogStateWithFileInput({ isOpen: () => true, initialState: { step: 'file' }, fileInput: () => element }),
      );
      TestBed.tick();
      dialog.reset();
      expect(valueSetter).toHaveBeenCalledWith('');
    });

    it('should take the input as an ElementRef, as a viewChild gives it', () => {
      const { element, valueSetter } = watchedInput();
      const dialog = TestBed.runInInjectionContext(() =>
        dialogStateWithFileInput({
          isOpen: () => true,
          initialState: { step: 'file' },
          fileInput: () => new ElementRef(element),
        }),
      );
      dialog.reset();
      expect(valueSetter).toHaveBeenCalledWith('');
    });

    it('should call additional onReset callback', () => {
      const onReset = vi.fn();
      const dialog = TestBed.runInInjectionContext(() =>
        dialogStateWithFileInput({ isOpen: () => true, initialState: { step: 'file' }, fileInput: () => null, onReset }),
      );
      TestBed.tick();
      dialog.reset();
      expect(onReset).toHaveBeenCalledTimes(1);
    });

    it('should clear file input when dialog closes', () => {
      const { element, valueSetter } = watchedInput();
      const isOpen = signal(true);
      TestBed.runInInjectionContext(() =>
        dialogStateWithFileInput({ isOpen, initialState: { step: 'file' }, fileInput: () => element }),
      );
      TestBed.tick();
      expect(valueSetter).not.toHaveBeenCalled();
      isOpen.set(false);
      TestBed.tick();
      expect(valueSetter).toHaveBeenCalledWith('');
    });

    it('should handle missing file input ref gracefully', () => {
      const dialog = TestBed.runInInjectionContext(() =>
        dialogStateWithFileInput({ isOpen: () => true, initialState: { step: 'file' }, fileInput: () => undefined }),
      );
      expect(() => dialog.reset()).not.toThrow();
    });

    it('should reset a dialog body when its dialog closes', async () => {
      const { fixture, element } = mount(Host);
      await settle(fixture);
      const body = fixture.componentInstance.body();
      body.dialog.setField('step', 'preview');
      await settle(fixture);
      expect(element.querySelector('[data-testid="step"]')?.textContent).toBe('preview');

      fixture.componentInstance.open.set(false);
      await settle(fixture);
      expect(element.querySelector('[data-testid="step"]')?.textContent).toBe('file');
      expect(element.querySelector('input')?.value).toBe('');
    });
  });
});
