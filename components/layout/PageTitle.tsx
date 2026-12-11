/**
 * A destination's page heading, read from the label table.
 *
 * The heading says what the rail row and the tab say: the plain label, then,
 * where the destination is a house feature, its house name in a quieter span
 * ("Settings · The Foundry"). The words live in `DEFAULT_TAB_META`
 * (`lib/workspace/tab-meta.ts`); a page never writes its own.
 *
 * @module components/layout/PageTitle
 */

import type { ReactNode } from 'react'
import { DEFAULT_TAB_META, TITLE_SEPARATOR } from '@/lib/workspace/tab-meta'
import type { TabKind } from '@/lib/workspace/types'

export interface PageTitleProps {
  /** The destination whose label this heading shows. */
  kind: TabKind
  /** The page's own heading class (`qt-heading-1`, `qt-page-title`, …). */
  className?: string
  /** Drawn before the label, inside the heading (an icon). */
  leading?: ReactNode
}

export function PageTitle({ kind, className, leading }: PageTitleProps) {
  const { label, houseName } = DEFAULT_TAB_META[kind]
  return (
    <h1 className={className}>
      {leading}
      {label}
      {houseName && (
        <>
          {' '}
          <span className="qt-page-title-house">{`${TITLE_SEPARATOR.trimStart()}${houseName}`}</span>
        </>
      )}
    </h1>
  )
}
