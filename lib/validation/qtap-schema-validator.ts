/**
 * Quilltap Export Schema Validator
 *
 * Validates objects against the .qtap export JSON Schema using Ajv.
 * Used by the AI import service and can also improve regular .qtap import validation.
 */

import Ajv2020 from 'ajv/dist/2020';
import addFormats from 'ajv-formats';
import { logger } from '@/lib/logger';
import { getErrorMessage } from '@/lib/error-utils';
import qtapExportSchema from '@/public/schemas/qtap-export.schema.json';

// ============================================================================
// Types
// ============================================================================

interface ValidationResult {
  valid: boolean;
  errors: string[];
}

// ============================================================================
// Validator
// ============================================================================

let cachedValidator: ReturnType<Ajv2020['compile']> | null = null;

/**
 * Get or create the compiled Ajv validator.
 * Caches the compiled validator after first compilation. The schema is part of
 * the server's bundle: the shipped tree has no `public/` to read it from.
 */
function getValidator(): ReturnType<Ajv2020['compile']> {
  if (cachedValidator) {
    return cachedValidator;
  }

  const ajv = new Ajv2020({
    allErrors: true,
    strict: false,
    validateFormats: true,
  });
  addFormats(ajv);

  cachedValidator = ajv.compile(qtapExportSchema);
  logger.debug('[QtapSchemaValidator] Compiled the export schema');
  return cachedValidator;
}

/**
 * Validate an object against the .qtap export schema.
 *
 * @param data - The object to validate
 * @returns Validation result with errors if invalid
 */
export function validateQtapExport(data: unknown): ValidationResult {
  try {
    const validate = getValidator();
    const valid = validate(data);

    if (valid) {
      return { valid: true, errors: [] };
    }

    const errors = (validate.errors || []).map((err) => {
      const path = err.instancePath || '/';
      const message = err.message || 'unknown error';
      return `${path}: ${message}`;
    });

    return { valid: false, errors };
  } catch (error) {
    const errorMessage = getErrorMessage(error);
    logger.error('[QtapSchemaValidator] Validation error', { error: errorMessage });
    return { valid: false, errors: [`Schema validation error: ${errorMessage}`] };
  }
}

/**
 * Reset the cached validator.
 * Useful for testing.
 */
export function resetValidatorCache(): void {
  cachedValidator = null;
}
