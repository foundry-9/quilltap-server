# Quilltap Provider Plugin Development Guide

This guide walks you through creating a Quilltap LLM provider plugin from scratch, from an empty directory to publishing on npm. Provider plugins integrate external AI services (chat, image generation, embeddings) into Quilltap.

## Table of Contents

1. [Overview](#overview)
2. [Prerequisites](#prerequisites)
3. [Project Setup](#project-setup)
4. [Required Files](#required-files)
5. [Plugin Manifest](#plugin-manifest)
6. [Implementing Your Provider](#implementing-your-provider)
7. [Building Your Plugin](#building-your-plugin)
8. [Testing Your Provider](#testing-your-provider)
9. [Publishing to npm](#publishing-to-npm)
10. [Complete Example](#complete-example)

---

## Overview

Provider plugins extend Quilltap by integrating external AI services. They can provide:

- **Chat completions**: Text generation via LLM APIs
- **Image generation**: Text-to-image services
- **Embeddings**: Vector embeddings for semantic search
- **Web search**: Grounded responses with web results

Common use cases:

- Integrating a new LLM provider (e.g., a custom API)
- Adding image generation services (e.g., Stable Diffusion, DALL-E alternatives)
- Supporting local/self-hosted models
- Connecting to enterprise AI services

---

## Prerequisites

Before starting, ensure you have:

- **Node.js** 18 or higher
- **npm** 8 or higher
- An npm account (for publishing)
- Basic knowledge of TypeScript and React
- API documentation for the provider you're integrating

---

## Project Setup

### Step 1: Create Your Project Directory

Provider plugin names must follow the pattern `qtap-plugin-<name>`. Choose a descriptive name.

```bash
mkdir qtap-plugin-myai
cd qtap-plugin-myai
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
npm install --save-dev esbuild typescript @types/react

# React (peer dependency for icon rendering)
npm install react
```

### Step 4: Configure package.json

Edit your `package.json`:

```json
{
  "name": "qtap-plugin-myai",
  "version": "1.0.0",
  "description": "MyAI provider integration for Quilltap",
  "main": "dist/index.js",
  "types": "dist/index.d.ts",
  "files": [
    "dist",
    "manifest.json",
    "README.md"
  ],
  "scripts": {
    "build": "node esbuild.config.mjs && npm run copy-manifest",
    "copy-manifest": "cp manifest.json dist/",
    "prepublishOnly": "npm run build"
  },
  "keywords": [
    "quilltap",
    "quilltap-plugin",
    "llm",
    "ai",
    "provider"
  ],
  "author": "Your Name <you@example.com>",
  "license": "MIT",
  "repository": {
    "type": "git",
    "url": "https://github.com/yourusername/qtap-plugin-myai"
  },
  "peerDependencies": {
    "react": ">=18.0.0"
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
    "moduleResolution": "node",
    "declaration": true,
    "declarationDir": "./dist",
    "outDir": "./dist",
    "strict": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "jsx": "react-jsx",
    "resolveJsonModule": true
  },
  "include": ["src/**/*"],
  "exclude": ["node_modules", "dist"]
}
```

> **Plugins bundled in this repo** (`plugins/dist/*`) have no `tsconfig.json`,
> `package.json` or build config of their own. `npm run build:plugins` type-checks all of
> them at once against `plugins/tsconfig.json` and bundles them in one esbuild call from
> the repository's root `node_modules`, failing on any type error. A plugin of your own,
> built outside this repo, keeps the configuration shown above.

### Step 6: Create Build Configuration

Create `esbuild.config.mjs`:

```javascript
import * as esbuild from 'esbuild';

await esbuild.build({
  entryPoints: ['src/index.ts'],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'cjs',  // CRITICAL: Must be 'cjs' or 'esm', NOT 'iife'
  outfile: 'dist/index.js',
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

console.log('Build complete: dist/index.js');
```

> **What Quilltap lends, and what you bundle**
>
> When a user installs your plugin from npm, Quilltap downloads your package's tarball only; it does not install your `dependencies`. So the build must bundle everything your code needs at run time, except the modules Quilltap lends to every plugin: `react`, `react-dom`, `react/jsx-runtime`, `react/jsx-dev-runtime` and (from Quilltap 4.17) `zod`, with its subpaths such as `zod/v4`. Mark exactly those as external. **Bundle `@quilltap/plugin-utils`**; it is not lent, and a plugin that marks it external fails to load with "Cannot find module '@quilltap/plugin-utils'". Imports from `@quilltap/plugin-types` are types and vanish at build (use `import type`). The lent `zod` is the host's Zod 4; if your plugin needs Zod 3, or must run on a Quilltap older than 4.17, leave `zod` out of `external` so it is bundled.

> **CRITICAL: Module Format**
>
> The `format` option **must** be `'cjs'` (CommonJS) or `'esm'` (ES Modules).
>
> **Do NOT use `format: 'iife'`** - this wraps your code in an Immediately Invoked Function Expression that doesn't export anything at the module level. Quilltap uses Node.js `require()` to load plugins, and IIFE-bundled code will appear as an empty object with no exports.
>
> If your plugin isn't loading correctly, check your build output - it should have `module.exports` or `exports` statements, not be wrapped in `(() => { ... })()`.

---

## Required Files

Your provider plugin needs these files:

```
qtap-plugin-myai/
├── package.json          # npm package configuration
├── manifest.json         # Quilltap plugin manifest (REQUIRED)
├── tsconfig.json         # TypeScript configuration
├── esbuild.config.mjs    # Build configuration
├── src/
│   ├── index.ts          # Plugin entry point (REQUIRED)
│   ├── provider.ts       # LLM provider implementation
│   ├── image-provider.ts # Image provider (if applicable)
│   └── icon.tsx          # Provider icon component
└── README.md             # Documentation
```

---

## Plugin Manifest

Create `manifest.json` - this tells Quilltap about your provider:

```json
{
  "$schema": "https://quilltap.io/schemas/plugin-manifest.json",
  "name": "qtap-plugin-myai",
  "title": "MyAI",
  "description": "Integration with MyAI for chat completions and image generation",
  "version": "1.0.0",
  "author": {
    "name": "Your Name",
    "email": "you@example.com",
    "url": "https://your-website.com"
  },
  "license": "MIT",
  "main": "dist/index.js",
  "compatibility": {
    "quilltapVersion": ">=1.7.0",
    "nodeVersion": ">=18.0.0"
  },
  "capabilities": ["LLM_PROVIDER"],
  "category": "PROVIDER",
  "typescript": true,
  "frontend": "REACT",
  "styling": "TAILWIND",
  "enabledByDefault": true,
  "status": "STABLE",
  "keywords": ["myai", "llm", "chat", "ai"],
  "providerConfig": {
    "providerName": "MYAI",
    "displayName": "MyAI",
    "description": "Chat completions and image generation via MyAI",
    "abbreviation": "MAI",
    "colors": {
      "bg": "bg-blue-100",
      "text": "text-blue-800",
      "icon": "text-blue-600"
    },
    "requiresApiKey": true,
    "requiresBaseUrl": false,
    "apiKeyLabel": "MyAI API Key",
    "capabilities": {
      "chat": true,
      "imageGeneration": false,
      "embeddings": false,
      "webSearch": false
    },
    "attachmentSupport": {
      "supported": true,
      "mimeTypes": ["image/jpeg", "image/png", "image/gif", "image/webp"],
      "description": "Images (JPEG, PNG, GIF, WebP)"
    }
  },
  "permissions": {
    "network": ["api.myai.com"],
    "userData": false,
    "database": false
  }
}
```

> **IMPORTANT: Provider Capability Types in TypeScript**
>
> The published `@quilltap/plugin-types` TypeScript package **only exports `LLM_PROVIDER`** as a plugin capability. However, the internal schema supports `IMAGE_PROVIDER` and `EMBEDDING_PROVIDER` capabilities.
>
> **For TypeScript plugin development:**
> - Always use `"LLM_PROVIDER"` in your manifest's `capabilities` array
> - Indicate image/embedding support via `providerConfig.capabilities.imageGeneration` and `providerConfig.capabilities.embeddings` fields
> - Implement the optional `createImageProvider()` and `createEmbeddingProvider()` methods in your plugin object (see [Image Generation Provider](#image-generation-provider-optional) and [Embedding Provider](#embedding-provider-optional) sections)
>
> Quilltap will automatically discover these capabilities at runtime based on which factory methods you implement, so you don't need separate capability declarations.

### Key Manifest Fields

| Field | Description |
|-------|-------------|
| `capabilities` | Must include `"LLM_PROVIDER"` |
| `providerConfig.providerName` | Unique identifier (uppercase, used in API key storage) |
| `providerConfig.requiresApiKey` | Whether users **must** provide an API key |
| `providerConfig.acceptsApiKey` | Optional. Whether users **may** provide one — it gates the Add-New-API-Key dropdown and the profile form's key field. Omitted, it follows `requiresApiKey`; set it only for an endpoint that spans authenticated and unauthenticated services, as `OPENAI_COMPATIBLE` does |
| `providerConfig.requiresBaseUrl` | For self-hosted/custom endpoints (e.g., Ollama) |
| `providerConfig.capabilities` | Which features your provider supports |
| `providerConfig.attachmentSupport` | File attachment capabilities |
| `permissions.network` | Domains your plugin will connect to |

---

## Implementing Your Provider

### Main Entry Point (src/index.ts)

```typescript
import type { LLMProviderPlugin } from '@quilltap/plugin-types';
import { MyAIProvider } from './provider';
import { MyAIIcon } from './icon';

export const plugin: LLMProviderPlugin = {
  // Required metadata
  metadata: {
    providerName: 'MYAI',
    displayName: 'MyAI',
    description: 'Chat completions via MyAI API',
    abbreviation: 'MAI',
    colors: {
      bg: 'bg-blue-100',
      text: 'text-blue-800',
      icon: 'text-blue-600',
    },
  },

  // Configuration requirements
  config: {
    requiresApiKey: true,
    requiresBaseUrl: false,
    apiKeyLabel: 'MyAI API Key',
  },

  // Provider capabilities
  capabilities: {
    chat: true,
    imageGeneration: false,
    embeddings: false,
    webSearch: false,
  },

  // Attachment support
  attachmentSupport: {
    supportsAttachments: true,
    supportedMimeTypes: ['image/jpeg', 'image/png', 'image/gif', 'image/webp'],
    description: 'Images (JPEG, PNG, GIF, WebP)',
    maxBase64Size: 20 * 1024 * 1024, // 20MB
  },

  // Factory method - creates the LLM provider instance
  createProvider: (baseUrl?: string) => {
    return new MyAIProvider(baseUrl);
  },

  // List available models (called when user opens model selector)
  getAvailableModels: async (apiKey: string, baseUrl?: string) => {
    try {
      const response = await fetch('https://api.myai.com/v1/models', {
        headers: { 'Authorization': `Bearer ${apiKey}` },
      });
      if (!response.ok) return [];
      const data = await response.json();
      return data.models.map((m: any) => m.id);
    } catch {
      return [];
    }
  },

  // Validate API key (called when user saves a new key)
  validateApiKey: async (apiKey: string, baseUrl?: string) => {
    try {
      const response = await fetch('https://api.myai.com/v1/models', {
        headers: { 'Authorization': `Bearer ${apiKey}` },
      });
      return response.ok;
    } catch {
      return false;
    }
  },

  // Static model info (no API call needed)
  getModelInfo: () => [
    {
      id: 'myai-large',
      name: 'MyAI Large',
      contextWindow: 128000,
      maxOutputTokens: 4096,
      supportsImages: true,
      supportsTools: true,
      // Two separate facts. `supportsThinking` is a capability;
      // `thinksByDefault` says the model reasons even when the profile never
      // asked it to, which is what tells the host to skip the `[Name]` prefill.
      supportsThinking: true,
      thinksByDefault: false,
      pricing: { input: 5.0, output: 15.0 }, // per 1M tokens
    },
    {
      id: 'myai-small',
      name: 'MyAI Small',
      contextWindow: 32000,
      maxOutputTokens: 2048,
      supportsImages: false,
      supportsTools: true,
      pricing: { input: 0.5, output: 1.5 },
    },
  ],

  // Optional (plugin-types 2.13+): the provider's live, detailed catalog.
  // Connection-profile Auto-Configure reads it first, with the profile's own
  // key and base URL, and treats every stated field as authoritative for this
  // provider's route — so leave a field undefined unless the provider itself
  // says it. Throw on an auth or network failure; the host caches the result.
  getModelCatalog: async (apiKey, baseUrl) => {
    const res = await fetch(`${baseUrl ?? 'https://api.myai.example'}/v1/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) throw new Error(`MyAI models request failed: ${res.status}`);
    const { data } = await res.json();
    return data.map((m: { id: string; context_length?: number; tools?: boolean }) => ({
      id: m.id,
      name: m.id,
      contextWindow: m.context_length,
      supportsTools: m.tools,
    }));
  },

  // Provider icon (SVG data - no React required)
  icon: {
    viewBox: '0 0 24 24',
    paths: [{ d: 'M12 2L2 7l10 5 10-5-10-5z', fill: 'currentColor' }],
  },

  // Optional: Tool format (default is 'openai')
  toolFormat: 'openai',

  // Optional: Characters per token for estimation
  charsPerToken: 4,

  // Optional: Recommended cheap models for background tasks
  cheapModels: {
    defaultModel: 'myai-small',
    recommendedModels: ['myai-small'],
  },

  // Optional: Default context window when model is unknown
  defaultContextWindow: 32000,

  // Optional: Message format support for multi-character chats
  messageFormat: {
    supportsNameField: true,
    supportedRoles: ['user', 'assistant'],
    maxNameLength: 64,
  },
};

export default plugin;
```

### LLM Provider Implementation (src/provider.ts)

Your provider must implement the `LLMProvider` interface:

```typescript
import type {
  LLMProvider,
  ChatMessage,
  ChatCompletionOptions,
  ChatCompletionResult,
  StreamCallback
} from '@quilltap/plugin-types';
import { createPluginLogger } from '@quilltap/plugin-utils';

const logger = createPluginLogger('qtap-plugin-myai');

export class MyAIProvider implements LLMProvider {
  private baseUrl: string;

  constructor(baseUrl?: string) {
    this.baseUrl = baseUrl || 'https://api.myai.com';
  }

  async chatCompletion(
    messages: ChatMessage[],
    options: ChatCompletionOptions
  ): Promise<ChatCompletionResult> {
    const { apiKey, model, maxTokens, temperature, tools } = options;

    logger.debug('Starting chat completion', { model, messageCount: messages.length });

    const response = await fetch(`${this.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: this.formatMessages(messages),
        max_tokens: maxTokens,
        temperature,
        tools: tools?.length ? tools : undefined,
      }),
    });

    if (!response.ok) {
      const error = await response.text();
      logger.error('Chat completion failed', { status: response.status, error });
      throw new Error(`MyAI API error: ${response.status} - ${error}`);
    }

    const data = await response.json();
    const choice = data.choices[0];

    return {
      content: choice.message.content || '',
      toolCalls: choice.message.tool_calls,
      finishReason: choice.finish_reason,
      usage: {
        promptTokens: data.usage?.prompt_tokens,
        completionTokens: data.usage?.completion_tokens,
        totalTokens: data.usage?.total_tokens,
      },
    };
  }

  async streamChatCompletion(
    messages: ChatMessage[],
    options: ChatCompletionOptions,
    onChunk: StreamCallback
  ): Promise<void> {
    const { apiKey, model, maxTokens, temperature } = options;

    const response = await fetch(`${this.baseUrl}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: this.formatMessages(messages),
        max_tokens: maxTokens,
        temperature,
        stream: true,
      }),
    });

    if (!response.ok) {
      throw new Error(`MyAI API error: ${response.status}`);
    }

    const reader = response.body?.getReader();
    if (!reader) throw new Error('No response body');

    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (line.startsWith('data: ')) {
          const data = line.slice(6);
          if (data === '[DONE]') return;

          try {
            const parsed = JSON.parse(data);
            const delta = parsed.choices[0]?.delta?.content;
            if (delta) {
              onChunk({ content: delta });
            }
          } catch {
            // Skip invalid JSON
          }
        }
      }
    }
  }

  private formatMessages(messages: ChatMessage[]): any[] {
    return messages.map(msg => ({
      role: msg.role,
      content: msg.content,
      name: msg.name,
      // Handle image attachments if your provider supports them
      ...(msg.images?.length && {
        content: [
          { type: 'text', text: msg.content },
          ...msg.images.map(img => ({
            type: 'image_url',
            image_url: { url: img.url || `data:${img.mimeType};base64,${img.base64}` }
          }))
        ]
      })
    }));
  }
}
```

### The attachment contract (read this before declaring `supportsAttachments`)

`attachmentSupport` in your manifest is a **promise the host relies on**, and
breaking it fails silently in the worst possible way. Bug 91 was exactly this:
a plugin declared one thing, did another, and models spent months writing
confident descriptions of images they had never received.

The host asks two separate questions before an image reaches you:

1. **Can the model read pictures?** — the connection profile's
   `supportsImageUpload` flag, set by the operator.
2. **Can your plugin put one on the wire?** — your manifest's
   `attachmentSupport`, read through `providerCanTransportImages`
   (`lib/llm/image-transport.ts`).

If **either** answer is no, the host substitutes a written description and your
plugin never sees the bytes. So:

- **If you serialise image attachments**, declare `supportsAttachments: true`
  with the image MIME types you accept — and actually emit them in every code
  path that builds a request, streaming and non-streaming alike.
- **If you do not**, declare `supportsAttachments: false`. This is a perfectly
  respectable answer: the host will describe images in text for you and your
  users keep working. What you must not do is declare `true` and then drop
  them.
- **Report honestly in `attachmentResults`.** `sent` is what went on the wire;
  `failed` carries an error string per attachment, which the Salon shows the
  user as a warning toast. Do not report success for bytes you discarded.
- **`false` is only respectable while it is true.** The opposite failure is
  just as silent and harder to notice, because nothing errors and the user
  merely gets a worse answer: bug 97 was OpenRouter declaring `false` for two
  releases after its provider learned to serialise `image_url` parts, so every
  OpenRouter vision profile was routed to the describe-fallback and the
  describer guard refused OpenRouter in the same sentence that recommended it.
  When you teach a provider to send images, the declaration is part of that
  change, not a follow-up.
- **The declaration the host reads is the one in your plugin module**
  (`index.ts`'s exported `attachmentSupport`), not the `providerConfig`
  block in `manifest.json`. `provider-registry` hands the module's object
  straight to `providerCanTransportImages`; OpenRouter's manifest was correct
  throughout bug 97 and it changed nothing. If both exist, keep both honest,
  but fix the module first.
- **Keep the MIME list in one place.** Export it from the file that does the
  serialising and import it into the declaration —
  `plugins/dist/qtap-plugin-openrouter` does this — so "what we send" and "what
  we claim to send" cannot drift. A comment tying the two together (NanoGPT's
  `NANOGPT_SUPPORTED_IMAGE_MIME_TYPES`) is the weaker second-best.
  `__tests__/unit/lib/llm/image-transport.test.ts` holds every bundled
  plugin's built declaration against the client-safe mirror in
  `lib/llm/attachment-support.ts`; add your provider to that mirror and the
  test covers you too.

**Do not keep your own list of which models have vision** if your provider is a
router fronting many upstreams. It goes stale, and the host has already made
that decision — an attachment reaching you means the operator asserted the
model reads images. `plugins/dist/qtap-plugin-nanogpt/provider.ts` is the
worked example.

### Provider Icon (src/icon.tsx)

```tsx
import React from 'react';

interface IconProps {
  className?: string;
}

export function MyAIIcon({ className }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      {/* Your SVG path here */}
      <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" />
    </svg>
  );
}
```

---

## Image Generation Provider (Optional)

If your provider supports image generation, set `providerConfig.capabilities.imageGeneration` to `true` and implement the factory method below. Do **not** add `IMAGE_PROVIDER` to the manifest `capabilities` array (see the note in [Plugin Manifest](#plugin-manifest) section):

```typescript
// In src/index.ts, add to plugin object:
createImageProvider: (baseUrl?: string) => {
  return new MyAIImageProvider(baseUrl);
},

getImageProviderConstraints: () => ({
  // Basic constraints
  maxPromptBytes: 4000,
  promptConstraintWarning: 'Prompts limited to 4000 bytes',
  maxImagesPerRequest: 4,
  supportedSizes: ['1024x1024', '512x512', '256x256'],
  supportedStyles: ['vivid', 'natural'],

  // Optional: Prompting guidance for the chat LLM
  // This text is included in the image generation tool description
  // to help the LLM write better prompts for your provider
  promptingGuidance: `For best results with MyAI:
- Start with the subject, then describe style and mood
- Include lighting and color palette details
- Avoid negative phrasing; use positive descriptions instead`,

  // Optional: Style/LoRA information with trigger phrases
  // When a style is selected, the trigger phrase is automatically
  // incorporated into the final image prompt
  styleInfo: {
    'vivid': {
      name: 'Vivid',
      loraId: 'vivid-v1',
      description: 'Dramatic, hyper-real images with vibrant colors',
      triggerPhrase: null, // No trigger phrase needed
    },
    'anime': {
      name: 'Anime Style',
      loraId: 'anime-lora-v2',
      description: 'Japanese anime-inspired artwork',
      triggerPhrase: 'anime style illustration of', // Required for this style
    },
  },
}),
```

```typescript
// src/image-provider.ts
import type { ImageGenProvider, ImageGenerationParams, ImageGenerationResult } from '@quilltap/plugin-types';

export class MyAIImageProvider implements ImageGenProvider {
  provider = 'MYAI';
  supportedModels = ['myai-image-v1'];

  async generateImage(
    params: ImageGenerationParams,
    apiKey: string
  ): Promise<ImageGenerationResult> {
    const response = await fetch('https://api.myai.com/v1/images/generate', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        prompt: params.prompt,
        negative_prompt: params.negativePrompt,
        size: params.size || '1024x1024',
        n: params.count || 1,
      }),
    });

    if (!response.ok) {
      throw new Error(`Image generation failed: ${response.status}`);
    }

    const data = await response.json();

    return {
      images: data.data.map((img: any) => ({
        url: img.url,
        revisedPrompt: img.revised_prompt,
      })),
      raw: data,
    };
  }

  async validateApiKey(apiKey: string): Promise<boolean> {
    // Reuse the main provider's validation
    return true;
  }

  async getAvailableModels(apiKey: string): Promise<string[]> {
    return this.supportedModels;
  }
}
```

### Content refusals: throw `ModerationRejectionError`

When a provider declines a request on content-moderation grounds — a safety
filter, a content policy, a "sensitive content" stop — the host's Concierge
retries it once on the user's uncensored profile. It must **never** do that for
a rate limit, an auth failure or a malformed request, so it needs to be told
which is which. An image or chat provider that can tell a moderation rejection
from any other failure **must** throw `ModerationRejectionError` from
`@quilltap/plugin-types` (2.8.0+), or any error carrying
`code: 'MODERATION_REJECTED'`:

```typescript
import { ModerationRejectionError } from '@quilltap/plugin-types';

if (data.blocked) {
  // (message, httpStatus?, providerReason?, pluginName?)
  throw new ModerationRejectionError('MyAI declined this image', 400, data.blockReason, 'qtap-plugin-myai');
}
```

- The host detects it by the **`code` string, never `instanceof`**. Plugins
  bundle their own copy of `@quilltap/plugin-types`, so the class you throw is
  not the class the host has; a check by class would always fail.
- Map only what you can recognise. Everything else — rate limits, auth, network,
  bad parameters — must propagate exactly as the SDK threw it.
- `providerReason` is the provider's own word for it (`IMAGE_SAFETY`,
  `moderation_blocked`, `1301`); it is shown to the user in the route trail.
- A text provider that refuses by *returning* rather than throwing should carry
  the real finish reason (`content_filter`, `refusal`, `SAFETY`, …) on the final
  stream chunk's raw response, under `choices[0].finish_reason`,
  `candidates[0].finishReason` or `stop_reason` — the host's
  `extractFinishReason` reads those, and a hardcoded `'stop'` hides the refusal.
- If you do not throw the typed error, the host still falls back to reading a
  known provider code (`error.code` / `error.error.code`) and a narrow set of
  refusal phrases in the message (`classifyRefusal` in
  `lib/services/dangerous-content/refusal.ts`). A generic "400 Bad Request" is
  never read as a refusal.

---

## Embedding Provider (Optional)

If your provider supports text embeddings, set `providerConfig.capabilities.embeddings` to `true` and implement an embedding provider. Do **not** add `EMBEDDING_PROVIDER` to the manifest `capabilities` array (see the note in [Plugin Manifest](#plugin-manifest) section).

### Embedding Provider Interface

There are two types of embedding providers:

1. **API-based providers** (EmbeddingProvider): OpenAI, OpenRouter, Ollama - require API calls
2. **Local providers** (LocalEmbeddingProvider): Built-in TF-IDF - work entirely offline

Most providers will implement `EmbeddingProvider`:

```typescript
// In manifest.json providerConfig.capabilities:
"capabilities": {
  "chat": true,
  "imageGeneration": false,
  "embeddings": true,
  "webSearch": false
}
```

### Implementation

```typescript
// src/embedding-provider.ts
import type { EmbeddingProvider, EmbeddingResult, EmbeddingOptions } from '@quilltap/plugin-types';
import { createPluginLogger } from '@quilltap/plugin-utils';

const logger = createPluginLogger('qtap-plugin-myai');

export class MyAIEmbeddingProvider implements EmbeddingProvider {
  private baseUrl: string;

  constructor(baseUrl?: string) {
    this.baseUrl = baseUrl || 'https://api.myai.com';
  }

  /**
   * Generate an embedding for the given text
   *
   * @param text The text to embed
   * @param model The model to use (e.g., 'text-embedding-3-small')
   * @param apiKey The API key for authentication
   * @param options Optional configuration (dimensions)
   * @returns The embedding result
   */
  async generateEmbedding(
    text: string,
    model: string,
    apiKey: string,
    options?: EmbeddingOptions
  ): Promise<EmbeddingResult> {
    logger.debug('Generating embedding', { model, textLength: text.length });

    const response = await fetch(`${this.baseUrl}/v1/embeddings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        input: text,
        dimensions: options?.dimensions,
      }),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(`Embedding failed: ${error.error?.message || response.statusText}`);
    }

    const data = await response.json();
    const embedding = data.data[0].embedding;

    return {
      embedding,
      model,
      dimensions: embedding.length,
      usage: data.usage ? {
        promptTokens: data.usage.prompt_tokens,
        totalTokens: data.usage.total_tokens,
      } : undefined,
    };
  }

  /**
   * Generate embeddings for multiple texts in a batch (optional)
   */
  async generateBatchEmbeddings(
    texts: string[],
    model: string,
    apiKey: string,
    options?: EmbeddingOptions
  ): Promise<EmbeddingResult[]> {
    // Can batch in single request if provider supports it
    const response = await fetch(`${this.baseUrl}/v1/embeddings`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        input: texts,
        dimensions: options?.dimensions,
      }),
    });

    if (!response.ok) {
      throw new Error(`Batch embedding failed: ${response.statusText}`);
    }

    const data = await response.json();
    return data.data.map((item: any) => ({
      embedding: item.embedding,
      model,
      dimensions: item.embedding.length,
    }));
  }

  /**
   * Get available embedding models (optional)
   */
  async getAvailableModels(apiKey: string): Promise<string[]> {
    // Return list of embedding models
    return ['myai-embed-small', 'myai-embed-large'];
  }
}
```

### Adding to Plugin Entry Point

```typescript
// In src/index.ts, add to plugin object:
import { MyAIEmbeddingProvider } from './embedding-provider';

export const plugin: LLMProviderPlugin = {
  // ... other fields ...

  // Factory method for embedding provider
  createEmbeddingProvider: (baseUrl?: string) => {
    return new MyAIEmbeddingProvider(baseUrl);
  },

  // Static embedding model info (optional)
  getEmbeddingModels: () => [
    {
      id: 'myai-embed-small',
      name: 'MyAI Embed Small',
      dimensions: 768,
      description: 'Fast embedding model for general use',
    },
    {
      id: 'myai-embed-large',
      name: 'MyAI Embed Large',
      dimensions: 1536,
      description: 'High-quality embedding model for demanding applications',
    },
  ],
};
```

### Local Embedding Providers

For offline/local embedding providers (like TF-IDF), implement `LocalEmbeddingProvider`:

```typescript
import type { LocalEmbeddingProvider, EmbeddingResult, LocalEmbeddingProviderState } from '@quilltap/plugin-types';

export class MyLocalEmbeddingProvider implements LocalEmbeddingProvider {
  private vocabulary: Map<string, number> = new Map();
  private idf: number[] = [];

  // No API key required for local providers
  generateEmbedding(text: string): EmbeddingResult {
    if (!this.isFitted()) {
      throw new Error('Provider must be fitted before generating embeddings');
    }
    // Generate embedding using local algorithm
    const embedding = this.vectorize(text);
    return { embedding, model: 'local-embed', dimensions: embedding.length };
  }

  generateBatchEmbeddings(texts: string[]): EmbeddingResult[] {
    return texts.map(text => this.generateEmbedding(text));
  }

  // Fit on corpus of documents
  fitCorpus(documents: string[]): void {
    // Build vocabulary, compute IDF weights, etc.
  }

  isFitted(): boolean {
    return this.vocabulary.size > 0;
  }

  // For persistence
  loadState(state: LocalEmbeddingProviderState): void {
    this.vocabulary = new Map(state.vocabulary);
    this.idf = state.idf;
  }

  getState(): LocalEmbeddingProviderState | null {
    if (!this.isFitted()) return null;
    return {
      vocabulary: Array.from(this.vocabulary.entries()),
      idf: this.idf,
      avgDocLength: 0,
      vocabularySize: this.vocabulary.size,
      includeBigrams: false,
      fittedAt: new Date().toISOString(),
    };
  }

  getVocabularySize(): number {
    return this.vocabulary.size;
  }

  getDimensions(): number {
    return this.vocabulary.size;
  }
}
```

### Using Type Guards

Quilltap provides a type guard to distinguish between API and local providers:

```typescript
import { isLocalEmbeddingProvider } from '@quilltap/plugin-types';

const provider = createEmbeddingProvider('MYAI');

if (isLocalEmbeddingProvider(provider)) {
  // Local provider - load state from database, then generate
  provider.loadState(savedState);
  const result = provider.generateEmbedding(text);
} else {
  // API provider - needs apiKey parameter
  const result = await provider.generateEmbedding(text, model, apiKey, options);
}
```

---

## Model Management (Optional)

Some providers are not a fixed catalogue but a server on the user's own machine that keeps a collection of models and can change it: download a model, load it into memory, unload it, delete it. If your provider's server can do that over its API, set `modelManagement` on your plugin. Quilltap then shows a **Manage Models** button in the connection-profile editor for your provider. It opens a window that lists the server's models with their status and offers the actions each one allows.

Leave it out for a hosted provider, or for any server whose models are fixed. Requires `@quilltap/plugin-types` 2.16.0 or later. An older Quilltap ignores the field, so a plugin that sets it still loads there.

### The interface

```typescript
import type { ProviderModelManager, ModelServerState } from '@quilltap/plugin-types';

export interface ProviderModelManager {
  describe(apiKey: string, baseUrl?: string): Promise<ModelServerState>;
  load(apiKey: string, baseUrl: string | undefined, model: string): Promise<void>;
  unload(apiKey: string, baseUrl: string | undefined, model: string): Promise<void>;
  download(apiKey: string, baseUrl: string | undefined, model: string): Promise<void>;
  remove(apiKey: string, baseUrl: string | undefined, model: string): Promise<void>;
}
```

Every method gets the API key of the profile the window was opened from (`''` when it has none) and its base URL. Quilltap rewrites a `localhost` base URL for Docker before it calls you, as it does for chat.

### What `describe` returns

```typescript
const state: ModelServerState = {
  manageable: true,
  maxLoaded: 4,        // how many models the server keeps in memory; 0 = no limit
  autoload: true,      // the server loads a model itself when a request names it
  models: [
    {
      id: 'vendor/model:Q4_K_M',  // what a profile's Model field holds
      status: 'downloading',
      canRemove: true,
      contextLength: 32768,
      download: { doneBytes: 8_556_809, totalBytes: 291_543_744 },
    },
  ],
};
```

| `status` | Meaning | What Quilltap offers |
|---|---|---|
| `downloading` | Being fetched | **Pause** (calls `unload`) and a progress bar |
| `incomplete` | A paused or interrupted download | **Resume** (calls `download` with the same id), **Delete** |
| `unloaded` | On disk, not in memory | **Load**, **Use in Profile**, **Delete** |
| `loading` | On its way into memory | **Use in Profile** |
| `loaded` | In memory and ready | **Unload**, **Use in Profile**, **Delete** |
| `sleeping` | Loaded but idle | The same as `loaded` |
| `unknown` | Anything you cannot place | **Use in Profile**, **Delete** |

**Delete** is offered only where `canRemove` is true.

### Rules worth knowing

- **`describe` is polled.** Quilltap calls it when the window opens and then every second or two while anything is downloading or loading. Keep it well under a second in the common case.
- **`download` must not wait for the download.** Resolve as soon as the server has accepted the request. The download runs on the server; report its progress through `describe`. Set `download` on a model only when you know both byte counts, and Quilltap shows a moving bar without figures otherwise.
- **Validate the name in `download`.** `model` is whatever the user typed. Throw an `Error` that says what form the name must take.
- **A server that cannot manage models is not an error.** If your plugin supports management but this particular server does not (it was started in a fixed, single-model mode, say), return `{ manageable: false, reason: '…', models: [] }` from `describe`. Put the remedy in `reason`; the user sees it as written.
- **Throw sentences, not status codes.** An error from any method is shown to the user as its `message`. "No server answered at http://localhost:9931" is useful; "fetch failed" is not.
- **Implement all five methods.** If your server cannot do one of them, throw a clear `Error` from it, and report `canRemove: false` for models it cannot delete.

### Adding it to the plugin

```typescript
import type { TextProviderPlugin } from '@quilltap/plugin-types';
import { modelManagement } from './model-management';

export const plugin: TextProviderPlugin = {
  metadata,
  config,
  capabilities,
  // …
  modelManagement,
};
```

`qtap-plugin-llamacpp` (`model-management.ts`) is the reference implementation: a `llama-server` in router mode, with download progress read from the server's event stream.

---

## Tool Formatting (If Not OpenAI-Compatible)

If your provider uses a different tool format than OpenAI, implement `formatTools` and `parseToolCalls`:

```typescript
import { convertToAnthropicFormat, parseAnthropicToolCalls } from '@quilltap/plugin-utils';

// In plugin object:
toolFormat: 'anthropic', // or 'google', or custom

formatTools: (tools, options) => {
  // Convert from OpenAI format to your provider's format
  return convertToAnthropicFormat(tools);
},

parseToolCalls: (response) => {
  // Extract tool calls from your provider's response format
  return parseAnthropicToolCalls(response);
},
```

---

## Building Your Plugin

```bash
npm run build
```

Verify the output:

- `dist/index.js` should exist and contain `module.exports` or `exports`
- `dist/manifest.json` should be copied

Check the build output is NOT wrapped in an IIFE:

```bash
head -5 dist/index.js
```

Good output:

```javascript
"use strict";
var __defProp = Object.defineProperty;
// ... more CommonJS code
module.exports = ...
```

Bad output (IIFE - will not work):

```javascript
"use strict";
(() => {
  // ... code wrapped in function
})();
```

---

## Testing Your Provider

### Local Testing

Quilltap loads plugins you are developing from the `plugins/dev/` folder in its data directory. It is the only plugin folder where symlinks are followed, so link your project folder (the one holding `manifest.json`) into it. The link's name must start with `qtap-plugin-` (`@scope--qtap-plugin-…` for a scoped package).

A plugin built against `@quilltap/plugin-sdk` (plugin contract 1) can use the CLI's kit for this step instead: `quilltap plugins validate .` checks it the way Quilltap will load it, and `quilltap plugins link . --instance <name>` validates, makes the link and reloads a running server's plugins (`quilltap plugins create` starts a new contract-1 plugin; see `packages/quilltap/README.md`, Plugin Development). `link` refuses a plugin built against `@quilltap/plugin-types` and `@quilltap/plugin-utils`, as this guide's is, because it is not stamped with a contract; link that one by hand as below.

1. Build the plugin, then link it into the data directory's `plugins/dev/` folder:

   ```bash
   # macOS. On Linux the data directory is ~/.quilltap; on Windows it is
   # %APPDATA%\Quilltap (use `mklink /D` there). With --data-dir,
   # QUILLTAP_DATA_DIR or a named instance, use that directory instead.
   mkdir -p ~/Library/Application\ Support/Quilltap/plugins/dev
   ln -s /path/to/qtap-plugin-myai ~/Library/Application\ Support/Quilltap/plugins/dev/qtap-plugin-myai
   ```

   Link the project folder, not `dist/`: the manifest at its top names `dist/index.js` as `main`.

   In Docker, a link to a folder on the host does not resolve inside the container; copy the project folder into `plugins/dev/` in the mounted data directory instead.

2. Restart Quilltap. After each rebuild, restart again to load the new code.

3. Go to Settings > Plugins and verify your plugin appears, marked **Development**. Turn it on there unless the manifest sets `"enabledByDefault": true`.

4. Add an API key in Settings > API Keys

5. Create a connection profile using your provider

6. Test chat functionality

### Verify Provider Registration

Check the logs for:

```
Provider registered { name: 'MYAI', displayName: 'MyAI' }
```

If you see:

```
Provider plugin module does not export a valid plugin object { exports: [] }
```

Your build configuration is wrong - check that `format: 'cjs'` is set.

---

## Publishing to npm

### Prepare for Publishing

1. Update version in `package.json`
2. Ensure `manifest.json` version matches
3. Build: `npm run build`
4. Test locally one more time

### Publish

```bash
# Login to npm (first time only)
npm login

# Publish
npm publish
```

For scoped packages:

```bash
npm publish --access public
```

### After Publishing

Users can install your plugin via Quilltap's UI:

1. Go to Settings > Plugins
2. Search for your plugin name
3. Click Install

---

## Complete Example

See these plugins as reference implementations:

**Built-in plugins:**

- **OpenAI** (`plugins/dist/qtap-plugin-openai`): Full-featured with chat, images, tools
- **Anthropic** (`plugins/dist/qtap-plugin-anthropic`): Custom tool format, PDF support
- **Ollama** (`plugins/dist/qtap-plugin-ollama`): Self-hosted, requires base URL

**Third-party example:**

- **Gab AI** (`@quilltap/qtap-plugin-gab-ai` on npm): Community-published provider plugin

---

## Troubleshooting

### Plugin Not Loading

1. **Check build format**: Ensure `format: 'cjs'` in esbuild config
2. **Check exports**: Your `dist/index.js` must export `plugin` object
3. **Check manifest**: Validate against schema, ensure `main` points to correct file
4. **Check logs**: Look for errors in Quilltap's `logs/combined.log`

### Provider Not Appearing in API Key Dropdown

1. Ensure `capabilities` includes `"LLM_PROVIDER"`
2. Ensure `providerConfig.requiresApiKey` is `true`
3. Restart Quilltap after installation
4. Check that the plugin is enabled in Settings > Plugins

### API Key Validation Failing

1. Check your `validateApiKey` implementation
2. Verify the API endpoint is correct
3. Check network permissions in manifest

### Tool Calls Not Working

1. Verify `toolFormat` matches your provider's expectations
2. Implement `formatTools` and `parseToolCalls` if not OpenAI-compatible
3. Check that models support tools (`supportsTools: true` in model info)

---

## API Reference

### LLMProviderPlugin Interface

```typescript
interface LLMProviderPlugin {
  // Required
  metadata: ProviderMetadata;
  config: ProviderConfigRequirements;
  capabilities: ProviderCapabilities;
  attachmentSupport: AttachmentSupport;
  createProvider(baseUrl?: string): LLMProvider;
  getAvailableModels(apiKey: string, baseUrl?: string): Promise<string[]>;
  validateApiKey(apiKey: string, baseUrl?: string): Promise<boolean>;

  // Icon (recommended - no React required)
  icon?: PluginIconData;
  // Deprecated: use icon instead
  renderIcon?(props: { className?: string }): React.ReactNode;

  // Optional factories
  createImageProvider?(baseUrl?: string): ImageGenProvider;
  createEmbeddingProvider?(baseUrl?: string): EmbeddingProvider | LocalEmbeddingProvider;

  // Optional info methods
  getModelInfo?(): ModelInfo[];
  getModelCatalog?(apiKey: string, baseUrl?: string): Promise<ModelInfo[]>;
  getEmbeddingModels?(): EmbeddingModelInfo[];
  getImageGenerationModels?(): ImageGenerationModelInfo[];
  getImageProviderConstraints?(): ImageProviderConstraints;

  // Optional tool handling
  formatTools?(tools: any, options?: ToolFormatOptions): any;
  parseToolCalls?(response: any): ToolCallRequest[];

  // Optional runtime config
  messageFormat?: MessageFormatSupport;
  charsPerToken?: number;
  toolFormat?: 'openai' | 'anthropic' | 'google';
  cheapModels?: CheapModelConfig;
  defaultContextWindow?: number;
  thinkingTurnRule?: ThinkingTurnRule;
}
```

See `@quilltap/plugin-types` for complete type definitions.

### Declaring how thinking is switched on

If your provider has a profile option that turns reasoning on or off, declare
`thinkingTurnRule` so the host can tell whether a given profile will run a
thinking turn:

```typescript
thinkingTurnRule: {
  optionKey: 'thinking',            // a field key from getProviderOptionsSchema()
  enabledValues: ['enabled'],
  disabledValues: ['disabled'],
},
```

It matters because a thinking turn changes what a request may look like. Quilltap
anchors a multi-character reply either by appending an assistant message
containing `[Character Name]` or by appending a prose instruction to the system
prompt, and the prefill route goes badly wrong on a reasoning model: DeepSeek
rejects the request outright (it wants the `reasoning_content` that produced the
assistant turn, which a synthetic prefill has none of), and Ollama's chat
template never opens the reasoning block behind a prefilled turn, so the
reasoning is lost entirely. A profile Quilltap knows to be thinking gets the
prose anchor by default; the user may still tick the box back on.

The rule is declarative rather than a predicate function because the
connection-profile editor runs in the browser and needs the same answer, so the
rule has to cross the wire. It answers only the explicit half — "has this
profile switched thinking on or off?". When the profile says nothing, the host
falls back to the selected model's `thinksByDefault` flag (see below). Omit the
rule entirely and only the model flag speaks.
