---
url: /settings/wizard
---

# AI Stack Setup Wizard

> **[Open this page in Quilltap](/settings/wizard)**

The AI Stack Setup Wizard connects Quilltap to the AI services you want to use. In one guided pass it takes your provider choices, checks your API keys, lets you pick models, and creates the saved setups (called profiles) that Quilltap needs. Use it on your first run, and again whenever you want to add a provider or change models.

A few terms first. A **provider** is a company or program that runs AI models, such as Anthropic, OpenAI or Ollama. An **API key** is a secret string that proves to the provider that a request comes from your account. A **profile** is a saved setup in Quilltap: a connection profile says "chat with this model through this provider," an embedding profile says which service computes memory-search data, and an image profile says which service draws pictures. [Getting Started with Quilltap](startup-wizard.md) explains these terms in more detail.

## When You See the Wizard

**On first run.** After you set up encryption and your profile, the wizard opens automatically. Its first step has no **Back** button, and you need a working chat connection to finish.

On first run there is also a shorter route. **Take the Express Route** on the **Set Up Your Profile** screen opens Quick Setup, one page that takes a name, your keys and a chat model and creates the basic profiles for you. It skips this wizard. Quick Setup lists only providers that use an API key, so if you run models on your own computer with Ollama or llama.cpp, use this wizard instead. [Getting Started with Quilltap](startup-wizard.md) describes it.

**Later, from Settings.** Open **Settings**, stay in the **Connections** group, and click the **AI Stack Setup Wizard** card. The Providers card also has an **Open the Setup Wizard** button. When you open it this way, the wizard fills in your current setup so you do not start from scratch. Every provider you have a key for or already use is selected, including local servers such as Ollama, with the address you saved.

When you save from Settings, Quilltap changes only what you changed:

- A profile you did not touch stays as it is.
- A profile whose model you changed is updated in place, not duplicated.
- If you validate a new key or a new address for a provider, the profiles the wizard shows for that provider switch to it, even if you keep the same models.
- A provider that had no profile gets a new one.
- If one profile is both your default and your background model, and you choose a different model for one of the two, that profile stays with the chat model and the background model gets a profile of its own.
- The other settings on the **Cheap LLM** card, such as the Green Room model and the fallback choices, stay as they are. If you choose a different background model in the wizard, it also clears the global default cheap profile, because that would override your new choice.

On the first step, **Back** returns you to Settings. If you leave without saving, nothing changes.

## The Six Steps

A row of step labels at the top shows where you are: **Providers**, **API Keys**, **Models**, **Embeddings**, **Images** and **Confirm**. **Back** and **Next** move between steps. **Next** stays greyed out until the current step has what it needs. The Embeddings and Images steps also have a **Skip** button.

## Step 1: Providers

This step shows a card for each available provider, marked with the provider's icon. A provider whose plugin has no icon shows its short abbreviation instead. Click a card to select it, and click again to deselect it. Select as many as you like. You must select at least one that can chat.

Each card lists what the provider can do:

- **Chat** can hold conversations. At least one selected provider needs this.
- **Embeddings** can power memory search.
- **Images** can generate pictures.
- **Web Search** can search the internet during a conversation.

The providers bundled with Quilltap are Anthropic, DeepSeek, Google Gemini, Grok (xAI), llama.cpp, NanoGPT, Ollama, OpenAI, OpenAI-Compatible (any server that uses the OpenAI format), OpenRouter, Z.AI (GLM), and the Built-in (TF-IDF) embedder. If you deselect a provider later in the wizard, Quilltap forgets every model you chose from it, so nothing is saved for a provider you dropped.

## Step 2: API Keys

For each selected provider that needs a key, paste the key and click **Validate**. Quilltap sends a small test request to the provider.

- A green check and "Connection validated successfully" mean the provider accepted the key.
- A red notice means it did not. The provider reports only that it "did not accept" the key, so check that you copied all of it, that you chose the right provider, and that your account has credits.
- Quilltap saves the key only after the provider accepts it. A mistyped key leaves nothing behind. Validating again with a corrected key replaces the one the wizard saved. It does not create a second copy.
- If the same key is already stored for that provider, Quilltap uses the stored key instead of saving a second copy, and the profiles the wizard saves point at it. This holds even when you run the wizard again in another browser tab or another browser. A key you stored yourself in **Settings** is never changed by the wizard: if you later validate a different key for that provider, the wizard saves the new key as a separate key.
- Wizard-created keys are labeled "(Setup Wizard)" followed by the provider name, for example "Anthropic (Setup Wizard)". You can rename them later in **Settings**.
- If you change a key or an address after validating, the check disappears and **Next** stays greyed out until you validate again.

A provider that runs on your machine, such as Ollama, needs no key. It needs an address instead, and you click **Validate** to check that Quilltap can reach it before you go on. The default for Ollama is `http://localhost:11434`. The **llama.cpp** provider is for a `llama-server` you run yourself: its default address is `http://localhost:9931`, and its key is optional. The **OpenAI-Compatible** provider needs an address and makes the key optional, so you can use it for local servers such as LM Studio.

When you reopen the wizard from Settings, a key you already have shows as dots. Leave it alone and click **Re-validate** to test the stored key without changing it.

## Step 3: Models

This step has two parts.

**Primary Chat Model.** Each chat-capable provider you selected has its own list of models. Choose one model in all, even if you selected several chat providers. This is the model your characters talk through by default. A long list has a search box: type to narrow it, use the arrow keys to move through it, press **Enter** to choose, and press **Escape** to close it. If a list fails to load, click **Retry**. If it is empty, the usual cause is a key that lacks permission.

**Background Model (Cheap LLM).** Quilltap uses a smaller, cheaper model for background chores such as chat summaries, memory extraction and classification. Choose how it is picked:

- **Auto (Recommended)** uses the cheapest suitable model from your primary chat provider. For Anthropic that is the newest Haiku model that Anthropic reports.
- **Manual** lets you pick a provider and a model. The wizard saves a separate connection profile for it and marks it as your **User Defined** cheap LLM.

If you already chose **Local First** on the Cheap LLM card, the wizard lists that as a third choice and keeps it.

[Chat Settings: AI Services](chat-settings-ai-services.md) explains the cheap LLM in full. For Ollama, the model list shows only models you have already downloaded, and leaves out models that can only compute embeddings, since those cannot chat. (An old version of Ollama that does not report what each model can do still shows them all.) To add one, run `ollama pull <model-name>` in a terminal and reload the wizard.

## Step 4: Embeddings (Optional)

Embeddings are what let a character find the right memory in the Commonplace Book (a character's long-term memory). Choose an embedding provider and a model, or choose **Built-in (TF-IDF)**, which is free and needs no key. The Built-in option matches by shared words rather than by meaning, so it is less precise. The wizard shows the number of dimensions of the model you choose. This is only a size, and you do not need to act on it.

For a provider you reach at an address, such as Ollama or llama.cpp, the wizard asks the server which embedding models it has and lists those. (llama.cpp lists the model it was started with, whether or not that model can compute embeddings, and an old version of Ollama lists your chat models too.) If the server does not answer or has no embedding model, the wizard lists the common models Quilltap knows for that provider, if there are any. For Ollama, download one of those with `ollama pull <model-name>` before you use it. When you choose a model whose size Quilltap does not know, the wizard has the model embed one short line of text to find out. If that fails, a red notice gives the reason. You can still save the choice, but memory search will not work until the model does.

Choosing **Built-in (TF-IDF)** makes the built-in embedding profile your default. On first run Quilltap already creates that profile, named **Built-in TF-IDF**, and makes it the default, so the wizard then has nothing to change. If your default is another embedding profile, choosing Built-in here switches back to the built-in one, and Quilltap redoes its memory-search data in the background. If you choose a model from a real provider instead, the wizard creates a profile for it and makes it the default. Embedding calls to a real provider are paid, but they are small.

If you pick a provider but no model, the step counts as skipped. You can also click **Skip** and set up embeddings later; your current embedding profile stays as it is. See [Embedding Profiles](embedding-profiles.md).

## Step 5: Images (Optional)

If a selected provider can generate images, you can pick one and choose an image model. Images are used by the Lantern (the part of Quilltap that draws story backgrounds, avatars and other pictures). If no selected provider supports images, the step says so and you can skip it. See [Image Generation Profiles](image-generation-profiles.md).

## Step 6: Confirm and Save

The last step shows a summary table of the chat model, background model, embeddings and images you chose.

If you set up a chat provider and did not choose it for anything, a note under the table names it. The wizard does not make a connection profile for that provider. See "A provider I set up has no connection profile" below.

1. Click **Test All** to check your choices. This makes a few tiny paid calls, which cost a negligible amount. Quilltap sends a short message to your chat model and, if you picked a Manual background model, to that one too. It asks your embedding model to process one short line. Each row shows a check mark or a cross, and the note beside the button says what was tested.
2. Click **Save & Complete**. Quilltap creates or updates all the profiles together.
3. Click **Continue to Quilltap**.

Some things are not tested. Built-in (TF-IDF) has nothing to connect to. Image generation is left untested because a test would create, and charge you for, a real picture. Try the Lantern after you finish. Choosing an image provider here does not turn on story backgrounds (the pictures behind your chats). That feature starts switched off; turn it on in **Settings → Images → Story Backgrounds**. See [Story Backgrounds](story-backgrounds.md).

The saved profiles get automatic names, such as "Anthropic - model-name". The chat profile becomes your default. The cheap profile, if you chose Manual, gets a name starting "Cheap -".

## Mixed Setups

You can combine providers freely. For example, you could chat through Anthropic, compute embeddings through OpenAI, draw images through Google, and use a local Ollama model for background work. Each provider uses its own key.

## If Something Goes Wrong

### I cannot get past the Providers step

You need at least one selected provider with the **Chat** badge. Select one.

### Validation fails

Check the key for missing characters or spaces, confirm you picked the right provider, and make sure your account has credits. If both are fine, the provider may be unreachable. Try again in a minute. For Ollama or another local server, make sure it is running and that the address is right.

### No models appear

The provider may be down, or your key may not be allowed to list models. Click **Retry** or check the provider's status page.

### The wizard saved but chat does not work

Open the **Providers** card in **Settings**, open the provider, and check that the connection profile points at the right key. The attention strip at the top of Settings also lights up when a profile is missing its key.

### A provider I set up has no connection profile

The wizard makes a connection profile only for the chat model you choose, and for the background model if you chose **Manual**. If you set up a second chat provider and do not choose it for anything, the last step names it in a note under the summary table. Quilltap keeps an API key you validated, but it does not keep an address, such as the one for Ollama, unless a profile uses it. An embedding or image profile you saved earlier counts: if you skip that step now, the profile stays as it is and keeps its address, and the note says so.

To use that provider, do one of these:

- Before you save, click **Back** and choose the provider as the chat model or as a **Manual** background model.
- After you save, open **Settings**, go to the **Connections** group, and add a connection profile on the **Providers** card. [Connection Profiles](connection-profiles.md) gives the steps.

The note does not appear for a provider that already has a connection profile.

### Can I run the wizard again?

Yes. It is safe to re-run. It starts from your current setup and changes only what you edit.

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/settings/wizard")`

## Related Pages

- [Getting Started with Quilltap](startup-wizard.md) — The full first-run guide
- [API Keys Settings](api-keys-settings.md) — Managing API keys by hand
- [Connection Profiles](connection-profiles.md) — Fine-tuning a chat connection
- [Embedding Profiles](embedding-profiles.md) — Memory search setup
- [Image Generation Profiles](image-generation-profiles.md) — Image provider setup
- [Chat Settings: AI Services](chat-settings-ai-services.md) — The cheap LLM and related background settings
