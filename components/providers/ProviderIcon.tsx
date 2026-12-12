'use client'

/**
 * The one provider badge (profile-kernel spec §5.6). `ProviderIcon` is the
 * provider's mark; `ProviderBadge` is the pill (mark + display name). Both
 * take a provider name and read everything else from the plugin catalogue
 * (`useProviders`, over `GET /api/v1/providers`): the plugin's `icon`, its
 * `abbreviation` and its `displayName`. The host keeps no per-provider table
 * of colours, labels or abbreviations.
 *
 * @module components/providers/ProviderIcon
 */

import { useProviders } from '@/hooks/useProviders'
import { findProvider } from './find-provider'

/**
 * Icon data structure that can be provided by plugins
 */
export interface PluginIconData {
  /** Raw SVG string (complete <svg> element) */
  svg?: string
  /** SVG viewBox attribute */
  viewBox?: string
  /** SVG path elements */
  paths?: Array<{
    d: string
    fill?: string
    stroke?: string
    strokeWidth?: string
    opacity?: string
    fillRule?: 'nonzero' | 'evenodd'
  }>
  /** SVG circle elements */
  circles?: Array<{
    cx: string | number
    cy: string | number
    r: string | number
    fill?: string
    stroke?: string
    strokeWidth?: string
    opacity?: string
  }>
  /** SVG text element */
  text?: {
    content: string
    x?: string
    y?: string
    fontSize?: string
    fontWeight?: string
    fill?: string
  }
}

/** What the badge draws for one provider name, resolved from the catalogue. */
interface ProviderMark {
  /** The plugin's display name, or the raw name for a provider no plugin serves */
  label: string
  /** The plugin's abbreviation, or one made from the raw name */
  abbreviation: string
  /** The plugin's icon, when it has one that can be drawn */
  icon: PluginIconData | null
}

/** True when the plugin's icon data holds something `PluginSvg` can draw. */
function isDrawable(icon: PluginIconData | null | undefined): icon is PluginIconData {
  if (!icon) return false
  if (icon.svg) return true
  return !!icon.viewBox && !!(icon.paths?.length || icon.circles?.length || icon.text)
}

/**
 * The catalogue's facts for one provider name, a legacy name resolved to its
 * plugin (`GOOGLE_IMAGEN` → Google). A name no plugin serves (a removed
 * plugin, the list still loading) keeps the raw name as its label and the
 * first three letters as its abbreviation.
 */
function useProviderMark(provider: string): ProviderMark {
  const { providers } = useProviders()
  const entry = findProvider(providers, provider)
  if (!entry) {
    return { label: provider, abbreviation: provider.slice(0, 3).toUpperCase(), icon: null }
  }
  return {
    label: entry.displayName || provider,
    abbreviation: entry.abbreviation || provider.slice(0, 3).toUpperCase(),
    icon: isDrawable(entry.icon) ? entry.icon : null,
  }
}

/** Accessibility attributes: a named image, or hidden beside a visible name. */
function a11y(label: string, decorative: boolean) {
  return decorative
    ? ({ 'aria-hidden': true } as const)
    : ({ role: 'img', 'aria-label': label } as const)
}

/** Draws the plugin's own icon data. */
function PluginSvg({ icon, className, label, decorative, provider }: {
  icon: PluginIconData
  className: string
  label: string
  decorative: boolean
  provider: string
}) {
  if (icon.svg) {
    // The plugin's own SVG markup, from an installed plugin's code.
    return (
      <span
        className={`qt-provider-icon ${className}`}
        data-provider-icon={provider}
        {...a11y(label, decorative)}
        dangerouslySetInnerHTML={{ __html: icon.svg }}
      />
    )
  }

  return (
    <svg
      className={`qt-provider-icon ${className}`}
      data-provider-icon={provider}
      viewBox={icon.viewBox}
      fill="currentColor"
      xmlns="http://www.w3.org/2000/svg"
      focusable="false"
      {...a11y(label, decorative)}
    >
      {icon.circles?.map((circle, i) => (
        <circle
          key={`circle-${i}`}
          cx={circle.cx}
          cy={circle.cy}
          r={circle.r}
          fill={circle.fill}
          stroke={circle.stroke}
          strokeWidth={circle.strokeWidth}
          opacity={circle.opacity}
        />
      ))}
      {icon.paths?.map((path, i) => (
        <path
          key={`path-${i}`}
          d={path.d}
          fill={path.fill}
          stroke={path.stroke}
          strokeWidth={path.strokeWidth}
          opacity={path.opacity}
          fillRule={path.fillRule}
        />
      ))}
      {icon.text && (
        <text
          x={icon.text.x || '50%'}
          y={icon.text.y || '50%'}
          textAnchor="middle"
          dominantBaseline="middle"
          fill={icon.text.fill || 'white'}
          fontSize={icon.text.fontSize || '10'}
          fontWeight={icon.text.fontWeight || 'bold'}
          fontFamily="system-ui, -apple-system, sans-serif"
        >
          {icon.text.content}
        </text>
      )}
    </svg>
  )
}

export interface ProviderIconProps {
  /** The provider name a profile or key stores (e.g. `OPENAI`) */
  provider: string
  /** Size classes; the default is `qt-provider-icon`'s own 1.25rem square */
  className?: string
  /**
   * Hide the mark from assistive technology because the provider's name is
   * already written beside it. Otherwise the mark is an image named with the
   * provider's display name.
   */
  decorative?: boolean
}

/**
 * The provider's mark: the plugin's icon, or, without one, the plugin's
 * abbreviation on a neutral `qt-badge-secondary` tile.
 */
export function ProviderIcon({ provider, className = '', decorative = false }: ProviderIconProps) {
  const { label, abbreviation, icon } = useProviderMark(provider)

  if (icon) {
    return (
      <PluginSvg icon={icon} className={className} label={label} decorative={decorative} provider={provider} />
    )
  }

  return (
    <span
      className={`qt-badge-secondary qt-provider-icon qt-provider-icon-tile ${className}`}
      data-provider-icon={provider}
      title={decorative ? undefined : label}
      {...a11y(label, decorative)}
    >
      <svg className="qt-provider-icon-tile-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        <text
          x="50%"
          y="50%"
          textAnchor="middle"
          dominantBaseline="central"
          fill="currentColor"
          fontSize={abbreviation.length > 3 ? '8' : '10'}
          fontWeight="bold"
          fontFamily="system-ui, -apple-system, sans-serif"
        >
          {abbreviation}
        </text>
      </svg>
    </span>
  )
}

/**
 * The provider pill: the mark and the plugin's display name on a neutral
 * badge. Its accessible name is the display name it shows.
 */
export function ProviderBadge({ provider }: { provider: string }) {
  const { label } = useProviderMark(provider)
  return (
    <span className="qt-badge-secondary qt-provider-badge" data-provider-badge={provider}>
      <ProviderIcon provider={provider} className="qt-provider-badge-icon" decorative />
      {label}
    </span>
  )
}
