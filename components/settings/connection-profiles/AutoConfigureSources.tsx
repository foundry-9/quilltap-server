'use client'

/**
 * Where each Auto-Configure value came from, listed under the profile form's
 * test buttons so a looked-up figure can be told from a guessed one.
 */

import type { AutoConfigureResult } from '@/lib/services/auto-configure.service'
import { FIELD_LABELS, FIELD_ORDER, formatValue } from '@/lib/ui/profiles/auto-configure-sources'

interface AutoConfigureSourcesProps {
  result: AutoConfigureResult
}

export function AutoConfigureSources({ result }: AutoConfigureSourcesProps) {
  return (
    <div className="qt-settings-sources">
      <dl className="qt-settings-sources-list">
        {FIELD_ORDER.map((field) => (
          <div key={field} className="qt-settings-sources-row">
            <dt className="qt-settings-sources-term">{FIELD_LABELS[field]}</dt>
            <dd>
              {formatValue(field, result)}{' '}
              <span className="qt-text-secondary">— {result.fieldSources[field]?.label ?? 'unknown'}</span>
            </dd>
          </div>
        ))}
      </dl>
      {result.pseudoToolMode === 'simple-json' && (
        <p className="qt-text-secondary qt-settings-sources-note">
          {result.fieldSources.supportsTools?.kind === 'observed'
            ? 'Native tool calls on this route have been coming back malformed or unmade, so the tool format has been set to Simple JSON.'
            : 'This route does not offer native tool calling, so the tool format has been set to Simple JSON.'}
        </p>
      )}
      {result.catalogError && (
        <p className="qt-text-secondary qt-settings-sources-note">
          The provider&rsquo;s own catalogue could not be consulted ({result.catalogError}); other sources were used.
        </p>
      )}
    </div>
  )
}
