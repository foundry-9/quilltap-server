'use client'

import { useState, useEffect, useCallback } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ApiFetchError, apiErrorMessage, apiFetch } from '@/lib/query/fetcher'
import { queryKeys } from '@/lib/query/keys'
import { pluginLoadErrors, pluginProblemCount, usePluginsQuery } from '@/lib/hooks/use-plugins'
import { showErrorToast, showInfoToast, showSuccessToast } from '@/lib/toast'
import { showConfirmation } from '@/lib/alert'
import { BrandName } from '@/components/ui/brand-name'
import { PluginConfigModal } from './plugins/PluginConfigModal'
import { UpgradeConfirmModal, type PluginUpgrade } from './plugins/UpgradeConfirmModal'
import { SettingsCard, SettingsCardBadge } from '@/components/ui/SettingsCard'
import { Icon } from '@/components/ui/icon'
import { compareTitles } from '@/lib/utils/title-sort'

type PluginSource = 'included' | 'npm' | 'linked' | 'bundled' | 'site'
type ActiveTab = 'installed' | 'upgrades' | 'browse'

interface Plugin {
  name: string
  title: string
  version: string
  enabled: boolean
  capabilities: string[]
  path: string
  source: PluginSource
  packageName?: string
  hasConfigSchema?: boolean
  /** What a capability registry refused of this plugin (a tool named after a built-in one) */
  registryErrors?: string[]
  /** Why this switched-on plugin's module did not load (it provides nothing) */
  loadErrors?: string[]
}

/** A plugin found on disk that did not load: the scan refused it (an unstamped or incompatible build). */
interface PluginLoadFailure {
  name: string
  error: string
  source?: PluginSource
  packageName?: string
}

/** A plugin the update check could not ask npm about (#587). */
interface PluginUpdateCheckFailure {
  packageName: string
  pluginTitle: string
  currentVersion: string
  error: string
}

/** What `GET /api/v1/plugins?action=check-upgrades` answers. */
interface UpdateCheckResponse {
  upgrades?: PluginUpgrade[]
  failed?: PluginUpdateCheckFailure[]
  lastChecked?: string
}

/**
 * Whether this Quilltap can install an offered version: not one that needs a
 * newer Quilltap, nor one built for (or missing) a contract stamp it refuses.
 * The tab's count, the stats and the Upgrade button all ask this (#577).
 */
function isInstallableUpgrade(upgrade: PluginUpgrade): boolean {
  return !upgrade.needsQuilltapVersion && !upgrade.builtForOlderContract
}

/** What `POST /api/v1/plugins?action=install` (and `uninstall`) answers on success. */
interface PackageActionResponse {
  message?: string
  /** An install with no version found the installed version already the newest (#576). */
  unchanged?: boolean
  plugin?: { version?: string }
}

/**
 * The House's word on a plain install the server declined because the newest
 * version it could install is older than the one already installed (409,
 * `WOULD_DOWNGRADE`, #576); null for any other failure.
 */
function downgradeRefusalMessage(err: unknown, packageName: string): string | null {
  if (!(err instanceof ApiFetchError) || err.status !== 409) return null
  const details = (err.info as { details?: { code?: unknown; installedVersion?: unknown; newestVersion?: unknown } } | undefined)?.details
  if (!details || details.code !== 'WOULD_DOWNGRADE') return null
  return (
    `${packageName} ${String(details.installedVersion)} already graces the shelf, a newer edition than ${String(details.newestVersion)}, ` +
    'the finest this establishment can run. The House declines to step backwards unbidden, and not a cog was disturbed.'
  )
}

interface NpmPlugin {
  name: string
  version: string
  description: string
  author?: string
  keywords?: string[]
  updated: string
  score: number
}

const getSourceBadge = (source: PluginSource): SettingsCardBadge => {
  switch (source) {
    case 'included':
    case 'bundled':
      return { text: 'Bundled', variant: 'info' }
    case 'npm':
      return { text: 'NPM', variant: 'warning' }
    case 'site':
      return { text: 'Installed', variant: 'success' }
    case 'linked':
      return { text: 'Development', variant: 'muted' }
    default:
      return { text: 'Unknown', variant: 'muted' }
  }
}

/**
 * Toggle switch component for plugin enable/disable
 */
function PluginToggle({
  label,
  enabled,
  isToggling,
  onToggle,
}: {
  label: string
  enabled: boolean
  isToggling: boolean
  onToggle: () => void
}) {
  return (
    <button
      onClick={onToggle}
      disabled={isToggling}
      className={`
        relative inline-flex h-6 w-11 flex-shrink-0 cursor-pointer rounded-full border-2 border-transparent
        transition-colors duration-200 ease-in-out focus:outline-none focus:ring-2 qt-focus-ring
        focus:ring-offset-2 disabled:opacity-50 disabled:cursor-not-allowed
        ${enabled ? 'qt-bg-primary' : 'qt-toggle-off'}
      `}
      role="switch"
      aria-checked={enabled}
      aria-label={label}
    >
      <span
        className={`
          pointer-events-none inline-block h-5 w-5 transform rounded-full qt-bg-default shadow ring-0
          transition duration-200 ease-in-out
          ${enabled ? 'translate-x-5' : 'translate-x-0'}
        `}
      />
    </button>
  )
}

/**
 * Settings icon button for plugins with config schema
 */
function SettingsButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      className="qt-button-ghost qt-button-sm flex items-center gap-1"
    >
      <Icon name="settings" className="w-4 h-4" />
      Settings
    </button>
  )
}

/**
 * Capability badges display
 */
function CapabilityBadges({ capabilities }: { capabilities: string[] }) {
  if (capabilities.length === 0) return null

  return (
    <div className="flex flex-wrap gap-1.5 mt-2">
      {capabilities.map((cap) => (
        <span key={cap} className="qt-badge-capability">
          {cap}
        </span>
      ))}
    </div>
  )
}

/**
 * Keyword badges display for npm plugins
 */
function KeywordBadges({ keywords }: { keywords?: string[] }) {
  if (!keywords || keywords.length === 0) return null

  return (
    <div className="flex flex-wrap gap-1.5 mt-2">
      {keywords.slice(0, 5).map((keyword) => (
        <span key={keyword} className="qt-badge-secondary">
          {keyword}
        </span>
      ))}
    </div>
  )
}

const EMPTY_PLUGINS: Plugin[] = []
const EMPTY_FAILURES: PluginLoadFailure[] = []
const EMPTY_UPGRADES: PluginUpgrade[] = []
const EMPTY_CHECK_FAILURES: PluginUpdateCheckFailure[] = []

export default function PluginsTab() {
  const queryClient = useQueryClient()
  const [activeTab, setActiveTab] = useState<ActiveTab>('installed')
  const [toggling, setToggling] = useState<Set<string>>(new Set())

  // The registry, the deployment shape and the upgrade check are cached reads; install, uninstall and
  // upgrade invalidate `queryKeys.plugins.all`, which also refreshes the attention strip. A toggle
  // re-reads only the registry (`queryKeys.plugins.list()`).
  const pluginsQuery = usePluginsQuery<Plugin>()
  const plugins = pluginsQuery.data?.plugins ?? EMPTY_PLUGINS
  // Plugins that were found but refused at load (each gets a card with its reason).
  const loadFailures = (pluginsQuery.data?.errors as PluginLoadFailure[] | undefined) ?? EMPTY_FAILURES
  const stats = pluginsQuery.data?.stats ?? null
  // Refused by the scan, plus switched on and failed to load (#586).
  const errorCount = pluginProblemCount(pluginsQuery.data)
  useEffect(() => {
    if (pluginsQuery.error) showErrorToast(apiErrorMessage(pluginsQuery.error, 'Failed to load plugins'))
  }, [pluginsQuery.error])

  const upgradesQuery = useQuery({
    queryKey: queryKeys.plugins.upgrades(),
    queryFn: ({ signal }) =>
      apiFetch<UpdateCheckResponse>('/api/v1/plugins?action=check-upgrades', { signal }),
    // The check reaches npm; it runs once the list is on screen.
    enabled: !pluginsQuery.isPending,
  })
  const availableUpgrades = upgradesQuery.data?.upgrades ?? EMPTY_UPGRADES
  // Only versions this Quilltap can install are counted; the rest are listed, not offered (#577).
  const installableUpgradeCount = availableUpgrades.filter(isInstallableUpgrade).length
  // Plugins npm could not be asked about: never "up to date" (#587).
  const checkFailures = upgradesQuery.data?.failed ?? EMPTY_CHECK_FAILURES
  // The check itself failed and there is no earlier answer to show.
  const upgradesCheckFailed = upgradesQuery.isError && !upgradesQuery.data
  const upgradesLastChecked = upgradesQuery.data ? upgradesQuery.data.lastChecked ?? null : null
  // The button shows any check in flight; the list waits only for the first one and keeps
  // its rows through a refetch (#283).
  const upgradesChecking = upgradesQuery.isFetching
  const upgradesLoading = upgradesQuery.isPending
  useEffect(() => {
    if (upgradesQuery.error) showErrorToast(apiErrorMessage(upgradesQuery.error, 'Failed to check for upgrades'))
  }, [upgradesQuery.error])
  const { refetch: refetchUpgrades } = upgradesQuery
  const fetchAvailableUpgrades = useCallback(() => {
    void refetchUpgrades()
  }, [refetchUpgrades])

  const loading = pluginsQuery.isPending

  /** Re-read every plugin list (the registry, installed, upgrades, the attention strip). */
  const refreshPlugins = useCallback(
    () => queryClient.invalidateQueries({ queryKey: queryKeys.plugins.all }),
    [queryClient],
  )

  /**
   * Re-read the plugin registry only — enabling or disabling a plugin changes no version,
   * so the npm upgrade check is left alone (#283).
   */
  const refreshPluginList = useCallback(
    () => queryClient.invalidateQueries({ queryKey: queryKeys.plugins.list() }),
    [queryClient],
  )

  // Browse state
  const [searchQuery, setSearchQuery] = useState('')
  const [searchResults, setSearchResults] = useState<NpmPlugin[]>([])
  const [searching, setSearching] = useState(false)
  const [actionInProgress, setActionInProgress] = useState<string | null>(null)

  // Config modal state
  const [configModalPlugin, setConfigModalPlugin] = useState<{ name: string; title: string } | null>(null)

  // Upgrades state
  const [upgradeInProgress, setUpgradeInProgress] = useState<string | null>(null)
  const [confirmingUpgrade, setConfirmingUpgrade] = useState<PluginUpgrade | null>(null)

  // The switch answers `{ pending: true, message }` (202) when the choice was
  // saved but the server could not reload the plugins yet.
  const toggleMutation = useMutation({
    mutationFn: ({ pluginName, enabled }: { pluginName: string; enabled: boolean }) =>
      apiFetch<{ pending?: boolean; message?: string }>(`/api/v1/plugins/${encodeURIComponent(pluginName)}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled }),
      }),
  })
  const searchMutation = useMutation({
    mutationFn: (query: string) =>
      apiFetch<{ results?: NpmPlugin[] }>('/api/v1/plugins?action=search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, type: 'all' }),
      }),
  })
  // Install, upgrade and uninstall all answer `{ message? }`. An upgrade names the version it offered.
  const packageMutation = useMutation({
    mutationFn: ({ action, packageName, version }: { action: 'install' | 'uninstall'; packageName: string; version?: string }) =>
      apiFetch<PackageActionResponse>(`/api/v1/plugins?action=${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ packageName, version }),
      }),
  })

  const handleTogglePlugin = async (pluginName: string, currentEnabled: boolean) => {
    setToggling(prev => new Set(prev).add(pluginName))
    try {
      const answer = await toggleMutation.mutateAsync({ pluginName, enabled: !currentEnabled })

      await refreshPluginList()

      if (answer?.pending) {
        showInfoToast(answer.message || 'Your choice is saved. It takes effect when the plugins next load.')
      } else {
        showSuccessToast(
          !currentEnabled ? 'Plugin enabled successfully' : 'Plugin disabled successfully'
        )
      }
    } catch (err) {
      showErrorToast(apiErrorMessage(err, 'Failed to update plugin'))
    } finally {
      setToggling(prev => {
        const next = new Set(prev)
        next.delete(pluginName)
        return next
      })
    }
  }

  const searchNpmPlugins = async () => {
    if (searching) return

    setSearching(true)
    try {
      const data = await searchMutation.mutateAsync(searchQuery.trim() || 'quilltap')
      setSearchResults(data.results || [])
    } catch (err) {
      showErrorToast(apiErrorMessage(err, 'Failed to search plugins'))
      setSearchResults([])
    } finally {
      setSearching(false)
    }
  }

  const installPlugin = async (packageName: string) => {
    setActionInProgress(packageName)
    try {
      const data = await packageMutation.mutateAsync({ action: 'install', packageName })
      if (data.unchanged) {
        const installed = data.plugin?.version ? `${packageName} ${data.plugin.version}` : packageName
        showInfoToast(`${installed} is already on the shelf, and no fresher edition fit for this establishment exists. Not a cog was turned.`)
      } else {
        showSuccessToast(data.message || 'Plugin installed successfully!')
      }

      // Refresh the lists and switch to the installed tab
      await refreshPlugins()
      setActiveTab('installed')

    } catch (err) {
      showErrorToast(downgradeRefusalMessage(err, packageName) ?? apiErrorMessage(err, 'Installation failed'))
    } finally {
      setActionInProgress(null)
    }
  }

  const uninstallPlugin = async (packageName: string, source: string, title: string) => {
    if (source === 'bundled' || source === 'included') {
      showErrorToast('Cannot uninstall bundled plugins')
      return
    }

    // Destructive: ask first (#613). A reinstall fetches the plugin anew, but
    // a development link or a version no longer published does not come back.
    const confirmed = await showConfirmation({
      body: `Send ${title} packing? Its saved settings stay behind, but the plugin itself must be installed afresh should you want it again — and a version no longer published cannot be fetched back.`,
      confirmLabel: 'Uninstall plugin',
      tone: 'danger',
    })
    if (!confirmed) return

    setActionInProgress(packageName)
    try {
      const data = await packageMutation.mutateAsync({ action: 'uninstall', packageName })

      showSuccessToast(data.message || 'Plugin uninstalled successfully!')

      // Refresh from the server: the registry, installed list and stats.
      await refreshPlugins()

    } catch (err) {
      showErrorToast(apiErrorMessage(err, 'Uninstall failed'))
    } finally {
      setActionInProgress(null)
    }
  }

  const upgradePlugin = async (upgrade: PluginUpgrade) => {
    setUpgradeInProgress(upgrade.packageName)
    try {
      await packageMutation.mutateAsync({ action: 'install', packageName: upgrade.packageName, version: upgrade.latestVersion })

      showSuccessToast(`${upgrade.pluginTitle} upgraded to v${upgrade.latestVersion}`)

      // Drop it from the cached upgrade list at once, then re-read everything.
      queryClient.setQueryData<UpdateCheckResponse>(
        queryKeys.plugins.upgrades(),
        (prev) => prev && { ...prev, upgrades: (prev.upgrades ?? []).filter(u => u.packageName !== upgrade.packageName) },
      )
      await refreshPlugins()

      // Close confirmation modal if open
      setConfirmingUpgrade(null)

    } catch (err) {
      showErrorToast(apiErrorMessage(err, 'Upgrade failed'))
    } finally {
      setUpgradeInProgress(null)
    }
  }

  const handleUpgradeClick = (upgrade: PluginUpgrade) => {
    if (upgrade.isNonBreaking) {
      // Non-breaking: upgrade directly
      upgradePlugin(upgrade)
    } else {
      // Breaking: show confirmation modal
      setConfirmingUpgrade(upgrade)
    }
  }

  const isPluginInstalled = (packageName: string): boolean => {
    return plugins.some(p => p.name === packageName)
  }

  const canUninstall = (source: string): boolean => {
    return source === 'site' || source === 'npm'
  }

  if (loading) {
    return (
      <div className="qt-loading-state py-12">
        <div className="flex items-center gap-3">
          <div className="qt-spinner w-6 h-6" />
          <p className="qt-text-secondary">Loading plugins...</p>
        </div>
      </div>
    )
  }

  return (
    <div className="space-y-6">
      {/* Stats Header */}
      {stats && (
        <div className="qt-card p-4">
          <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
            <div>
              <p className="qt-text-label">Total Plugins</p>
              <p className="qt-heading-2 qt-text-brand">{stats.total}</p>
            </div>
            <div>
              <p className="qt-text-label">Enabled</p>
              <p className="qt-heading-2 qt-text-success">{stats.enabled}</p>
            </div>
            <div>
              <p className="qt-text-label">Upgrades</p>
              <p className={`qt-heading-2 ${installableUpgradeCount > 0 ? 'qt-text-warning' : 'qt-text-secondary'}`}>
                {installableUpgradeCount}
              </p>
            </div>
            <div>
              <p className="qt-text-label">Disabled</p>
              <p className="qt-heading-2 qt-text-secondary">{stats.disabled}</p>
            </div>
            <div>
              <p className="qt-text-label">Errors</p>
              <p className={`qt-heading-2 ${errorCount > 0 ? 'qt-text-destructive' : 'qt-text-secondary'}`}>
                {errorCount}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Tab Navigation */}
      <div className="border-b qt-border-default">
        <div className="flex gap-4" role="group" aria-label="Plugin views">
          <button
            type="button"
            onClick={() => setActiveTab('installed')}
            aria-pressed={activeTab === 'installed'}
            className={`pb-2 px-1 qt-label transition-colors relative ${
              activeTab === 'installed'
                ? 'qt-text'
                : 'qt-text-secondary hover:qt-text'
            }`}
          >
            Installed
            {activeTab === 'installed' && (
              <span className="absolute bottom-0 left-0 right-0 h-0.5 qt-bg-primary" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('upgrades')}
            aria-pressed={activeTab === 'upgrades'}
            className={`pb-2 px-1 qt-label transition-colors relative ${
              activeTab === 'upgrades'
                ? 'qt-text'
                : 'qt-text-secondary hover:qt-text'
            }`}
          >
            Upgrades{installableUpgradeCount > 0 && ` (${installableUpgradeCount})`}
            {activeTab === 'upgrades' && (
              <span className="absolute bottom-0 left-0 right-0 h-0.5 qt-bg-primary" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('browse')}
            aria-pressed={activeTab === 'browse'}
            className={`pb-2 px-1 qt-label transition-colors relative ${
              activeTab === 'browse'
                ? 'qt-text'
                : 'qt-text-secondary hover:qt-text'
            }`}
          >
            Browse npm
            {activeTab === 'browse' && (
              <span className="absolute bottom-0 left-0 right-0 h-0.5 qt-bg-primary" />
            )}
          </button>
        </div>
      </div>

      {/* Installed Plugins Tab */}
      {activeTab === 'installed' && (
        <div className="space-y-4">
          <div>
            <h2 className="qt-heading-4 mb-2">
              Plugin Management
            </h2>
            <p className="qt-text-small">
              Manage installed plugins and their status. Enable or disable plugins to control which
              features are available in <BrandName />.
            </p>
          </div>

          {plugins.length === 0 && loadFailures.length === 0 ? (
            <div className="qt-card p-8 text-center">
              <Icon name="files" className="mx-auto h-12 w-12 qt-text-secondary/50" />
              <h3 className="mt-4 text-lg qt-text-brand">
                No Plugins Found
              </h3>
              <p className="mt-2 qt-text-small">
                No plugins are currently installed. Browse npm to find and install plugins.
              </p>
              <button
                onClick={() => setActiveTab('browse')}
                className="mt-4 qt-button-primary"
              >
                Browse Plugins
              </button>
            </div>
          ) : (
            <div className="qt-card-grid-auto">
              {plugins.toSorted((a, b) => compareTitles(a.title, b.title)).map((plugin) => {
                const isToggling = toggling.has(plugin.name)
                const isUninstalling = actionInProgress === plugin.name
                // Switched on, but its module did not load: it provides nothing (#586).
                const loadErrors = pluginLoadErrors(plugin)
                const failedToLoad = plugin.enabled && loadErrors.length > 0

                // Build badges array
                const badges: SettingsCardBadge[] = [
                  { text: `v${plugin.version}`, variant: 'muted' },
                  getSourceBadge(plugin.source),
                  failedToLoad
                    ? { text: 'Failed to load', variant: 'destructive' }
                    : plugin.enabled
                      ? { text: 'Enabled', variant: 'success' }
                      : { text: 'Disabled', variant: 'muted' },
                ]

                return (
                  <SettingsCard
                    key={plugin.name}
                    title={plugin.title}
                    subtitle={plugin.name}
                    badges={badges}
                    headerExtra={
                      <PluginToggle
                        label={`Enable ${plugin.name}`}
                        enabled={plugin.enabled}
                        isToggling={isToggling}
                        onToggle={() => handleTogglePlugin(plugin.name, plugin.enabled)}
                      />
                    }
                  >
                    {/* Plugin actions */}
                    <div className="flex items-center gap-2 mt-2">
                      {plugin.hasConfigSchema && (
                        <SettingsButton
                          onClick={() => setConfigModalPlugin({ name: plugin.name, title: plugin.title })}
                        />
                      )}
                      {canUninstall(plugin.source) && (
                        <button
                          onClick={() => uninstallPlugin(plugin.packageName || plugin.name, plugin.source, plugin.title)}
                          disabled={isUninstalling}
                          className="qt-button-secondary qt-button-sm hover:qt-text-destructive"
                        >
                          {isUninstalling ? 'Removing...' : 'Uninstall'}
                        </button>
                      )}
                    </div>

                    {/* Capability badges */}
                    <CapabilityBadges capabilities={plugin.capabilities} />

                    {/* Why a switched-on plugin did not load */}
                    {failedToLoad && (
                      <div className="mt-2">
                        <p className="qt-text-small qt-text-destructive">
                          Switched on, but it failed to report for duty:
                        </p>
                        {loadErrors.map((message) => (
                          <p key={message} className="qt-text-small qt-text-destructive mt-1">
                            {message}
                          </p>
                        ))}
                      </div>
                    )}

                    {/* What a registry refused of this plugin */}
                    {plugin.registryErrors?.map((message) => (
                      <p key={message} className="qt-text-small qt-text-destructive mt-2">
                        {message}
                      </p>
                    ))}
                  </SettingsCard>
                )
              })}
              {loadFailures.map((failure) => {
                const packageName = failure.packageName || failure.name
                const isUninstalling = actionInProgress === packageName
                const badges: SettingsCardBadge[] = [
                  ...(failure.source ? [getSourceBadge(failure.source)] : []),
                  { text: 'Not loaded', variant: 'destructive' },
                ]

                return (
                  <SettingsCard
                    key={`failed:${failure.name}`}
                    title={packageName}
                    subtitle={failure.name === packageName ? undefined : failure.name}
                    badges={badges}
                  >
                    {/* Why the plugin was refused at load */}
                    <p className="qt-text-small qt-text-destructive mt-2">{failure.error}</p>
                    {failure.source && canUninstall(failure.source) && (
                      <div className="flex items-center gap-2 mt-2">
                        <button
                          onClick={() => uninstallPlugin(packageName, failure.source as string, packageName)}
                          disabled={isUninstalling}
                          className="qt-button-secondary qt-button-sm hover:qt-text-destructive"
                        >
                          {isUninstalling ? 'Removing...' : 'Uninstall'}
                        </button>
                      </div>
                    )}
                  </SettingsCard>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* Upgrades Tab */}
      {activeTab === 'upgrades' && (
        <div className="space-y-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h2 className="qt-heading-4 mb-2">
                Available Upgrades
              </h2>
              <p className="qt-text-small">
                Review and upgrade plugins that have newer versions available. Breaking changes
                require manual confirmation before upgrading.
              </p>
            </div>
            <button
              onClick={fetchAvailableUpgrades}
              disabled={upgradesChecking}
              className="qt-button-secondary flex items-center gap-2 flex-shrink-0"
            >
              {upgradesChecking ? (
                <>
                  <div className="qt-spinner-sm" />
                  Checking...
                </>
              ) : (
                <>
                  <Icon name="refresh" className="w-4 h-4" />
                  Check for Updates
                </>
              )}
            </button>
          </div>

          {/* Last checked timestamp */}
          {upgradesLastChecked && (
            <p className="qt-text-small qt-text-secondary">
              Last checked: {new Date(upgradesLastChecked).toLocaleString()}
            </p>
          )}

          {/* Breaking changes warning banner */}
          {availableUpgrades.some(u => isInstallableUpgrade(u) && !u.isNonBreaking) && (
            <div className="qt-alert-warning flex items-start gap-3">
              <Icon name="alert-triangle" className="w-5 h-5 flex-shrink-0 mt-0.5" />
              <div>
                <h4 className="qt-text-label">
                  Breaking Changes Available
                </h4>
                <p className="qt-text-small mt-1">
                  Some upgrades include major version changes that may contain breaking changes.
                  Review the changelog before upgrading these plugins.
                </p>
              </div>
            </div>
          )}

          {/* Plugins npm could not be asked about (#587) */}
          {checkFailures.length > 0 && (
            <div className="qt-alert-warning flex items-start gap-3">
              <Icon name="alert-triangle" className="w-5 h-5 flex-shrink-0 mt-0.5" />
              <div>
                <h4 className="qt-text-label">
                  Some Plugins Could Not Be Checked
                </h4>
                <p className="qt-text-small mt-1">
                  npm would not answer for these, so whether a newer version waits for them is anyone&apos;s guess.
                  Try Check for Updates again presently.
                </p>
                <ul className="mt-1">
                  {checkFailures.map((failure) => (
                    <li key={failure.packageName} className="qt-text-small mt-1">
                      <strong>{failure.pluginTitle}</strong> (v{failure.currentVersion}): {failure.error}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {upgradesLoading ? (
            <div className="qt-loading-state py-12">
              <div className="flex items-center gap-3">
                <div className="qt-spinner w-6 h-6" />
                <p className="qt-text-secondary">Checking for updates...</p>
              </div>
            </div>
          ) : upgradesCheckFailed ? (
            <div className="qt-card p-8 text-center">
              <Icon name="alert-triangle" className="mx-auto h-12 w-12 qt-text-warning" />
              <h3 className="mt-4 text-lg qt-text-brand">
                The Update Check Went Astray
              </h3>
              <p className="mt-2 qt-text-small">
                The check could not be completed, so nothing can be said of newer versions just now.
                Try Check for Updates again presently.
              </p>
            </div>
          ) : availableUpgrades.length === 0 && checkFailures.length > 0 ? null : availableUpgrades.length === 0 ? (
            <div className="qt-card p-8 text-center">
              <Icon name="check-circle" className="mx-auto h-12 w-12 qt-text-success" />
              <h3 className="mt-4 text-lg qt-text-brand">
                All Plugins Up to Date
              </h3>
              <p className="mt-2 qt-text-small">
                All installed plugins are running the latest version.
              </p>
            </div>
          ) : (
            <div className="qt-card-grid-auto">
              {availableUpgrades.map((upgrade) => {
                const isUpgrading = upgradeInProgress === upgrade.packageName
                // A version this Quilltap cannot run is shown, not offered.
                const needsNewerQuilltap = !!upgrade.needsQuilltapVersion
                const cannotInstall = !isInstallableUpgrade(upgrade)

                // Build badges array
                const badges: SettingsCardBadge[] = [
                  upgrade.isNonBreaking
                    ? { text: 'Update', variant: 'success' }
                    : { text: 'Breaking', variant: 'warning' },
                ]

                return (
                  <SettingsCard
                    key={upgrade.packageName}
                    title={upgrade.pluginTitle}
                    subtitle={upgrade.packageName}
                    badges={badges}
                    headerExtra={
                      <button
                        onClick={() => handleUpgradeClick(upgrade)}
                        disabled={cannotInstall || isUpgrading || upgradeInProgress !== null}
                        className={`qt-button-sm ${upgrade.isNonBreaking ? 'qt-button-primary' : 'qt-button-warning'}`}
                      >
                        {isUpgrading ? 'Upgrading...' : 'Upgrade'}
                      </button>
                    }
                  >
                    {/* Version transition */}
                    <div className="flex items-center gap-2 mt-2">
                      <span className="qt-badge-secondary font-mono text-xs">v{upgrade.currentVersion}</span>
                      <Icon name="arrow-right" className="w-4 h-4 qt-text-secondary" />
                      <span className={`font-mono text-xs ${upgrade.isNonBreaking ? 'qt-badge-success' : 'qt-badge-warning'}`}>
                        v{upgrade.latestVersion}
                      </span>
                    </div>

                    {needsNewerQuilltap && (
                      <p className="qt-text-small qt-text-warning mt-2">
                        Needs a newer Quilltap ({upgrade.needsQuilltapVersion}); it waits in the vestibule until then.
                      </p>
                    )}

                    {upgrade.builtForOlderContract && (
                      <p className="qt-text-small qt-text-warning mt-2">
                        {upgrade.builtForOlderContract} Until its author does, it cannot be installed.
                      </p>
                    )}

                    {upgrade.newerNeedsQuilltap && (
                      <p className="qt-text-small qt-text-secondary mt-2">
                        Version {upgrade.newerNeedsQuilltap.version} needs a newer Quilltap ({upgrade.newerNeedsQuilltap.needsQuilltapVersion}).
                      </p>
                    )}

                    {/* Description */}
                    {upgrade.pluginDescription && (
                      <p className="qt-text-small mt-2 line-clamp-2">{upgrade.pluginDescription}</p>
                    )}

                    {/* External links */}
                    <div className="flex items-center gap-3 mt-3 qt-text-small">
                      {upgrade.repository && (
                        <a
                          href={upgrade.repository}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="qt-text-secondary hover:qt-text inline-flex items-center gap-1"
                        >
                          Repository
                          <Icon name="external-link" className="w-3 h-3" />
                        </a>
                      )}
                      {upgrade.changelogUrl && (
                        <a
                          href={upgrade.changelogUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="qt-text-secondary hover:qt-text inline-flex items-center gap-1"
                        >
                          Changelog
                          <Icon name="external-link" className="w-3 h-3" />
                        </a>
                      )}
                      <a
                        href={upgrade.npmUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="qt-text-secondary hover:qt-text inline-flex items-center gap-1"
                      >
                        npm
                        <Icon name="external-link" className="w-3 h-3" />
                      </a>
                    </div>
                  </SettingsCard>
                )
              })}
            </div>
          )}
        </div>
      )}

      {/* Browse npm Tab */}
      {activeTab === 'browse' && (
        <div className="space-y-4">
          <div>
            <h2 className="qt-heading-4 mb-2">
              Browse npm Plugins
            </h2>
            <p className="qt-text-small">
              Search and install plugins from the npm registry. All <BrandName /> plugins
              start with &quot;qtap-plugin-&quot;.
            </p>
          </div>

          {/* Search Bar */}
          <div className="flex gap-2">
            <div className="flex-1 relative">
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && searchNpmPlugins()}
                placeholder="Search plugins (e.g., 'llm', 'theme', 'openai')..."
                aria-label="Search npm plugins"
                className="qt-input"
              />
            </div>
            <button
              onClick={searchNpmPlugins}
              disabled={searching}
              className="qt-button-primary flex items-center gap-2"
            >
              {searching ? (
                <>
                  <div className="qt-spinner-sm" />
                  Searching...
                </>
              ) : (
                'Search'
              )}
            </button>
          </div>

          {/* Quick Search Hint */}
          <p className="qt-text-small qt-text-secondary">
            Leave empty and click Search to see all available plugins.
          </p>

          {/* Search Results */}
          <div className="qt-card-grid-auto">
            {searchResults.length === 0 && !searching && (
              <div className="qt-card p-8 text-center">
                <Icon name="search" className="mx-auto h-12 w-12 qt-text-secondary/50" />
                <h3 className="mt-4 text-lg qt-text-brand">
                  Search for Plugins
                </h3>
                <p className="mt-2 qt-text-small">
                  Enter a search term or click Search to browse available plugins.
                </p>
              </div>
            )}

            {searchResults.map((plugin) => {
              const installed = isPluginInstalled(plugin.name)
              const isInstalling = actionInProgress === plugin.name

              // Build badges array
              const badges: SettingsCardBadge[] = [
                { text: `v${plugin.version}`, variant: 'muted' },
              ]
              if (installed) {
                badges.push({ text: 'Installed', variant: 'success' })
              }

              return (
                <SettingsCard
                  key={plugin.name}
                  title={plugin.name}
                  subtitle={plugin.description || 'No description available'}
                  badges={badges}
                  headerExtra={
                    installed ? (
                      <span className="qt-badge-secondary">Installed</span>
                    ) : (
                      <button
                        onClick={() => installPlugin(plugin.name)}
                        disabled={isInstalling}
                        className="qt-button-primary qt-button-sm"
                      >
                        {isInstalling ? 'Installing...' : 'Install'}
                      </button>
                    )
                  }
                >
                  {/* Author and update info */}
                  <div className="flex items-center gap-4 qt-text-small qt-text-secondary mt-1">
                    {plugin.author && <span>by {plugin.author}</span>}
                    {plugin.updated && (
                      <span>Updated {new Date(plugin.updated).toLocaleDateString()}</span>
                    )}
                  </div>

                  {/* Keyword badges */}
                  <KeywordBadges keywords={plugin.keywords} />
                </SettingsCard>
              )
            })}
          </div>
        </div>
      )}

      {/* Refresh Note (#573): every plugin loads on install, since the one loader (S1.P4) */}
      <div className="qt-alert-info">
        <div className="flex items-start gap-3">
          <Icon name="info" className="w-5 h-5 flex-shrink-0 mt-0.5" />
          <div>
            <h4 className="qt-text-label">
              Note about plugin changes
            </h4>
            <p className="qt-text-small mt-1">
              A plugin goes to work the moment it is installed, and switching one on or off takes
              effect at once; there is no need to stop the presses. A page already open in another
              tab may want a refresh before it notices the change.
            </p>
          </div>
        </div>
      </div>

      {/* Plugin Configuration Modal */}
      {configModalPlugin && (
        <PluginConfigModal
          isOpen={true}
          onClose={() => setConfigModalPlugin(null)}
          pluginName={configModalPlugin.name}
          pluginTitle={configModalPlugin.title}
          onSuccess={() => {
            // Refresh plugins list to update any status changes
            void refreshPlugins()
          }}
        />
      )}

      {/* Upgrade Confirmation Modal */}
      {confirmingUpgrade && (
        <UpgradeConfirmModal
          isOpen={true}
          onClose={() => setConfirmingUpgrade(null)}
          onConfirm={() => upgradePlugin(confirmingUpgrade)}
          upgrade={confirmingUpgrade}
          isUpgrading={upgradeInProgress === confirmingUpgrade.packageName}
        />
      )}
    </div>
  )
}
