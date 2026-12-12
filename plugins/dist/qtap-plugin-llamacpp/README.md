# llama.cpp Provider Plugin for Quilltap

Connects Quilltap to [llama.cpp](https://github.com/ggml-org/llama.cpp)'s `llama-server`, so any GGUF model you run yourself can be a chat model in Quilltap.

## Features

- **Chat completions** over `llama-server`'s `/v1/chat/completions`, streaming or not
- **Single-model and router servers**: a router lists every model it can load and loads on demand
- **Live model catalog** read from `/props`: the context size the server was started with, tool support, vision
- **Thinking** on its own channel (`reasoning_content`), with an effort level and a token budget
- **Image attachments** for models loaded with a vision projector
- **Tool calling** through the model's own chat template
- **The llama.cpp sampler set**: Top K, Min P, DRY, XTC, Typical P, Top N Sigma, Mirostat
- **Optional API key** for a server started with `--api-key`
- **Embeddings** from a second server started with `--embeddings`
- **Model management** on a router: download from Hugging Face, load, unload and delete


## Setup

1. Start a server, for example:

   ```bash
   llama-server -m /path/to/model.gguf --ctx-size 32768
   ```

2. In Quilltap, add a connection profile with provider **llama.cpp**.
3. Set **Base URL** to the server. The default is `http://localhost:9931`; older builds and the Docker images listen on 8080. A trailing `/v1` is accepted and ignored.
4. Click **Connect**, then **Fetch Models**, then **Auto-Configure** to read the context size and capabilities from the server.

## Profile options

| Key | Sent as | Notes |
|---|---|---|
| `enable_thinking` | `chat_template_kwargs.enable_thinking`, and `thinking_budget_tokens: 0` when off | Off by default |
| `reasoning_effort` | `reasoning_effort` and `chat_template_kwargs.reasoning_effort` | Only while thinking is on |
| `thinking_budget_tokens` | `thinking_budget_tokens` | Only while thinking is on |
| `request_timeout_seconds` | not sent | Wait for the server to accept a request; default 300 |
| `top_k`, `min_p`, `repeat_penalty`, `presence_penalty`, `frequency_penalty`, `seed` | same key | Sent only when set |
| `dry_multiplier`, `xtc_probability`, `xtc_threshold`, `typical_p`, `top_n_sigma`, `mirostat` | same key | Sent only when set |

Keys with no field in the editor can be set by hand in the profile's parameters: `chat_template_kwargs`, `repeat_last_n`, `dry_base`, `dry_allowed_length`, `dry_penalty_last_n`, `dynatemp_range`, `dynatemp_exponent`, `mirostat_tau`, `mirostat_eta`, `cache_prompt`, `id_slot`. Anything else is dropped.

## Model management

A `llama-server` started with no `-m` runs as a router: it keeps a cache of models and loads them on demand. For such a server the profile editor's **Manage Models** button lists the cache and can download a model by its Hugging Face name (`user/model` or `user/model:quant`), load it, unload it, pause and resume a download, and delete it.

The plugin implements `ProviderModelManager` from `@quilltap/plugin-sdk` (`describe`, `load`, `unload`, `download`, `remove`) and sets it as `plugin.text.modelManagement`. It uses the router's `/models`, `/models/load`, `/models/unload` and `/models/sse` routes. A server started with one model reports that it has nothing to manage.

## Embeddings

`--embeddings` restricts a server to embedding work, so run a second server for it:

```bash
llama-server -m nomic-embed-text.gguf --embeddings --port 9932 --ubatch-size 2048
```

Point an embedding profile's Base URL at that server. An embedding server refuses any input longer than `--ubatch-size` tokens (512 by default); the plugin shortens such an input by the token counts in the server's error and retries, so a long passage is embedded by its opening. Raise `--ubatch-size` to embed longer passages whole.

## Notes

- **Context size is fixed when the server starts.** Keep the profile's Max Context at or below `--ctx-size`.
- **System messages.** Many chat templates accept only one, at the start. The plugin merges Quilltap's leading system blocks into one.
- **Token usage** excludes the part of the prompt the server reused from its cache.
- Verified against `llama-server` build b12774.
