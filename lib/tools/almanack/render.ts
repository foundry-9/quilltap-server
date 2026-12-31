/**
 * The Almanack — markdown renderer.
 *
 * A pure function of {@link AlmanackReportData}: no I/O, no clock, no globals.
 * That is deliberate — it makes the whole rendered volume snapshot-testable
 * from a fixture, and it keeps "what we gathered" separate from "how we say
 * it", which is where the old report's mislabelled sections came from.
 *
 * One renderer per phase (`renderPremises` … `renderWireRecords`), mirroring
 * the collectors in `phase1-…` through `phase6-…` (Phase 4 has two: the
 * Scriptorium tour and the content-problems check); {@link renderAlmanackMarkdown}
 * binds them in order. Every markdown table goes through {@link table}, whose
 * separator row follows the one convention the whole document uses (a dash
 * for every header character, plus one each side).
 *
 * One rule of form: two bullet lists are never separated by a blank line
 * alone. Markdown reads that as a single "loose" list and wraps every item in
 * a paragraph, which is how a section came to print each bullet on a line of
 * its own. A list that follows a list gets a bold lead-in between them; the
 * render test fails on any list item that follows a blank line that follows
 * a list item.
 *
 * @module lib/tools/almanack/render
 */

import type { InstanceSettingKey } from '@/lib/instance-settings/keys';
import { tallyTokens } from '@/lib/llm/profile-usage';
import { formatBytes } from '@/lib/utils/format-bytes';
import { ALMANACK_TITLE } from './phases';
import type { AlmanackReportData, CacheRow, ContentProblemKind, ProfileLifetimeRow, ProfileWindowRow } from './types';

/** Appends lines to the document under construction. */
type Push = (...values: string[]) => void;

function formatUSD(amount: number): string {
  return `$${amount.toFixed(4)}`;
}

function formatDate(iso: string | null): string {
  if (!iso) return 'N/A';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? 'N/A' : date.toLocaleDateString();
}

function formatDateTime(iso: string | null): string {
  if (!iso) return 'N/A';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? 'N/A' : date.toLocaleString();
}

const IMPERSONATION_VOICE_MODE_LABELS: Record<string, string> = {
  off: 'Never',
  ask: 'Ask each time',
  always: 'Always restate',
};

function yesNo(value: boolean): string {
  return value ? 'Yes' : 'No';
}

const CONCIERGE_MODE_LABELS: Record<string, string> = {
  moderated: 'Moderated',
  unmoderated: 'Unmoderated',
  locked: 'Locked',
  unset: 'Never set',
};

const TURN_MODE_LABELS: Record<string, string> = {
  rotation: 'Rotation',
  turns: 'Turns',
  storyteller: 'Storyteller',
  default: 'Default (never set)',
};

function onOff(value: boolean): string {
  return value ? 'on' : 'off';
}

/** `host:port`, with an IPv6 address bracketed so its colons are not read as the port's. */
function formatListenAddress(address: string, port: number | null): string {
  const host = address.includes(':') ? `[${address}]` : address;
  return port === null ? `${host} (port unknown: PORT is not a port number)` : `${host}:${port}`;
}

/** How many paths that are a file and a folder at once are listed by name. */
const MAX_SHARED_PATHS = 50;

const BIND_SOURCE_LABELS: Record<string, string> = {
  default: 'the default',
  QUILLTAP_HOST: 'set by QUILLTAP_HOST',
  HOSTNAME: 'set by HOSTNAME',
};

function formatJobChild(jobChild: AlmanackReportData['server']['jobChild']): string {
  if (jobChild.crashed) return 'stopped after repeated crashes (restart Quilltap to start it again)';
  if (!jobChild.running) return 'not running';
  return jobChild.inFlight > 0 ? `running, ${jobChild.inFlight} job(s) in flight` : 'running, idle';
}

function formatHours(ms: number): string {
  const hours = ms / 3_600_000;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(1)} h`;
}

function formatMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(2)} s`;
}

/**
 * The longest hold of the event loop, and the labels open at the time (fixed
 * names, never anything a person wrote). A longer hold in which Quilltap only
 * waited follows it, as what it is: it may be no more than a computer asleep.
 */
function formatHeldLoop({ measured, longest, longestWait }: AlmanackReportData['server']['heldLoop']): string {
  if (!measured) return 'not measured';
  const open = (hold: { operations: string[] }) =>
    hold.operations.length > 0 ? hold.operations.join(', ') : 'nothing that has a name';
  const worked = longest
    ? `${formatMs(longest.heldMs)} on ${formatDateTime(longest.at)} (at work then: ${open(longest)})`
    : `never held ${longestWait ? 'by work ' : ''}for a tenth of a second`;
  if (!longestWait || longestWait.heldMs <= (longest?.heldMs ?? 0)) return worked;
  return (
    `${worked}. It ${longest ? 'also ' : ''}stood still for ${formatMs(longestWait.heldMs)} on ${formatDateTime(longestWait.at)}, ` +
    'waiting and not working: for a disk, or because the computer was asleep or Quilltap was paused ' +
    `(open then: ${open(longestWait)})`
  );
}

function percent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/** Escape a cell so a stray pipe can't shear a markdown table in half. */
function cell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

/** Small helper for the very common "one row per named count" shape. */
function countList(rows: Array<{ label: string; count: number }>, empty: string): string[] {
  if (rows.length === 0) return [`*${empty}*`];
  return rows.map(r => `- **${r.label}**: ${r.count.toLocaleString()}`);
}

/**
 * Emit a markdown table: the header row, a separator whose dash run is each
 * header's length plus two, then one line per row. Cells are joined verbatim,
 * so anything that might carry a pipe must already have been through
 * {@link cell}. Numbers render as they would in a template literal.
 */
function table(
  push: Push,
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string | number>>,
): void {
  push(`| ${headers.join(' | ')} |`);
  push(`|${headers.map(h => '-'.repeat(h.length + 2)).join('|')}|`);
  for (const row of rows) push(`| ${row.join(' | ')} |`);
}

// ============================================================================
// Phase 1 — Taking the measure of the premises
// ============================================================================

function renderPremises(push: Push, data: AlmanackReportData): void {
  push('## The Premises', '');
  push('### System Information', '');
  push(`- **Version**: ${data.version}`);
  push(`- **Node Environment**: ${data.nodeEnv}`);
  push(`- **Node Version**: ${data.runtimeEnvironment.nodeVersion}`);
  push(
    `- **Platform**: ${data.runtimeEnvironment.platform} (${data.runtimeEnvironment.arch})`,
  );
  push(`- **OS**: ${data.runtimeEnvironment.osType} ${data.runtimeEnvironment.osRelease}`);
  push(`- **Runtime Type**: ${data.runtimeEnvironment.runtimeType}`);
  if (data.runtimeEnvironment.electronShellVersion) {
    push(`- **Electron Shell**: ${data.runtimeEnvironment.electronShellVersion}`);
  }
  if (data.runtimeEnvironment.shellCapabilities.length > 0) {
    push(`- **Shell Capabilities**: ${data.runtimeEnvironment.shellCapabilities.join(', ')}`);
  }
  push(
    `- **Listening On**: ${formatListenAddress(data.server.bindAddress, data.server.port)} ` +
      `(${data.server.loopbackOnly ? 'this machine only' : 'reachable from the network'}; ` +
      `${BIND_SOURCE_LABELS[data.server.bindSource] ?? data.server.bindSource})`,
  );
  push(`- **Background Job Process**: ${formatJobChild(data.server.jobChild)}`);
  push(`- **Open Browser Connections**: ${data.server.liveConnections}`);
  push(`- **SQLite Library**: ${data.server.sqliteVersion ?? 'unknown'}`);
  push(`- **Longest Pause of the Server**: ${formatHeldLoop(data.server.heldLoop)}`);
  push(`- **Total Memory**: ${formatBytes(data.runtimeEnvironment.totalMemoryBytes)}`);
  push(`- **Free Memory**: ${formatBytes(data.runtimeEnvironment.freeMemoryBytes)}`);
  push(
    `- **Uptime**: ${Math.floor(data.runtimeEnvironment.uptimeSeconds / 3600)}h ${Math.floor(
      (data.runtimeEnvironment.uptimeSeconds % 3600) / 60,
    )}m`,
  );
  push(`- **Timezone**: ${data.runtimeEnvironment.timezone}`);
  push(`- **Data Directory**: ${data.runtimeEnvironment.dataDirectory}`, '');

  push('### Databases & Security', '');
  push(`- **Passphrase Protected**: ${yesNo(data.databaseSecurity.passphraseProtected)}`);
  if (data.databaseSecurity.highestAppVersion) {
    push(`- **Highest App Version Seen**: ${data.databaseSecurity.highestAppVersion}`);
  }
  push('');
  table(
    push,
    ['Database', 'Size', 'Present'],
    data.databaseSecurity.databases.map(db => [
      cell(db.label),
      formatBytes(db.sizeBytes),
      yesNo(db.present),
    ]),
  );
  push('');

  push('### Backup Status', '');
  table(
    push,
    ['Database', 'Backups', 'Newest', 'Oldest', 'Total Size'],
    data.backupStatus.map(backup => [
      cell(backup.label),
      backup.count,
      formatDate(backup.newestDate),
      formatDate(backup.oldestDate),
      formatBytes(backup.totalSizeBytes),
    ]),
  );
  push('');

  push('### Migration State', '');
  push(`- **Migrations Applied**: ${data.migrationState.appliedCount}`);
  push(`- **Last Migration**: ${data.migrationState.lastMigrationId ?? 'None recorded'}`);
  push(`- **Applied At**: ${formatDateTime(data.migrationState.lastMigrationAt)}`);
  push(`- **Applied By Version**: ${data.migrationState.lastMigrationVersion ?? 'N/A'}`, '');
}

// ============================================================================
// Phase 2 — Cataloguing the machinery
// ============================================================================

function renderMachinery(push: Push, data: AlmanackReportData): void {
  push('## The Machinery', '');

  push('### Plugins', '');
  push(`- **Enabled**: ${data.plugins.enabled.length}`);
  push(`- **Disabled**: ${data.plugins.disabled.length}`);
  push(`- **Installed from npm**: ${data.plugins.npmInstalled}`);
  push(`- **Bundled with the app**: ${data.plugins.bundled}`);
  push(`- **Refused at the last scan**: ${data.plugins.refused.length}`);
  push(`- **Failed to load**: ${data.plugins.failedToLoad.length}`);
  push(
    `- **Plugin contract**: ${data.plugins.hostContract} (@quilltap/plugin-sdk ${data.plugins.sdkVersion})`,
  );
  push(`- **Plugin config rows**: ${data.plugins.pluginConfigRows}`);
  push(`- **Per-character plugin data rows**: ${data.plugins.characterPluginDataRows}`, '');

  if (data.plugins.byCapability.length > 0) {
    table(
      push,
      ['Capability', 'Plugins'],
      data.plugins.byCapability.map(row => [cell(row.capability), row.count]),
    );
    push('');
  }

  for (const [heading, list] of [
    ['Enabled Plugins', data.plugins.enabled],
    ['Disabled Plugins', data.plugins.disabled],
  ] as const) {
    push(`#### ${heading}`, '');
    if (list.length === 0) {
      push(`*None*`, '');
      continue;
    }
    table(
      push,
      ['Name', 'Version', 'Source', 'Capabilities'],
      list.map(plugin => [
        cell(plugin.title),
        cell(plugin.version),
        plugin.installedFromNpm ? 'npm' : 'bundled',
        cell(plugin.capabilities.join(', ')),
      ]),
    );
    push('');
  }

  if (data.plugins.refused.length > 0) {
    push('#### Refused Plugins', '');
    push(
      'Found by the last scan and not loaded. A refused plugin is in neither list above,',
      'and nothing it provides is available.',
      '',
    );
    table(
      push,
      ['Plugin', 'Reason'],
      data.plugins.refused.map(row => [cell(row.plugin), cell(row.reason)]),
    );
    push('');
  }

  if (data.plugins.failedToLoad.length > 0) {
    push('#### Plugins That Failed to Load', '');
    push(
      'Switched on, and so listed under Enabled Plugins, but their code did not load.',
      'Nothing they provide is available.',
      '',
    );
    table(
      push,
      ['Plugin', 'Reason'],
      data.plugins.failedToLoad.map(row => [cell(row.plugin), cell(row.reason)]),
    );
    push('');
  }

  push('### LLM Providers', '');
  table(
    push,
    ['Provider', 'Configured', 'Capabilities'],
    data.providers.map(provider => {
      const caps: string[] = [];
      if (provider.capabilities.chat) caps.push('Chat');
      if (provider.capabilities.imageGeneration) caps.push('Images');
      if (provider.capabilities.embeddings) caps.push('Embeddings');
      if (provider.capabilities.webSearch) caps.push('Web Search');
      return [cell(provider.displayName), provider.configured ? '✓' : '✗', cell(caps.join(', '))];
    }),
  );
  push('');

  push('### Models by Provider', '');
  if (data.modelsByProvider.length === 0) {
    push('*No configured providers with models*', '');
  }
  for (const providerModels of data.modelsByProvider) {
    push(`#### ${providerModels.provider}`, '');
    if (providerModels.error) {
      push(`*Error fetching models: ${providerModels.error}*`);
    } else if (providerModels.models.length > 0) {
      for (const model of providerModels.models) push(`- ${model}`);
    } else {
      push('*No models available*');
    }
    push('');
  }

  push('### Model Discovery Cache', '');
  push(
    'How fresh the cached model lists are. A cache that has not moved in months is how a',
    'silently broken discovery endpoint presents itself.',
    '',
  );
  if (data.providerModelCache.length === 0) {
    push('*Cache is empty — model lists are being fetched live*', '');
  } else {
    table(
      push,
      ['Provider', 'Total', 'Chat', 'Image', 'Embedding', 'Last Refreshed'],
      data.providerModelCache.map(row => [
        cell(row.provider),
        row.total,
        row.chat,
        row.image,
        row.embedding,
        formatDateTime(row.newestUpdatedAt),
      ]),
    );
    push('');
  }

  push('### API Keys', '');
  if (data.apiKeyUsage.length === 0) {
    push('*No API keys stored*', '');
  } else {
    table(
      push,
      ['Provider', 'Keys', 'Active', 'Never Used', 'Last Used'],
      data.apiKeyUsage.map(row => [
        cell(row.provider),
        row.total,
        row.active,
        row.neverUsed,
        formatDate(row.lastUsed),
      ]),
    );
    push('');
  }
  if (data.apiKeyTypes.length > 0) {
    push('Key types the registered providers can accept:', '');
    for (const type of data.apiKeyTypes) push(`- ${type}`);
    push('');
  }

  push('### Designated Workers', '');
  push(
    data.cheapLLM.provider
      ? `- **Cheap LLM**: ${data.cheapLLM.provider} / ${data.cheapLLM.model} (${data.cheapLLM.profileName})`
      : '- **Cheap LLM**: *Not configured*',
  );
  if (data.imagePromptLLM.provider) {
    push(
      `- **Image Prompt LLM**: ${data.imagePromptLLM.provider} / ${data.imagePromptLLM.model} (${data.imagePromptLLM.profileName})`,
    );
  }
  push(
    data.embeddingProvider.provider
      ? `- **Embedding Provider**: ${data.embeddingProvider.provider} / ${data.embeddingProvider.model} (${data.embeddingProvider.profileName})`
      : '- **Embedding Provider**: *Not configured*',
  );
  push('');

  push('### Image Providers', '');
  if (data.imageProviders.length > 0) {
    table(
      push,
      ['Provider', 'Models'],
      data.imageProviders.map(provider => [
        cell(provider.displayName),
        cell(provider.models.join(', ') || '*No models listed*'),
      ]),
    );
  } else {
    push('*No image providers available*');
  }
  push('');

  push('### Embedding Providers', '');
  if (data.embeddingProviders.length > 0) {
    table(
      push,
      ['Provider', 'Models'],
      data.embeddingProviders.map(provider => [
        cell(provider.displayName),
        cell(provider.models.join(', ') || '*No models listed*'),
      ]),
    );
  } else {
    push('*No embedding providers available*');
  }
  push('');

  push('### Web Search', '');
  if (data.webSearch.providers.length === 0) {
    push(
      data.webSearch.legacySerperEnv
        ? '*No search plugin installed; the `SERPER_API_KEY` environment variable is standing in.*'
        : '*No search provider installed*',
      '',
    );
  } else {
    push(
      `- **A search would run on**: ${data.webSearch.active ?? '*nothing — no installed provider has a key*'}`,
      '',
    );
    table(
      push,
      ['Search Provider', 'Needs a Key', 'Ready'],
      data.webSearch.providers.map(provider => [
        cell(provider.displayName),
        yesNo(provider.requiresApiKey),
        provider.ready ? '✓' : '✗',
      ]),
    );
    push('');
  }

  push('### MCP Servers', '');
  if (data.mcpServers.configured > 0) {
    push(`- **Configured**: ${data.mcpServers.configured}`);
    push(`- **Enabled**: ${data.mcpServers.enabled}`);
    push(`- **Auto-Reconnect**: ${yesNo(data.mcpServers.autoReconnect)}`);
    push(`- **Max Reconnect Attempts**: ${data.mcpServers.maxReconnectAttempts}`, '');
    push('Server names (URLs and credentials are deliberately omitted):', '');
    for (const name of data.mcpServers.serverNames) push(`- ${name}`);
  } else {
    push('*No MCP servers configured*');
  }
  push('');

  push('### Calliope (Themes)', '');
  const themeUnread = data.themeInfo.colorMode === null;
  push(`- **Active Theme**: ${themeUnread ? 'could not be read' : data.themeInfo.activeThemeId ?? 'Default'}`);
  push(`- **Colour Mode**: ${data.themeInfo.colorMode ?? 'could not be read'}`);
  push(`- **Total Themes**: ${data.themeInfo.stats.total}`);
  push(`- **With Dark Mode**: ${data.themeInfo.stats.withDarkMode}`);
  push(`- **Refused (earlier format)**: ${data.themeInfo.stats.refused}`);
  push(`- **Shipping Icon Overrides**: ${data.themeInfo.themesWithIcons}`);
  push(`- **Total Icon Overrides**: ${data.themeInfo.totalIconOverrides}`);
  if (data.themeInfo.totalUnknownIconOverrides > 0) {
    push(
      `- **Overrides naming an unknown icon**: ${data.themeInfo.totalUnknownIconOverrides} ` +
        '(these take effect on nothing — likely typos in a theme manifest)',
    );
  }
  if (data.themeInfo.stats.errors > 0) {
    push(`- **Load Errors**: ${data.themeInfo.stats.errors}`);
  }
  push('');
  if (data.themeInfo.themes.length > 0) {
    table(
      push,
      ['Theme', 'Version', 'Source', 'Icon Overrides', 'Unknown'],
      data.themeInfo.themes.map(theme => [
        cell(theme.name),
        cell(theme.version),
        cell(theme.source),
        theme.iconOverrides,
        theme.unknownIconOverrides,
      ]),
    );
    push('');
  }
}

// ============================================================================
// Phase 3 — Auditing the ledgers
// ============================================================================

function renderLedgers(push: Push, data: AlmanackReportData): void {
  push('## The Ledgers', '');

  push('### Census', '');
  table(
    push,
    ['Collection', 'Count'],
    [
      ['Characters', data.databaseStats.characters],
      ['Favourite Characters', data.databaseStats.favoriteCharacters],
      ['Chats', data.databaseStats.chats],
      ['Memories', data.databaseStats.memories.toLocaleString()],
      ['Tags', data.databaseStats.tags],
      ['Projects', data.databaseStats.projects],
      ['Groups', data.databaseStats.groups],
      [
        'Connection Profiles',
        `${data.databaseStats.connectionProfiles.total} ` +
          `(${data.databaseStats.connectionProfiles.webSearchEnabled} web search, ` +
          `${data.databaseStats.connectionProfiles.toolUseEnabled} tool use, ` +
          `${data.databaseStats.connectionProfiles.dangerousCompatible} uncensored, ` +
          `${data.databaseStats.connectionProfiles.cheap} cheap, ` +
          `${data.databaseStats.connectionProfiles.withFallback} with a fallback, ` +
          `${data.databaseStats.connectionProfiles.courier} Courier)`,
      ],
      ['Image Profiles', data.databaseStats.imageProfiles],
      ['Embedding Profiles', data.databaseStats.embeddingProfiles],
      [
        'Prompt Templates',
        `${data.databaseStats.promptTemplates.total} ` +
          `(${data.databaseStats.promptTemplates.builtIn} built-in, ${data.databaseStats.promptTemplates.custom} custom)`,
      ],
      [
        'Roleplay Templates',
        `${data.databaseStats.roleplayTemplates.total} ` +
          `(${data.databaseStats.roleplayTemplates.builtIn} built-in, ${data.databaseStats.roleplayTemplates.custom} custom)`,
      ],
    ],
  );
  push('');

  push('### Chat Statistics', '');
  push(`- **Total Messages**: ${data.chatStats.totalMessages.toLocaleString()}`);
  push(`- **Total Prompt Tokens**: ${data.chatStats.totalPromptTokens.toLocaleString()}`);
  push(`- **Total Completion Tokens**: ${data.chatStats.totalCompletionTokens.toLocaleString()}`);
  push(`- **Total Cache-Read Tokens**: ${data.chatStats.totalCacheReadTokens.toLocaleString()}`);
  push(`- **Total Cache-Write Tokens**: ${data.chatStats.totalCacheWriteTokens.toLocaleString()}`);
  push(`- **Estimated Total Cost**: ${formatUSD(data.chatStats.totalEstimatedCostUSD)}`);
  push(`- **Agent Mode Chats**: ${data.chatStats.agentModeChats}`);
  push(`- **Chats the classifier has flagged**: ${data.chatStats.dangerousChats}`, '');

  push('### The Shape of the Chats', '');
  push('**By kind**', '');
  push(
    ...countList(
      data.chatBreakdown.byType.map(r => ({ label: r.chatType, count: r.count })),
      'No chats',
    ),
  );
  push('');
  push('**By Concierge mode** (Salon chats and autonomous rooms)', '');
  push(
    ...countList(
      data.chatBreakdown.byConciergeMode.map(r => ({
        label: CONCIERGE_MODE_LABELS[r.mode] ?? r.mode,
        count: r.count,
      })),
      'No chats',
    ),
  );
  push('');
  push('**By turn order** (Salon chats and autonomous rooms)', '');
  push(
    ...countList(
      data.chatBreakdown.byTurnMode.map(r => ({
        label: TURN_MODE_LABELS[r.turnMode] ?? r.turnMode,
        count: r.count,
      })),
      'No chats',
    ),
  );
  push('');
  push('**Modes and state**', '');
  push(`- **Paused**: ${data.chatBreakdown.pausedChats}`);
  push(`- **In a project**: ${data.chatBreakdown.inProjects}`);
  push(`- **Started from a scenario**: ${data.chatBreakdown.withScenario}`);
  push(`- **Switched by the Concierge itself**: ${data.chatBreakdown.conciergeSwitchedChats}`);
  push(`- **With a seat being impersonated**: ${data.chatBreakdown.impersonatingChats}`);
  push(`- **With tools switched off**: ${data.chatBreakdown.withDisabledTools}`);
  push(`- **Allowing cross-character vault reads**: ${data.chatBreakdown.crossVaultReadChats}`);
  push(`- **In Document Mode**: ${data.chatBreakdown.documentModeChats}`);
  push(`- **Open document rows**: ${data.chatBreakdown.chatDocumentRows}`);
  push(`- **Chats with several documents open**: ${data.chatBreakdown.multiDocumentChats}`);
  push(`- **With an equipped outfit**: ${data.chatBreakdown.chatsWithEquippedOutfit}`);
  push(`- **With Inventory in hand**: ${data.chatBreakdown.withEquippedInventory}`);
  push(
    `- **With pending outfit notifications**: ${data.chatBreakdown.pendingOutfitNotificationChats}`,
  );
  push(`- **On the narrative clock**: ${data.chatBreakdown.narrativeTimelineChats}`);
  push(`- **Carrying chat state**: ${data.chatBreakdown.chatsWithNonEmptyState}`, '');

  if (data.chatBreakdown.participantHistogram.length > 0) {
    push('Cast sizes:', '');
    table(
      push,
      ['Participants', 'Chats'],
      data.chatBreakdown.participantHistogram.map(row => [row.participants, row.chats]),
    );
    push('');
  }

  const sr = data.salonRecords;
  push('### Salon Records', '');
  push(
    `- **Storyteller rounds**: ${sr.storytellerRounds.total.toLocaleString()} ` +
      `(${sr.storytellerRounds.open} still open)`,
  );
  push(
    `- **Informs**: ${sr.informs.total.toLocaleString()} ` +
      `(${sr.informs.pending} waiting to be read, ${sr.informs.permanent} permanent)`,
  );
  push(`- **Conversation annotations**: ${sr.annotations.toLocaleString()}`);
  push(`- **Outfit-history entries**: ${sr.outfitHistoryEntries.toLocaleString()}`);
  push(
    `- **Wardrobe wear ledger**: ${sr.wearLedger.totalWears.toLocaleString()} wears ` +
      `across ${sr.wearLedger.rows.toLocaleString()} item-and-wearer pairs`,
  );
  push(`- **Avatar-timeline entries**: ${sr.avatarTimelineEntries.toLocaleString()}`);
  push(
    `- **Disguise-timeline entries**: ${sr.disguiseTimeline.entries.toLocaleString()} ` +
      `(in ${sr.disguiseTimeline.chats} chats)`,
  );
  push(`- **Letters held for a disguise**: ${sr.heldMail}`);
  push(`- **Memory-extraction cursors**: ${sr.extractionCursors.toLocaleString()}`, '');

  const hr = data.historyRecords;
  push('### Running Histories & Scene Closes', '');
  const ownerKinds = hr.histories.byOwnerKind.map(r => `${r.count} ${r.ownerKind}`).join(', ');
  push(
    `- **Running histories**: ${hr.histories.total}` +
      (hr.histories.total > 0
        ? ` (${ownerKinds}; daily sweep on for ${hr.histories.sweepEnabled})`
        : ''),
  );
  push(`- **Last history sweep**: ${formatDateTime(hr.histories.lastSweptAt)}`);
  push(
    `- **History entries filed**: ${hr.entries.total.toLocaleString()} ` +
      `(${hr.entries.fromSweeps.toLocaleString()} by the daily sweep, ` +
      `${hr.entries.fromCloses.toLocaleString()} by a scene close; ` +
      `${hr.entries.unreviewed} waiting for review, ${hr.entries.discarded} discarded)`,
  );
  push(
    `- **Standing-fact proposals**: ${hr.standingProposals.total.toLocaleString()} ` +
      `(${hr.standingProposals.pending} waiting for review)`,
  );
  push(`- **History sweep cursors**: ${hr.sweepCursors.toLocaleString()}`);
  push(
    `- **Scene closes**: ${hr.sceneCloses.filed.toLocaleString()} filed, ` +
      `${hr.sceneCloses.dismissed.toLocaleString()} dismissed (in ${hr.sceneCloses.chats} chats)`,
  );
  push(
    `- **Memories written by a scene close**: ${hr.memoriesFromSceneCloses.toLocaleString()}`,
    '',
  );

  push('### Autonomous Rooms', '');
  if (data.autonomousRooms.total === 0) {
    push('*No autonomous rooms*', '');
  } else {
    push(`- **Total**: ${data.autonomousRooms.total}`);
    push(`- **Scheduled**: ${data.autonomousRooms.scheduled}`);
    push(`- **Overdue for their next run**: ${data.autonomousRooms.overdue}`);
    push(`- **With a turn budget**: ${data.autonomousRooms.withTurnBudget}`);
    push(`- **With a token budget**: ${data.autonomousRooms.withTokenBudget}`);
    push(`- **With a wall-clock budget**: ${data.autonomousRooms.withWallClockBudget}`);
    push(`- **With a spend cap**: ${data.autonomousRooms.withSpendCap}`);
    push(`- **Permitting destructive tools**: ${data.autonomousRooms.destructiveToolsAllowed}`, '');
    table(
      push,
      ['Run State', 'Rooms'],
      data.autonomousRooms.byRunState.map(row => [cell(row.runState), row.count]),
    );
    push('');
    table(
      push,
      ['Visibility', 'Rooms'],
      data.autonomousRooms.byVisibility.map(row => [cell(row.visibility), row.count]),
    );
    push('');
  }

  push('### The Commonplace Book', '');
  push(`- **Total memories**: ${data.memoryBreakdown.total.toLocaleString()}`);
  push(`- **Characters holding memories**: ${data.memoryBreakdown.charactersWithMemories}`);
  push(`- **With an event time (\`occurredAt\`)**: ${data.memoryBreakdown.withOccurredAt.toLocaleString()}`);
  push(`- **With a narrative time**: ${data.memoryBreakdown.withNarrativeTime.toLocaleString()}`);
  push(`- **With extracted entities**: ${data.memoryBreakdown.withEntities.toLocaleString()}`);
  push(`- **Embedded**: ${data.memoryBreakdown.withEmbedding.toLocaleString()}`);
  push(
    `- **Cold tier** (folded into a digest, no longer recalled): ${data.memoryBreakdown.cold.toLocaleString()}`,
  );
  push(`- **Digests**: ${data.memoryBreakdown.digests.toLocaleString()}`);
  push(`- **Keystones**: ${data.memoryBreakdown.keystones.toLocaleString()}`);
  push(`- **About another character**: ${data.memoryBreakdown.aboutOthers.toLocaleString()}`);
  push(`- **Linked to related memories**: ${data.memoryBreakdown.withRelatedLinks.toLocaleString()}`);
  push(`- **Total reinforcements**: ${data.memoryBreakdown.reinforcedTotal.toLocaleString()}`);
  push(`- **Most-reinforced memory**: ${data.memoryBreakdown.maxReinforcementCount} times`, '');
  for (const [heading, rows] of [
    ['By kind', data.memoryBreakdown.byKind.map(r => ({ label: r.kind, count: r.count }))],
    ['By source', data.memoryBreakdown.bySource.map(r => ({ label: r.source, count: r.count }))],
    [
      'By witnessed context',
      data.memoryBreakdown.byWitnessedContext.map(r => ({
        label: r.witnessedContext,
        count: r.count,
      })),
    ],
  ] as const) {
    push(`**${heading}**`, '');
    push(...countList([...rows], 'None'));
    push('');
  }

  push('### Characters', '');
  push(`- **Total**: ${data.characterBreakdown.total}`);
  push(`- **Vault-linked**: ${data.characterBreakdown.vaultLinked}`);
  if (data.characterBreakdown.vaultless > 0) {
    push(`- **Without a vault**: ${data.characterBreakdown.vaultless}`);
  }
  push(`- **Archived**: ${data.characterBreakdown.archived}`);
  push(`- **NPCs**: ${data.characterBreakdown.npcs}`);
  push(`- **Characters you play**: ${data.characterBreakdown.userControlled}`);
  push(`- **With a default partner**: ${data.characterBreakdown.withDefaultPartner}`);
  push(`- **Carina answerers**: ${data.characterBreakdown.carinaAnswerers}`);
  push(`- **Permitted to see the Staff**: ${data.characterBreakdown.systemTransparent}`);
  push(`- **May dress themselves**: ${data.characterBreakdown.canDressThemselves}`);
  push(`- **May create outfits**: ${data.characterBreakdown.canCreateOutfits}`);
  push(`- **May manage their inventory**: ${data.characterBreakdown.canManageInventory}`);
  push(`- **May edit their own memories**: ${data.characterBreakdown.canEditMemories}`);
  push(`- **With a Core-whisper override**: ${data.characterBreakdown.coreWhisperOverrides}`, '');

  renderFeatureConfig(push, data);

  push('### Instance Settings', '');
  const { staleChatDays, chatsEligibleForNextSweep } = data.instanceSettings;
  push(
    `- **Stale-chat retention**: ${
      staleChatDays === null ? 'could not be read, so idle chats are not tidied' : `${staleChatDays} days`
    }`,
  );
  push(`- **Chats eligible for the next sweep**: ${chatsEligibleForNextSweep ?? 'could not be counted'}`);
  /** One line of the list, or that what it is about could not be read: never a default in its place. */
  const setting = (label: string, keys: readonly InstanceSettingKey[], text: string) => {
    const unread = keys.some(key => data.instanceSettings.unreadSettings.includes(key));
    push(`- **${label}**: ${unread ? 'could not be read' : text}`);
  };
  setting('Max concurrent background jobs', ['maxConcurrentJobs'], `${data.instanceSettings.maxConcurrentJobs}`);
  setting(
    'Memory recall',
    ['memoryRecall'],
    `scope policy \`${data.instanceSettings.memoryRecall.scopePolicy}\`, ` +
      `related-memory expansion ${yesNo(data.instanceSettings.memoryRecall.expandRelated)}, ` +
      `past-conversation search every turn ${yesNo(data.instanceSettings.memoryRecall.perTurnConversationSummaries)}`,
  );
  setting('Memory extraction pass for other characters', ['memoryExtractionMode'], `\`${data.instanceSettings.memoryExtractionMode.otherPass}\``);
  setting(
    'Memory extraction limits',
    ['memoryExtractionLimits'],
    `${yesNo(data.instanceSettings.memoryExtractionLimits.enabled)} ` +
      `(max ${data.instanceSettings.memoryExtractionLimits.maxPerHour}/hour, ` +
      `soft start ${data.instanceSettings.memoryExtractionLimits.softStartFraction}, ` +
      `floor ${data.instanceSettings.memoryExtractionLimits.softFloor})`,
  );
  setting(
    'Memory maintenance',
    ['memoryMaintenance'],
    `${yesNo(data.instanceSettings.memoryMaintenance.enabled)} ` +
      `(per-character cap ${data.instanceSettings.memoryMaintenance.perCharacterCap}, ` +
      `${data.instanceSettings.memoryMaintenance.capOverrides} override(s); ` +
      `fold near-duplicates ${onOff(data.instanceSettings.memoryMaintenance.phases.foldNearDuplicates)}, ` +
      `demote ${onOff(data.instanceSettings.memoryMaintenance.phases.demote)}, ` +
      `retire ${onOff(data.instanceSettings.memoryMaintenance.phases.retire)})`,
  );
  setting(
    'Memory consolidation',
    ['memoryConsolidation'],
    `${yesNo(data.instanceSettings.memoryConsolidation.enabled)} ` +
      `(model ${data.instanceSettings.memoryConsolidation.profilePinned ? 'pinned' : 'the cheap LLM'}, ` +
      `starts at ${data.instanceSettings.memoryConsolidation.watermark} memories, ` +
      `memories mature after ${data.instanceSettings.memoryConsolidation.matureAfterDays} days, ` +
      `cold rows kept ${
        data.instanceSettings.memoryConsolidation.coldRetentionDays === null
          ? 'forever'
          : `${data.instanceSettings.memoryConsolidation.coldRetentionDays} days`
      })`,
  );
  setting(
    'Brahma Console',
    ['brahmaConsole'],
    `up to ${data.instanceSettings.brahmaConsole.maxAgentTurns} agent turns, ` +
      `inline-query model ${data.instanceSettings.brahmaConsole.inlineProfileSet ? 'pinned' : 'not set'}`,
  );
  setting(
    "Calliope's assistant",
    ['calliope'],
    `up to ${data.instanceSettings.calliope.maxAgentTurns} agent turns, ` +
      `model ${data.instanceSettings.calliope.profilePinned ? 'pinned' : 'not set'}`,
  );
  setting(
    'Running history',
    ['history'],
    `drafting model ${
      data.instanceSettings.history.profilePinned ? 'pinned' : "each chat's own"
    }, standing facts capped at ${data.instanceSettings.history.standingFactsCapWords} words, ` +
      (data.instanceSettings.history.recentEntries === 0
        ? 'Recent History off'
        : `${data.instanceSettings.history.recentEntries} entries in Recent History`),
  );
  setting(
    'Calls made at once',
    ['chatParallelCalls', 'characterGeneration'],
    `${data.instanceSettings.chatParallelCalls} in a chat, ` +
      `${data.instanceSettings.characterGenerationParallelCalls} by the character generators`,
  );
  setting(
    'Web search provider',
    ['webSearch'],
    `${
      data.instanceSettings.webSearchProvider
        ? `\`${data.instanceSettings.webSearchProvider}\``
        : 'automatic (the first one ready)'
    }`,
  );
  setting(
    'Log retention',
    ['characterLog'],
    `${
      data.instanceSettings.characterLogRetentionDays === 0
        ? 'every line kept'
        : `${data.instanceSettings.characterLogRetentionDays} days`
    }`,
  );
  setting(
    'Taboo phrases',
    ['taboo'],
    `${data.instanceSettings.tabooPhrases} _(a count; the phrases are never printed)_`,
  );
  setting(
    'Last maintenance sweep',
    ['lastMaintenanceSweepAt'],
    `${formatDateTime(data.instanceSettings.lastMaintenanceSweepAt)}`,
  );
  push('');

  push('### Background Jobs', '');
  push('**By status**', '');
  push(
    ...countList(
      data.backgroundJobs.byStatus.map(r => ({ label: r.status, count: r.count })),
      'No jobs',
    ),
  );
  push('');
  push('**By type**', '');
  push(
    ...countList(
      data.backgroundJobs.byType.map(r => ({ label: r.type, count: r.count })),
      'No jobs',
    ),
  );
  push('');
  push('**Trouble**', '');
  push(`- **Attempts exhausted**: ${data.backgroundJobs.attemptsExhausted}`);
  push(
    `- **Oldest pending job scheduled**: ${formatDateTime(data.backgroundJobs.oldestPendingScheduledAt)}`,
    '',
  );
  if (data.backgroundJobs.failed.length > 0) {
    table(
      push,
      ['Failed Job Type', 'Count', 'Most Recent Error'],
      data.backgroundJobs.failed.map(row => [cell(row.type), row.count, cell(row.lastError ?? '—')]),
    );
    push('');
  }

  push('### Embedding Pipeline', '');
  push(
    `- **Conversation chunks**: ${data.embeddingPipeline.conversationChunks.total.toLocaleString()} ` +
      `(${data.embeddingPipeline.conversationChunks.unembedded.toLocaleString()} unembedded)`,
  );
  push(
    `- **Help docs**: ${data.embeddingPipeline.helpDocs.total} ` +
      `(${data.embeddingPipeline.helpDocs.unembedded} unembedded)`,
  );
  push(
    `- **Help doc sections**: ${data.embeddingPipeline.helpDocChunks.total.toLocaleString()} ` +
      `(${data.embeddingPipeline.helpDocChunks.unembedded} unembedded)`,
  );
  push(
    `- **TF-IDF vocabularies**: ${data.embeddingPipeline.tfidfVocabularies.count} ` +
      `(largest ${data.embeddingPipeline.tfidfVocabularies.largestVocabulary.toLocaleString()} terms)`,
  );
  push(
    `- **Failed rows**: ${data.embeddingPipeline.failed} ` +
      '_(cannot be embedded, or every attempt failed)_',
  );
  push(
    `- **Active profile dimensions**: ${data.embeddingPipeline.activeProfileDimensions ?? 'Not configured'}`,
  );
  if (data.embeddingPipeline.dimensionMismatch) {
    push(
      '- **⚠ Dimension mismatch**: stored vectors do not all match the active embedding profile. ' +
        'Recall against the mismatched vectors will be wrong until they are reindexed.',
    );
  }
  push('');
  if (data.embeddingPipeline.storedDimensions.length > 0) {
    table(
      push,
      ['Table', 'Dimensions', 'Vectors'],
      data.embeddingPipeline.storedDimensions.map(row => [
        cell(row.table),
        row.dimensions,
        row.vectors.toLocaleString(),
      ]),
    );
    push('');
  }
  if (data.embeddingPipeline.statusByEntityType.length > 0) {
    table(
      push,
      ['Entity Type', 'Status', 'Rows'],
      data.embeddingPipeline.statusByEntityType.map(row => [
        cell(row.entityType),
        cell(row.status),
        row.count.toLocaleString(),
      ]),
    );
    push('');
  }

  push('### Ariel (Terminal)', '');
  push(`- **Total sessions**: ${data.terminal.totalSessions}`);
  push(`- **Still live**: ${data.terminal.liveSessions}`);
  push(`- **Exited non-zero**: ${data.terminal.nonZeroExits}`);
  push(
    `- **Shells seen**: ${data.terminal.distinctShells.length > 0 ? data.terminal.distinctShells.join(', ') : 'None'}`,
    '',
  );

  push('### Stored Files', '');
  push(
    'Every file Quilltap has filed in a store on your behalf: uploads, generated pictures, imports',
    'and saved Almanacks. Documents written in the stores are counted under The Scriptorium (below).',
    '',
  );
  push(`- **Total Files**: ${data.storageStats.totalFiles.toLocaleString()}`);
  push(`- **Total Size**: ${formatBytes(data.storageStats.totalSize)}`, '');
  if (data.storageStats.folders.length > 0) {
    if (data.storageStats.folderCount > data.storageStats.folders.length) {
      push(`The ${data.storageStats.folders.length} largest of ${data.storageStats.folderCount.toLocaleString()} folders:`, '');
    }
    table(
      push,
      ['Folder', 'Files', 'Size'],
      data.storageStats.folders.map(folder => [
        cell(folder.path),
        folder.fileCount,
        formatBytes(folder.totalSize),
      ]),
    );
    push('');
  }
  if (data.storageStats.generatedImagesByModel.length > 0) {
    push('Generated images by model:', '');
    table(
      push,
      ['Model', 'Images', 'Size'],
      data.storageStats.generatedImagesByModel.map(row => [
        cell(row.generationModel),
        row.count,
        formatBytes(row.bytes),
      ]),
    );
    push('');
  }
}

/** The "Feature Configuration" subsection of the ledgers — every dial on `chat_settings`. */
function renderFeatureConfig(push: Push, data: AlmanackReportData): void {
  push('### Feature Configuration', '');
  const fc = data.featureConfig;
  if (fc.unread) {
    push('*The saved preferences could not be read, so none of them is given here. The server log gives the reason.*', '');
    return;
  }
  const cg = fc.concierge;
  const pinned = (set: boolean) => (set ? 'pinned' : 'auto-detect');
  push('#### The Concierge', '');
  push(`- **On Duty**: ${yesNo(cg.enabled)}`);
  push(`- **New Chats Start As**: ${cg.newChatsStartAs}`);
  push(
    `- **Auto-Switch After Refusals**: ${cg.autoSwitchAfterRefusals === 0 ? 'never' : cg.autoSwitchAfterRefusals}`,
  );
  push(`- **Display**: ${cg.display.mode} (warning badges: ${yesNo(cg.display.showWarningBadges)})`);
  push(
    `- **Uncensored Desk**: text ${pinned(cg.desk.textProfileSet)}, ` +
      `image ${pinned(cg.desk.imageProfileSet)}, ` +
      `vision ${cg.desk.visionProfileSet ? 'pinned' : 'none'}, ` +
      `image-prompt crafter ${cg.desk.imagePromptProfileSet ? 'pinned' : 'none'}`,
  );
  push(`- **Pre-Screen**: ${yesNo(cg.preScreen.enabled)}`);
  push(`- **Pre-Screen Threshold**: ${cg.preScreen.threshold}`);
  push(`- **Scan Text Chat**: ${yesNo(cg.preScreen.scanTextChat)}`);
  push(`- **Scan Image Prompts**: ${yesNo(cg.preScreen.scanImagePrompts)}`);
  push(`- **Scan Image Generation**: ${yesNo(cg.preScreen.scanImageGeneration)}`);
  push(`- **Custom Classification Prompt**: ${yesNo(cg.preScreen.customClassificationPrompt)}`);
  push(`- **Summary Classification**: ${yesNo(cg.summaryClassification)}`, '');

  push('#### Background Work (Cheap LLM)', '');
  push(`- **Strategy**: ${fc.cheapLLM.strategy}`);
  push(`- **Profile Chosen**: ${yesNo(fc.cheapLLM.defaultProfileSet)}`);
  push(`- **Fall Back to a Local Model**: ${yesNo(fc.cheapLLM.fallbackToLocal)}`);
  push(`- **Stand-In When a Profile-less Route Fails**: ${yesNo(fc.cheapLLM.allowCheapFallback)}`);
  push(
    `- **Opening-Outfit Model**: ${fc.cheapLLM.outfitSelectionProfileSet ? 'pinned' : 'the cheap LLM'}`,
    '',
  );

  push('#### Context Compression', '');
  push(`- **Enabled**: ${yesNo(fc.contextCompression.enabled)}`);
  push(`- **Window Size**: ${fc.contextCompression.windowSize}`);
  push(`- **Compression Target Tokens**: ${fc.contextCompression.compressionTargetTokens}`);
  push(`- **System Prompt Target Tokens**: ${fc.contextCompression.systemPromptTargetTokens}`);
  push(
    `- **Project Context Re-Sent Every**: ${
      fc.contextCompression.projectContextReinjectInterval === 0
        ? 'never'
        : `${fc.contextCompression.projectContextReinjectInterval} messages`
    }`,
    '',
  );

  push('#### Prospero (Agent Mode)', '');
  push(`- **Max Turns**: ${fc.agentMode.maxTurns}`);
  push(`- **Default Enabled**: ${yesNo(fc.agentMode.defaultEnabled)}`, '');

  push('#### The Lantern (Story Backgrounds)', '');
  push(`- **Enabled**: ${yesNo(fc.storyBackgrounds.enabled)}`);
  push(`- **Has Default Image Profile**: ${yesNo(fc.storyBackgrounds.hasDefaultImageProfile)}`, '');

  push('#### Wardrobe Images', '');
  push(`- **Has Designated Image Profile**: ${yesNo(fc.wardrobeImages.hasDesignatedImageProfile)}`);
  push(`- **Generate for Items Made by Tools**: ${yesNo(fc.wardrobeImages.generateFromTools)}`, '');

  const ard = fc.autonomousRoomDefaults;
  push('#### Autonomous Room Defaults', '');
  push(
    `- **Daily Token Budget**: ${ard.dailyTokenBudget === null ? 'none' : ard.dailyTokenBudget.toLocaleString()}`,
  );
  push(`- **Schedule Freshness Window**: ${formatHours(ard.defaultFreshnessWindowMs)}`);
  push(`- **Default Visibility**: ${ard.visibilityDefault}`);
  push(`- **Destructive Tools**: ${ard.destructiveToolPolicy}`, '');

  push('#### Dynamic Backgrounds', '');
  push(`- **Enabled**: ${yesNo(fc.dynamicBackgrounds.enabled)}`);
  push(`- **Allow Uncensored**: ${yesNo(fc.dynamicBackgrounds.allowUncensored)}`);
  push(`- **Minutes Between Changes**: ${fc.dynamicBackgrounds.refreshMinutes}`, '');

  push('#### Aurora (Core Whisper)', '');
  push(`- **Enabled**: ${yesNo(fc.coreWhisper.enabled)}`);
  push(`- **Interval**: ${fc.coreWhisper.interval}`);
  push(`- **Silence Threshold**: ${fc.coreWhisper.silenceThreshold}`);
  push(`- **Packet Token Budget**: ${fc.coreWhisper.packetTokenBudget}`);
  push(`- **Fires on Context Transition**: ${yesNo(fc.coreWhisper.fireOnContextTransition)}`, '');

  push('#### Pascal the Croupier (RNG)', '');
  push(`- **Auto-Detect RNG**: ${yesNo(fc.autoDetectRng)}`, '');

  push("#### Pascal's Workbench (Custom Tools)", '');
  push(`- **Custom tools offered to models**: ${yesNo(fc.customTools)}`);
  push(`- **Auto-Run on Trigger Phrases**: ${yesNo(fc.customToolTriggers)}`);
  push(`- **Hold Intervenable Rolls for the Operator**: ${yesNo(fc.customToolIntervention)}`);
  push(
    '- *(the inventory of definitions lives in the Scriptorium section — they are documents, not settings)*',
    '',
  );

  push('#### Timestamps', '');
  push(`- **Mode**: ${fc.timestamps.mode}`);
  push(`- **Format**: ${fc.timestamps.format}`);
  push(`- **Prepended Automatically**: ${yesNo(fc.timestamps.autoPrepend)}`);
  push(`- **Fictional Clock**: ${yesNo(fc.timestamps.useFictionalTime)}`);
  push(`- **Time Zone Set**: ${yesNo(fc.timezoneSet)}`, '');

  push('#### Saquel Ytzama (Auto-Lock)', '');
  push(`- **Enabled**: ${yesNo(fc.autoLock.enabled)}`);
  push(`- **Idle Minutes**: ${fc.autoLock.idleMinutes}`, '');

  push('#### Memory Cascade', '');
  push(`- **On Message Delete**: ${fc.memoryCascade.onMessageDelete}`);
  push(`- **On Swipe/Regenerate**: ${fc.memoryCascade.onSwipeRegenerate}`, '');

  push('#### Salon Behaviour', '');
  push(`- **Answer Confirmation**: ${yesNo(fc.answerConfirmation.enabled)}`);
  push(`- **Thinking Visible by Default**: ${yesNo(fc.thinkingDisplay.defaultVisible)}`);
  push(`- **Thinking Collapsed by Default**: ${yesNo(fc.thinkingDisplay.defaultCollapsed)}`);
  push(`- **Default Roleplay Template Chosen**: ${yesNo(fc.defaultRoleplayTemplateSet)}`);
  push(
    `- **Token Display**: per-message tokens ${onOff(fc.tokenDisplay.perMessageTokens)}, ` +
      `per-message cost ${onOff(fc.tokenDisplay.perMessageCost)}, ` +
      `chat totals ${onOff(fc.tokenDisplay.chatTotals)}`,
  );
  push(`- **Impersonated Lines in Character Voice**: ${IMPERSONATION_VOICE_MODE_LABELS[fc.impersonationVoiceMode] ?? fc.impersonationVoiceMode}`);
  push(`- **Auto-Scroll on Response Complete**: ${yesNo(fc.autoScrollOnResponseComplete)}`);
  push(
    `- **Text Replacements**: ${yesNo(fc.textReplacements.enabled)} ` +
      `(${fc.textReplacements.enabledRules} of ${fc.textReplacements.rules} rules enabled)`,
  );
  push(`- **Avatar Display**: ${fc.avatarDisplay.mode} / ${fc.avatarDisplay.style}`, '');

  push('#### The Composer', '');
  push(`- **Opens in Composition Mode**: ${yesNo(fc.composer.compositionModeDefault)}`);
  push(`- **Spellcheck**: ${yesNo(fc.composerSpellcheck)}`);
  push(`- **Emoji Shortcodes**: ${yesNo(fc.composer.emoji)}`);
  push(`- **Unicode Shortcuts**: ${yesNo(fc.composer.unicode)}`);
  push(`- **Slash Commands**: ${yesNo(fc.composer.slashCommands)}`);
  push(`- **Document References**: ${yesNo(fc.composer.docReferences)}`);
  push(
    `- **Smart Typography**: quotes ${onOff(fc.smartTypography.displayQuotes)}, ` +
      `dashes ${onOff(fc.smartTypography.dashes)}, ` +
      `ellipsis ${onOff(fc.smartTypography.ellipsis)}, ` +
      `punctuation warnings ${onOff(fc.smartTypography.punctuationWarnings)}`,
    '',
  );

  push('#### Image Description', '');
  push(`- **Primary profile configured**: ${yesNo(fc.imageDescriptionProfileConfigured)}`);
  push(
    `- **Uncensored fallback configured**: ${yesNo(fc.uncensoredVisionProfileConfigured)}`,
    '',
  );
}

// ============================================================================
// Phase 4 — Touring the Scriptorium
// ============================================================================

function renderScriptorium(push: Push, data: AlmanackReportData): void {
  push('## The Scriptorium', '');
  const s = data.scriptorium;
  if (!s.available) {
    push(
      '*The mount-index database could not be opened, so this whole section is unavailable.',
      'That is itself worth reporting: character content, wardrobe, photos, mail and every',
      'document byte live there.*',
      '',
    );
    return;
  }

  push('### Document Stores', '');
  push(`- **Total stores**: ${s.mountPoints.total} (${s.mountPoints.total - s.mountPoints.enabled} frozen)`);
  push(`- **Stores with a scan error**: ${s.mountPoints.scanErrors}`);
  push(`- **Stores stuck mid-conversion**: ${s.mountPoints.conversionErrors}`, '');

  if (s.mountPoints.byKind.length > 0) {
    table(
      push,
      ['Mount Type', 'Store Type', 'Stores', 'Frozen', 'Files', 'Chunks', 'Size'],
      s.mountPoints.byKind.map(row => [
        cell(row.mountType),
        cell(row.storeType),
        row.count,
        row.count - row.enabled,
        row.fileCount.toLocaleString(),
        row.chunkCount.toLocaleString(),
        formatBytes(row.totalSizeBytes),
      ]),
    );
    push('');
  }

  push('**Scan status**', '');
  push(...countList(s.mountPoints.scanStatuses.map(r => ({ label: r.status, count: r.count })), 'No stores'));
  push('');
  push('**Conversion status**', '');
  push(
    ...countList(
      s.mountPoints.conversionStatuses.map(r => ({ label: r.status, count: r.count })),
      'No stores',
    ),
  );
  push('');

  if (s.mountPoints.wellKnown.length > 0) {
    push('The three global stores:', '');
    table(
      push,
      ['Store', 'Setting Key', 'Resolves'],
      s.mountPoints.wellKnown.map(row => {
        const name = row.resolved ? (row.name ?? '(unnamed)') : row.mountPointId ? 'Missing row' : 'Not provisioned';
        return [cell(row.label), `\`${cell(row.settingKey)}\``, cell(name)];
      }),
    );
    push('');
  }

  const sharedPaths = s.mountPoints.sharedPaths;
  if (sharedPaths === null) {
    push('- **Paths that are a file and a folder at once**: could not be checked', '');
  } else if (sharedPaths.length > 0) {
    push(
      `- **⚠ Paths that are a file and a folder at once**: ${sharedPaths.length}. An earlier version could leave a ` +
        'store so. Every file is safe, but the store cannot be deconverted to a folder on disk until each of these files is renamed.',
      '',
    );
    table(
      push,
      ['Store', 'File', 'Files Below It'],
      sharedPaths.slice(0, MAX_SHARED_PATHS).map(row => [cell(row.store), cell(row.path), row.filesBelow.toLocaleString()]),
    );
    if (sharedPaths.length > MAX_SHARED_PATHS) push('', `*…and ${(sharedPaths.length - MAX_SHARED_PATHS).toLocaleString()} more.*`);
    push('');
  }

  push('### Contents', '');
  push(`- **Content rows** (\`doc_mount_files\`): ${s.content.fileRows.toLocaleString()}`);
  push(`- **Link rows** (visible locations): ${s.content.linkRows.toLocaleString()}`);
  push(
    `- **Text documents**: ${s.content.documentRows.toLocaleString()} (${formatBytes(s.content.documentTextBytes)})`,
  );
  push(
    `- **Binary blobs**: ${s.content.blobRows.toLocaleString()} (${formatBytes(s.content.blobBytes)})`,
  );
  push(
    `- **Chunks**: ${s.content.chunkRows.toLocaleString()} ` +
      `(${s.content.unembeddedChunks.toLocaleString()} unembedded, ${s.content.chunkTokens.toLocaleString()} tokens)`,
  );
  if (s.content.chunkDimensions.length > 0) {
    push(
      `- **Chunk vector widths**: ${s.content.chunkDimensions
        .map(d => `${d.dimensions} (${d.vectors.toLocaleString()} vectors)`)
        .join(', ')}`,
    );
    const active = data.embeddingPipeline.activeProfileDimensions;
    if (active !== null && s.content.chunkDimensions.some(d => d.dimensions !== active)) {
      push(
        `- **⚠ Dimension mismatch**: some document chunks are not ${active} wide, the width the active ` +
          'embedding profile expects. Document search against them will be wrong until they are reindexed.',
      );
    }
  }
  push('');
  if (s.content.blobsByMimeType.length > 0) {
    table(
      push,
      ['Stored MIME Type', 'Blobs', 'Size'],
      s.content.blobsByMimeType.map(row => [
        cell(row.storedMimeType),
        row.count.toLocaleString(),
        formatBytes(row.bytes),
      ]),
    );
    push('');
  }

  push('### Links & Policy', '');
  push(`- **Links per content row**: ${s.links.dedupRatio.toFixed(2)}`);
  push(
    `- **Hard-link groups**: ${s.links.hardLinkGroups} (${s.links.hardLinkedLinks} links belong to one)`,
  );
  push(`- **Extraction errors**: ${s.links.extractionErrors}`);
  push(`- **Conversion errors**: ${s.links.conversionErrors}`);
  push(`- **Documents withheld from embedding**: ${s.links.policyEmbedDenied}`);
  push(`- **Documents hidden from characters**: ${s.links.policyCharacterReadDenied}`);
  push(`- **Documents characters may not write**: ${s.links.policyCharacterWriteDenied}`, '');

  push('### Character Vaults', '');
  push(`- **Vault-linked characters**: ${s.characterVaults.total}`);
  push(`- **With the \`properties.json\` keystone**: ${s.characterVaults.withKeystone}`);
  if (s.characterVaults.missingKeystone > 0) {
    push(
      `- **⚠ Missing the keystone**: ${s.characterVaults.missingKeystone}. ` +
        'Reading one of these characters raises `CharacterVaultUnavailableError` — a hard failure ' +
        'for that character, not a silently empty one. `GET /api/v1/characters/[id]?action=vault-health` ' +
        'reports which files are absent; `POST …?action=repair-vault` seeds them (and only them).',
    );
  }
  if (s.characterVaults.invalidKeystone.length > 0) {
    push(
      `- **⚠ Keystone present but invalid**: ${s.characterVaults.invalidKeystone.length} ` +
        `(${s.characterVaults.invalidKeystone.map((v) => v.name).join(', ')}). The startup heal left these ` +
        'untouched — their settings live nowhere else. Fix `properties.json` by hand; the character page shows ' +
        'the parse error.',
    );
  }
  push(`- **With a \`metadata.json\`**: ${s.characterVaults.withMetadata}`, '');

  push('### Wardrobe', '');
  if (s.wardrobe.every(w => w.items === 0)) {
    push('*No wardrobe items*', '');
  } else {
    table(
      push,
      ['Tier', 'Items', 'Archived'],
      s.wardrobe.map(row => [cell(row.tier), row.items, row.archived]),
    );
    push('');
  }

  push('### Inventory, Atlas & Disguises', '');
  if (s.itemFamilies.every(row => row.inventory + row.atlas + row.disguises === 0)) {
    push('*No Inventory objects, Atlas entries or disguises*', '');
  } else {
    table(
      push,
      ['Tier', 'Inventory', 'Atlas', 'Disguises'],
      s.itemFamilies.map(row => [cell(row.tier), row.inventory, row.atlas, row.disguises]),
    );
    push('');
  }

  push('### Elsewhere in the Stores', '');
  push(`- **Character system prompts**: ${s.vaultContents.systemPrompts.toLocaleString()}`);
  push(`- **Character subprompts**: ${s.vaultContents.subprompts.toLocaleString()}`);
  push(`- **Conversation summaries**: ${s.vaultContents.conversationSummaries.toLocaleString()}`);
  push(`- **Commonplace digest files**: ${s.vaultContents.commonplaceDigests.toLocaleString()}`);
  push(`- **Group Knowledge files**: ${s.vaultContents.groupKnowledge.toLocaleString()}`);
  push(`- **Theme drafts**: ${s.vaultContents.themeDrafts}`, '');

  push("### Pascal's Workbench (Custom Tools)", '');
  push(`- **Definitions found**: ${s.customTools.total}`);
  push(`- **With saved presets**: ${s.customTools.withPresets} (${s.customTools.presetFiles} preset files)`);
  push(`- **Consulting an LLM**: ${s.customTools.withLlmConsult}`);
  push(`- **With side effects**: ${s.customTools.withEffects}`);
  push(`- **Gated on invoker metadata**: ${s.customTools.metadataGated}`);
  push(`- **Failed to parse**: ${s.customTools.parseFailures}`, '');
  if (s.customTools.byStore.length > 0) {
    table(
      push,
      ['Store', 'Definitions'],
      s.customTools.byStore.map(row => [cell(row.store), row.count]),
    );
    push('');
  }
  if (s.customTools.parseFailureDetail.length > 0) {
    push('Definitions that would not load:', '');
    table(
      push,
      ['Store', 'Path', 'Reason'],
      s.customTools.parseFailureDetail.map(row => [cell(row.store), cell(row.path), cell(row.reason)]),
    );
    push('');
  }

  push("### Suparṇā's Post Office", '');
  push(`- **Letters delivered**: ${s.postOffice.letters}`);
  push(`- **Not yet announced**: ${s.postOffice.unannounced}`);
  push(`- **Characters with a mailbox**: ${s.postOffice.mailboxes}`, '');

  push('### Photographs', '');
  push(
    `- **In character vaults**: ${s.photos.characterVaultPhotos} (${formatBytes(s.photos.characterVaultBytes)})`,
  );
  push(
    `- **In your gallery**: ${s.photos.userGalleryPhotos} (${formatBytes(s.photos.userGalleryBytes)})`,
  );
  push('- *Counts and bytes only — never titles, captions or filenames.*', '');

  push('### Scenarios & State', '');
  if (s.scenarios.every(row => row.count === 0)) {
    push('*No scenarios*', '');
  } else {
    table(
      push,
      ['Tier', 'Scenarios', 'Archived'],
      s.scenarios.map(row => [cell(row.tier), row.count, row.archived]),
    );
    push('');
  }
  push('State cascade coverage (chat → project → group → general):', '');
  push(`- **Chats carrying state**: ${s.stateCascade.chatsWithState}`);
  push(`- **Projects carrying state**: ${s.stateCascade.projectsWithState}`);
  push(`- **Groups carrying state**: ${s.stateCascade.groupsWithState}`);
  push(`- **General state present**: ${yesNo(s.stateCascade.generalStatePresent)}`, '');
}

// ============================================================================
// Phase 4 — Content problems (matters wanting attention)
// ============================================================================

/**
 * What each kind of content problem means and what to do about it — one line
 * each, plain and specific. The collector supplies the facts (`detail`); the
 * renderer owns the wording.
 */
const CONTENT_PROBLEM_TEXT: Record<ContentProblemKind, (detail: string) => string> = {
  'state-json-unparseable': detail =>
    `state.json is not valid JSON (${detail}), so its state is read as empty. ` +
    'Fix the syntax: keys and strings need double quotes, and comments and trailing commas are not allowed.',
  'state-json-not-object': detail =>
    `state.json is valid JSON but not an object (it ${detail}), so its state is read as empty. ` +
    'Put the values inside { } under named keys.',
  'wardrobe-slug-clash': detail =>
    `Shares a slug with another wardrobe item (${detail}), so it can be reached only by its id. ` +
    'Rename one of the two items.',
  'wardrobe-duplicate-id': detail =>
    `Claims the same item id as another Wardrobe file (${detail}), so it is skipped. ` +
    'Delete the copy, or remove the id line from its frontmatter so it gets an id of its own.',
  'wardrobe-file-without-types': () =>
    'Has no valid types list in its frontmatter, so it is not read as a wardrobe item. ' +
    'Add a types list if it is an item, or move the note out of the Wardrobe folder.',
  'core-packet-over-budget': detail =>
    `Core packet is over its soft budget (${detail}). It is still offered in full; ` +
    'trim or merge the Core/ files, or raise the Soft Packet Budget in the Core whisper settings.',
};

function renderContentProblems(push: Push, data: AlmanackReportData): void {
  const cp = data.contentProblems;
  push('## Matters Wanting Attention', '');
  push(
    'Content Quilltap reads past with only a warning in its log: each entry names the store and the file',
    'or item, and what to do. This check only reads; it never changes a file.',
    '',
  );

  if (!cp.checked) {
    push('*Not checked: the document stores could not be reached.*', '');
    return;
  }

  if (cp.problems.length === 0) {
    push(
      '*Nothing found. Every state.json parses, every Wardrobe file is an item with a name of its own,',
      'and every Core packet fits its budget.*',
      '',
    );
  } else {
    table(
      push,
      ['Store', 'File or Item', 'Problem'],
      cp.problems.map(row => [
        cell(row.store),
        cell(row.subject),
        cell(CONTENT_PROBLEM_TEXT[row.kind](row.detail)),
      ]),
    );
    push('');
  }

  if (cp.failedChecks.length > 0) {
    push(
      `Some checks could not finish, so problems may be missing from this list: ${cp.failedChecks.join('; ')}.`,
      '',
    );
  }
}

// ============================================================================
// Phase 5 — Assembling the dramatis personae
// ============================================================================

function renderPersonae(push: Push, data: AlmanackReportData): void {
  push('## Dramatis Personae', '');

  push('### Ten Busiest Characters', '');
  if (data.personae.topCharacters.length === 0) {
    push('*No characters*', '');
  } else {
    table(
      push,
      ['Character', 'Chats', 'Memories', 'Vault Size'],
      data.personae.topCharacters.map(row => [
        cell(row.name),
        row.chats,
        row.memories.toLocaleString(),
        formatBytes(row.storageBytes),
      ]),
    );
    push('');
    push(
      `Ranked by chats, ties broken by memories. Help chats and Brahma Console sessions are excluded. ` +
        `Participants marked \`removed\` ${data.personae.countsRemovedParticipants ? 'still count' : 'are not counted'} ` +
        '— a character written out of a scene was still in it. Vault size is the store\'s cached total as of its ' +
        'last scan; because content is addressed by hash and hard-linkable across vaults, bytes shared between ' +
        'two characters appear in both rows.',
      '',
    );
  }

  push('### Projects', '');
  if (data.personae.projects.length === 0) {
    push('*No projects*', '');
  } else {
    table(
      push,
      ['Project', 'Linked Stores', 'Chats', 'Files', 'Documents', 'State'],
      data.personae.projects.map(row => [
        cell(row.name),
        row.linkedStores,
        row.chats,
        row.files,
        row.documents,
        row.hasState ? '✓' : '—',
      ]),
    );
    push('');
  }

  push('### Groups', '');
  if (data.personae.groups.length === 0) {
    push('*No groups*', '');
  } else {
    table(
      push,
      ['Group', 'Members', 'Linked Stores', 'Official Store'],
      data.personae.groups.map(row => [
        cell(row.name),
        cell(row.members.join(', ') || '*none*'),
        row.linkedStores,
        row.hasOfficialStore ? '✓' : '⚠ missing',
      ]),
    );
    push('');
    if (data.personae.groups.some(g => !g.hasOfficialStore)) {
      push(
        'A group without an official store never had one provisioned — its description, instructions,',
        'state and scenarios have nowhere to live.',
        '',
      );
    }
  }
}

// ============================================================================
// Phase 6 — Reading the wire records
// ============================================================================

/** What stands in for a table whose query failed, so it does not pass for an empty one. */
const UNREAD_TABLE = '*These figures could not be read*';

/** A figure from the logs database, or that its query failed. */
function figureOrUnread(value: number | undefined | null): string {
  return value === undefined || value === null ? 'could not be read' : value.toLocaleString();
}

/** Whether any query of the section failed, in a database that could otherwise be read. */
function hasUnreadWireRecords(wire: AlmanackReportData['wireRecords']): boolean {
  return (
    [
      wire.logEntries,
      wire.tokenUsage,
      wire.exactProfileAttribution,
      wire.byType,
      wire.connectionProfileWindow,
      wire.imageProfileWindow,
      wire.cacheByProvider,
      wire.cacheByProfile,
    ].includes(null) ||
    !wire.connectionMediansRead ||
    !wire.imageMediansRead
  );
}

/**
 * A per-profile retention-window table, the `empty` note when there are no
 * rows, or that it could not be read. `mediansRead` is false when only the
 * medians are missing.
 */
function renderWindow(
  push: Push,
  heading: string,
  rows: ProfileWindowRow[] | null,
  mediansRead: boolean,
  empty: string,
): void {
  push(`### ${heading}`, '');
  if (rows === null) {
    push(UNREAD_TABLE, '');
    return;
  }
  if (rows.length === 0) {
    push(`*${empty}*`, '');
    return;
  }
  table(
    push,
    ['Profile', 'Provider / Model', 'Requests', 'Tokens', 'Avg', 'Median', 'Measured', 'Errors'],
    rows.map(row => [
      cell(row.label),
      cell(`${row.provider} / ${row.modelName}`),
      row.requests.toLocaleString(),
      row.totalTokens.toLocaleString(),
      formatMs(row.avgDurationMs),
      formatMs(row.medianDurationMs),
      `${row.measuredRequests}/${row.requests}`,
      row.failures,
    ]),
  );
  push('');
  if (!mediansRead) push('*The medians could not be read*', '');
}

/** A prompt-cache table keyed by provider or profile, the `empty` note, or that it could not be read. */
function renderCache(push: Push, heading: string, rows: CacheRow[] | null, empty: string): void {
  push(`### ${heading}`, '');
  if (rows === null) {
    push(UNREAD_TABLE, '');
    return;
  }
  if (rows.length === 0) {
    push(`*${empty}*`, '');
    return;
  }
  table(
    push,
    ['Key', 'Requests w/ Cache Data', 'Hits', 'Hit Rate', 'Cache Read', 'Cache Write', 'Uncached Prompt', 'Token Hit Rate'],
    rows.map(row => [
      cell(row.label),
      row.rowsWithCacheUsage.toLocaleString(),
      row.rowsWithCacheRead.toLocaleString(),
      percent(row.requestHitRatio),
      row.cacheReadTokens.toLocaleString(),
      row.cacheCreationTokens.toLocaleString(),
      row.uncachedPromptTokens.toLocaleString(),
      percent(row.tokenHitRatio),
    ]),
  );
  push('');
}

/** The usage ledgers the profile rows carry. They live in the main database, not in the logs. */
function renderProfileLifetime(push: Push, rows: ProfileLifetimeRow[]): void {
  push('### Connection Profiles — Lifetime Counters', '');
  if (rows.length === 0) {
    push('*No connection profiles*', '');
  } else {
    table(
      push,
      ['Profile', 'Provider / Model', 'Chat Calls', 'Chat Tokens', 'Automatic Calls', 'Automatic Tokens', 'Cache Read', 'Cache Written'],
      rows.map(row => [
        cell(row.name),
        cell(`${row.provider} / ${row.modelName}`),
        row.chat.calls.toLocaleString(),
        tallyTokens(row.chat).toLocaleString(),
        row.automatic.calls.toLocaleString(),
        tallyTokens(row.automatic).toLocaleString(),
        (row.chat.cacheReadTokens + row.automatic.cacheReadTokens).toLocaleString(),
        (row.chat.cacheWriteTokens + row.automatic.cacheWriteTokens).toLocaleString(),
      ]),
    );
    push('');
    push(
      'These counters live on the profile rows and cover the profile\'s whole life (counted per provider',
      'call since 4.14.2), not the log retention window. Chat is a conversation\'s own replies and their',
      'tool round-trips; Automatic is every background task. Tokens include cache reads and writes.',
      '',
    );
  }
}

function renderWireRecords(push: Push, data: AlmanackReportData): void {
  push('## The Wire Records', '');
  if (!data.wireRecords.available) {
    push(
      '*The LLM-logs database could not be read, so its totals, requests, latencies and cache figures are',
      'not given. This does not mean that nothing was logged. It is itself worth reporting: the server log',
      'gives the reason, and so does `/api/health` when the damage was found at start-up.*',
      '',
    );
    if (data.wireRecords.connectionProfileLifetime.length > 0) {
      renderProfileLifetime(push, data.wireRecords.connectionProfileLifetime);
    }
    return;
  }
  const { loggingEnabled, retentionDays } = data.wireRecords;
  push(
    ...(loggingEnabled === null || retentionDays === null
      ? [
          '> These figures are drawn from the LLM logs. Whether logging is on, and how long the logs are kept,',
          '> **could not be read**. Until it can be, old logs are not deleted.',
        ]
      : [
          `> These figures are drawn from the LLM logs. Logging is currently **${loggingEnabled ? 'on' : 'off'}**`,
          `> with a retention window of **${retentionDays === 0 ? 'forever' : `${retentionDays} days`}**.`,
        ]),
    "> Enable LLM logging and lengthen the retention window (Settings → Chat → LLM Logging) and the Almanack's",
    '> arithmetic grows correspondingly richer.',
    '',
  );
  if (hasUnreadWireRecords(data.wireRecords)) {
    push(
      '> **Some of these figures could not be read.** Their queries failed, so part of the LLM-logs database may',
      '> be damaged. A figure marked that way is unknown, not zero. This is worth reporting: the server log gives',
      '> the reason.',
      '',
    );
  }
  if (data.wireRecords.exactProfileAttribution === null) {
    push(
      '> **Attribution is approximate.** The check for the per-row profile columns failed, so requests are',
      '> grouped by provider and model. Two profiles sharing a provider and model appear as one line.',
      '',
    );
  } else if (!data.wireRecords.exactProfileAttribution) {
    push(
      '> **Attribution is approximate.** This database predates the per-row profile columns, so requests are',
      '> grouped by provider and model. Two profiles sharing a provider and model appear as one line.',
      '',
    );
  }

  push('### Totals', '');
  push(`- **Log entries**: ${data.wireRecords.totalEntries.toLocaleString()}`);
  push(`- **Prompt tokens**: ${figureOrUnread(data.wireRecords.tokenUsage?.promptTokens)}`);
  push(`- **Completion tokens**: ${figureOrUnread(data.wireRecords.tokenUsage?.completionTokens)}`);
  push(`- **Total tokens**: ${figureOrUnread(data.wireRecords.tokenUsage?.totalTokens)}`);
  push(
    `- **Lines in the Log**: ${figureOrUnread(data.wireRecords.logEntries)} ` +
      '_(kept in this database, on a retention window of their own: see Log retention)_',
    '',
  );

  push('### Requests by Type', '');
  if (data.wireRecords.byType === null) {
    push(UNREAD_TABLE, '');
  } else if (data.wireRecords.byType.length === 0) {
    push('*No logged requests*', '');
  } else {
    table(
      push,
      ['Type', 'Requests', 'Prompt', 'Completion', 'Total', 'Avg Latency', 'Measured', 'Errors'],
      data.wireRecords.byType.map(row => [
        cell(row.type),
        row.requests.toLocaleString(),
        row.promptTokens.toLocaleString(),
        row.completionTokens.toLocaleString(),
        row.totalTokens.toLocaleString(),
        formatMs(row.avgDurationMs),
        `${row.measuredRequests}/${row.requests}`,
        row.failures,
      ]),
    );
    push('');
    push(
      '"Measured" is the denominator behind the average — requests carrying a usable `durationMs`.',
      'Rows written before the timing gaps were closed carry none and are excluded from the average.',
      '',
    );
  }

  renderProfileLifetime(push, data.wireRecords.connectionProfileLifetime);

  renderWindow(
    push,
    'Connection Profiles — Within the Retention Window',
    data.wireRecords.connectionProfileWindow,
    data.wireRecords.connectionMediansRead,
    'No logged requests',
  );

  renderWindow(
    push,
    'Image Profiles — Within the Retention Window',
    data.wireRecords.imageProfileWindow,
    data.wireRecords.imageMediansRead,
    'No logged image generations',
  );
  if (data.wireRecords.imageProfileWindow !== null && data.wireRecords.imageProfileWindow.length > 0) {
    push(
      'A Concierge reroute logs a second row under the fallback profile, so a rerouted generation appears',
      'once under the profile that refused it and once under the profile that produced it. Naive totals',
      'therefore double-count rerouted work.',
      '',
    );
  }

  renderCache(push, 'Prompt Cache by Provider', data.wireRecords.cacheByProvider, 'No cache data recorded');
  renderCache(push, 'Prompt Cache by Profile', data.wireRecords.cacheByProfile, 'No per-profile cache data recorded');
  push(
    'Cache figures come from the `cacheUsage` payload, which in practice only chat messages carry — the',
    'streaming path is its sole writer. There is no "was this a hit" flag; a hit is a row reporting more',
    'than zero cache-read tokens. Provider plugins strip cache reads out of the reported prompt tokens, so',
    '"Uncached Prompt" and "Cache Read" together make the whole prompt.',
    '',
  );
}

// ============================================================================
// Binding the volume
// ============================================================================

export function renderAlmanackMarkdown(data: AlmanackReportData): string {
  const lines: string[] = [];
  const push: Push = (...values) => {
    lines.push(...values);
  };

  push(`# ${ALMANACK_TITLE}`, '');
  push(`Generated: ${formatDateTime(data.generatedAt)}`, '');
  push(
    'A compendium of the establishment as it stands: what is installed, what is configured,',
    'and what has accumulated. Safe to share — see the privacy note in the help page.',
    '',
  );

  renderPremises(push, data);
  renderMachinery(push, data);
  renderLedgers(push, data);
  renderScriptorium(push, data);
  renderContentProblems(push, data);
  renderPersonae(push, data);
  renderWireRecords(push, data);

  return lines.join('\n');
}
