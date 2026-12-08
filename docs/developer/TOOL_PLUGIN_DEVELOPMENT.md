# Quilltap Tool Plugin Development Guide

This guide walks you through creating a Quilltap tool plugin from scratch, from an empty directory to publishing on npm. Tool plugins provide custom tools that LLMs can invoke during conversations.

## Table of Contents

1. [Overview](#overview)
2. [Prerequisites](#prerequisites)
3. [Project Setup](#project-setup)
4. [Required Files](#required-files)
5. [Implementing Your Tool](#implementing-your-tool)
6. [Security Considerations](#security-considerations)
7. [Building Your Plugin](#building-your-plugin)
8. [Testing Your Tool](#testing-your-tool)
9. [Publishing to npm](#publishing-to-npm)
10. [Complete Example](#complete-example)

---

## Overview

Tool plugins extend Quilltap by providing custom tools that AI models can invoke during conversations. When an LLM decides to use your tool, Quilltap calls your plugin's `execute` method with the parameters the LLM provided.

Common use cases:
- **Web requests**: Fetch content from APIs or websites (like the built-in `curl` tool)
- **Calculations**: Mathematical operations, unit conversions, date calculations
- **Data lookups**: Database queries, file searches, dictionary lookups
- **External integrations**: Weather APIs, stock prices, news feeds
- **Code execution**: Run code snippets, validate syntax, format code

---

## Prerequisites

Before starting, ensure you have:

- **Node.js** 18 or higher
- **npm** 8 or higher
- An npm account (for publishing)
- Basic knowledge of TypeScript/JavaScript
- Understanding of OpenAI function calling format

---

## Project Setup

### Step 1: Create Your Project Directory

Tool plugin names must follow the pattern `qtap-plugin-<name>`. Choose a unique, descriptive name.

```bash
mkdir qtap-plugin-calculator
cd qtap-plugin-calculator
```

### Step 2: Initialize npm Package

```bash
npm init -y
```

### Step 3: Install Dependencies

```bash
# Quilltap packages for types and utilities
npm install @quilltap/plugin-types @quilltap/plugin-utils

# Build tools
npm install --save-dev esbuild typescript
```

### Step 4: Configure package.json

Edit your `package.json`:

```json
{
  "name": "qtap-plugin-calculator",
  "version": "1.0.0",
  "description": "Mathematical calculator tool for Quilltap LLMs",
  "main": "index.js",
  "types": "index.d.ts",
  "files": [
    "index.js",
    "index.d.ts",
    "manifest.json"
  ],
  "scripts": {
    "build": "node esbuild.config.mjs"
  },
  "keywords": [
    "quilltap",
    "quilltap-plugin",
    "tool",
    "calculator",
    "math"
  ],
  "author": "Your Name <you@example.com>",
  "license": "MIT",
  "dependencies": {
    "@quilltap/plugin-types": "^1.16.1",
    "@quilltap/plugin-utils": "^1.4.1"
  },
  "devDependencies": {
    "esbuild": "^0.20.0",
    "typescript": "^5.0.0"
  }
}
```

### Step 5: Create TypeScript Configuration

Create `tsconfig.json`:

```json
{
  "compilerOptions": {
    "target": "ES2020",
    "module": "ESNext",
    "moduleResolution": "bundler",
    "declaration": true,
    "declarationMap": true,
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,
    "outDir": ".",
    "rootDir": "."
  },
  "include": ["*.ts"],
  "exclude": ["node_modules"]
}
```

### Step 6: Create Build Configuration

Create `esbuild.config.mjs`:

```javascript
import * as esbuild from 'esbuild';

await esbuild.build({
  entryPoints: ['index.ts'],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',  // CRITICAL: Must be 'cjs' or 'esm', NOT 'iife'
  outfile: 'index.js',
  // Quilltap lends these to every plugin; everything else is bundled,
  // @quilltap/plugin-utils included
  external: [
    'react',
    'react-dom',
    'react/jsx-runtime',
    'react/jsx-dev-runtime',
    'zod', // and its subpaths, such as zod/v4
  ],
  sourcemap: false,
  minify: false,
});

console.log('Build complete: index.js');
```

> **What Quilltap lends, and what you bundle**
>
> When a user installs your plugin from npm, Quilltap downloads your package's tarball only; it does not install your `dependencies`. So the build must bundle everything your code needs at run time, except the modules Quilltap lends to every plugin: `react`, `react-dom`, `react/jsx-runtime`, `react/jsx-dev-runtime` and (from Quilltap 4.17) `zod`, with its subpaths such as `zod/v4`. Mark exactly those as external. **Bundle `@quilltap/plugin-utils`**; it is not lent, and a plugin that marks it external fails to load with "Cannot find module '@quilltap/plugin-utils'". Imports from `@quilltap/plugin-types` are types and vanish at build (use `import type`). The lent `zod` is the host's Zod 4; if your plugin needs Zod 3, or must run on a Quilltap older than 4.17, leave `zod` out of `external` so it is bundled.

> **⚠️ CRITICAL: Module Format**
>
> The `format` option **must** be `'cjs'` (CommonJS) or `'esm'` (ES Modules).
>
> **Do NOT use `format: 'iife'`** - this wraps your code in an Immediately Invoked Function Expression that doesn't export anything at the module level. Quilltap uses Node.js `require()` to load plugins, and IIFE-bundled code will appear as an empty object with no exports.
>
> If your plugin isn't loading correctly, check your build output - it should have `module.exports` or `exports` statements, not be wrapped in `(() => { ... })()`.

---

## Required Files

Your tool plugin needs these files at minimum:

```
qtap-plugin-calculator/
├── package.json          # npm package configuration
├── manifest.json         # Quilltap plugin manifest (REQUIRED)
├── index.ts              # Entry point with tool implementation (REQUIRED)
├── types.ts              # TypeScript type definitions
├── tsconfig.json         # TypeScript configuration
├── esbuild.config.mjs    # Build configuration
└── README.md             # Documentation
```

---

## Plugin Manifest

Create `manifest.json` - this tells Quilltap about your tool:

```json
{
  "name": "qtap-plugin-calculator",
  "title": "Calculator Tool",
  "description": "Mathematical calculator for arithmetic, algebra, and unit conversions",
  "version": "1.0.0",
  "author": {
    "name": "Your Name",
    "url": "https://yourwebsite.com"
  },
  "license": "MIT",
  "main": "index.js",
  "compatibility": {
    "quilltapVersion": ">=2.6.0",
    "nodeVersion": ">=18.0.0"
  },
  "capabilities": ["TOOL_PROVIDER"],
  "category": "TOOLS",
  "typescript": true,
  "frontend": "NONE",
  "styling": "NONE",
  "enabledByDefault": true,
  "status": "STABLE",
  "keywords": ["tool", "calculator", "math", "arithmetic"],
  "toolConfig": {
    "toolName": "calculator",
    "displayName": "Calculator",
    "description": "Perform mathematical calculations",
    "requiresConfiguration": false,
    "enabledByDefault": true
  },
  "configSchema": [],
  "permissions": {}
}
```

### Manifest Field Reference

| Field | Required | Description |
|-------|----------|-------------|
| `name` | Yes | Must match pattern `qtap-plugin-<name>` |
| `title` | Yes | Human-readable tool name (shown in UI) |
| `description` | Yes | Brief description of the tool |
| `version` | Yes | Semantic version (e.g., "1.0.0") |
| `author` | Yes | Author name or object with name/email/url |
| `main` | Yes | Entry point file (typically "index.js") |
| `compatibility` | Yes | Minimum Quilltap version (2.6.0+ for tools) |
| `capabilities` | Yes | Must include "TOOL_PROVIDER" |
| `category` | Yes | Must be "TOOLS" |
| `toolConfig` | Yes | Tool configuration (see below) |
| `configSchema` | No | User-configurable settings (see below) |

### toolConfig Fields

| Field | Required | Description |
|-------|----------|-------------|
| `toolName` | Yes | Tool name used by LLMs (lowercase, underscores allowed) |
| `displayName` | Yes | Human-readable name for UI |
| `description` | Yes | Brief description shown to users |
| `requiresConfiguration` | No | If true, tool won't work until configured |
| `enabledByDefault` | No | If false, users must enable the tool |

### configSchema for User Settings

If your tool needs user configuration, add `configSchema`. When a plugin has a non-empty `configSchema`, Quilltap automatically:

1. **Shows a "Settings" button** on the plugin card in Settings > Plugins
2. **Opens a configuration modal** when clicked, with form fields generated from your schema
3. **Stores configuration per-user** in the database
4. **Passes configuration to your tool** at execution time via `context.toolConfig`

```json
{
  "configSchema": [
    {
      "key": "allowedDomains",
      "label": "Allowed Domains",
      "type": "textarea",
      "description": "List of allowed domains (one per line)",
      "default": ""
    },
    {
      "key": "maxResults",
      "label": "Maximum Results",
      "type": "number",
      "default": 10,
      "min": 1,
      "max": 100
    },
    {
      "key": "enableCache",
      "label": "Enable Caching",
      "type": "boolean",
      "default": true
    }
  ]
}
```

#### Supported Field Types

| Type | Description | Additional Properties |
|------|-------------|----------------------|
| `text` | Single-line text input | - |
| `textarea` | Multi-line text input | - |
| `number` | Numeric input | `min`, `max` |
| `boolean` | Checkbox toggle | - |
| `select` | Dropdown selection | `options: [{label, value}]` |
| `password` | Hidden text input | - |
| `url` | URL input with validation | - |
| `email` | Email input with validation | - |

#### Field Properties

| Property | Required | Description |
|----------|----------|-------------|
| `key` | Yes | Unique identifier for the setting |
| `label` | Yes | Display label shown in the UI |
| `type` | Yes | One of the supported field types |
| `default` | No | Default value when not configured |
| `description` | No | Help text shown below the field |
| `required` | No | Whether the field must have a value |
| `min` | No | Minimum value (for `number` type) |
| `max` | No | Maximum value (for `number` type) |
| `options` | No | Array of options (for `select` type) |

#### Accessing Configuration in Your Tool

Configuration is passed to your `execute` method via `context.toolConfig`:

```typescript
async execute(
  input: Record<string, unknown>,
  context: ToolExecutionContext
): Promise<ToolExecutionResult> {
  // Access user's configuration
  const allowedDomains = context.toolConfig.allowedDomains as string;
  const maxResults = context.toolConfig.maxResults as number ?? 10;
  const cacheEnabled = context.toolConfig.enableCache as boolean ?? true;

  // Use config values in your tool logic
  // ...
}
```

#### The isConfigured Method

If your tool requires certain configuration to function (like an allowlist), implement `isConfigured`:

```typescript
isConfigured(config: Record<string, unknown>): boolean {
  // Example: Tool requires at least one allowed domain
  const domains = config.allowedDomains as string;
  if (!domains || domains.trim().length === 0) {
    return false;
  }
  return true;
}
```

When `isConfigured` returns `false`:
- The tool is **not sent to the LLM** (filtered from available tools)
- The tool appears in Settings but shows as "requires configuration"
- Users must configure the tool before it becomes available

---

## Implementing Your Tool

### The ToolPlugin Interface

All tool plugins use the **multi-tool pattern** - they provide an array of tools via `getToolDefinitions()` and execute them via `executeByName()`. Even single-tool plugins return an array (with one element). This standardized approach makes it easy to extend plugins with additional tools over time.

Your plugin must export an object implementing the `ToolPlugin` interface:

```typescript
interface ToolPlugin {
  // Required properties
  metadata: {
    toolName: string;
    displayName: string;
    description: string;
    category?: string;
  };

  // Required methods (multi-tool pattern)
  getToolDefinitions(config: Record<string, unknown>): Promise<UniversalTool[]>;
  executeByName(
    toolName: string,
    input: Record<string, unknown>,
    context: ToolExecutionContext
  ): Promise<ToolExecutionResult>;
  validateInput(input: unknown): boolean;
  formatResults(result: ToolExecutionResult): string;

  // Optional methods
  getToolEffects?(
    config: Record<string, unknown>
  ): Record<string, ToolEffect | ToolCallEffect> | Promise<Record<string, ToolEffect | ToolCallEffect>>;
  isConfigured?(config: Record<string, unknown>): boolean;
  getDefaultConfig?(): Record<string, unknown>;
  onConfigurationChange?(config: Record<string, unknown>): Promise<void>;
}
```

Declare every tool's effect with `getToolEffects` (see [Declaring Tool Effects](#declaring-tool-effects)). It is optional, but a tool without a declared effect counts as `write`.

### Tool Definition (Zod schema as source of truth)

Quilltap's internal tools and all bundled plugins declare a **Zod input schema** as the single source of truth for each tool. The OpenAI-shape `parameters` JSON Schema (served to native function-calling providers) is *derived* from that Zod schema, and `validateInput` delegates to the same schema's `safeParse`. This eliminates a long-standing drift hazard: hand-writing both a JSON Schema and a separate validator means the two can — and historically did — disagree about what the tool actually accepts. New plugins should follow the same pattern.

You'll need a tiny helper that converts a Zod schema to the inline JSON Schema shape providers expect. Drop this into your plugin (or wait for a future `@quilltap/plugin-utils` release that exports it):

```typescript
// zod-to-openai-schema.ts
import { z } from 'zod';

/**
 * Convert a Zod schema to an OpenAI-compatible inline JSON Schema object,
 * stripping top-level metadata that providers don't expect.
 */
export function zodToOpenAISchema(schema: z.ZodType): Record<string, unknown> {
  const raw = z.toJSONSchema(schema, { target: 'draft-7' }) as Record<string, unknown>;
  delete raw.$schema;
  delete raw.$id;
  delete raw.definitions;
  delete raw.$defs;
  return raw;
}
```

Now define the tool. The Zod schema is the contract; the OpenAI-format definition is derived from it:

```typescript
// calculator-tool.ts
import { z } from 'zod';
import type { UniversalTool } from '@quilltap/plugin-types';
import { zodToOpenAISchema } from './zod-to-openai-schema';

/** Single source of truth for the calculator tool's input. */
export const calculatorToolInputSchema = z.object({
  expression: z
    .string()
    .min(1)
    .describe('The mathematical expression to evaluate (e.g., "2 + 2", "sqrt(16)", "sin(pi/2)")'),
  precision: z
    .number()
    .min(0)
    .max(15)
    .describe('Number of decimal places for the result. Default is 10.')
    .optional(),
});

/** Input type — inferred from the Zod schema so it can never drift. */
export type CalculatorInput = z.infer<typeof calculatorToolInputSchema>;

export interface CalculatorOutput {
  result: number | string;
  expression: string;
  error?: string;
}

export const calculatorToolDefinition: UniversalTool = {
  type: 'function',
  function: {
    name: 'calculator',
    description: `Evaluate mathematical expressions and perform calculations.
Supports: arithmetic (+, -, *, /, ^), functions (sin, cos, sqrt, log), constants (pi, e).
Returns the numerical result or an error message.`,
    parameters: zodToOpenAISchema(calculatorToolInputSchema) as UniversalTool['function']['parameters'],
  },
};
```

### Input Validation

`validateInput` becomes a one-line delegate — the same Zod schema enforces the same rules at runtime that the JSON Schema advertises to the LLM:

```typescript
export function validateCalculatorInput(input: unknown): input is CalculatorInput {
  return calculatorToolInputSchema.safeParse(input).success;
}
```

For checks JSON Schema can't express (trim-non-empty, allowlists, cross-field "either A or B must be supplied" constraints), use Zod's `.refine()` on the field or on the object. Those refinements run at `safeParse` time but won't appear in the derived JSON, which is the right trade — the LLM gets a clean signature, runtime still rejects bad input. Example:

```typescript
export const myToolInputSchema = z
  .object({
    url: z
      .string()
      .min(1)
      .refine((v) => v.trim().length > 0, { message: 'URL cannot be whitespace-only' })
      .refine((v) => v.startsWith('/'), { message: 'URL must start with /' })
      .describe('The internal URL to navigate to. Must start with /.'),
    types: z.array(z.string()).optional(),
    component_ids: z.array(z.string()).optional(),
  })
  .refine(
    (obj) => obj.types !== undefined || (obj.component_ids?.length ?? 0) > 0,
    { message: 'either types or component_ids must be supplied' }
  );
```

### Declaring Tool Effects

Quilltap decides which tools a turn may use by what each tool does to the world, so declare it. `getToolEffects(config)` returns a map from each tool name (as `getToolDefinitions` returns it) to a `ToolEffect` (`@quilltap/plugin-types` 2.9.0 or later):

| Effect | Meaning |
|---|---|
| `'none'` | Nothing beyond its own return value (a calculator, a text transform) |
| `'read'` | Reads stores, the web, a terminal's screen; changes nothing |
| `'write'` | Changes stored state |
| `'destroy'` | A write that cannot be undone from inside Quilltap (deletion) |

Quilltap uses the effect for a storyteller bid's tier and an autonomous room's destructive-tool policy. A tool missing from the map, and every tool of a plugin without the method, counts as `write`, so it is held back from turns that may not change things. Declare honestly. Quilltap refuses a call whose effect exceeds the turn's allowance, and an understated effect lets a change through where the user asked for none.

```typescript
import type { ToolEffect } from '@quilltap/plugin-types';

getToolEffects(_config: Record<string, unknown>): Record<string, ToolEffect> {
  return { calculator: 'none' };
},
```

When a tool's calls differ (an HTTP tool whose GET reads and whose POST writes), return a `ToolCallEffect` for it instead (`@quilltap/plugin-types` 2.12.0 or later; Quilltap 4.14 or later, and an older host counts the tool as `write`):

```typescript
import type { ToolCallEffect } from '@quilltap/plugin-types';

const httpEffect: ToolCallEffect = {
  max: 'write',
  // Synchronous and pure; called before validation, so treat anything
  // unexpected as the highest effect
  of: (input) => (input.method === 'GET' ? 'read' : 'write'),
  notes: { read: 'Only GET requests are allowed this turn.' },
};
```

`max` is the highest effect any call can have, `of` judges one call from the model's input, and `notes` adds a line to the tool's description on a turn whose allowance is below `max`. A throw from `of`, or an answer that is not an effect, counts as `write`. A plugin whose tools are discovered at run time (an MCP bridge) may return a promise.

### Execution Handler

Implement the core logic:

```typescript
// calculator-handler.ts
import type { CalculatorInput, CalculatorOutput } from './types';

export async function executeCalculation(
  input: CalculatorInput
): Promise<CalculatorOutput> {
  const { expression, precision = 10 } = input;

  try {
    // SECURITY: Use a safe math parser, NOT eval()
    const result = safeMathEval(expression);

    return {
      result: Number(result.toFixed(precision)),
      expression,
    };
  } catch (error) {
    return {
      result: 'Error',
      expression,
      error: error instanceof Error ? error.message : 'Unknown error',
    };
  }
}

// Example safe math evaluator (use a library like mathjs in production)
function safeMathEval(expression: string): number {
  // This is a simplified example - use a proper math library
  const sanitized = expression.replace(/[^0-9+\-*/().^ ]/g, '');
  // ... safe evaluation logic
  return 0; // placeholder
}
```

### Main Plugin Entry Point

```typescript
// index.ts
import type {
  ToolPlugin,
  ToolEffect,
  ToolExecutionContext,
  ToolExecutionResult,
  UniversalTool,
} from '@quilltap/plugin-types';
import { calculatorToolDefinition, validateCalculatorInput } from './calculator-tool';
import { executeCalculation } from './calculator-handler';
import type { CalculatorInput, CalculatorOutput } from './types';

export const plugin: ToolPlugin = {
  metadata: {
    toolName: 'calculator',
    displayName: 'Calculator',
    description: 'Perform mathematical calculations',
    category: 'Utilities',
  },

  /**
   * Get tool definitions (multi-tool pattern)
   * Returns an array of tools - even single-tool plugins return an array.
   */
  async getToolDefinitions(_config: Record<string, unknown>): Promise<UniversalTool[]> {
    return [calculatorToolDefinition];
  },

  /**
   * Execute a tool by name (multi-tool pattern)
   * For single-tool plugins, the toolName will match metadata.toolName.
   */
  async executeByName(
    toolName: string,
    input: Record<string, unknown>,
    context: ToolExecutionContext
  ): Promise<ToolExecutionResult> {
    // For single-tool plugins, verify the tool name
    if (toolName !== 'calculator') {
      return {
        success: false,
        error: `Unknown tool: ${toolName}`,
      };
    }

    const calcInput = input as unknown as CalculatorInput;
    const output = await executeCalculation(calcInput);

    return {
      success: !output.error,
      result: output,
      error: output.error,
      formattedText: formatOutput(output),
      metadata: {
        expression: calcInput.expression,
      },
    };
  },

  validateInput(input: unknown): boolean {
    return validateCalculatorInput(input);
  },

  formatResults(result: ToolExecutionResult): string {
    if (result.formattedText) {
      return result.formattedText;
    }
    return JSON.stringify(result.result, null, 2);
  },

  // Declare what each tool does to the world (undeclared tools count as 'write')
  getToolEffects(_config: Record<string, unknown>): Record<string, ToolEffect> {
    return { calculator: 'none' };
  },

  // Optional: Check if tool is properly configured
  isConfigured(config: Record<string, unknown>): boolean {
    // Calculator doesn't require configuration
    return true;
  },

  // Optional: Provide default configuration
  getDefaultConfig(): Record<string, unknown> {
    return {
      precision: 10,
    };
  },
};

function formatOutput(output: CalculatorOutput): string {
  if (output.error) {
    return `Calculation error: ${output.error}`;
  }
  return `${output.expression} = ${output.result}`;
}

// Default export for compatibility
export default { plugin };
```

---

## Security Considerations

### Critical Security Rules

1. **Never use `eval()`**: For code execution, use sandboxed environments
2. **Validate all inputs**: Declare a Zod input schema (the source of truth for both the derived `parameters` JSON and `validateInput`). Use `.refine()` for trim-non-empty checks, allowlists, and cross-field constraints that JSON Schema cannot express on its own.
3. **Sanitize user data**: Escape special characters, validate URLs, check paths
4. **Limit resource usage**: Set timeouts, max response sizes, rate limits
5. **Block dangerous operations**: Prevent file system access, network abuse

### For Network-Accessing Tools

If your tool makes HTTP requests:

```typescript
// Security checklist for network tools:

// 1. Require explicit URL allowlist
const allowedPatterns = parseUrlPatterns(config.allowedUrlPatterns);
if (allowedPatterns.length === 0) {
  return { error: 'No URLs are allowed. Configure allowed URL patterns.' };
}

// 2. Block private IP addresses (SSRF protection)
const PRIVATE_IP_PATTERNS = [
  /^127\./,                    // localhost
  /^10\./,                     // Class A private
  /^172\.(1[6-9]|2[0-9]|3[01])\./, // Class B private
  /^192\.168\./,               // Class C private
  /^::1$/,                     // IPv6 localhost
  /^fe80:/i,                   // IPv6 link-local
];

// 3. Enforce scheme restrictions
if (!url.startsWith('http://') && !url.startsWith('https://')) {
  return { error: 'Only http:// and https:// URLs are allowed' };
}

// 4. Set timeouts
const controller = new AbortController();
const timeoutId = setTimeout(() => controller.abort(), MAX_TIMEOUT_MS);

// 5. Limit response size
if (responseSize > MAX_RESPONSE_SIZE) {
  // Truncate response
}
```

### Configuration Best Practices

```json
{
  "configSchema": [
    {
      "key": "allowedUrlPatterns",
      "label": "Allowed URL Patterns",
      "type": "textarea",
      "description": "URL patterns to allow (one per line). Supports wildcards like *.example.com",
      "default": ""
    }
  ],
  "permissions": {
    "network": ["fetch"],
    "database": false,
    "userData": false
  }
}
```

---

## Building Your Plugin

### Build for Distribution

```bash
npm run build
```

This compiles TypeScript to JavaScript.

### Verify Build Output

Your plugin directory should contain:

```
qtap-plugin-calculator/
├── index.js              # Compiled entry point (generated)
├── index.ts              # Source entry point
├── manifest.json         # Plugin manifest
├── package.json          # npm configuration
└── README.md             # Documentation
```

---

## Testing Your Tool

### Test Locally in Quilltap

Quilltap loads plugins you are developing from the `plugins/dev/` folder in its data directory. It is the only plugin folder where symlinks are followed, so link your project folder (the one holding `manifest.json`) into it. The link's name must start with `qtap-plugin-` (`@scope--qtap-plugin-…` for a scoped package).

A plugin built against `@quilltap/plugin-sdk` (plugin contract 1) can use the CLI's kit for this step instead: `quilltap plugins validate .` checks it the way Quilltap will load it, and `quilltap plugins link . --instance <name>` validates, makes the link and reloads a running server's plugins (`quilltap plugins create` starts a new contract-1 plugin; see `packages/quilltap/README.md`, Plugin Development). `link` refuses a plugin built against `@quilltap/plugin-types` and `@quilltap/plugin-utils`, as this guide's is, because it is not stamped with a contract; link that one by hand as below.

1. Build the plugin, then link it into the data directory's `plugins/dev/` folder:

   ```bash
   # macOS. On Linux the data directory is ~/.quilltap; on Windows it is
   # %APPDATA%\Quilltap (use `mklink /D` there). With --data-dir,
   # QUILLTAP_DATA_DIR or a named instance, use that directory instead.
   mkdir -p ~/Library/Application\ Support/Quilltap/plugins/dev
   ln -s /path/to/qtap-plugin-calculator ~/Library/Application\ Support/Quilltap/plugins/dev/qtap-plugin-calculator
   ```

   In Docker, a link to a folder on the host does not resolve inside the container; copy the project folder into `plugins/dev/` in the mounted data directory instead.

2. Restart Quilltap. After each rebuild, restart again to load the new code.

3. Go to Settings > Plugins and verify your plugin appears, marked **Development**. Turn it on there unless the manifest sets `"enabledByDefault": true`.

4. If it requires configuration, configure it in Settings

5. Start a chat and ask the LLM to use your tool

### Validate Your Plugin

```bash
node -e "
const manifest = require('./manifest.json');

// Check required fields
const required = ['name', 'title', 'version', 'main', 'capabilities', 'toolConfig'];
const missing = required.filter(k => !manifest[k]);
if (missing.length) {
  console.error('Missing manifest fields:', missing);
  process.exit(1);
}

// Check capability
if (!manifest.capabilities.includes('TOOL_PROVIDER')) {
  console.error('capabilities must include TOOL_PROVIDER');
  process.exit(1);
}

// Check toolConfig
const config = manifest.toolConfig;
if (!config.toolName || !config.displayName) {
  console.error('toolConfig must have toolName and displayName');
  process.exit(1);
}

// Validate toolName format
if (!/^[a-z][a-z0-9_]*\$/.test(config.toolName)) {
  console.error('toolName must be lowercase with underscores only');
  process.exit(1);
}

console.log('Manifest valid!');
console.log('Tool name:', config.toolName);
"
```

### Test the Plugin Module

```bash
node -e "
const plugin = require('./index.js');
const p = plugin.plugin || plugin.default?.plugin;

if (!p) {
  console.error('No plugin export found');
  process.exit(1);
}

console.log('Plugin loaded successfully');
console.log('Tool name:', p.metadata.toolName);
console.log('Has getToolDefinitions:', typeof p.getToolDefinitions === 'function');
console.log('Has executeByName:', typeof p.executeByName === 'function');
console.log('Has validateInput:', typeof p.validateInput === 'function');
console.log('Has formatResults:', typeof p.formatResults === 'function');

// Test tool definitions
p.getToolDefinitions({}).then(defs => {
  console.log('Tool count:', defs.length);
  defs.forEach(def => {
    console.log('Tool definition name:', def.function.name);
    console.log('Parameters:', Object.keys(def.function.parameters.properties || {}));
  });
});
"
```

---

## Publishing to npm

### Step 1: Prepare for Publishing

1. Update `README.md` with:
   - Tool description and capabilities
   - Installation instructions
   - Configuration options
   - Example usage and output
   - License information

2. Verify `package.json` has correct metadata:
   - `name` matches manifest name
   - `version` matches manifest version
   - `files` array includes all necessary files
   - `keywords` includes "quilltap", "quilltap-plugin", "tool"

### Step 2: Test Package Contents

```bash
# Preview what will be published
npm pack --dry-run

# Create a tarball to inspect
npm pack
tar -tzf qtap-plugin-calculator-1.0.0.tgz
```

### Step 3: Login to npm

```bash
npm login
```

### Step 4: Publish

```bash
# For first publish
npm publish --access public

# For updates
npm version patch  # or minor, major
npm publish
```

### Step 5: Verify Publication

```bash
npm info qtap-plugin-calculator
```

Users can now install your tool:

```bash
# In Quilltap Settings > Plugins, search for your tool
# Or via CLI:
npm install qtap-plugin-calculator
```

---

## Complete Example

Here's the complete `curl` tool plugin that ships with Quilltap as a reference:

### Directory Structure

```
qtap-plugin-curl/
├── package.json
├── manifest.json
├── index.ts           # Main plugin export
├── types.ts           # TypeScript interfaces
├── curl-tool.ts       # Tool definition
├── curl-handler.ts    # HTTP execution logic
├── url-validator.ts   # URL security validation
├── esbuild.config.mjs
├── tsconfig.json
└── README.md
```

### Key Implementation Patterns

**manifest.json** with configuration:
```json
{
  "capabilities": ["TOOL_PROVIDER"],
  "category": "TOOLS",
  "toolConfig": {
    "toolName": "curl",
    "displayName": "curl",
    "description": "Make HTTP requests to fetch web content, APIs, or other network resources. Returns response headers and body.",
    "requiresConfiguration": true,
    "enabledByDefault": true
  },
  "configSchema": [
    {
      "key": "allowedUrlPatterns",
      "label": "Allowed URL Patterns",
      "type": "textarea",
      "description": "URL patterns to allow (one per line). Supports wildcards like *.example.com or exact domains like api.github.com. Leave empty to block all requests.",
      "default": "",
      "required": false
    },
    {
      "key": "maxResponseSize",
      "label": "Max Response Size (bytes)",
      "type": "number",
      "description": "Maximum response body size in bytes before truncation",
      "default": 102400,
      "min": 1024,
      "max": 1048576
    },
    {
      "key": "defaultTimeout",
      "label": "Default Timeout (seconds)",
      "type": "number",
      "description": "Default timeout for requests in seconds",
      "default": 30,
      "min": 1,
      "max": 60
    },
    {
      "key": "followRedirects",
      "label": "Follow Redirects",
      "type": "boolean",
      "description": "Whether to follow HTTP redirects by default",
      "default": true
    }
  ],
  "permissions": {
    "network": ["*"]
  }
}
```

**isConfigured check:**
```typescript
isConfigured(config: Record<string, unknown>): boolean {
  const patterns = config.allowedUrlPatterns;
  if (typeof patterns !== 'string') return false;

  const lines = patterns
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.length > 0 && !line.startsWith('#'));

  return lines.length > 0;
}
```

**Formatted output:**
```typescript
function formatCurlOutput(output: CurlToolOutput): string {
  if (!output.success) {
    return `curl request failed: ${output.error}`;
  }

  const lines: string[] = [];
  lines.push(`HTTP ${output.statusCode} ${output.statusText}`);
  lines.push('');

  if (output.headers) {
    lines.push('Response Headers:');
    for (const [key, value] of Object.entries(output.headers)) {
      lines.push(`  ${key}: ${value}`);
    }
  }

  if (output.body) {
    lines.push('');
    lines.push('Response Body:');
    lines.push(output.body);
  }

  return lines.join('\n');
}
```

---

## Troubleshooting

### Tool Not Appearing

1. Check manifest.json has `"capabilities": ["TOOL_PROVIDER"]`
2. Verify `main` field points to `index.js`
3. Ensure the plugin exports a valid `plugin` object
4. Check Quilltap logs for loading errors

### Tool Not Being Called by LLM

1. Verify tool definition is well-formed
2. Make the description clear about when to use the tool
3. Check if the tool requires configuration (and is configured)
4. Ensure parameters are described helpfully for the LLM

### Execution Errors

1. Check your `validateInput` function — if it delegates to a Zod schema, log `safeParse(input).error.format()` to see exactly which field failed and why.
2. Verify error handling in `execute` method
3. Look at Quilltap server logs for stack traces
4. Test the execution logic independently

### Build Errors

1. Ensure `@quilltap/plugin-types` is at version 1.16.1+
2. Check that esbuild.config.mjs marks only the lent modules as external (see Step 6). A plugin that loads from `plugins/dev/` but fails with "Cannot find module" once installed from npm has marked something external that Quilltap does not lend
3. Verify TypeScript configuration is correct

---

## Resources

- [Quilltap Plugin Manifest Reference](./PLUGIN_MANIFEST.md)
- [@quilltap/plugin-types Package](../packages/plugin-types/README.md)
- [@quilltap/plugin-utils Package](../packages/plugin-utils/README.md)
- [curl Plugin Reference](../plugins/dist/qtap-plugin-curl/) - Built-in implementation
