---
url: /setup
---

# Getting Started with Quilltap

> **[Open this page in Quilltap](/)**

Quilltap is an AI workspace for writers, worldbuilders and roleplayers. You create characters, talk with them in chats, and keep projects and files alongside them. The characters are played by an AI model that runs on a service you connect, so before your first chat you need to tell Quilltap which service to use. This page walks you through the whole first-run process, from the first screen to your first conversation. You do not need to find anything: Quilltap opens the first-run screens by itself the first time you start it.

## What You Will Do

The first time you open Quilltap it takes you through these steps in order. The first three screens are marked **Step 1 of 3**, **Step 2 of 3** and **Step 3 of 3**:

1. **Encryption key.** Quilltap creates a key that protects your stored data and your API keys. You can add an optional passphrase.
2. **Your profile.** You enter your name and choose a role, so characters know who they are talking to.
3. **The AI Stack Setup Wizard.** You choose an AI provider, enter its API key, and pick a model. You can also set up memory search and image generation here. Only chat is required.
4. **Your first chat.** You pick a character and start talking.

If you already have an API key, or a key file exported from another Quilltap, you can replace steps 2 and 3 with **Quick Setup**, a single page. See "Quick Setup: The Short Way" below.

Allow about ten minutes if you already have an API key, longer if you still need to create an account with a provider.

## Words You Will Meet

Quilltap uses a few terms that are common in AI tools. Here they are in plain words.

- **LLM (large language model), or "model."** The AI program that writes the replies. GPT, Claude, Gemini, Llama and Mistral are families of models, and each family has several versions, such as a large one and a small one. Models differ in quality, speed and price.
- **Provider.** The company or program that runs a model for you. OpenAI, Anthropic, Google and OpenRouter are providers. Ollama is a provider that runs models on your own computer.
- **API key.** A long secret string that proves to a provider that requests come from your account. The provider bills your account for what Quilltap uses. Treat a key like a password: anyone who has it can spend your money.
- **Connection profile.** A saved setup in Quilltap that says "use this model from this provider, with this key." Characters chat through a connection profile, so a chat cannot start until at least one exists. The setup wizard creates your first one. You can make more later, for example one for a cheap model and one for a stronger model.
- **Token.** The unit providers use to measure text and to charge you. A token is roughly four characters of English, or about three quarters of a word.
- **Embedding.** A way of turning text into numbers so a program can find text with a similar meaning. Quilltap uses embeddings to find the right memories for a character during a chat. An embedding profile says which service computes them.
- **Cheap LLM.** A smaller, cheaper model that Quilltap uses for background chores such as chat titles, summaries and memory extraction, so your main model is used only for conversation.

How they fit together: you sign up with a **provider**, the provider gives you an **API key**, and the key lets Quilltap use that provider's **models**. A **connection profile** records which model and key a chat should use.

## What It Costs

Quilltap is free. The AI services are not, except Ollama.

- **Cloud providers charge per token.** They bill your account for the text Quilltap sends (your message plus the conversation so far, the character's description and any memories it adds) and for the text the model writes back. A short reply from a small model costs a fraction of a cent. A long reply from a large model costs more. Prices differ a great deal between models, so check the provider's pricing page before you choose.
- **Long conversations cost more per message.** Each reply sends the earlier conversation again, so the cost of a message grows as the chat gets longer.
- **Background work also costs a little.** Titles, summaries and memory extraction use the cheap model (see Step 4), and memory search may use an embedding service. These calls are small.
- **Pictures cost extra.** Image generation, if you set it up, is billed per picture by the image provider.
- **Ollama costs nothing per message**, because the model runs on your own computer.

To watch your spending, open **Settings**, go to the **Composer & Display** group and open the **Token Display** card. Its checkboxes (all off at first) show token counts and an estimated cost on each message and a running total for the chat. The figures are estimates. See [Background Models and Chat Services](chat-settings-ai-services.md). Your provider's website also shows your balance and usage, and most let you set a monthly spending limit. Setting one is a good idea at the start.

## Step 1: The Encryption Key

The first screen is titled **Welcome to Quilltap**. Quilltap generates an encryption key to protect the data it stores, including your API keys. You do not have to do anything except choose whether to add a passphrase. (Quilltap calls this key your recovery key, because it is what you need to recover your data.)

- **Passphrase (optional).** If you type one, you must also type it again in **Confirm passphrase**, and it must be at least 8 characters. Quilltap then asks for the passphrase on its unlock screen every time it starts. If you leave the field empty, Quilltap starts without asking.
- Click **Set Up with Passphrase** or **Set Up without Passphrase**.

Quilltap then shows the recovery key on a screen titled **Save your recovery key**, marked **Step 1 of 3**. It is shown only once. **Save the recovery key somewhere safe**, such as a password manager or a place that is not this computer. The screen gives you two ways to take it:

- **Copy** puts the key on your clipboard. If the browser refuses to copy, the screen says so. Use **Download as file**, or select the key with the mouse and copy it yourself.
- **Download as file** saves a text file named `quilltap-recovery-key.txt`. The file holds the key, the date it was created and one line saying what it is for. Quilltap builds the file in your browser; the key is not sent anywhere. Move the file somewhere safe, because anyone who has it and your data can open the data.

**Details** opens a note on the environment variable: if you ever need to recover your data without a passphrase, you will need to supply the key as the `ENCRYPTION_MASTER_PEPPER` environment variable.

When you have saved the key, tick **I've saved it**. **Continue to Quilltap** stays greyed out until you do. It takes you to the next step.

If you start Quilltap with that environment variable already set, the first screen is **Secure Your Encryption Key** instead. It offers **Store Key File**, which saves the key in an encrypted file so Quilltap can start without the variable in future (with an optional passphrase), and **Skip for Now**.

Quilltap re-encrypts its databases when you submit the form. If the databases do not reopen on the first try, the key screen also asks you to stop and restart Quilltap once, and its button reads **Continue Anyway** instead of **Continue to Quilltap**. It too waits for **I've saved it**. Your key and data are safe in that case. Restarting is the fix.

If you set a passphrase, you will see an unlock screen each time Quilltap starts, and nothing works until you enter it. If you forget the passphrase, the key from the **Save your recovery key** screen is the way back in, and with neither your data cannot be recovered. You can change or remove the passphrase later: open **Settings**, go to the **Security** group and open the **Encryption Passphrase** card. See [Database Protection](database-protection.md).

## Step 2: Your Profile

The **Set Up Your Profile** screen, marked **Step 2 of 3**, asks two questions.

1. **What should we call you?** Enter your name. Characters greet you by it, and the home page uses it in its greeting.
2. **How would you describe your role?** Choose one. The choice gives characters a short description of you. **The Resident** is selected by default.
   - **The Proprietor** is the owner of the workspace, focused on getting things done. Direct and practical.
   - **The Resident** is a regular who is here to talk with the characters. Curious and sociable.
   - **The Author** is a creative mind who shapes worlds. Imaginative and expressive, with a storyteller's eye.

Above the form, **Take the Express Route** opens Quick Setup, which replaces this screen and the wizard that follows with one page. The next section describes it.

Click **Continue**. Quilltap creates a character that you control, and it becomes the default conversation partner of every installed character that does not have one. You can change your name, avatar and description at any time from Aurora (the characters area).

## Quick Setup: The Short Way

Quick Setup is a one-page alternative to the profile screen and the six-step wizard. Use it when you already have an API key, or a key file exported from another Quilltap, and want to reach the home page fast. It works only with API keys: if you run models on your own computer with Ollama or llama.cpp, use the full wizard. To open it, click **Take the Express Route** near the top of the **Set Up Your Profile** screen. The page is titled **The Express Route** and marked **Step 3 of 3**, because it covers the profile and the AI setup together.

1. **What should we call you?** Enter your name. Quick Setup gives you the role **The Resident**. You can change your name and description later from Aurora (the characters area).
2. **Your Credentials.** Give Quilltap at least one key from a provider that can chat. There are two ways, and you can use both.
   - **Import a Quilltap key file.** Choose the file under **Key file**, type the passphrase it was exported with, and click **Import Keys**. A key that is already stored under the same provider and label is left alone. To make a key file, see [API Keys Settings](api-keys-settings.md).
   - **Or enter your keys.** Paste a key into the field next to its provider, then click **Check Keys**. Quilltap sends a small test request for each key you typed and saves a key only if the provider accepts it. A check mark appears beside each provider that has a key. Keys saved this way are labeled with the provider name followed by "(Quick Setup)". If the same key is already stored for that provider, for example because you ran setup in another browser tab, Quilltap uses the stored key instead of saving a second copy.
3. **Your Conversationalist.** Choose the model your characters talk through. The list appears once a chat-capable provider has a key. If more than one does, a **Provider** list appears first. If you are unsure, pick a mid-priced model, because the largest models cost the most.
4. **The Memory Engine.** This sets how characters search their memories. Quilltap picks the first embedding model from a provider you gave a key for. If none of your providers offers embeddings, it picks **Built-in (TF-IDF)**, which is free and matches by shared words rather than meaning. You can change the choice.
5. Click **Finish and Enter Quilltap**. The button stays greyed out until you have a name, a model, and no typed key left unchecked.

Quilltap then creates your profile, a default connection profile named like "Anthropic - model-name", and, if you chose a provider's embedding model, a default embedding profile. It sets the background model (the cheap LLM) to **Provider Cheapest**, which uses your chat provider's cheapest suitable model. It starts the background jobs that prepare memory search and the built-in help, and opens the home page. Those jobs keep running for a few minutes. With a provider's embedding model they make small paid calls.

Quick Setup leaves out some things. Do them later in **Settings**, or use the full wizard:

- **Providers that need an address.** Ollama, llama.cpp and OpenAI-Compatible servers are not listed. Click **the full tour** on the Quick Setup page to go back to the regular steps.
- **Image generation.** No image profile is created. See [Image Generation Profiles](image-generation-profiles.md).
- **A hand-picked background model.** See [Chat Settings: AI Services](chat-settings-ai-services.md).
- **Test All.** Quick Setup checks each key but does not send a test message to the model. If your first chat fails, see "If Something Goes Wrong" below.

## Step 3: Connect an AI Provider

The next screen is the AI Stack Setup Wizard, marked **Step 3 of 3** above its own row of steps. It is the quickest way to connect a provider, so use it rather than setting things up by hand. The wizard has six steps: Providers, API Keys, Models, Embeddings, Images and Confirm. [AI Stack Setup Wizard](setup-wizard.md) describes each one.

Before you start, decide on a provider and get an API key from it. The next two sections help you choose and show how to get a key. Then:

1. On **Providers**, click the card of the provider you chose. It shows a check mark. Click **Next**.
2. On **API Keys**, paste your key and click **Validate**. Quilltap sends a tiny test request. When it says "Connection validated successfully", click **Next**. (Ollama needs an address instead of a key.)
3. On **Models**, choose a **Primary Chat Model**. This is the model your characters will talk through. If you are unsure, pick a mid-priced model from the provider's list, because the largest models cost the most. Leave **Background Model (Cheap LLM)** on **Auto (Recommended)**. Click **Next**.
4. On **Embeddings** and **Images**, you can click **Skip**. Both are optional.
5. On **Confirm**, click **Test All** to make sure the model answers (this sends one short message, which costs a negligible amount). Then click **Save & Complete** and **Continue to Quilltap**.

The wizard saves your first connection profile, named like "Anthropic - model-name", and makes it your default.

## Choosing a Provider

You only need one provider that can chat. Here are the common choices.

| Provider | Good for | Cost |
|---|---|---|
| **OpenRouter** | One key that reaches models from many companies. A good first choice because you can try several models without making several accounts. | Pay as you go. Some models are free. |
| **Anthropic** (Claude) | Long conversations, creative writing and roleplay. | Pay as you go. |
| **OpenAI** (GPT) | Reliable general use. Also offers image generation and embeddings. | Pay as you go. |
| **Google Gemini** | Chat, image generation and web search from one account. | Pay as you go. |
| **Ollama** | Running models on your own computer. No key, no per-message cost, and nothing leaves your machine. Needs a reasonably powerful computer. | Free. |

Quilltap also supports Grok (xAI), DeepSeek, Z.AI (GLM), NanoGPT, and any server that speaks the OpenAI format (choose **OpenAI-Compatible** and enter the server's address). For advice on which models suit which kind of writing, see [Provider Recommendations](provider-recommendations.md).

## Getting an API Key

Each provider creates keys on its own website, and those pages change from time to time. In general:

1. Create an account on the provider's site (for example openrouter.ai, console.anthropic.com or platform.openai.com).
2. Add a payment method or buy credits. Most providers will not answer requests until you have a balance. Starting with $5 to $10 is plenty for trying things out.
3. Find the **API keys** page in your account and create a new key. Name it "Quilltap" so you can recognize it later.
4. Copy the key at once. Most providers show it only one time.

Keep the key private and do not paste it anywhere except Quilltap. Chat usage is billed to your account by the provider, not by Quilltap.

## Using Ollama Instead

Ollama runs models on your own computer, so it needs no key.

1. Install Ollama from ollama.com.
2. Open a terminal and download a model, for example `ollama pull llama3.2`. Models are several gigabytes each.
3. Make sure Ollama is running. It usually starts by itself. If it does not, run `ollama serve`. It listens at `http://localhost:11434`.
4. In the wizard, choose **Ollama**. The default address is already filled in. Click **Validate**.

If you run Quilltap in Docker and Ollama on the host machine, you can still enter `http://localhost:11434`. Inside Docker, Quilltap rewrites a `localhost` address so that it reaches the host machine. Ollama must be running on the host.

## Step 4: Memory Search and the Background Model

Two choices in the wizard are worth understanding, because they control cost and memory.

**Background model (cheap LLM).** On the models step, the wizard offers **Auto (Recommended)**, which uses the cheapest suitable model from your main provider, or **Manual**, where you pick a provider and model yourself. The default is fine for almost everyone. With Ollama there is little cost difference, because everything is local.

**Embeddings (memory search).** Characters remember past conversations through the Commonplace Book (a character's long-term memory). To find the right memory at the right moment, Quilltap needs an embedding profile. You do not have to do anything: on first run Quilltap creates a profile named **Built-in TF-IDF** and makes it the default. It is free, needs no key and matches by shared words rather than by meaning.

In the wizard you can leave this step alone (**Skip**, or choose **Built-in (TF-IDF)**, which changes nothing and keeps that profile). Or you can pick a model from a provider that offers embeddings, such as OpenAI, OpenRouter, NanoGPT or Ollama. The wizard then creates an embedding profile for it and makes it the default. A real embedding model finds memories by meaning, so it is more precise, and it costs a small amount per memory. See [Embedding Profiles](embedding-profiles.md).

## Step 5: Start Your First Chat

When the wizard finishes, click **Continue to Quilltap**. You arrive on the home page (see [Homepage](homepage.md)). Quilltap ships with two help characters, Lorian and Riya, who can answer questions about Quilltap itself. You can also make your own. A chat with a character is held in the Salon, Quilltap's chat screen.

To start a chat:

1. On the home page, click a character's portrait in **The Company**, or click **Start a Chat** at the top.
2. A dialog opens, titled **Start Chat** (with the character's name if you clicked a portrait). If you used **Start a Chat**, choose a character first.
3. Check the **Connection Profile** field. It should show the profile the wizard made. If it says **Select a profile**, choose one.
4. Click **Start Chat**.
5. Type a message in the box at the bottom and press **Enter**.
6. Wait for the reply. It appears as it is written. Each reply is a paid call to your provider (see "What It Costs").

To make a character of your own, open **Characters** on the left rail and create one with a name and a description of who they are. [Creating Characters](character-creation.md) explains the fields. [Chats Overview](chats.md) covers what you can do in a conversation.

## If Something Goes Wrong

### The wizard says my key was not accepted

Check that you copied the whole key with no extra spaces, that you chose the matching provider, and that your provider account has credits or a payment method. If you use an OpenAI-compatible server, check the address you entered. The provider only says it "did not accept" the key, so these checks are the way to narrow it down.

### Quick Setup shows no models

The model list appears only after a provider that can chat has a key. If you typed a key, click **Check Keys**. If the list fails to load, click **Retry**. An empty list usually means the key is not allowed to list models.

### The first screen shows Retry

Quilltap could not find out whether its encryption key is ready. The server may still be starting. Wait a few seconds and click **Retry**.

### The Start Chat dialog says "No connection profiles available"

Quilltap has no way to reach a model yet. Click **Add an AI provider** in that message, or run the wizard again from **Settings** under **Connections** (the **AI Stack Setup Wizard** card). You can also open the **Providers** card and add a connection profile by hand. Mark it as the default so new characters use it.

### I get "rate limit" or "insufficient credits" errors

A rate limit means you sent requests too quickly. Wait a minute and try again. Insufficient credits means the provider account is out of balance. Add funds on the provider's site.

### Ollama will not connect

Make sure Ollama is running, that it is on port 11434, and that you pulled at least one model. Open `http://localhost:11434` in a browser. If it answers, Ollama is up.

### Replies are slow

Large models take longer, and cloud models depend on your internet connection. Try a smaller or faster model. With Ollama, a smaller model such as `llama3.2:3b` helps.

### The character does not remember earlier chats

Memory needs an embedding profile and a background model. Check the embedding profile in the **Providers** card and the background model in the **Cheap LLM Settings** card, both in **Settings** under **Connections**. A brand-new character has nothing to remember until a few messages have passed. Memory extraction happens in the background, so allow a moment. Failed background tasks appear in the **Tasks Queue** card under **Data & Maintenance**.

## Where Things Live Afterward

| To do this | Go to |
|---|---|
| Re-run the setup wizard | **Settings**, **Connections**, **AI Stack Setup Wizard** |
| Add keys and profiles by hand | **Settings**, **Connections**, **Providers** |
| Choose the background model | **Settings**, **Connections**, **Cheap LLM Settings** |
| Change themes | **Settings**, **Appearance** |
| See failed background tasks | **Settings**, **Data & Maintenance**, **Tasks Queue** |

## In-Chat Navigation

Characters with help tools enabled can navigate directly to this page:

`help_navigate(url: "/setup")`

## Related Pages

- [AI Stack Setup Wizard](setup-wizard.md) — Each wizard step in detail
- [API Keys Settings](api-keys-settings.md) — Adding, testing and removing keys by hand
- [Connection Profiles](connection-profiles.md) — Models, temperature and other profile options
- [Embedding Profiles](embedding-profiles.md) — Memory search setup
- [Provider Recommendations](provider-recommendations.md) — Which models suit which uses
- [Creating Characters](character-creation.md) — Making your own characters
- [Homepage](homepage.md) — What the home page shows
- [Settings](settings.md) — The Settings page and its groups
