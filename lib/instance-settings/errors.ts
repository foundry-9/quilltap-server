/**
 * The error for a stored instance setting that cannot be used.
 *
 * @module instance-settings/errors
 */

import { InvalidRowError } from '@/lib/database/repository-errors';

/**
 * A setting is stored and its text is not JSON, or its schema refuses it. The
 * row of `instance_settings` does not fit, so it is an {@link InvalidRowError}
 * in every way: `id` is the setting's key, and `issues` are the names of the
 * bad fields. It never carries the stored text, nor a parser's message, which
 * quotes it.
 */
export class InvalidSettingError extends InvalidRowError {
  constructor(
    readonly key: string,
    /** How long the stored text is. */
    readonly storedLength: number,
    badFields: string[],
  ) {
    super('instance_settings', key, badFields);
    this.message = `The saved setting "${key}" is damaged and cannot be read (${badFields.join(', ')})`;
    this.name = 'InvalidSettingError';
  }
}
