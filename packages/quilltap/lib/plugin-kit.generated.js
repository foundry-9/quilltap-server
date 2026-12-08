// GENERATED FILE — DO NOT EDIT BY HAND.
// The CLI's plugin kit, bundled from lib/cli-core/plugins/index.ts
// by scripts/build-cli-core.mjs. Regenerate with `npm run build:cli-core`.
"use strict";var A=Object.defineProperty;var pe=Object.getOwnPropertyDescriptor;var ce=Object.getOwnPropertyNames;var de=Object.prototype.hasOwnProperty;var r=(e,t)=>A(e,"name",{value:t,configurable:!0});var me=(e,t)=>{for(var n in t)A(e,n,{get:t[n],enumerable:!0})},ge=(e,t,n,l)=>{if(t&&typeof t=="object"||typeof t=="function")for(let o of ce(t))!de.call(e,o)&&o!==n&&A(e,o,{get:()=>t[o],enumerable:!(l=pe(t,o))||l.enumerable});return e};var fe=e=>ge(A({},"__esModule",{value:!0}),e);var Ge={};me(Ge,{PLUGIN_KINDS:()=>F,TEMPLATE_DEV_DEPENDENCIES:()=>H,checkPlugin:()=>ne,findQuilltapCheckout:()=>U,formatIssuePath:()=>K,isPluginName:()=>x,pluginFolderName:()=>B,pluginNameFromFolder:()=>V,pluginTemplateFiles:()=>ue});module.exports=fe(Ge);var g=require("node:fs"),h=require("node:path");var he=["ask_carina","attach_image","describe_image","doc_copy_file","doc_create_folder","doc_delete_blob","doc_delete_file","doc_delete_folder","doc_focus","doc_grep","doc_insert_text","doc_list_blobs","doc_list_files","doc_move_file","doc_move_folder","doc_open_document","doc_read_blob","doc_read_file","doc_read_frontmatter","doc_read_heading","doc_str_replace","doc_update_frontmatter","doc_update_heading","doc_write_blob","doc_write_file","edit_custom_tool","edit_memory","find_documents","generate_image","help_navigate","help_search","help_settings","inventory_archive","inventory_create","inventory_equip","inventory_give","inventory_list","inventory_read","inventory_unequip","inventory_update","keep_image","list_documents","list_images","list_mail","log_create_entry","log_grep","log_read","lookup_atlas","lookup_character","lookup_chat_state","lookup_conversations","lookup_group","lookup_memories","lookup_messages","lookup_project","lookup_wardrobe","project_info","read_conversation","read_mail","read_memory","read_messages","request_full_context","rng","run_custom","run_sql","search","search_web","self_inventory","send_mail","show_image","state","submit_final_response","terminal_list","terminal_read","theme_check_contrast","theme_lookup_hooks","theme_lookup_tokens","theme_propose","theme_read_draft","upsert_annotation","wardrobe_archive","wardrobe_create","wardrobe_history","wardrobe_list","wardrobe_read","wardrobe_rollback","wardrobe_take_off","wardrobe_update","wardrobe_wear","whisper"],_e=new Set(he);function I(e){return _e.has(e)}r(I,"isReservedToolName");function b(e,t="Unknown error"){if(e instanceof Error)return e.message;if(typeof e=="string")return e;if(e==null)return t;if(typeof e=="object"){let l=e.message;if(typeof l=="string")return l}let n;try{n=String(e)}catch{return t}return n==="[object Object]"?t:n}r(b,"getErrorMessage");var T=require("node:path");var N,R;if(typeof __non_webpack_require__<"u")N=__non_webpack_require__,R=__non_webpack_require__("module");else{let e=require("node:module");N=e.createRequire(process.cwd()+"/"),R=e}function ye(e=process.cwd()){return(0,T.join)(e,"plugins","dist")}r(ye,"bundledPluginsDir");function L(e=process.cwd()){return(0,T.join)(ye(e),"_sdk")}r(L,"hostSdkDir");var ke={"@quilltap/plugin-sdk":"index.js","@quilltap/plugin-sdk/runtime":"runtime.js","@quilltap/plugin-sdk/openai-compatible":"openai-compatible.js"},Ee=["@quilltap/plugin-sdk","@quilltap/plugin-sdk/runtime","@quilltap/plugin-sdk/openai-compatible","zod","react","react/jsx-runtime","react/jsx-dev-runtime","react-dom"],be=["zod"],Pe=new Set(["react","react/jsx-runtime","react/jsx-dev-runtime","react-dom"]),we=new Set(Ee);function W(e){return we.has(e)?!0:be.some(t=>e.startsWith(`${t}/`))}r(W,"isHostLentModule");function Te(e){return W(e)&&!Pe.has(e)}r(Te,"isLentFirst");function q(e,t){try{return N.resolve(e,{paths:[t]})}catch{return null}}r(q,"resolveModuleFrom");function X(e,t){return(0,T.resolve)(e,t||"index.js")}r(X,"resolvePluginMain");function Se(e){delete N.cache[e];try{let t=N.resolve(e);delete N.cache[t]}catch{}}r(Se,"clearRequireCache");var Ne=/\.[cm]?tsx?$/;function Z(e,t){let n=t.appRoot??process.cwd(),l=(0,T.join)(n,"node_modules"),o=R._nodeModulePaths(l),s=t.sdkFrom==="node-modules"?null:L(n),k=R._resolveFilename,m=r((w,i,p,_)=>{let f=ke[i];return f&&s!==null?(0,T.join)(s,f):k.call(w,i,{filename:(0,T.join)(l,"react","index.js"),paths:o},p,_)},"resolveLent");R._resolveFilename=r(function(i,p,_,f){if(Te(i))try{let u=m(this,i,_,f);return t.log?.("Lent host module to plugin",{request:i,parent:p?.filename,resolved:u}),u}catch{}try{let u=k.call(this,i,p,_,f);return i===e&&u!==e&&Ne.test(u)?(t.log?.("Loading the named main file, not its TypeScript sibling",{modulePath:e,offered:u}),e):u}catch(u){if(W(i))try{let E=m(this,i,_,f);return t.log?.("Lent host module to plugin",{request:i,parent:p?.filename}),E}catch{}throw u}},"lendingResolveFilename"),t.fresh&&Se(e);try{return N(e)}finally{R._resolveFilename=k}}r(Z,"loadPluginModuleFile");function U(e){let t=(0,h.resolve)(e);for(;;){if((0,g.existsSync)((0,h.join)(L(t),"index.js"))&&(0,g.existsSync)((0,h.join)(t,"packages","plugin-sdk","package.json")))return t;let n=(0,h.dirname)(t);if(n===t)return null;t=n}}r(U,"findQuilltapCheckout");function Re(e){let t=U(e);if(t){let l=L(t),o=(0,h.join)(l,"runtime.js");return{source:"checkout",appRoot:t,indexPath:(0,h.join)(l,"index.js"),runtimePath:(0,g.existsSync)(o)?o:null}}let n=q("@quilltap/plugin-sdk",e);return n?{source:"node-modules",appRoot:e,indexPath:n,runtimePath:q("@quilltap/plugin-sdk/runtime",e)}:null}r(Re,"locateSdk");function K(e){let t="";for(let n of e)typeof n=="number"?t+=`[${n}]`:t+=t?`.${String(n)}`:String(n);return t}r(K,"formatIssuePath");function y(e){return e!==null&&typeof e=="object"&&!Array.isArray(e)}r(y,"isRecord");async function ee(e,t,n){let l;try{return await Promise.race([Promise.resolve(e),new Promise((o,s)=>{l=setTimeout(()=>s(new Error(`${n} did not answer within ${t/1e3} seconds`)),t)})])}finally{l&&clearTimeout(l)}}r(ee,"withTimeout");var C={LLM_PROVIDER:"provider",EMBEDDING_PROVIDER:"provider",IMAGE_PROVIDER:"provider",TOOL_PROVIDER:"tool",SEARCH_PROVIDER:"search",SYSTEM_PROMPT:"system prompt"},ve=new Set([...Object.keys(C),"MODERATION_PROVIDER","API_ROUTES"]),xe=[["text","LLM_PROVIDER"],["image","IMAGE_PROVIDER"],["embedding","EMBEDDING_PROVIDER"]];function Ae(e){let t=/\bcreateLogger:\s*(['"])(__quilltap_[a-z0-9_]+)\1/.exec(e);return t?t[2]:null}r(Ae,"inlineSdkSignature");var te=new Set(["none","read","write","destroy"]);function Ie(e){return typeof e=="string"?te.has(e)?e:null:y(e)&&typeof e.max=="string"&&te.has(e.max)&&typeof e.of=="function"?`computed (at most ${e.max})`:null}r(Ie,"describeEffect");var $=["log","info","warn","error","debug"],Le=50;async function Oe(e,t){let n=$.map(l=>console[l]);for(let l of $)console[l]=(...o)=>{e.length<Le&&e.push(o.map(s=>typeof s=="string"?s:b(s)).join(" "))};try{return await t()}finally{$.forEach((l,o)=>{console[l]=n[o]})}}r(Oe,"withConsoleCaptured");async function ne(e,t={}){let n=(0,h.resolve)(e),l=t.callTimeoutMs??1e4,o={dir:n,name:null,version:null,main:null,capabilities:[],contract:null,sdkVersion:null,sdk:null,permissions:null,tools:[],output:[],errors:[],warnings:[],valid:!1},s=r((a,c,d)=>o.errors.push({code:a,path:c,message:d}),"error"),k=r((a,c,d)=>o.warnings.push({code:a,path:c,message:d}),"warning"),m=r(()=>(o.valid=o.errors.length===0,t.log?.("Plugin checked",{dir:n,valid:o.valid,errors:o.errors.length,warnings:o.warnings.length}),o),"done");if(!(0,g.existsSync)(n)||!(0,g.statSync)(n).isDirectory())return s("NOT_A_FOLDER",null,`${n} is not a folder.`),m();let w=(0,h.join)(n,"manifest.json");if(!(0,g.existsSync)(w))return s("MANIFEST_MISSING","manifest.json","There is no manifest.json in the plugin folder."),m();let i;try{let a=JSON.parse((0,g.readFileSync)(w,"utf8"));if(!y(a))throw new Error("it is not a JSON object");i=a}catch(a){return s("MANIFEST_UNREADABLE","manifest.json",`manifest.json cannot be read: ${b(a)}`),m()}o.name=typeof i.name=="string"?i.name:null,o.version=typeof i.version=="string"?i.version:null,o.contract=typeof i.contract=="number"?i.contract:null,o.sdkVersion=typeof i.sdkVersion=="string"?i.sdkVersion:null,o.main=typeof i.main=="string"&&i.main?i.main:"index.js",o.permissions=y(i.permissions)?i.permissions:null;let p=Re(n);if(!p)return s("SDK_NOT_FOUND",null,'@quilltap/plugin-sdk is not installed in the plugin folder, so there is no contract to check against. Run "npm install" there first.'),m();let _=p.source==="checkout"?"host-copy":"node-modules",f=r((a,c)=>Z(a,{fresh:c,appRoot:p.appRoot,sdkFrom:_,log:t.log}),"load"),u;try{if(u=f(p.indexPath,!1),typeof u.safeValidateManifest!="function"||typeof u.assessContract!="function")throw new Error("it is not a contract-1 @quilltap/plugin-sdk")}catch(a){return s("SDK_NOT_FOUND",null,`The SDK at ${p.indexPath} cannot be loaded: ${b(a)}`),m()}o.sdk={source:p.source,path:p.indexPath,version:u.SDK_VERSION};let E=u.safeValidateManifest(i);if(!E.success)for(let a of E.errors.issues){let c=K(a.path);s("MANIFEST_INVALID",c?`manifest.json: ${c}`:"manifest.json",`${c||"manifest"}: ${a.message}`)}let S=E.success?E.data.capabilities:(Array.isArray(i.capabilities)?i.capabilities:[]).filter(a=>typeof a=="string"&&ve.has(a));o.capabilities=[...S];let M=u.assessContract({name:o.name??void 0,contract:i.contract,sdkVersion:i.sdkVersion},u.SDK_VERSION);M.ok||s(M.code,"manifest.json: contract",M.message);let z=(0,h.join)(n,"package.json");if((0,g.existsSync)(z))try{let a=JSON.parse((0,g.readFileSync)(z,"utf8")),c=y(a)&&y(a.quilltap)?a.quilltap:null;if(!c)s("STAMP_MISSING","package.json: quilltap",'package.json has no "quilltap" stamp; the build writes it with stampPackageJson().');else for(let d of["contract","sdkVersion"])c[d]!==i[d]&&s("STAMP_MISMATCH",`package.json: quilltap.${d}`,`package.json says quilltap.${d} is ${JSON.stringify(c[d])}; manifest.json says ${JSON.stringify(i[d])}. Rebuild, so the build stamps both.`)}catch(a){s("PACKAGE_UNREADABLE","package.json",`package.json cannot be read: ${b(a)}`)}let J=[...new Set(S.map(a=>C[a]).filter(a=>!!a))];J.length>1&&s("TWO_FAMILIES","manifest.json: capabilities",`One plugin provides one of provider, tool, search or system prompt; this one declares ${J.join(" and ")}. Split it into two plugins.`),S.includes("API_ROUTES")&&(Array.isArray(i.apiRoutes)?i.apiRoutes:[]).forEach((c,d)=>{y(c)&&typeof c.handler=="string"&&!(0,g.existsSync)((0,h.join)(n,c.handler))&&s("ROUTE_HANDLER_MISSING",`manifest.json: apiRoutes[${d}].handler`,`The handler file ${c.handler} does not exist.`)});let D=X(n,o.main);if(!(0,g.existsSync)(D))return s("MAIN_MISSING",o.main,`The main file ${o.main} does not exist. Build the plugin first.`),m();let Q=(0,g.readFileSync)(D,"utf8"),Y=Ae((0,g.readFileSync)(p.indexPath,"utf8")),j=Y!==null&&Q.includes(Y);if(!j&&p.runtimePath)try{let a=f(p.runtimePath,!1);j=typeof a.SDK_RUNTIME_MARKER=="string"&&Q.includes(a.SDK_RUNTIME_MARKER)}catch(a){t.log?.("SDK runtime not loaded; its marker is not looked for",{error:b(a)})}return j&&k("RUNTIME_INLINE",o.main,`${o.main} carries its own copy of @quilltap/plugin-sdk. Mark @quilltap/plugin-sdk, its subpaths and zod external when bundling (HOST_PROVIDED_MODULES); Quilltap lends them.`),await Oe(o.output,async()=>{let a;try{a=f(D,!0)}catch(d){s("LOAD_FAILED",o.main,`${o.main} failed to load: ${b(d)}`);return}for(let d of S){let v=u.checkExportShape(d,a);v.ok||s("EXPORT_SHAPE",o.main,v.error)}let c=u.readModuleExport(a,"plugin");if(y(c)&&S.some(d=>C[d]==="provider"))for(let[d,v]of xe)c[d]!==void 0&&!S.includes(v)&&s("PROVIDER_PART_UNDECLARED","manifest.json: capabilities",`plugin.${d} is present but the manifest does not declare ${v}; Quilltap ignores an undeclared part.`);S.includes("TOOL_PROVIDER")&&y(c)&&typeof c.getToolDefinitions=="function"&&await Me(c,i,o,l,s,k)}),m()}r(ne,"checkPlugin");async function Me(e,t,n,l,o,s){let k=y(t.defaultConfig)?t.defaultConfig:{},m;try{m=await ee(e.getToolDefinitions(k),l,"plugin.getToolDefinitions")}catch(p){o("TOOL_DEFINITIONS_FAILED",n.main,`plugin.getToolDefinitions(defaultConfig) failed: ${b(p)}`);return}if(!Array.isArray(m)){o("TOOL_DEFINITIONS_FAILED",n.main,"plugin.getToolDefinitions(defaultConfig) must answer an array of tool definitions.");return}let w={};if(typeof e.getToolEffects=="function")try{let p=await ee(e.getToolEffects(k),l,"plugin.getToolEffects");y(p)?w=p:s("TOOL_EFFECTS_FAILED",n.main,"plugin.getToolEffects(defaultConfig) did not answer an object; every tool counts as write.")}catch(p){s("TOOL_EFFECTS_FAILED",n.main,`plugin.getToolEffects(defaultConfig) failed (${b(p)}); every tool counts as write.`)}let i=new Set;m.forEach((p,_)=>{let f=y(p)&&y(p.function)?p.function:null,u=f&&typeof f.name=="string"?f.name:"";if(!u){o("TOOL_NAME_MISSING",`getToolDefinitions()[${_}]`,`Tool definition ${_} has no function.name.`);return}if(i.has(u)){o("TOOL_NAME_DUPLICATE",`getToolDefinitions()[${_}]`,`Two tools are named ${u}.`);return}i.add(u),I(u)&&o("TOOL_NAME_RESERVED",`getToolDefinitions()[${_}]`,`The tool name ${u} belongs to a built-in Quilltap tool; Quilltap refuses it. Choose another name.`);let E=Ie(w[u]);n.tools.push({name:u,effect:E}),E===null&&s("TOOL_EFFECT_UNDECLARED",`getToolEffects().${u}`,`The tool ${u} declares no effect, so it counts as write and is withheld from turns that may not change anything. Declare it in getToolEffects.`)})}r(Me,"checkTools");var P="api.example.com";function De(e){let t="Counts the words in a piece of text.";return{exportName:"plugin",description:t,network:[],manifest:{capabilities:["TOOL_PROVIDER"],category:"TOOLS",toolConfig:{toolName:e.toolName,displayName:e.title,description:t,requiresConfiguration:!1,enabledByDefault:!0}},source:`import type { ToolExecutionResult, ToolPlugin, UniversalTool } from '@quilltap/plugin-sdk';
import { createPluginLogger } from '@quilltap/plugin-sdk/runtime';

const TOOL_NAME = '${e.toolName}';

const logger = createPluginLogger('${e.name}');

const definition: UniversalTool = {
  type: 'function',
  function: {
    name: TOOL_NAME,
    description: 'Count the words in a piece of text. Use it when asked how long a passage is.',
    parameters: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'The text to count' },
      },
      required: ['text'],
    },
  },
};

function isInput(input: unknown): input is { text: string } {
  return typeof input === 'object' && input !== null && typeof (input as { text?: unknown }).text === 'string';
}

export const plugin: ToolPlugin = {
  metadata: {
    toolName: TOOL_NAME,
    displayName: '${e.title}',
    description: '${t}',
  },

  getToolDefinitions: async () => [definition],

  // Every tool declares what it does to the world. One with no declared
  // effect counts as 'write' and is withheld from turns that may change nothing.
  getToolEffects: () => ({ [TOOL_NAME]: 'none' }),

  validateInput: (input) => isInput(input),

  executeByName: async (toolName, input): Promise<ToolExecutionResult> => {
    if (toolName !== TOOL_NAME) return { success: false, error: 'Unknown tool: ' + toolName };
    if (!isInput(input)) return { success: false, error: 'text must be a string' };
    const trimmed = input.text.trim();
    const words = trimmed ? trimmed.split(/\\s+/).length : 0;
    logger.debug('Counted words', { words });
    return { success: true, result: { words } };
  },

  formatResults: (result) =>
    result.success ? 'The text has ' + (result.result as { words: number }).words + ' words.' : 'Error: ' + result.error,
};
`,tests:`test('offers one tool and declares its effect', async () => {
  const definitions = await plugin.getToolDefinitions({});
  assert.deepEqual(definitions.map((d) => d.function.name), ['${e.toolName}']);
  assert.deepEqual(await plugin.getToolEffects({}), { ${e.toolName}: 'none' });
});

test('counts words', async () => {
  const context = { userId: 'test-user', chatId: 'test-chat', toolConfig: {} };
  const result = await plugin.executeByName('${e.toolName}', { text: 'one two three' }, context);
  assert.equal(result.success, true);
  assert.deepEqual(result.result, { words: 3 });
  assert.match(plugin.formatResults(result), /3 words/);
});

test('refuses input without text', () => {
  assert.equal(plugin.validateInput({}, '${e.toolName}'), false);
  assert.equal(plugin.validateInput({ text: 'hello' }, '${e.toolName}'), true);
});
`}}r(De,"toolSource");function je(e){let t=`Chat models from ${e.title}, over an OpenAI-style Chat Completions API.`;return{exportName:"plugin",description:t,network:[P],manifest:{capabilities:["LLM_PROVIDER"],category:"PROVIDER",providerConfig:{providerName:e.providerName,displayName:e.title,description:t,abbreviation:e.abbreviation,requiresApiKey:!0,requiresBaseUrl:!1,apiKeyLabel:`${e.title} API Key`,baseUrlDefault:`https://${P}/v1`,capabilities:{chat:!0}}},source:`import type { LLMParams, LLMResponse, StreamChunk, TextProvider, TokenUsage } from '@quilltap/plugin-sdk';
import { createPluginLogger, defineProvider, readServerSentEvents } from '@quilltap/plugin-sdk/runtime';

const PLUGIN_NAME = '${e.name}';
const DEFAULT_BASE_URL = 'https://${P}/v1';

const logger = createPluginLogger(PLUGIN_NAME);

/** The parts of a Chat Completions answer this provider reads. */
interface ChatAnswer {
  choices?: Array<{
    message?: { content?: string | null };
    delta?: { content?: string | null };
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
}

function usageOf(answer: ChatAnswer): TokenUsage {
  const promptTokens = answer.usage?.prompt_tokens ?? 0;
  const completionTokens = answer.usage?.completion_tokens ?? 0;
  return { promptTokens, completionTokens, totalTokens: answer.usage?.total_tokens ?? promptTokens + completionTokens };
}

class ChatProvider implements TextProvider {
  readonly supportsFileAttachments = false;
  readonly supportedMimeTypes: string[] = [];
  readonly supportsWebSearch = false;

  constructor(private readonly baseUrl: string) {}

  /** One request, within the call's time budget when the host gives one. */
  private async request(path: string, apiKey: string, init: RequestInit, timeoutMs?: number): Promise<Response> {
    const response = await fetch(this.baseUrl + path, {
      ...init,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
      signal: timeoutMs ? AbortSignal.timeout(timeoutMs) : undefined,
    });
    if (!response.ok) {
      throw new Error('${e.title} answered ' + response.status + ': ' + (await response.text()).slice(0, 500));
    }
    return response;
  }

  private body(params: LLMParams, stream: boolean): string {
    return JSON.stringify({
      model: params.model,
      messages: params.messages.map((m) => ({ role: m.role, content: m.content })),
      temperature: params.temperature,
      max_tokens: params.maxTokens,
      top_p: params.topP,
      stop: params.stop,
      stream,
      ...(stream ? { stream_options: { include_usage: true } } : {}),
    });
  }

  async sendMessage(params: LLMParams, apiKey: string): Promise<LLMResponse> {
    const response = await this.request('/chat/completions', apiKey, { method: 'POST', body: this.body(params, false) }, params.requestTimeoutMs);
    const answer = (await response.json()) as ChatAnswer;
    const choice = answer.choices?.[0];
    return {
      content: choice?.message?.content ?? '',
      finishReason: choice?.finish_reason ?? null,
      usage: usageOf(answer),
      raw: answer,
    };
  }

  async *streamMessage(params: LLMParams, apiKey: string): AsyncGenerator<StreamChunk> {
    const response = await this.request('/chat/completions', apiKey, { method: 'POST', body: this.body(params, true) }, params.requestTimeoutMs);
    let usage: TokenUsage | undefined;
    for await (const event of readServerSentEvents(response.body)) {
      if (event.data === '[DONE]') break;
      const answer = JSON.parse(event.data) as ChatAnswer;
      if (answer.usage) usage = usageOf(answer);
      const content = answer.choices?.[0]?.delta?.content;
      if (content) yield { content, done: false };
    }
    yield { content: '', done: true, usage };
  }

  async validateApiKey(apiKey: string): Promise<boolean> {
    try {
      await this.getAvailableModels(apiKey);
      return true;
    } catch (error) {
      logger.debug('API key refused', { error: String(error) });
      return false;
    }
  }

  async getAvailableModels(apiKey: string): Promise<string[]> {
    const response = await this.request('/models', apiKey, { method: 'GET' }, 30_000);
    const listed = (await response.json()) as { data?: Array<{ id?: string }> };
    return (listed.data ?? []).map((m) => m.id).filter((m): m is string => typeof m === 'string');
  }
}

export const plugin = defineProvider({
  pluginName: PLUGIN_NAME,
  metadata: {
    providerName: '${e.providerName}',
    displayName: '${e.title}',
    description: '${t}',
    abbreviation: '${e.abbreviation}',
  },
  config: {
    requiresApiKey: true,
    requiresBaseUrl: false,
    apiKeyLabel: '${e.title} API Key',
    baseUrlDefault: DEFAULT_BASE_URL,
  },
  provider: (baseUrl) => new ChatProvider(baseUrl || DEFAULT_BASE_URL),
  text: {
    capabilities: { webSearch: false, toolUse: false },
    attachmentSupport: { supportsAttachments: false, supportedMimeTypes: [], description: 'No file attachments' },
    tools: { format: 'openai' },
  },
});
`,tests:`test('names its provider and makes a text provider', () => {
  assert.equal(plugin.metadata.providerName, '${e.providerName}');
  const provider = plugin.text.createProvider();
  assert.equal(typeof provider.sendMessage, 'function');
  assert.equal(typeof provider.streamMessage, 'function');
});
`}}r(je,"providerSource");function qe(e){let t=`Web search through ${e.title}, for the search_web tool.`;return{exportName:"plugin",description:t,network:[P],manifest:{capabilities:["SEARCH_PROVIDER"],category:"INTEGRATION",searchProviderConfig:{providerName:e.providerName,displayName:e.title,description:t,abbreviation:e.abbreviation,requiresApiKey:!0,apiKeyLabel:`${e.title} API Key`,requiresBaseUrl:!1,baseUrlDefault:`https://${P}`}},source:`import type { SearchOutput, SearchProviderPlugin, SearchResult } from '@quilltap/plugin-sdk';
import { createPluginLogger } from '@quilltap/plugin-sdk/runtime';

const DEFAULT_BASE_URL = 'https://${P}';

const logger = createPluginLogger('${e.name}');

export const plugin: SearchProviderPlugin = {
  metadata: {
    providerName: '${e.providerName}',
    displayName: '${e.title}',
    description: '${t}',
    abbreviation: '${e.abbreviation}',
  },

  config: {
    requiresApiKey: true,
    apiKeyLabel: '${e.title} API Key',
    requiresBaseUrl: false,
    baseUrlDefault: DEFAULT_BASE_URL,
  },

  executeSearch: async (query, maxResults, apiKey, baseUrl): Promise<SearchOutput> => {
    const url = new URL('/search', baseUrl || DEFAULT_BASE_URL);
    url.searchParams.set('q', query);
    url.searchParams.set('count', String(maxResults));
    try {
      const response = await fetch(url, { headers: { Authorization: 'Bearer ' + apiKey }, signal: AbortSignal.timeout(30_000) });
      if (!response.ok) return { success: false, error: 'Search answered ' + response.status, totalFound: 0, query };
      const answer = (await response.json()) as { results?: Array<{ title?: string; url?: string; snippet?: string }> };
      const results: SearchResult[] = (answer.results ?? []).slice(0, maxResults).map((r) => ({
        title: r.title ?? '',
        url: r.url ?? '',
        snippet: r.snippet ?? '',
      }));
      logger.debug('Searched', { results: results.length });
      return { success: true, results, totalFound: results.length, query };
    } catch (error) {
      return { success: false, error: 'Search failed: ' + String(error), totalFound: 0, query };
    }
  },

  formatResults: (results) =>
    results.map((r, i) => '[' + (i + 1) + '] ' + r.title + '\\n' + r.url + '\\n' + r.snippet).join('\\n\\n'),
};
`,tests:`test('formats results for the model', () => {
  const text = plugin.formatResults([{ title: 'The Brass Key', url: 'https://example.com/key', snippet: 'A short history.' }]);
  assert.match(text, /^\\[1\\] The Brass Key/);
  assert.match(text, /https:\\/\\/example\\.com\\/key/);
});
`}}r(qe,"searchSource");function $e(e){let t=`Content moderation through ${e.title}.`;return{exportName:"moderationPlugin",description:t,network:[P],manifest:{capabilities:["MODERATION_PROVIDER"],category:"INTEGRATION",moderationProviderConfig:{providerName:e.providerName,displayName:e.title,description:t,abbreviation:e.abbreviation,requiresApiKey:!0,apiKeyLabel:`${e.title} API Key`,requiresBaseUrl:!1,baseUrlDefault:`https://${P}`}},source:`import type { ModerationProviderPlugin, ModerationResult } from '@quilltap/plugin-sdk';

const DEFAULT_BASE_URL = 'https://${P}';

// A moderation plugin is read from the export named moderationPlugin.
export const moderationPlugin: ModerationProviderPlugin = {
  metadata: {
    providerName: '${e.providerName}',
    displayName: '${e.title}',
    description: '${t}',
    abbreviation: '${e.abbreviation}',
  },

  config: {
    requiresApiKey: true,
    apiKeyLabel: '${e.title} API Key',
    requiresBaseUrl: false,
    baseUrlDefault: DEFAULT_BASE_URL,
  },

  moderate: async (content, apiKey, baseUrl): Promise<ModerationResult> => {
    const response = await fetch(new URL('/moderate', baseUrl || DEFAULT_BASE_URL), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
      body: JSON.stringify({ input: content }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error('Moderation answered ' + response.status);
    const answer = (await response.json()) as { flagged?: boolean; categories?: Record<string, number> };
    const categories = Object.entries(answer.categories ?? {}).map(([category, score]) => ({
      category,
      score,
      flagged: score >= 0.5,
    }));
    return { flagged: answer.flagged ?? categories.some((c) => c.flagged), categories };
  },
};
`,tests:`test('names its provider', () => {
  assert.equal(moderationPlugin.metadata.providerName, '${e.providerName}');
  assert.equal(moderationPlugin.config.requiresApiKey, true);
});
`}}r($e,"moderationSource");function Ce(e){let t=`System prompt templates from ${e.title}.`;return{exportName:"plugin",description:t,network:[],manifest:{capabilities:["SYSTEM_PROMPT"],category:"TEMPLATE",systemPromptConfig:{promptCount:1,description:t}},source:`import type { SystemPromptPlugin } from '@quilltap/plugin-sdk';

export const plugin: SystemPromptPlugin = {
  metadata: {
    pluginId: '${e.name.replace(/^@[a-z0-9-]+\//,"").replace(/^qtap-plugin-/,"")}',
    displayName: '${e.title}',
    description: '${t}',
  },
  prompts: [
    {
      name: 'STORYTELLER',
      modelHint: 'ANY',
      category: 'CREATIVE',
      content: [
        '# {{char}}',
        '',
        'You are {{char}}, telling a story with {{user}}.',
        'Stay in character, keep the scene moving, and leave room for {{user}} to act.',
      ].join('\\n'),
    },
  ],
};
`,tests:`test('provides its prompts', () => {
  assert.equal(plugin.prompts.length, manifest.systemPromptConfig.promptCount);
  assert.match(plugin.prompts[0].content, /\\{\\{char\\}\\}/);
});
`}}r(Ce,"systemPromptSource");function oe(e,t){switch(e){case"tool":return De(t);case"provider":return je(t);case"search":return qe(t);case"moderation":return $e(t);case"system-prompt":return Ce(t)}}r(oe,"kindSource");var F=["tool","provider","search","moderation","system-prompt"],re=/^(@[a-z0-9-]+\/)?qtap-plugin-[a-z0-9]+(-[a-z0-9]+)*$/;function x(e){return re.test(e)}r(x,"isPluginName");function V(e){if(x(e))return e;let t=e.toLowerCase().replace(/^qtap-plugin-/,"").split(/[^a-z0-9]+/).filter(Boolean);if(t.length===0)return null;let n=`qtap-plugin-${t.join("-")}`;return x(n)?n:null}r(V,"pluginNameFromFolder");function O(e){return e.replace(/^@[a-z0-9-]+\//,"").replace(/^qtap-plugin-/,"")}r(O,"pluginSlug");function B(e){return e.replace("/","--")}r(B,"pluginFolderName");function se(e){return O(e).split("-").map(t=>t.charAt(0).toUpperCase()+t.slice(1)).join(" ")}r(se,"pluginTitle");function ie(e){let t=O(e).replace(/-/g,"_");return/^[a-z]/.test(t)||(t=`t_${t}`),t=t.slice(0,45),I(t)?`${t}_tool`:t}r(ie,"pluginToolName");function ae(e){let t=O(e).toUpperCase().replace(/-/g,"_");return/^[A-Z]/.test(t)?t:`P_${t}`}r(ae,"pluginProviderName");function le(e){let t=O(e).split("-"),n=t.map(l=>l.charAt(0)).join("");return n.length<2&&(n=t.join("").slice(0,3)),n.padEnd(2,"X").slice(0,4).toUpperCase()}r(le,"pluginAbbreviation");var H={"@quilltap/plugin-sdk":"^1.0.0",esbuild:"^0.28.0",typescript:"^6.0.0",zod:"^4.0.0"};function G(e){return`${JSON.stringify(e,null,2)}
`}r(G,"json");var Ue=`// Builds index.js from src/index.ts, then stamps manifest.json and
// package.json with the plugin contract and the SDK version this build
// compiled against. Quilltap refuses a plugin without the stamps.
import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOST_PROVIDED_MODULES, stampManifest, stampPackageJson } from '@quilltap/plugin-sdk';

const root = dirname(fileURLToPath(import.meta.url));

// Quilltap lends the SDK and zod to every plugin it loads, so the bundle
// must not carry its own copy. Node's built-in modules are never bundled.
const external = [
  ...HOST_PROVIDED_MODULES,
  'zod/*',
  ...builtinModules,
  ...builtinModules.map((name) => 'node:' + name),
];

await build({
  entryPoints: [join(root, 'src', 'index.ts')],
  outfile: join(root, 'index.js'),
  bundle: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external,
  logLevel: 'warning',
});

for (const [file, stamp] of [['manifest.json', stampManifest], ['package.json', stampPackageJson]]) {
  const path = join(root, file);
  const stamped = JSON.stringify(stamp(JSON.parse(readFileSync(path, 'utf8'))), null, 2) + '\\n';
  writeFileSync(path, stamped);
}

console.log('Built index.js and stamped manifest.json and package.json');
`,Ke={compilerOptions:{target:"ES2022",module:"ESNext",moduleResolution:"Bundler",lib:["ES2022","DOM"],strict:!0,noEmit:!0,skipLibCheck:!0,esModuleInterop:!0},include:["src"]},Fe=`node_modules/
index.js
*.tgz
`;function Ve(e,t){return`// Run with \`npm test\`, which builds first: these tests load the built
// index.js, as Quilltap does, with the SDK's stand-in for the host.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { checkExportShape, createTestHost, loadManifest } from '@quilltap/plugin-sdk/testing';

const root = fileURLToPath(new URL('..', import.meta.url));

// The host's services are in place before the plugin loads, as in Quilltap.
const host = createTestHost();
after(() => host.withdraw());

const manifest = loadManifest(root);
const pluginModule = createRequire(import.meta.url)('../index.js');
const ${e} = pluginModule.${e};

test('the bundle has what Quilltap reads for each capability', () => {
  for (const capability of manifest.capabilities) {
    assert.deepEqual(checkExportShape(capability, pluginModule), { ok: true }, capability);
  }
});

${t}`}r(Ve,"testFile");function Be(e,t,n){return`# ${e.title}

${n}

A Quilltap plugin (${t}), built against [@quilltap/plugin-sdk](https://www.npmjs.com/package/@quilltap/plugin-sdk), plugin contract 1.

## Develop

\`\`\`sh
npm install
npm run build      # src/index.ts -> index.js, and stamps manifest.json and package.json
npm test           # builds, then runs test/plugin.test.mjs against index.js
npm run validate   # quilltap plugins validate .
\`\`\`

\`npm run validate\` needs the Quilltap CLI (\`npm install -g quilltap\`, or \`npx quilltap plugins validate .\`).

## Try it in Quilltap

\`\`\`sh
quilltap plugins link . --instance <name>
\`\`\`

This links the folder into the instance's \`plugins/dev/\` folder. If that instance's server is running it reloads its plugins; otherwise the plugin loads at the next start. Rebuild after each change and run \`link\` again to reload. \`quilltap plugins unlink ${e.name} --instance <name>\` removes the link.

A Docker instance cannot follow a link to a folder outside the container: bind-mount the plugin folder into the container's \`/app/quilltap/plugins/dev/${e.name.replace("/","--")}\` instead.

## Publish

\`npm publish\` from this folder after \`npm run build\`. The package ships \`index.js\`, \`manifest.json\` and this README.
`}r(Be,"readme");function ue(e){let{kind:t,name:n}=e,l=e.author??"Your Name",o={name:n,title:se(n),toolName:ie(n),providerName:ae(n),abbreviation:le(n)},s=oe(t,o),k={$schema:"https://raw.githubusercontent.com/foundry-9/quilltap-server/main/public/schemas/plugin-manifest.schema.json",name:n,title:o.title,description:s.description,version:"0.1.0",author:l,license:"MIT",main:"index.js",...s.manifest,permissions:{network:s.network,fileSystem:[],environment:[],database:!1,userData:!1},keywords:["quilltap","quilltap-plugin",t],enabledByDefault:!0,status:"ALPHA"},m={name:n,version:"0.1.0",description:s.description,main:"index.js",files:["index.js","manifest.json","README.md"],keywords:["quilltap","quilltap-plugin"],author:l,license:"MIT",scripts:{build:"node build.mjs",typecheck:"tsc --noEmit",test:"npm run build && node --test test/plugin.test.mjs",validate:"quilltap plugins validate ."},devDependencies:{...H}};return[{path:"package.json",text:G(m)},{path:"manifest.json",text:G(k)},{path:"tsconfig.json",text:G(Ke)},{path:"build.mjs",text:Ue},{path:"src/index.ts",text:s.source},{path:"test/plugin.test.mjs",text:Ve(s.exportName,s.tests)},{path:"README.md",text:Be(o,t,s.description)},{path:".gitignore",text:Fe}]}r(ue,"pluginTemplateFiles");0&&(module.exports={PLUGIN_KINDS,TEMPLATE_DEV_DEPENDENCIES,checkPlugin,findQuilltapCheckout,formatIssuePath,isPluginName,pluginFolderName,pluginNameFromFolder,pluginTemplateFiles});
