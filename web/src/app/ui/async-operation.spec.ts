import { ChangeDetectionStrategy, Component } from '@angular/core';

import { byText, clearBody, mount, settle } from '../testing/dom';
import { asyncOperation } from './async-operation';

/** A save button, the way a surface would use the helper. */
@Component({
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <button type="button" [disabled]="save.loading()" (click)="submit()">Save</button>
    @if (save.error(); as message) {
      <p role="alert">{{ message }}</p>
    }
  `,
})
class SaveButton {
  protected readonly save = asyncOperation<string>();
  operation: () => Promise<string> = async () => 'saved';
  result: string | null = null;

  protected async submit(): Promise<void> {
    this.result = await this.save.execute(this.operation);
  }
}

describe('asyncOperation', () => {
  beforeEach(() => {
    // A failure is logged; keep the run quiet and let a case look at it.
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    clearBody();
  });

  describe('Initial state', () => {
    it('should initialize with loading false and error null', () => {
      const op = asyncOperation<string>();
      expect(op.loading()).toBe(false);
      expect(op.error()).toBeNull();
    });

    it('should provide execute function', () => {
      expect(typeof asyncOperation<string>().execute).toBe('function');
    });

    it('should provide clearError function', () => {
      expect(typeof asyncOperation<string>().clearError).toBe('function');
    });

    it('should provide setError function', () => {
      expect(typeof asyncOperation<string>().setError).toBe('function');
    });
  });

  describe('Successful execution', () => {
    it('should execute operation and return result', async () => {
      const op = asyncOperation<string>();
      expect(await op.execute(async () => 'success')).toBe('success');
    });

    it('should return data from successful operation', async () => {
      const op = asyncOperation<number>();
      expect(await op.execute(async () => 42)).toBe(42);
    });

    it('should handle complex object returns', async () => {
      interface TestData {
        id: string;
        name: string;
        active: boolean;
      }
      const op = asyncOperation<TestData>();
      const testData: TestData = { id: 'test-1', name: 'Test Item', active: true };
      expect(await op.execute(async () => testData)).toEqual(testData);
    });

    it('should set loading to false after successful execution', async () => {
      const op = asyncOperation<string>();
      await op.execute(async () => 'done');
      expect(op.loading()).toBe(false);
    });

    it('should clear error on new successful execution', async () => {
      const op = asyncOperation<string>();
      op.setError('Previous error');
      expect(op.error()).toBe('Previous error');
      await op.execute(async () => 'success');
      expect(op.error()).toBe(null);
    });

    it('should complete successfully without errors when operation succeeds', async () => {
      const op = asyncOperation<string>();
      await op.execute(async () => 'success');
      expect(op.error()).toBeNull();
      expect(op.loading()).toBe(false);
      expect(console.error).not.toHaveBeenCalled();
    });
  });

  describe('Loading state during execution', () => {
    it('should be loading while the operation runs', async () => {
      const op = asyncOperation<string>();
      let finish: (value: string) => void = () => {};
      const running = op.execute(() => new Promise<string>((resolve) => (finish = resolve)));
      expect(op.loading()).toBe(true);
      finish('done');
      await running;
      expect(op.loading()).toBe(false);
    });

    it('should set loading to false after execution completes', async () => {
      const op = asyncOperation<string>();
      await op.execute(async () => 'done');
      expect(op.loading()).toBe(false);
    });

    it('should set loading to false after execution fails', async () => {
      const op = asyncOperation<string>();
      await op.execute(async () => {
        throw new Error('Operation failed');
      });
      expect(op.loading()).toBe(false);
    });
  });

  describe('Error handling', () => {
    it('should capture Error instances', async () => {
      const op = asyncOperation<string>();
      const failure = new Error('Test error message');
      await op.execute(async () => {
        throw failure;
      });
      expect(op.error()).toBe('Test error message');
      expect(console.error).toHaveBeenCalledWith('Async operation failed:', 'Test error message', failure);
    });

    it('should capture string errors', async () => {
      const op = asyncOperation<string>();
      await op.execute(async () => {
        throw 'String error';
      });
      expect(op.error()).toBe('String error');
    });

    it('should use fallback message for non-standard errors', async () => {
      const op = asyncOperation<string>();
      await op.execute(async () => {
        throw { custom: 'object' };
      });
      // The fallback is 'Operation failed', not 'Unknown error'.
      expect(op.error()).toBe('Operation failed');
    });

    it('should return null when operation fails', async () => {
      const op = asyncOperation<string>();
      const result = await op.execute(async () => {
        throw new Error('Failed');
      });
      expect(result).toBeNull();
    });

    it('should handle multiple sequential failures', async () => {
      const op = asyncOperation<string>();
      await op.execute(async () => {
        throw new Error('First error');
      });
      expect(op.error()).toBe('First error');
      await op.execute(async () => {
        throw new Error('Second error');
      });
      expect(op.error()).toBe('Second error');
    });
  });

  describe('clearError function', () => {
    it('should clear error state', async () => {
      const op = asyncOperation<string>();
      await op.execute(async () => {
        throw new Error('Test error');
      });
      expect(op.error()).toBe('Test error');
      op.clearError();
      expect(op.error()).toBeNull();
    });

    it('should not affect loading state', () => {
      const op = asyncOperation<string>();
      op.setError('Test error');
      op.clearError();
      expect(op.loading()).toBe(false);
    });

    it('should successfully clear error without side effects', async () => {
      const op = asyncOperation<string>();
      op.setError('Test error');
      op.clearError();
      expect(op.error()).toBeNull();
      expect(await op.execute(async () => 'still works')).toBe('still works');
    });

    it('should be callable multiple times', () => {
      const op = asyncOperation<string>();
      op.setError('Test error');
      op.clearError();
      op.clearError();
      op.clearError();
      expect(op.error()).toBeNull();
    });
  });

  describe('setError function', () => {
    it('should set error message', () => {
      const op = asyncOperation<string>();
      op.setError('Custom error message');
      expect(op.error()).toBe('Custom error message');
    });

    it('should override previous error', () => {
      const op = asyncOperation<string>();
      op.setError('First error');
      op.setError('Second error');
      expect(op.error()).toBe('Second error');
    });

    it('should not affect loading state', () => {
      const op = asyncOperation<string>();
      op.setError('Test error');
      expect(op.loading()).toBe(false);
    });

    it('should allow overwriting error messages without issues', () => {
      const op = asyncOperation<string>();
      for (const message of ['Error 1', 'Error 2', 'Error 3']) {
        op.setError(message);
        expect(op.error()).toBe(message);
      }
    });

    it('should accept empty string as error message', () => {
      const op = asyncOperation<string>();
      op.setError('');
      expect(op.error()).toBe('');
    });

    it('should handle long error messages', () => {
      const op = asyncOperation<string>();
      const longError = 'A'.repeat(1000);
      op.setError(longError);
      expect(op.error()).toBe(longError);
    });
  });

  describe('Error clearing on new execution', () => {
    it('should clear error when starting new operation', async () => {
      const op = asyncOperation<string>();
      await op.execute(async () => {
        throw new Error('First error');
      });
      expect(op.error()).toBe('First error');

      let finish: (value: string) => void = () => {};
      const running = op.execute(() => new Promise<string>((resolve) => (finish = resolve)));
      // Cleared at the start, not when the new operation settles.
      expect(op.error()).toBeNull();
      finish('success');
      await running;
      expect(op.error()).toBeNull();
    });

    it('should clear error from manual setError when starting execution', async () => {
      const op = asyncOperation<string>();
      op.setError('Manual error');
      expect(op.error()).toBe('Manual error');
      await op.execute(async () => 'success');
      expect(op.error()).toBeNull();
    });
  });

  describe('Concurrent operations', () => {
    it('should handle sequential operations correctly', async () => {
      const op = asyncOperation<string>();
      const result1 = await op.execute(async () => 'first');
      const result2 = await op.execute(async () => 'second');
      expect(result1).toBe('first');
      expect(result2).toBe('second');
      expect(op.loading()).toBe(false);
    });

    it('should maintain correct error state across operations', async () => {
      const op = asyncOperation<string>();
      await op.execute(async () => {
        throw new Error('Error 1');
      });
      expect(op.error()).toBe('Error 1');
      await op.execute(async () => {
        throw new Error('Error 2');
      });
      expect(op.error()).toBe('Error 2');
      await op.execute(async () => 'success');
      expect(op.error()).toBeNull();
    });
  });

  describe('Generic type handling', () => {
    it('should work with different generic types', async () => {
      expect(await asyncOperation<string>().execute(async () => 'test')).toBe('test');
      expect(await asyncOperation<number>().execute(async () => 123)).toBe(123);
      expect(await asyncOperation<boolean>().execute(async () => true)).toBe(true);
    });

    it('should work with array types', async () => {
      const result = await asyncOperation<string[]>().execute(async () => ['a', 'b', 'c']);
      expect(Array.isArray(result)).toBe(true);
      expect(result).toEqual(['a', 'b', 'c']);
    });
  });

  describe('Edge cases', () => {
    it('should handle operations that resolve immediately', async () => {
      const op = asyncOperation<string>();
      expect(await op.execute(async () => 'immediate')).toBe('immediate');
      expect(op.loading()).toBe(false);
      expect(op.error()).toBeNull();
    });

    it('should handle operations with delays', async () => {
      const op = asyncOperation<string>();
      const result = await op.execute(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        return 'delayed';
      });
      expect(result).toBe('delayed');
    });

    it('should handle null as valid return value', async () => {
      const op = asyncOperation<null>();
      expect(await op.execute(async () => null)).toBeNull();
      expect(op.error()).toBeNull();
    });

    it('should handle undefined as valid return value', async () => {
      const op = asyncOperation<undefined>();
      expect(await op.execute(async () => undefined)).toBeUndefined();
      expect(op.error()).toBeNull();
    });

    it('should handle an operation that throws before it returns a promise', async () => {
      const op = asyncOperation<string>();
      const result = await op.execute(() => {
        throw new Error('Threw at once');
      });
      expect(result).toBeNull();
      expect(op.error()).toBe('Threw at once');
      expect(op.loading()).toBe(false);
    });

    it('should not throw when clearError is called with no error set', () => {
      const op = asyncOperation<string>();
      expect(() => op.clearError()).not.toThrow();
    });

    it('should handle errors with special characters', () => {
      const op = asyncOperation<string>();
      const specialError = 'Error with "quotes" and \n newlines';
      op.setError(specialError);
      expect(op.error()).toBe(specialError);
    });
  });

  describe('State consistency', () => {
    it('should maintain consistent state after multiple clearError calls', () => {
      const op = asyncOperation<string>();
      op.setError('Error');
      for (let i = 0; i < 3; i++) {
        op.clearError();
        expect(op.error()).toBeNull();
      }
    });

    it('should maintain consistent state during rapid state changes', () => {
      const op = asyncOperation<string>();
      op.setError('Error 1');
      op.clearError();
      op.setError('Error 2');
      op.clearError();
      op.setError('Error 3');
      expect(op.error()).toBe('Error 3');
    });
  });

  describe('Integration scenarios', () => {
    it('should handle complete workflow: execute -> error -> clear -> execute success', async () => {
      const op = asyncOperation<string>();
      await op.execute(async () => {
        throw new Error('Network error');
      });
      expect(op.error()).toBe('Network error');
      expect(op.loading()).toBe(false);

      op.clearError();
      expect(op.error()).toBeNull();

      const result = await op.execute(async () => 'success');
      expect(result).toBe('success');
      expect(op.error()).toBeNull();
      expect(op.loading()).toBe(false);
    });

    it('should handle form submission pattern', async () => {
      const op = asyncOperation<{ id: string }>();
      const result = await op.execute(async () => ({ id: 'new-item-123' }));
      expect(result).toEqual({ id: 'new-item-123' });
      expect(op.error()).toBeNull();
    });

    it('should handle retry pattern', async () => {
      const op = asyncOperation<string>();
      let attempts = 0;
      const operation = async () => {
        attempts++;
        if (attempts < 3) throw new Error(`Attempt ${attempts} failed`);
        return 'success';
      };

      expect(await op.execute(operation)).toBeNull();
      expect(op.error()).toBe('Attempt 1 failed');
      expect(await op.execute(operation)).toBeNull();
      expect(op.error()).toBe('Attempt 2 failed');
      expect(await op.execute(operation)).toBe('success');
      expect(op.error()).toBeNull();
    });
  });

  describe('on a surface', () => {
    it('disables the button while saving, then shows the failure', async () => {
      const { fixture, element } = mount(SaveButton);
      await settle(fixture);
      const button = element.querySelector('button')!;
      let fail: (error: Error) => void = () => {};
      fixture.componentInstance.operation = () => new Promise<string>((_, reject) => (fail = reject));

      button.click();
      await settle(fixture);
      expect(button.disabled).toBe(true);
      expect(element.querySelector('[role="alert"]')).toBeNull();

      fail(new Error('The server said no'));
      await settle(fixture);
      await settle(fixture);
      expect(button.disabled).toBe(false);
      expect(byText('The server said no', element).getAttribute('role')).toBe('alert');
      expect(fixture.componentInstance.result).toBeNull();

      fixture.componentInstance.operation = async () => 'saved';
      button.click();
      await settle(fixture);
      await settle(fixture);
      expect(element.querySelector('[role="alert"]')).toBeNull();
      expect(fixture.componentInstance.result).toBe('saved');
    });
  });
});
