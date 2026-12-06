/**
 * Model management — for a provider whose own server keeps a collection of
 * models that can be changed over its API.
 *
 * A hosted provider has a fixed catalogue and nothing to manage. A local
 * runtime often has more to offer: it can download a model, load it into
 * memory, unload it and delete it. A plugin for such a runtime sets
 * `modelManagement` on its `TextProviderPlugin`, and Quilltap then shows a
 * **Manage Models** window in the connection-profile editor for that provider.
 *
 * Every method is addressed the way the rest of the plugin is: by the API key
 * of the profile (`''` when it has none) and its base URL. Quilltap rewrites a
 * `localhost` base URL for Docker before calling, as it does for chat.
 *
 * Errors are shown to the user as written, so throw an `Error` whose message
 * is a sentence worth reading ("No server answered at …"), not a status code.
 *
 * @module @quilltap/plugin-types/plugins/model-management
 */

/**
 * What a model on the provider's server is doing.
 *
 * - `downloading` — being fetched; report `download` progress when known.
 * - `incomplete` — a download that was paused or interrupted. Quilltap offers
 *   Resume, which calls `download` again with the same id.
 * - `unloaded` — on disk, not in memory. Quilltap offers Load.
 * - `loading` — on its way into memory.
 * - `loaded` — in memory and ready. Quilltap offers Unload.
 * - `sleeping` — loaded but idle in a way the server distinguishes. Treated
 *   as loaded.
 * - `unknown` — anything the plugin cannot place. Shown, with no actions but
 *   delete.
 */
export type ManagedModelStatus =
  | 'downloading'
  | 'incomplete'
  | 'unloaded'
  | 'loading'
  | 'loaded'
  | 'sleeping'
  | 'unknown';

/**
 * One model on the provider's server.
 */
export interface ManagedModel {
  /**
   * The name the server knows the model by. It is what a connection profile's
   * Model field holds, and what every action below is handed back.
   */
  id: string;
  /** What the model is doing now. */
  status: ManagedModelStatus;
  /** Whether the server will delete this model on request. */
  canRemove: boolean;
  /** Context window in tokens, when the server states it. */
  contextLength?: number;
  /** Size on disk in bytes, when the server states it. */
  sizeBytes?: number;
  /** Whether the model accepts image input, when the server states it. */
  supportsImages?: boolean;
  /**
   * How far a running download has got. Set it only while `status` is
   * `downloading` and only when the totals are known; Quilltap shows a moving
   * bar without figures when it is absent.
   */
  download?: {
    doneBytes: number;
    totalBytes: number;
  };
}

/**
 * What a provider's server holds, as `describe` reports it.
 */
export interface ModelServerState {
  /**
   * Whether this particular server can manage models. A plugin may support
   * management in general and still meet a server that cannot — one started
   * in a fixed, single-model mode, say. Return `false` with a `reason` for
   * that, rather than throwing: the address is right, there is simply nothing
   * to manage.
   */
  manageable: boolean;
  /** Why not, in a sentence fit to show, with the remedy where there is one. */
  reason?: string;
  /** How many models the server keeps in memory at once; `0` for no limit. */
  maxLoaded?: number;
  /**
   * Whether the server loads a model by itself when a request names it.
   * `false` tells the user to load a model before a profile uses it.
   */
  autoload?: boolean;
  /** The models, in the order to show them. Empty when not `manageable`. */
  models: ManagedModel[];
}

/**
 * The model-management half of a provider plugin.
 *
 * All five methods are required: a plugin that can do only some of them
 * should throw a clear `Error` from the rest, and report `canRemove: false`
 * on models it cannot delete.
 */
export interface ProviderModelManager {
  /**
   * Report what the server holds and what each model is doing.
   *
   * Quilltap calls this when the window opens and then every second or two
   * while anything is downloading or loading, so it should be quick — well
   * under a second in the common case. Throw when the server cannot be
   * reached or refuses the key.
   *
   * @param apiKey The profile's API key, or `''`
   * @param baseUrl The profile's base URL
   */
  describe(apiKey: string, baseUrl?: string): Promise<ModelServerState>;

  /**
   * Load a model into memory. Resolve once the server has accepted the
   * request; `describe` reports `loading` and then `loaded`.
   */
  load(apiKey: string, baseUrl: string | undefined, model: string): Promise<void>;

  /**
   * Unload a model from memory. Quilltap also calls this to pause a model
   * that is `downloading`.
   */
  unload(apiKey: string, baseUrl: string | undefined, model: string): Promise<void>;

  /**
   * Start fetching a model, or resume one that is `incomplete`.
   *
   * `model` is whatever the user typed (or the id of an incomplete model), so
   * validate it and throw a message that says what form the name must take.
   * Resolve as soon as the server has accepted the request — the download
   * runs on the server, and its progress is read through `describe`. Do not
   * hold the call open until the download ends.
   */
  download(apiKey: string, baseUrl: string | undefined, model: string): Promise<void>;

  /**
   * Delete a model from the server. Quilltap asks the user to confirm first
   * and offers this only for a model whose `canRemove` is true.
   */
  remove(apiKey: string, baseUrl: string | undefined, model: string): Promise<void>;
}
