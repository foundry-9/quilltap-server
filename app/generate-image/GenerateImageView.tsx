'use client'

/**
 * Generate Image View
 *
 * The home page's Generate Image tab: the shared `ImageGenerator` with no
 * chat (#593). Generate as often as wanted; every attempt and its pictures
 * stay in the log for as long as the tab is open, and every picture is
 * stored in the Lantern's generated-pictures folder as it is made.
 */

import Link from 'next/link'
import { PageTitle } from '@/components/layout/PageTitle'
import { ImageGenerator } from '@/components/images/generator/ImageGenerator'
import { useGenerationSession } from '@/components/images/generator/use-generation-session'

export function GenerateImageView() {
  const session = useGenerationSession()

  return (
    <div className="qt-page-container max-w-4xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <PageTitle kind="generate-image" className="qt-heading-2 qt-text" />
        <Link href="/" className="text-sm qt-text-secondary hover:qt-text">
          &larr; Back to Home
        </Link>
      </div>

      <div className="qt-card p-6">
        <ImageGenerator session={session} />
      </div>
    </div>
  )
}
