# Image Generation - Complete Documentation

Complete guide to using and developing with image generation features in Quilltap.

---

## 📖 Quick Navigation

- **[For Users](#for-users)** - Getting started and using image generation
- **[For Developers](#for-developers)** - API reference and integration
- **[Feature Architecture](#feature-architecture)** - How it works internally
- **[Troubleshooting](#troubleshooting)** - Solutions to common issues

---

## For Users

### Quick Start (5 Minutes)

#### Step 1: Choose Your Provider

Pick one of these image generation services:

- **OpenAI (DALL-E)** - Best for photorealism and detail
  - Sign up: https://platform.openai.com/signup
  - Get API key: https://platform.openai.com/api-keys

- **Google Gemini** - The Gemini image models
  - Get an API key: https://aistudio.google.com

- **Grok (xAI)** - Best for creative and experimental
  - Sign up: https://console.x.ai
  - Get API key from dashboard

#### Step 2: Add Your API Key

1. Go to **Settings** → **API Keys**
2. Click **New API Key**
3. Select your provider
4. Paste the key you got from step 1
5. Give it a label (e.g., "My OpenAI Key")
6. Click **Save**

#### Step 3: Create an Image Profile

1. Go to **Settings** → **Image Generation Profiles**
2. Click **New Profile**
3. Fill in the form:
   - **Name**: "DALL-E 3" or something descriptive
   - **Provider**: Select your provider
   - **API Key**: Select the key you just added
   - Click **Validate** (shows ✓ if valid)
   - **Model**: Select from dropdown
   - **Parameters**: Keep defaults or adjust if desired
   - Check "Set as default profile" if you want
4. Click **Create Profile**

#### Step 4: Use in Your Chat

1. Open a chat (or create a new one)
2. In chat settings, select your image profile
3. Type: "Generate an image of a sunset"
4. The AI will create the image for you! 🎨

**Done! You're ready to use image generation.**

---

### Supported Providers

| Provider | Best For | Models | Key Parameters |
|----------|----------|--------|---|
| **OpenAI** | Photo-realistic, detailed | gpt-image-2.5-sunburst, gpt-image-2.5-flare, gpt-image-2, gpt-image-1.5, gpt-image-1, gpt-image-1-mini, dall-e-3, dall-e-2 | Quality, Size, Background, Output Format, Compression, Moderation (Style: DALL-E 3 only) |
| **Google Gemini** | Natural, diverse | gemini-2.5-flash-image, gemini-3-pro-image-preview | Aspect Ratio |
| **Grok (xAI)** | Creative, experimental | grok-imagine-image, grok-imagine-image-pro | Aspect Ratio |

---

### Provider Configuration Details

#### OpenAI (GPT Image / DALL-E)

**Supported Models**:
- `gpt-image-2.5-sunburst` - Premium tier: highest quality, best at precise editing
- `gpt-image-2.5-flare` - Speed tier: GPT Image 2 quality at roughly half the latency, and cheaper
- `gpt-image-2` - Previous flagship
- `gpt-image-1.5`, `gpt-image-1`, `gpt-image-1-mini` - Earlier GPT Image generations
- `dall-e-3` - Legacy; high quality, follows prompts closely
- `dall-e-2` - Legacy; faster, earlier generation

Dated snapshots (`gpt-image-2.5-flare-2026-09-08`, `gpt-image-2-2026-04-21`, …) resolve to their
family's capabilities by longest-prefix match, so they need no separate entry.

> DALL-E 2 and DALL-E 3 are deprecated and stop being supported on 2026-05-12.

**Parameters**:

| Parameter | Options | Applies to | Effect |
|-----------|---------|-----------|--------|
| **Quality** | auto, low, medium, high | GPT Image | Effort spent on the image; higher costs more and takes longer |
| **Quality** | + xhigh, max | GPT Image 2.5 only | The two premium tiers |
| **Quality** | standard, hd | DALL-E | HD (DALL-E 3 only) produces finer details |
| **Style** | vivid, natural | DALL-E 3 only | Vivid is dramatic and hyper-real; Natural is realistic |
| **Size** | 1024x1024, 1536x1024, 1024x1536, auto | GPT Image | The standard three plus automatic sizing |
| **Size** | any `WIDTHxHEIGHT` | GPT Image 2 and 2.5 | See *Arbitrary resolutions* below |
| **Size** | 1024x1024, 1792x1024, 1024x1792 | DALL-E 3 | |
| **Size** | 256x256, 512x512, 1024x1024 | DALL-E 2 | |
| **Background** | auto, opaque, transparent | GPT Image | Transparent requires a `png` or `webp` output format |
| **Output Format** | png, jpeg, webp | GPT Image | Also sets the `mimeType` on the returned image |
| **Output Compression** | 0-100 | GPT Image, webp/jpeg only | Dropped for png, which does not take it |
| **Moderation** | auto, low | GPT Image | OpenAI's own content filter; `low` is less restrictive, not off |

**Arbitrary resolutions** (`gpt-image-2`, `gpt-image-2.5-*`): both edges must be divisible by 16,
the aspect ratio must fall between 1:3 and 3:1, no edge may exceed 3840px, and the total must stay
within the 3840x2160 pixel budget. Anything above 2560x1440 is experimental. OpenAI may apply
tighter per-model limits on top of these, so a size clearing them all is forwarded, not guaranteed.

**Where this lives**: the per-family capability table is
[`plugins/dist/qtap-plugin-openai/image-models.ts`](../../plugins/dist/qtap-plugin-openai/image-models.ts).
The wire logic (`image-provider.ts`), the host's model/orientation declarations, and the
profile-editor schema (`image-options-schema.ts`, served through
`getImageProviderOptionsSchema`) all read from it — none of them restates a model's limits.

A parameter the selected model does not accept is dropped with a warning rather than forwarded,
because the Images API rejects the entire request over one unknown enum. An unusable size is the
exception: it falls back to `1024x1024`, since the request needs some dimensions.

**Storage keys**: `size`, `quality` and `style` are host-owned — the builder lifts them onto the
named `ImageGenParams` fields, so the provider reads them from `params`. `background`,
`output_format`, `output_compression` and `moderation` keep their OpenAI wire names and ride the
profile's residual bag as `profileParameters`.

**Example Profiles**:
```
Name: Sunburst Portrait
Provider: OpenAI
Model: gpt-image-2.5-sunburst
Quality: max
Size: 1024x1536

Name: Flare Cut-Out (avatars)
Provider: OpenAI
Model: gpt-image-2.5-flare
Quality: medium
Size: 1024x1024
Background: transparent
Output Format: png
```

#### Google Gemini

**Supported Models** (built-in list; **Fetch Models** lists every Gemini image model the key can reach):
- `gemini-2.5-flash-image` - The default when a request names no model
- `gemini-3-pro-image-preview`

Google has shut Imagen down; `imagen-4` and `imagen-4-fast` are no longer listed, and a profile that still names one fails with Google's "not found" error.

**Parameters**:

| Parameter | Options | Effect |
|-----------|---------|--------|
| **Aspect Ratio** | 1:1, 16:9, 9:16, 4:3, 3:2 | Image proportions |

**Example Profile**:
```
Name: Gemini Widescreen
Provider: Google Gemini
Model: gemini-2.5-flash-image
Aspect Ratio: 16:9
```

#### Grok (xAI)

**Supported Models**:
- `grok-imagine-image` - xAI's standard image generation model
- `grok-imagine-image-pro` - Higher quality output at 2K resolution
- `grok-2-image` - Legacy model (deprecated)

**Parameters**:
- **Aspect Ratio**: 1:1, 4:3, 3:4, 16:9, 9:16, 3:2, 2:3, 2:1, 1:2, 19.5:9, 9:19.5, 20:9, 9:20
- Prompts up to ~8000 characters supported

**Example Profile**:
```
Name: Grok Image Gen
Provider: Grok
Model: grok-imagine-image
```

---

### Using Image Generation in Chats

#### Select a Profile for Your Chat

When creating or editing a chat:

1. Look for **Image Generation Profile** in chat settings
2. Click the dropdown to see available profiles
3. Select a profile or leave it unset to disable image generation
4. The selected profile shows:
   - Profile name
   - Model being used
   - Provider icon

#### Default vs. Per-Chat Profiles

- **Default Profile**: Set in Settings → Image Generation Profiles
  - Used automatically if no profile selected for chat
  - Good for consistent style across most conversations

- **Per-Chat Profile**: Selected in individual chat settings
  - Overrides default for that specific chat
  - Useful for experimenting or context-specific requirements

---

### How to Request Images

The AI will recognize when you want to generate images and automatically use the selected profile. Here are effective ways to request images:

#### Clear Requests
```
"Generate an image of a sunset over the ocean"
"Create a portrait of a woman with red hair"
"Make an illustration of a futuristic robot"
"Draw a landscape of mountains and forests"
```

#### Detailed Descriptions
```
"Generate an oil painting of a medieval castle at night,
with torches lighting the walls and a full moon in the sky,
in the style of classic fantasy art"
```

#### Style-Specific Requests
```
"Create a photo-realistic image of a modern living room"
"Generate a cartoon illustration of a funny cat"
"Make a watercolor painting of wildflowers"
"Draw a steampunk-style airship"
```

#### Abstract Concepts
```
"Create an image representing 'growth and change'"
"Generate a visual of 'peaceful meditation'"
"Make an image showing 'technological advancement'"
```

---

### Prompting Tips

| Goal | How To |
|------|--------|
| Clear request | "Generate an image of X" |
| Detailed | Include style, color, mood, composition |
| Specific | Name the art style (oil painting, watercolor, digital art) |
| Quality | Use adjectives (beautiful, detailed, professional) |
| Variety | Change the prompt each time or try different models |

---

### Understanding the Generation Process

#### What Happens When You Request an Image

1. **Detection**: The AI recognizes your image request
2. **Tool Call**: The AI calls the `generate_image` tool with your prompt
3. **Execution**:
   - System loads your selected profile
   - Validates the API key
   - Sends request to the provider
   - Provider generates the image (usually 10-60 seconds)
4. **Storage**: Image is saved to your chat history
5. **Display**: Image appears in the chat
6. **Response**: AI provides context or commentary about the image

#### Typical Timeline

```
0s     - You send request
1s     - AI recognizes and calls tool
2-5s   - API call sent to provider
5-60s  - Provider generates image
60s+   - Image received and displayed
61s+   - AI responds about the image
```

---

### Troubleshooting

#### "API key not found" or "Unauthorized"

**Solution**:
1. Check that you have at least one API key added in Settings
2. Verify the key is for the correct provider
3. Try validating the key again

#### "Failed to generate image" or Provider Error

**Solutions**:
1. Check that your API key is valid and has sufficient credits
2. Try with a simpler prompt
3. Try a different model
4. Check provider status page for outages

#### Image Generation Not Working in Chat

**Solutions**:
1. Make sure you've selected an image generation profile for the chat
2. Try creating a new chat with the profile selected
3. Check that the profile's API key is valid (click "Edit Profile" → "Validate")
4. Try rephrasing your request more clearly

#### Same Image Generated Repeatedly

**This is normal!** If you use the exact same prompt and parameters, you'll get similar results. To get variety:
- Modify your prompt
- Try a different model
- Change quality/style parameters
- Use different aspect ratios

---

### Best Practices

#### 1. Create Multiple Profiles for Different Purposes

```
- DALL-E 3 HD (high quality, detailed)
- DALL-E 2 Fast (quick, experimental)
- Gemini Widescreen (for landscapes)
```

#### 2. Set Default Profile Wisely

Choose one that works well for your most common use case:
- Detail-oriented work → DALL-E 3 HD
- Experimentation → Faster model
- Variety → Alternate between profiles

#### 3. Use Detailed Prompts

❌ Bad: "Generate an image"
✅ Good: "Generate a digital painting of an astronaut floating in space with colorful nebulae in the background"

#### 4. Understand Provider Strengths

- **OpenAI (DALL-E)**: Best for photorealism and detailed renderings
- **Google Gemini**: Great for natural-looking images and diverse styles
- **Grok**: Creative and experimental, good for unique interpretations

#### 5. Monitor API Usage

- Check your provider's dashboard regularly
- Be aware of costs (API credits used per image)
- Consider usage limits if on free tier

#### 6. Iterate and Refine

```
Round 1: "Create a dragon"
Result: Generic dragon

Round 2: "Create a blue dragon with golden wings,
         standing on a mountain peak, in fantasy art style"
Result: Much better!
```

---

### Common Use Cases

#### Character Design
```
"Create a fantasy character design: a ranger with silver hair,
leather armor, and a bow. Include a forest background."
```

#### Concept Art
```
"Design a futuristic city with flying vehicles,
holographic signs, and tall buildings"
```

#### Storytelling
```
"Illustrate a scene from a story: a person sitting by a
campfire under the stars, with mountains in the distance"
```

#### Visual Brainstorming
```
"Generate 3 different logo concepts for a tech startup
[Ask in separate messages for variety]"
```

---

### Image Privacy & Management

**Are my images private?**
Yes, they're stored in your chat history. They're only visible to you unless you share the chat.

**Can I download generated images?**
Yes, you can right-click and save images from the chat.

**Where are images stored?**
Generated images are saved to your private database and are backed by your user account.

---

## For Developers

### API Reference

#### Generate Images: POST `/api/v1/images?action=generate`

Generate images using your configured LLM providers.

**Access**: Quilltap is single-user and has no login, so there is no session or cookie to send. The server answers a request whose `Host` it recognizes (loopback, the host of `BASE_URL`, one listed in `QUILLTAP_ALLOWED_HOSTS`, or, when the server is not bound to loopback, any IP address), and a browser request must come from Quilltap's own pages. A client that sends no `Origin`, such as `curl` or the CLI, is answered. See [Network Access](../../help/network-access.md).

**Request Body**:

```typescript
{
  // Required: The image description
  prompt: string (1-4000 characters)

  // Required: UUID of the image profile to use
  profileId: string

  // Optional: Tags to apply to generated images
  tags?: Array<{
    tagType: 'CHARACTER' | 'CHAT' | 'THEME'
    tagId: string (UUID of character/chat/theme)
  }>

  // Optional: Generation options (provider-dependent)
  options?: {
    n?: number              // Number of images (1-10, default 1)
    size?: string           // e.g., "1024x1024", "1024x1792", "16:9"
    quality?: string        // GPT Image: 'auto'|'low'|'medium'|'high' (+'xhigh'|'max' on 2.5); DALL-E: 'standard'|'hd'
    style?: 'vivid' | 'natural'  // DALL-E 3 only; GPT Image models ignore it
    aspectRatio?: string    // "16:9", "4:3", "3:2" etc (Gemini only)
  }
}
```

**Response: Success (200 OK)**:

```typescript
{
  data: Array<{
    id: string                    // Database image ID
    filename: string              // Generated filename
    filepath: string              // Relative path (uploads/generated/...)
    url: string                   // Public URL (/uploads/generated/...)
    mimeType: string              // e.g., "image/png"
    size: number                  // File size in bytes
    revisedPrompt?: string        // Revised prompt from provider (if applicable)
    tags: Array<{
      id: string                  // Tag ID
      imageId: string
      tagType: 'CHARACTER' | 'CHAT' | 'THEME'
      tagId: string
      createdAt: string           // ISO datetime
    }>
  }>

  failed: number                  // Pictures that came back empty or could not be stored

  metadata: {
    prompt: string                // Original prompt
    provider: string              // Provider name
    model: string                 // Model name
    count: number                 // Number of images generated
  }
}
```

**Response: Error Cases**:

### 403 Forbidden
```json
{
  "error": "Forbidden",
  "message": "host not allowed (example.com); add it to QUILLTAP_ALLOWED_HOSTS"
}
```
The request-origin gate refused the request: its `Host` is not one the server answers to, or a browser sent it from another site. The `message` says which.

### 400 Bad Request - Validation Error
```json
{
  "error": "Validation error",
  "details": [
    {
      "code": "too_small",
      "message": "String must contain at least 1 character(s)",
      "path": ["prompt"]
    }
  ]
}
```
Request validation failed. Check prompt, profileId, and options.

### 400 Bad Request - Provider Not Supported
```json
{
  "error": "ANTHROPIC provider does not support image generation"
}
```
The selected profile's provider doesn't support image generation.

### 400 Not an image profile
```json
{
  "error": "Image profile not found"
}
```
The specified profileId names no image profile. A connection profile's id is refused the same way, with a message saying it is a connection profile, not an image profile.

### 502 Bad Gateway
```json
{
  "error": "Image generation failed: The provider answered with no pictures."
}
```
The provider failed or refused, answered with no usable picture, or no picture could be saved. When some could, the answer is a success and `failed` counts the others. A store that refuses the pictures (it is in a folder) is a 409.

### 500 Internal Server Error
```json
{
  "error": "Failed to generate images",
  "details": "Rate limit exceeded"
}
```
An error occurred during image generation or file saving.

---

#### Image Profiles: CRUD Operations

### List Profiles: GET `/api/v1/image-profiles`

List all image profiles.

**Query Parameters**:
- `sortByCharacter` (optional): Character ID for tag-based sorting

**Response**: Array of image profiles

```bash
curl http://localhost:3000/api/v1/image-profiles
```

---

### Create Profile: POST `/api/v1/image-profiles`

Create a new image profile.

**Body**:
```json
{
  "name": "My DALL-E Profile",
  "provider": "OPENAI",
  "apiKeyId": "uuid-of-api-key",
  "modelName": "dall-e-3",
  "parameters": {
    "quality": "hd",
    "style": "vivid"
  },
  "isDefault": true
}
```

**Required Fields**:
- `name` (string, non-empty, unique per user)
- `provider` (OPENAI | GROK | GOOGLE_IMAGEN)
- `modelName` (string)

**Optional Fields**:
- `apiKeyId` (string): UUID of stored API key
- `baseUrl` (string): Custom endpoint URL
- `parameters` (object): Provider-specific settings
- `isDefault` (boolean): Set as default profile

**Response**: Created profile object (201)

```bash
curl -X POST http://localhost:3000/api/v1/image-profiles \
  -H "Content-Type: application/json" \
  -d '{
    "name": "DALL-E 3",
    "provider": "OPENAI",
    "modelName": "dall-e-3",
    "apiKeyId": "abc123",
    "parameters": {"quality": "hd", "style": "vivid"},
    "isDefault": true
  }'
```

---

### Get Profile: GET `/api/v1/image-profiles/[id]`

Get a specific profile by ID.

**Path Parameters**:
- `id` (string): Profile UUID

**Response**: Profile object with full details

```bash
curl http://localhost:3000/api/v1/image-profiles/abc123
```

---

### Update Profile: PUT `/api/v1/image-profiles/[id]`

Update a profile.

**Path Parameters**:
- `id` (string): Profile UUID

**Body**: All fields optional
```json
{
  "name": "Updated Name",
  "provider": "OPENAI",
  "modelName": "gpt-image-1",
  "apiKeyId": "new-api-key-id",
  "parameters": { "quality": "hd" },
  "isDefault": false
}
```

**Response**: Updated profile object

```bash
curl -X PUT http://localhost:3000/api/v1/image-profiles/abc123 \
  -H "Content-Type: application/json" \
  -d '{"parameters": {"quality": "hd"}}'
```

---

### Delete Profile: DELETE `/api/v1/image-profiles/[id]`

Delete a profile.

**Path Parameters**:
- `id` (string): Profile UUID

**Response**: Success message (200)

```bash
curl -X DELETE http://localhost:3000/api/v1/image-profiles/abc123
```

---

#### Available Models: GET `/api/v1/image-profiles?action=list-models`

Get available models for a provider.

**Query Parameters**:
- `provider` (required): OPENAI | GROK | GOOGLE_IMAGEN
- `apiKeyId` (optional): API key UUID (uses stored key)

**Response**:
```json
{
  "provider": "OPENAI",
  "models": ["gpt-image-1", "dall-e-3", "dall-e-2"],
  "supportedModels": ["gpt-image-1", "dall-e-3", "dall-e-2"]
}
```

```bash
# Without API key (returns defaults)
curl "http://localhost:3000/api/v1/image-profiles?action=list-models&provider=OPENAI"

# With API key (validates and returns actual models)
curl "http://localhost:3000/api/v1/image-profiles?action=list-models&provider=OPENAI&apiKeyId=abc123"
```

---

#### Validate API Key: POST `/api/v1/image-profiles?action=validate-key`

Validate an API key for image generation.

**Body**:
```json
{
  "provider": "OPENAI",
  "apiKeyId": "uuid-of-stored-key"
}
```

**Response**:
```json
{
  "valid": true,
  "message": "API key is valid",
  "modelCount": 3
}
```

A key the provider rejects answers `200` with `{ "valid": false, "message": "…" }`. An `apiKeyId` that names no stored key answers `404` with `{ "error": "API key not found" }`.

```bash
# Validate stored key
curl -X POST http://localhost:3000/api/v1/image-profiles?action=validate-key \
  -H "Content-Type: application/json" \
  -d '{"provider": "OPENAI", "apiKeyId": "abc123"}'
```

---

### JavaScript/TypeScript Example

```typescript
async function generateImage(
  prompt: string,
  profileId: string,
  options?: {
    size?: string
    quality?: 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'standard' | 'hd'
    style?: 'vivid' | 'natural'
  }
) {
  const response = await fetch('/api/v1/images?action=generate', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      prompt,
      profileId,
      options,
    }),
  })

  if (!response.ok) {
    const error = await response.json()
    throw new Error(error.error)
  }

  const { data, metadata } = await response.json()

  return {
    images: data,
    metadata,
  }
}

// Usage
const result = await generateImage(
  'A majestic phoenix rising from flames',
  '550e8400-e29b-41d4-a716-446655440000',
  {
    size: '1024x1024',
    quality: 'hd',
    style: 'vivid',
  }
)

console.log('Generated images:', result.images)
result.images.forEach((img) => {
  console.log(`Image URL: ${img.url}`)
})
```

---

### Common API Error Solutions

| Error | Cause | Solution |
|-------|-------|----------|
| "Forbidden" | The request-origin gate refused the `Host`, or the request came from another site | Use the address Quilltap is served at, or add the host name or IP address to `QUILLTAP_ALLOWED_HOSTS` |
| "Validation error" | Invalid input | Check prompt (1-4000 chars), profileId is valid UUID |
| "Image profile not found" / "is a connection profile, not an image profile" | Wrong profileId | Use an image profile's UUID |
| "Provider does not support" | Wrong provider | Use an image-capable provider (OpenAI, Google, Grok) |
| "Rate limit exceeded" | Too many requests | Wait before retrying |
| "Invalid API key" | Decryption failed | Check provider API key configuration |

---

## Feature Architecture

### Default Aesthetics & the Ariel Clause

Image-prompt generation is shaped by free-form Markdown guidance stored as **document-store files** (no DB columns, no migration). The single source of truth and all read/write helpers live in `lib/image-gen/aesthetic.ts`.

Two aesthetic domains, two files, resolved **independently** and **project-overrides-global**:

| File | Domain | Pipelines |
|---|---|---|
| `lantern-aesthetics.md` | general / scene / background look | story backgrounds, ad-hoc images |
| `aurora-aesthetics.md` | how people and outfits are depicted | avatars; figures in backgrounds/ad-hoc images |

`resolveAesthetic({ kind, projectOfficialMountPointId })` reads the project **official** store (`project.officialMountPointId`, looked up via `findByIdRaw`) first, then the **Quilltap General** store (`getGeneralMountPointId()`), then null. A whitespace-only file counts as absent so an empty project override falls through to global. A read that fails throws `ImageGuidanceUnreadableError` (`lib/image-gen/guidance-error.ts`), and the picture is not made: a project look that could not be read never falls through to the general one. Aesthetics are capped at 4 KB.

**The Ariel Clause** (`resolveDepictionGuidelines(characters)`): for **story backgrounds and ad-hoc images only**, each depicted character's own vault root (`character.characterDocumentMountPointId`) is checked for `depiction-guidelines.md`. Present files are passed to the prompt generator as **mandatory, additive, per-character** constraints, attributed by name, capped at 2 KB each, and logged at `info` when applied. They override the general aesthetic on conflict and are never dropped: one that cannot be read stops the picture, as above. Not tiered (own vault only); **avatars are exempt**.

Weaving differs by pipeline:

- **Backgrounds / ad-hoc** (cheap-LLM rewrite): `craftStoryBackgroundPrompt` / `craftImagePrompt` (`lib/memory/cheap-llm-tasks/image-scene-tasks.ts`) append labelled blocks (`buildAestheticSection`) to the user message — scene aesthetic, character aesthetic, and a `MANDATORY` per-character depiction block. Both system prompts instruct the model to treat depiction guidelines as binding. Context types `StoryBackgroundPromptContext` / `ImagePromptExpansionContext` carry `sceneAesthetic` / `characterAesthetic` / `depictionGuidelines`.
- **Prompt craft** (both crafters): `IMAGE_PROMPT_CRAFT_RULES` in the same file is the one shared block on how the finished prompt is written: most important content first, positive statements only (no "no X"), one sentence and one frame position per subject, no empty quality words ("photorealistic", "hyperdetailed", "8k"), light with a source, direction and hardness, named material finishes, and rendering language matched to the medium (brushwork for painted media, lens and depth of field for photographic, neither when no medium is given). Each crafter adds its own ordering rule: `craftImagePrompt` leads with the people and the action, `craftStoryBackgroundPrompt` with the place and its light. A style trigger phrase still goes first. Change the rules in that constant, never in one crafter alone. The template-built prompts (avatars, wardrobe, Inventory and Atlas pictures) do not use it.
- **Avatars** (no LLM step): `buildCharacterAvatarPrompt` (`lib/image-gen/avatar-prompt.ts`) prepends the aurora aesthetic as a capped (600-char) preamble. No depiction guidelines.

**Editors** (all via the shared `web/src/app/surfaces/settings-cards/system/aesthetic-editor-field.ts`, empty save deletes the file):

- Images settings tab → `GET/PUT /api/v1/system/image-aesthetics?kind=lantern|aurora` (Quilltap General).
- Project Image Generation card → `/api/v1/projects/[id]?action=aesthetic&kind=…` (project official store).
- Character edit page (Descriptions tab) → `/api/v1/characters/[id]?action=depiction-guidelines` (character vault).

### System Overview

```
┌─────────────────────────────────────────────────────────┐
│                  Image Generation System                │
├────────────────┬──────────────────────────────────────┤
│  Database      │ Models: ImageProfile, ImageProfileTag │
├────────────────┼──────────────────────────────────────┤
│  Providers     │ OpenAI, Google Gemini, Grok          │
├────────────────┼──────────────────────────────────────┤
│  Tool System   │ generate_image tool + registry       │
├────────────────┼──────────────────────────────────────┤
│  Chat Integ.   │ Tool detection & execution           │
├────────────────┼──────────────────────────────────────┤
│  REST API      │ Profile CRUD, model discovery        │
├────────────────┼──────────────────────────────────────┤
│  UI Components │ Forms, pickers, settings             │
└─────────────────────────────────────────────────────────┘
```

---

### Database Schema

The image profile data is stored in SQLite with the following structure:

**ImageProfile Table**:
- `id` (TEXT PRIMARY KEY) - UUID identifier
- `userId` (TEXT NOT NULL) - User ID (foreign key)
- `name` (TEXT NOT NULL) - Profile name
- `provider` (TEXT NOT NULL) - Provider type (OPENAI | GROK | GOOGLE_IMAGEN)
- `apiKeyId` (TEXT) - Optional reference to stored API key
- `baseUrl` (TEXT) - Optional custom endpoint URL
- `modelName` (TEXT NOT NULL) - Model identifier (e.g., "dall-e-3", "imagen-4")
- `parameters` (TEXT) - JSON object with provider-specific defaults
- `isDefault` (BOOLEAN) - Whether this is the default profile
- `isDangerousCompatible` (BOOLEAN) - Whether this provider supports uncensored content
- `createdAt` (TEXT) - ISO timestamp
- `updatedAt` (TEXT) - ISO timestamp
- **Constraints**: UNIQUE(userId, name), INDEX on (userId, isDefault)

**ImageProfileTag Table** (if applicable):
- `id` (TEXT PRIMARY KEY) - UUID identifier
- `imageProfileId` (TEXT NOT NULL) - Reference to ImageProfile
- `tagId` (TEXT NOT NULL) - Reference to Tag
- `createdAt` (TEXT) - ISO timestamp
- **Constraints**: UNIQUE(imageProfileId, tagId)

Data is validated using Zod schemas and accessed through repository interfaces.

---

### Provider Abstraction

The system uses an abstract provider interface that allows plugging in different image generation services. Providers are implemented as plugins that conform to the following interface:

```typescript
// Provider interface (implemented by plugin providers)

export interface ImageGenParams {
  prompt: string;
  negativePrompt?: string;
  model: string;
  n?: number;                    // Number of images
  size?: string;                 // e.g., "1024x1024"
  aspectRatio?: string;          // e.g., "16:9"
  quality?: 'auto' | 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'standard' | 'hd';
  style?: 'vivid' | 'natural';
  seed?: number;
  guidanceScale?: number;
  steps?: number;
}

export abstract class ImageGenProvider {
  abstract readonly provider: string;
  abstract readonly supportedModels: string[];

  abstract generateImage(params: ImageGenParams, apiKey: string): Promise<ImageGenResponse>;
  abstract validateApiKey(apiKey: string): Promise<boolean>;
  abstract getAvailableModels(apiKey: string): Promise<string[]>;
}
```

**Implementations**:
Image generation providers are implemented through the plugin system. Provider implementations are accessed via `lib/llm/plugin-factory.ts` using the `createImageProvider()` factory function, which loads provider plugins from the registry.

---

### Tool Integration

Image generation is available as a tool to LLMs through a standardized tool definition:

```typescript
// lib/tools/image-generation-tool.ts

export const imageGenerationToolDefinition = {
  name: "generate_image",
  description: "Generate an image based on a text description.",
  parameters: {
    type: "object",
    properties: {
      prompt: {
        type: "string",
        description: "A detailed description of the image to generate."
      },
      size: {
        type: "string",
        enum: ["1024x1024", "1792x1024", "1024x1792"],
        description: "Image dimensions."
      },
      style: {
        type: "string",
        enum: ["vivid", "natural"],
        description: "Image style."
      },
      quality: {
        type: "string",
        enum: ["auto", "low", "medium", "high", "xhigh", "max", "standard", "hd"],
        description: "Image quality. Tiers a model does not offer are dropped by the provider."
      },
      count: {
        type: "integer",
        minimum: 1,
        maximum: 4,
        description: "Number of images to generate."
      }
    },
    required: ["prompt"]
  }
};
```

---

### Chat Integration

Chats can have an associated image profile that's automatically used when the LLM detects an image generation request:

```typescript
// Database: Chat model
model Chat {
  // ... other fields ...
  imageProfileId  String?
  imageProfile    ImageProfile?  @relation(fields: [imageProfileId], references: [id], onDelete: SetNull)
}
```

When a chat is used:
1. The image profile is loaded from the chat settings
2. When the LLM calls the `generate_image` tool, the tool executor uses that profile
3. The generated images are saved and displayed in the chat

---

### File Storage

Generated images are stored using the centralized file storage manager (`lib/file-storage/manager.ts`):

- Images are uploaded via `fileStorageManager.uploadFile()` with content-type and filename
- Files are stored in the system's designated data directory based on the OS:
  - Linux: `~/.quilltap/files/`
  - macOS: `~/Library/Application Support/Quilltap/files/`
  - Windows: `%APPDATA%\Quilltap\files\`
- Images are indexed in the database with metadata (size, mime type, sha256 hash)
- Accessible via the API route: `/api/v1/files/{fileId}`

---

### Security Features

✅ **One user, no login** - An instance belongs to one person; the request-origin gate keeps other sites' pages out of the API
✅ **Encrypted at rest** - API keys and image profiles live in the encrypted database; generated images in the encrypted mount index
✅ **Input Validation** - All inputs validated before processing
✅ **Logging** - Errors and usage are logged

---

### Context-Aware Appearance Resolution

When generating images involving characters (via `{{CharacterName}}` placeholders), Quilltap now analyzes chat context to determine what each character currently looks like and is wearing, rather than always using the first stored description.

#### How It Works

1. **Placeholder Detection**: When an image prompt contains `{{CharacterName}}` placeholders, the system loads all physical descriptions and clothing records for each character.

2. **Appearance Resolution** (`resolveCharacterAppearances()`): A cheap LLM call analyzes recent chat messages and the image prompt to determine:
   - What the character is currently wearing (each character has exactly one physical description, shown as reference; there is nothing to choose between)

3. **Clothing Priority** (highest to lowest):
   - **Narrative**: If the conversation explicitly describes what a character changed into, that takes priority
   - **Image prompt**: If the image prompt specifies clothing, that is used
   - **Stored record**: The character's equipped wardrobe items, summarised
   - **Default**: The first stored clothing record, or empty if none exist

4. **Concierge Sanitization** (`sanitizeAppearancesIfNeeded()`): Resolved appearances are classified for safety. If dangerous and no uncensored image provider is available, a cheap LLM rewrites the appearance descriptions to be safe for standard providers.

5. **Prompt Crafting**: The resolved (and possibly sanitized) appearances are injected into the expansion context, giving the prompt crafter focused, context-accurate data instead of raw dumps of all descriptions and clothing.

#### Skip Optimization

If all characters have at most 1 physical description and 0-1 clothing records, AND there is no chat context, the LLM call is skipped and defaults are used directly.

#### Integration Points

- **Chat image generation** (`generate_image` tool): Fetches last 20 chat messages, resolves appearances, sanitizes, then expands prompt
- **Story backgrounds**: Runs appearance resolution in parallel with scene context derivation
- **Front page**: No appearance resolution (no chat context), but now includes Concierge prompt classification and AUTO_ROUTE provider rerouting

#### Fail-Safe Behavior

All appearance resolution and sanitization calls are wrapped in try/catch blocks. If any step fails, the system falls back to the previous behavior (all descriptions/clothing passed raw to the prompt crafter). Image generation is never blocked by resolution errors.

---

## Troubleshooting

### Setup Issues

**"I can't find Settings"**
- Look for a gear icon ⚙️ or "Settings" link in the main menu
- Or check Dashboard → Settings

**"I don't see Image Generation Profiles tab"**
- Make sure you're on the Settings page (not a chat settings)
- Check if you need to scroll tabs (on mobile)
- Tab should appear after Chat Settings tab

**"The dropdown doesn't show any profiles"**
- You need to create a profile first
- Go to Settings → Image Generation Profiles
- Click New Profile and configure it

**"I can't add an API key"**
- Make sure you have a valid key from the provider
- Try validating it in the form
- Check provider's documentation for key format

### Generation Issues

**"API key not found"**
- Add an API key in Settings → API Keys

**"Failed to generate image"**
- Check that your API key is valid
- Make sure you have credits left
- Try a different prompt or model

**"Image not showing in chat"**
- Make sure you selected a profile in chat settings
- Try asking more clearly: "Please generate an image of..."

**"Same image twice"**
- Add variation to prompt or try different model
- Change quality/style parameters

### Performance

**"Generation is taking too long"**
- This is normal (10-60 seconds depending on model)
- Try using a faster model if available
- Consider image size and quality settings

---

## Key Concepts Reference

### API Keys
**What**: Authentication credentials for image providers
**Where to add**: Settings → API Keys
**More info**: See Setup section above

### Image Profile
**What**: Configuration for image generation (model, parameters, etc.)
**Where to manage**: Settings → Image Generation Profiles
**More info**: See Provider Configuration section above

### Provider
**What**: Image generation service (OpenAI, Google, Grok)
**Supported**: OpenAI, Google Gemini, Grok (xAI)

### Per-Chat Profile
**What**: Profile selected for specific chat
**Where to select**: Chat settings → Image Generation Profile
**More info**: See Chat Integration section above

### Default Profile
**What**: Profile used if no per-chat profile selected
**Where to set**: Settings → Image Generation Profiles
**More info**: See Using Image Generation section above

---

## Status

| Aspect | Status |
|--------|--------|
| Implementation | ✅ Complete (7 phases) |
| Testing | ✅ 570/570 tests passing |
| TypeScript | ✅ Zero errors |
| Build | ✅ Successful |
| Documentation | ✅ Comprehensive |
| Production Ready | ✅ Yes |

---

## Rate Limiting

Currently unlimited (depends on provider rate limits):
- **OpenAI**: Check your account limits
- **Google**: Check your API quota
- **xAI**: Check your API limits

---

## Cost Considerations

🔹 Each image costs API credits (varies by provider)
🔹 Models with higher quality/detail cost more
🔹 Monitor your usage on provider's dashboard
🔹 Set up usage alerts if available

**Typical Costs**:
- OpenAI DALL-E 3 HD: ~$0.08 per 1024x1024 image
- Google Gemini: Pricing varies (check with Google)
- Grok: Pricing varies (check with xAI)

---

## Related Resources

- **API Endpoints**: See `server/routes/v1/images/` and `server/routes/v1/image-profiles/`
- **Image Generation Tool**: Check `lib/tools/image-generation-tool.ts` and `lib/tools/handlers/image-generation-handler.ts`
- **Tool Integration**: Review how tools are executed in chat contexts
- **Provider Factory**: See `lib/llm/plugin-factory.ts` for provider instantiation
- **File Storage**: Check `lib/file-storage/manager.ts` for file operations
- **Tests**: Check `__tests__/` directory

---

## Quick Reference

### 3-Step Setup
1. **Settings** → **API Keys** → Add your provider's API key
2. **Settings** → **Image Generation Profiles** → Create profile with key
3. **Chat Settings** → Select profile → Ask for image

### Providers at a Glance
| Provider | Best For | Models |
|----------|----------|--------|
| OpenAI | Photo-realistic | dall-e-3, dall-e-2 |
| Google Gemini | Natural, diverse | gemini-2.5-flash-image, gemini-3-pro-image-preview |
| Grok | Creative | grok-imagine-image, grok-imagine-image-pro |

### Common Workflows
- **Change Profile**: Chat settings → Select different profile
- **Edit Profile**: Settings → Image Profiles → Edit
- **Delete Profile**: Settings → Image Profiles → Delete
- **Validate Key**: Profile form → Click Validate button

---

**Last Updated**: February 2026 (API and architecture fixes)
**Status**: ✅ Production Ready

For more detailed information, see the individual sections above.
