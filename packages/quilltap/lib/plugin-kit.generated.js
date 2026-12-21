// GENERATED FILE — DO NOT EDIT BY HAND.
// The CLI's plugin kit, bundled from lib/cli-core/plugins/index.ts
// by scripts/build-cli-core.mjs. Regenerate with `npm run build:cli-core`.
"use strict";var me=Object.create;var v=Object.defineProperty;var ge=Object.getOwnPropertyDescriptor;var fe=Object.getOwnPropertyNames;var he=Object.getPrototypeOf,ye=Object.prototype.hasOwnProperty;var r=(e,t)=>v(e,"name",{value:t,configurable:!0});var _e=(e,t)=>{for(var n in t)v(e,n,{get:t[n],enumerable:!0})},W=(e,t,n,l)=>{if(t&&typeof t=="object"||typeof t=="function")for(let o of fe(t))!ye.call(e,o)&&o!==n&&v(e,o,{get:()=>t[o],enumerable:!(l=ge(t,o))||l.enumerable});return e};var ke=(e,t,n)=>(n=e!=null?me(he(e)):{},W(t||!e||!e.__esModule?v(n,"default",{value:e,enumerable:!0}):n,e)),be=e=>W(v({},"__esModule",{value:!0}),e);var Xe={};_e(Xe,{PLUGIN_KINDS:()=>U,TEMPLATE_DEV_DEPENDENCIES:()=>G,checkPlugin:()=>se,findQuilltapCheckout:()=>$,formatIssuePath:()=>F,isPluginName:()=>x,pluginFolderName:()=>V,pluginNameFromFolder:()=>K,pluginTemplateFiles:()=>de});module.exports=be(Xe);var g=require("node:fs"),f=require("node:path");var Ee=["ask_carina","attach_image","describe_image","doc_copy_file","doc_create_folder","doc_delete_blob","doc_delete_file","doc_delete_folder","doc_focus","doc_grep","doc_insert_text","doc_list_blobs","doc_list_files","doc_move_file","doc_move_folder","doc_open_document","doc_read_blob","doc_read_file","doc_read_frontmatter","doc_read_heading","doc_str_replace","doc_update_frontmatter","doc_update_heading","doc_write_blob","doc_write_file","edit_custom_tool","edit_memory","find_documents","generate_image","help_navigate","help_search","help_settings","inventory_archive","inventory_create","inventory_equip","inventory_give","inventory_list","inventory_read","inventory_unequip","inventory_update","keep_image","list_documents","list_images","list_mail","log_create_entry","log_grep","log_read","lookup_atlas","lookup_character","lookup_chat_state","lookup_conversations","lookup_group","lookup_memories","lookup_messages","lookup_pictures","lookup_project","lookup_wardrobe","project_info","read_conversation","read_mail","read_memory","read_messages","request_full_context","rng","run_custom","run_sql","search","search_web","self_inventory","send_mail","show_image","state","submit_final_response","terminal_list","terminal_read","theme_check_contrast","theme_lookup_hooks","theme_lookup_tokens","theme_propose","theme_read_draft","upsert_annotation","wardrobe_archive","wardrobe_create","wardrobe_history","wardrobe_list","wardrobe_read","wardrobe_rollback","wardrobe_take_off","wardrobe_update","wardrobe_wear","whisper"],we=new Set(Ee);function A(e){return we.has(e)}r(A,"isReservedToolName");function k(e,t="Unknown error"){if(e instanceof Error)return e.message;if(typeof e=="string")return e;if(e==null)return t;if(typeof e=="object"){let l=e.message;if(typeof l=="string")return l}let n;try{n=String(e)}catch{return t}return n==="[object Object]"?t:n}r(k,"getErrorMessage");var ee=ke(require("node:module")),b=require("node:path");var Y=require("node:module"),X=require("node:path"),Z=(0,Y.createRequire)((0,X.join)(process.cwd(),"package.json"));var N=Z,M=ee.default;function Te(e=process.cwd()){return(0,b.join)(e,"plugins","dist")}r(Te,"bundledPluginsDir");function O(e=process.cwd()){return(0,b.join)(Te(e),"_sdk")}r(O,"hostSdkDir");var Pe={"@quilltap/plugin-sdk":"index.js","@quilltap/plugin-sdk/runtime":"runtime.js","@quilltap/plugin-sdk/openai-compatible":"openai-compatible.js"},Se=["@quilltap/plugin-sdk","@quilltap/plugin-sdk/runtime","@quilltap/plugin-sdk/openai-compatible","zod"],Re=["zod"],ve=new Set(Se);function Ne(e){return ve.has(e)?!0:Re.some(t=>e.startsWith(`${t}/`))}r(Ne,"isHostLentModule");var xe=new Set(["node","import"]);function j(e,t){try{return N.resolve(e,{paths:[t]})}catch{return null}}r(j,"resolveModuleFrom");function te(e,t){return(0,b.resolve)(e,t||"index.js")}r(te,"resolvePluginMain");function Ae(e){delete N.cache[e];try{let t=N.resolve(e);delete N.cache[t]}catch{}}r(Ae,"clearRequireCache");function Me(e,t){let n=e.appRoot??process.cwd(),l=(0,b.join)(n,"node_modules"),o=M._nodeModulePaths(l),s=e.sdkFrom==="node-modules"?null:O(n);return(h,m,_,a)=>{let u=Pe[m];return u&&s!==null?(0,b.join)(s,u):t.call(h,m,{filename:(0,b.join)(l,"index.js"),paths:o},_,e.hostFormat==="esm"?{...a,conditions:xe}:a)}}r(Me,"lentResolver");var Oe=/\.[cm]?tsx?$/;function ne(e,t){let n=M._resolveFilename,l=Me(t,n);M._resolveFilename=r(function(s,h,m,_){if(Ne(s))try{let u=l(this,s,m,_);return t.log?.("Lent host module to plugin",{request:s,parent:h?.filename,resolved:u}),u}catch{}let a=n.call(this,s,h,m,_);return s===e&&a!==e&&Oe.test(a)?(t.log?.("Loading the named main file, not its TypeScript sibling",{modulePath:e,offered:a}),e):a},"lendingResolveFilename"),t.fresh&&Ae(e);try{return N(e)}finally{M._resolveFilename=n}}r(ne,"loadPluginModuleFile");function $(e){let t=(0,f.resolve)(e);for(;;){if((0,g.existsSync)((0,f.join)(O(t),"index.js"))&&(0,g.existsSync)((0,f.join)(t,"packages","plugin-sdk","package.json")))return t;let n=(0,f.dirname)(t);if(n===t)return null;t=n}}r($,"findQuilltapCheckout");function Ie(e){let t=$(e);if(t){let l=O(t),o=(0,f.join)(l,"runtime.js");return{source:"checkout",appRoot:t,indexPath:(0,f.join)(l,"index.js"),runtimePath:(0,g.existsSync)(o)?o:null}}let n=j("@quilltap/plugin-sdk",e);return n?{source:"node-modules",appRoot:e,indexPath:n,runtimePath:j("@quilltap/plugin-sdk/runtime",e)}:null}r(Ie,"locateSdk");function F(e){let t="";for(let n of e)typeof n=="number"?t+=`[${n}]`:t+=t?`.${String(n)}`:String(n);return t}r(F,"formatIssuePath");function y(e){return e!==null&&typeof e=="object"&&!Array.isArray(e)}r(y,"isRecord");async function oe(e,t,n){let l;try{return await Promise.race([Promise.resolve(e),new Promise((o,s)=>{l=setTimeout(()=>s(new Error(`${n} did not answer within ${t/1e3} seconds`)),t)})])}finally{l&&clearTimeout(l)}}r(oe,"withTimeout");var C={LLM_PROVIDER:"provider",EMBEDDING_PROVIDER:"provider",IMAGE_PROVIDER:"provider",TOOL_PROVIDER:"tool",SEARCH_PROVIDER:"search",SYSTEM_PROMPT:"system prompt"},Le=new Set([...Object.keys(C),"MODERATION_PROVIDER","API_ROUTES"]),De=[["text","LLM_PROVIDER"],["image","IMAGE_PROVIDER"],["embedding","EMBEDDING_PROVIDER"]];function je(e){let t=/\bcreateLogger:\s*(['"])(__quilltap_[a-z0-9_]+)\1/.exec(e);return t?t[2]:null}r(je,"inlineSdkSignature");function qe(e,t){return t.marker&&e.includes(t.marker)?"marker":t.legacyKey&&e.includes(t.legacyKey)?"legacy-key":null}r(qe,"findInlineSdk");var re=new Set(["none","read","write","destroy"]);function Ce(e){return typeof e=="string"?re.has(e)?e:null:y(e)&&typeof e.max=="string"&&re.has(e.max)&&typeof e.of=="function"?`computed (at most ${e.max})`:null}r(Ce,"describeEffect");var q=["log","info","warn","error","debug"],$e=50;async function Fe(e,t){let n=q.map(l=>console[l]);for(let l of q)console[l]=(...o)=>{e.length<$e&&e.push(o.map(s=>typeof s=="string"?s:k(s)).join(" "))};try{return await t()}finally{q.forEach((l,o)=>{console[l]=n[o]})}}r(Fe,"withConsoleCaptured");async function se(e,t={}){let n=(0,f.resolve)(e),l=t.callTimeoutMs??1e4,o={dir:n,name:null,version:null,main:null,capabilities:[],contract:null,sdkVersion:null,sdk:null,permissions:null,tools:[],output:[],errors:[],warnings:[],valid:!1},s=r((i,c,p)=>o.errors.push({code:i,path:c,message:p}),"error"),h=r((i,c,p)=>o.warnings.push({code:i,path:c,message:p}),"warning"),m=r(()=>(o.valid=o.errors.length===0,t.log?.("Plugin checked",{dir:n,valid:o.valid,errors:o.errors.length,warnings:o.warnings.length}),o),"done");if(!(0,g.existsSync)(n)||!(0,g.statSync)(n).isDirectory())return s("NOT_A_FOLDER",null,`${n} is not a folder.`),m();let _=(0,f.join)(n,"manifest.json");if(!(0,g.existsSync)(_))return s("MANIFEST_MISSING","manifest.json","There is no manifest.json in the plugin folder."),m();let a;try{let i=JSON.parse((0,g.readFileSync)(_,"utf8"));if(!y(i))throw new Error("it is not a JSON object");a=i}catch(i){return s("MANIFEST_UNREADABLE","manifest.json",`manifest.json cannot be read: ${k(i)}`),m()}o.name=typeof a.name=="string"?a.name:null,o.version=typeof a.version=="string"?a.version:null,o.contract=typeof a.contract=="number"?a.contract:null,o.sdkVersion=typeof a.sdkVersion=="string"?a.sdkVersion:null,o.main=typeof a.main=="string"&&a.main?a.main:"index.js",o.permissions=y(a.permissions)?a.permissions:null;let u=Ie(n);if(!u)return s("SDK_NOT_FOUND",null,'@quilltap/plugin-sdk is not installed in the plugin folder, so there is no contract to check against. Run "npm install" there first.'),m();let S=u.source==="checkout"?"host-copy":"node-modules",w=r((i,c)=>ne(i,{fresh:c,appRoot:u.appRoot,sdkFrom:S,log:t.log}),"load"),d;try{if(d=w(u.indexPath,!1),typeof d.safeValidateManifest!="function"||typeof d.assessContract!="function")throw new Error("it is not a contract-1 @quilltap/plugin-sdk")}catch(i){return s("SDK_NOT_FOUND",null,`The SDK at ${u.indexPath} cannot be loaded: ${k(i)}`),m()}o.sdk={source:u.source,path:u.indexPath,version:d.SDK_VERSION};let T=d.safeValidateManifest(a);if(!T.success)for(let i of T.errors.issues){let c=F(i.path);s("MANIFEST_INVALID",c?`manifest.json: ${c}`:"manifest.json",`${c||"manifest"}: ${i.message}`)}let P=T.success?T.data.capabilities:(Array.isArray(a.capabilities)?a.capabilities:[]).filter(i=>typeof i=="string"&&Le.has(i));o.capabilities=[...P];let L=d.assessContract({name:o.name??void 0,contract:a.contract,sdkVersion:a.sdkVersion},d.SDK_VERSION);L.ok||s(L.code,"manifest.json: contract",L.message);let H=(0,f.join)(n,"package.json");if((0,g.existsSync)(H))try{let i=JSON.parse((0,g.readFileSync)(H,"utf8")),c=y(i)&&y(i.quilltap)?i.quilltap:null;if(!c)s("STAMP_MISSING","package.json: quilltap",'package.json has no "quilltap" stamp; the build writes it with stampPackageJson().');else for(let p of["contract","sdkVersion"])c[p]!==a[p]&&s("STAMP_MISMATCH",`package.json: quilltap.${p}`,`package.json says quilltap.${p} is ${JSON.stringify(c[p])}; manifest.json says ${JSON.stringify(a[p])}. Rebuild, so the build stamps both.`)}catch(i){s("PACKAGE_UNREADABLE","package.json",`package.json cannot be read: ${k(i)}`)}let Q=[...new Set(P.map(i=>C[i]).filter(i=>!!i))];Q.length>1&&s("TWO_FAMILIES","manifest.json: capabilities",`One plugin provides one of provider, tool, search or system prompt; this one declares ${Q.join(" and ")}. Split it into two plugins.`),P.includes("API_ROUTES")&&(Array.isArray(a.apiRoutes)?a.apiRoutes:[]).forEach((c,p)=>{y(c)&&typeof c.handler=="string"&&!(0,g.existsSync)((0,f.join)(n,c.handler))&&s("ROUTE_HANDLER_MISSING",`manifest.json: apiRoutes[${p}].handler`,`The handler file ${c.handler} does not exist.`)});let D=te(n,o.main);if(!(0,g.existsSync)(D))return s("MAIN_MISSING",o.main,`The main file ${o.main} does not exist. Build the plugin first.`),m();let z=null;if(u.runtimePath)try{let i=w(u.runtimePath,!1);typeof i.SDK_RUNTIME_MARKER=="string"&&(z=i.SDK_RUNTIME_MARKER)}catch(i){t.log?.("SDK runtime not loaded; its marker is not looked for",{error:k(i)})}let J=qe((0,g.readFileSync)(D,"utf8"),{marker:z,legacyKey:je((0,g.readFileSync)(u.indexPath,"utf8"))});return J&&(t.log?.("Plugin bundle carries the SDK inline",{main:o.main,by:J}),h("RUNTIME_INLINE",o.main,`${o.main} carries its own copy of @quilltap/plugin-sdk. Mark @quilltap/plugin-sdk, its subpaths and zod external when bundling (HOST_PROVIDED_MODULES); Quilltap lends them.`)),await Fe(o.output,async()=>{let i;try{i=w(D,!0)}catch(p){s("LOAD_FAILED",o.main,`${o.main} failed to load: ${k(p)}`);return}for(let p of P){let R=d.checkExportShape(p,i);R.ok||s("EXPORT_SHAPE",o.main,R.error)}let c=d.readModuleExport(i,"plugin");if(y(c)&&P.some(p=>C[p]==="provider"))for(let[p,R]of De)c[p]!==void 0&&!P.includes(R)&&s("PROVIDER_PART_UNDECLARED","manifest.json: capabilities",`plugin.${p} is present but the manifest does not declare ${R}; Quilltap ignores an undeclared part.`);P.includes("TOOL_PROVIDER")&&y(c)&&typeof c.getToolDefinitions=="function"&&await Ue(c,a,o,l,s,h)}),m()}r(se,"checkPlugin");async function Ue(e,t,n,l,o,s){let h=y(t.defaultConfig)?t.defaultConfig:{},m;try{m=await oe(e.getToolDefinitions(h),l,"plugin.getToolDefinitions")}catch(u){o("TOOL_DEFINITIONS_FAILED",n.main,`plugin.getToolDefinitions(defaultConfig) failed: ${k(u)}`);return}if(!Array.isArray(m)){o("TOOL_DEFINITIONS_FAILED",n.main,"plugin.getToolDefinitions(defaultConfig) must answer an array of tool definitions.");return}let _={};if(typeof e.getToolEffects=="function")try{let u=await oe(e.getToolEffects(h),l,"plugin.getToolEffects");y(u)?_=u:s("TOOL_EFFECTS_FAILED",n.main,"plugin.getToolEffects(defaultConfig) did not answer an object; every tool counts as write.")}catch(u){s("TOOL_EFFECTS_FAILED",n.main,`plugin.getToolEffects(defaultConfig) failed (${k(u)}); every tool counts as write.`)}let a=new Set;m.forEach((u,S)=>{let w=y(u)&&y(u.function)?u.function:null,d=w&&typeof w.name=="string"?w.name:"";if(!d){o("TOOL_NAME_MISSING",`getToolDefinitions()[${S}]`,`Tool definition ${S} has no function.name.`);return}if(a.has(d)){o("TOOL_NAME_DUPLICATE",`getToolDefinitions()[${S}]`,`Two tools are named ${d}.`);return}a.add(d),A(d)&&o("TOOL_NAME_RESERVED",`getToolDefinitions()[${S}]`,`The tool name ${d} belongs to a built-in Quilltap tool; Quilltap refuses it. Choose another name.`);let T=Ce(_[d]);n.tools.push({name:d,effect:T}),T===null&&s("TOOL_EFFECT_UNDECLARED",`getToolEffects().${d}`,`The tool ${d} declares no effect, so it counts as write and is withheld from turns that may not change anything. Declare it in getToolEffects.`)})}r(Ue,"checkTools");var E="api.example.com";function Ke(e){let t="Counts the words in a piece of text.";return{exportName:"plugin",description:t,network:[],manifest:{capabilities:["TOOL_PROVIDER"],category:"TOOLS",toolConfig:{toolName:e.toolName,displayName:e.title,description:t,requiresConfiguration:!1,enabledByDefault:!0}},source:`import type { ToolExecutionResult, ToolPlugin, UniversalTool } from '@quilltap/plugin-sdk';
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
`}}r(Ke,"toolSource");function Ve(e){let t=`Chat models from ${e.title}, over an OpenAI-style Chat Completions API.`;return{exportName:"plugin",description:t,network:[E],manifest:{capabilities:["LLM_PROVIDER"],category:"PROVIDER",providerConfig:{providerName:e.providerName,displayName:e.title,description:t,abbreviation:e.abbreviation,requiresApiKey:!0,requiresBaseUrl:!1,apiKeyLabel:`${e.title} API Key`,baseUrlDefault:`https://${E}/v1`,capabilities:{chat:!0}}},source:`import { PLUGIN_ERROR_CODES, type LLMParams, type LLMResponse, type StreamChunk, type TextProvider, type TokenUsage } from '@quilltap/plugin-sdk';
import {
  buildRequestAbortSignal,
  callSignal,
  createPluginLogger,
  defineProvider,
  errorCodeForStatus,
  getQuilltapUserAgent,
  openWithFirstByteTimeout,
  pluginError,
  readServerSentEvents,
  resolveRequestTimeoutMs,
  retryAfterMsFrom,
} from '@quilltap/plugin-sdk/runtime';

const PLUGIN_NAME = '${e.name}';
const DEFAULT_BASE_URL = 'https://${E}/v1';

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

  /**
   * One request, bounded by \`signal\`. A refusal throws an error carrying the
   * code its status means (401 and 403 AUTH, 404 MODEL_NOT_FOUND, 429
   * RATE_LIMIT with the server's wait), and an unreachable server or a
   * timeout throws NETWORK, so Quilltap can tell what went wrong and whether
   * another connection profile should take the turn.
   */
  private async request(path: string, apiKey: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(this.baseUrl + path, {
        ...init,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey, 'User-Agent': getQuilltapUserAgent() },
        signal,
      });
    } catch (error) {
      throw pluginError(PLUGIN_ERROR_CODES.NETWORK, '${e.title} could not be reached: ' + String(error), { cause: error });
    }
    if (!response.ok) {
      const message = '${e.title} answered ' + response.status + ': ' + (await response.text()).slice(0, 500);
      const code = errorCodeForStatus(response.status);
      throw code ? pluginError(code, message, { retryAfterMs: retryAfterMsFrom(response.headers) }) : new Error(message);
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

  // A chat turn has the budget Quilltap gives it (requestTimeoutMs), or five
  // minutes when it gives none: for the whole answer when it is not streamed,
  // for the first byte when it is (a long answer is not cut off mid-stream).
  async sendMessage(params: LLMParams, apiKey: string): Promise<LLMResponse> {
    const response = await this.request('/chat/completions', apiKey, { method: 'POST', body: this.body(params, false) }, buildRequestAbortSignal(params));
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
    const response = await openWithFirstByteTimeout(resolveRequestTimeoutMs(params), (signal) =>
      this.request('/chat/completions', apiKey, { method: 'POST', body: this.body(params, true) }, signal),
    );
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

  // Every other call takes its budget from the SDK's call-budget table.
  async validateApiKey(apiKey: string): Promise<boolean> {
    try {
      await this.listModels(apiKey, callSignal('keyCheck'));
      return true;
    } catch (error) {
      logger.debug('API key refused', { error: String(error) });
      return false;
    }
  }

  async getAvailableModels(apiKey: string): Promise<string[]> {
    return this.listModels(apiKey, callSignal('modelList'));
  }

  private async listModels(apiKey: string, signal: AbortSignal): Promise<string[]> {
    const response = await this.request('/models', apiKey, { method: 'GET' }, signal);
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

test('tells Quilltap what went wrong, by error code', async () => {
  const provider = plugin.text.createProvider();
  const params = { model: 'example-model', messages: [{ role: 'user', content: 'Hello' }] };
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response('That key is not known here', { status: 401 });
    await assert.rejects(provider.sendMessage(params, 'key'), { code: 'AUTH' });

    globalThis.fetch = async () => new Response('Slow down', { status: 429, headers: { 'retry-after': '2' } });
    await assert.rejects(provider.sendMessage(params, 'key'), { code: 'RATE_LIMIT', retryAfterMs: 2000 });

    globalThis.fetch = async () => {
      throw new TypeError('fetch failed');
    };
    await assert.rejects(provider.sendMessage(params, 'key'), { code: 'NETWORK' });
  } finally {
    globalThis.fetch = realFetch;
  }
});
`}}r(Ve,"providerSource");function Be(e){let t=`Web search through ${e.title}, for the search_web tool.`;return{exportName:"plugin",description:t,network:[E],manifest:{capabilities:["SEARCH_PROVIDER"],category:"INTEGRATION",searchProviderConfig:{providerName:e.providerName,displayName:e.title,description:t,abbreviation:e.abbreviation,requiresApiKey:!0,apiKeyLabel:`${e.title} API Key`,requiresBaseUrl:!1,baseUrlDefault:`https://${E}`}},source:`import type { SearchOutput, SearchProviderPlugin, SearchResult } from '@quilltap/plugin-sdk';
import { callSignal, createPluginLogger } from '@quilltap/plugin-sdk/runtime';

const DEFAULT_BASE_URL = 'https://${E}';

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
      // The search budget from the SDK's call-budget table.
      const response = await fetch(url, { headers: { Authorization: 'Bearer ' + apiKey }, signal: callSignal('search') });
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
`}}r(Be,"searchSource");function Ge(e){let t=`Content moderation through ${e.title}.`;return{exportName:"moderationPlugin",description:t,network:[E],manifest:{capabilities:["MODERATION_PROVIDER"],category:"INTEGRATION",moderationProviderConfig:{providerName:e.providerName,displayName:e.title,description:t,abbreviation:e.abbreviation,requiresApiKey:!0,apiKeyLabel:`${e.title} API Key`,requiresBaseUrl:!1,baseUrlDefault:`https://${E}`}},source:`import type { ModerationProviderPlugin, ModerationResult } from '@quilltap/plugin-sdk';
import { callSignal } from '@quilltap/plugin-sdk/runtime';

const DEFAULT_BASE_URL = 'https://${E}';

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
      // The moderation budget from the SDK's call-budget table.
      signal: callSignal('moderation'),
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
`}}r(Ge,"moderationSource");function He(e){let t=`System prompt templates from ${e.title}.`;return{exportName:"plugin",description:t,network:[],manifest:{capabilities:["SYSTEM_PROMPT"],category:"TEMPLATE",systemPromptConfig:{promptCount:1,description:t}},source:`import type { SystemPromptPlugin } from '@quilltap/plugin-sdk';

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
`}}r(He,"systemPromptSource");function ie(e,t){switch(e){case"tool":return Ke(t);case"provider":return Ve(t);case"search":return Be(t);case"moderation":return Ge(t);case"system-prompt":return He(t)}}r(ie,"kindSource");var U=["tool","provider","search","moderation","system-prompt"],ae=/^(@[a-z0-9-]+\/)?qtap-plugin-[a-z0-9]+(-[a-z0-9]+)*$/;function x(e){return ae.test(e)}r(x,"isPluginName");function K(e){if(x(e))return e;let t=e.toLowerCase().replace(/^qtap-plugin-/,"").split(/[^a-z0-9]+/).filter(Boolean);if(t.length===0)return null;let n=`qtap-plugin-${t.join("-")}`;return x(n)?n:null}r(K,"pluginNameFromFolder");function I(e){return e.replace(/^@[a-z0-9-]+\//,"").replace(/^qtap-plugin-/,"")}r(I,"pluginSlug");function V(e){return e.replace("/","--")}r(V,"pluginFolderName");function le(e){return I(e).split("-").map(t=>t.charAt(0).toUpperCase()+t.slice(1)).join(" ")}r(le,"pluginTitle");function ue(e){let t=I(e).replace(/-/g,"_");return/^[a-z]/.test(t)||(t=`t_${t}`),t=t.slice(0,45),A(t)?`${t}_tool`:t}r(ue,"pluginToolName");function ce(e){let t=I(e).toUpperCase().replace(/-/g,"_");return/^[A-Z]/.test(t)?t:`P_${t}`}r(ce,"pluginProviderName");function pe(e){let t=I(e).split("-"),n=t.map(l=>l.charAt(0)).join("");return n.length<2&&(n=t.join("").slice(0,3)),n.padEnd(2,"X").slice(0,4).toUpperCase()}r(pe,"pluginAbbreviation");var G={"@quilltap/plugin-sdk":"^1.2.0",esbuild:"^0.28.0",typescript:"^6.0.0",zod:"^4.0.0"};function B(e){return`${JSON.stringify(e,null,2)}
`}r(B,"json");var Qe=`// Builds index.js from src/index.ts, then stamps manifest.json and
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
`,ze={compilerOptions:{target:"ES2022",module:"ESNext",moduleResolution:"Bundler",lib:["ES2022","DOM"],strict:!0,noEmit:!0,skipLibCheck:!0,esModuleInterop:!0},include:["src"]},Je=`node_modules/
index.js
*.tgz
`;function We(e,t){return`// Run with \`npm test\`, which builds first: these tests load the built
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

${t}`}r(We,"testFile");function Ye(e,t,n){return`# ${e.title}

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
`}r(Ye,"readme");function de(e){let{kind:t,name:n}=e,l=e.author??"Your Name",o={name:n,title:le(n),toolName:ue(n),providerName:ce(n),abbreviation:pe(n)},s=ie(t,o),h={$schema:"https://raw.githubusercontent.com/foundry-9/quilltap-server/main/public/schemas/plugin-manifest.schema.json",name:n,title:o.title,description:s.description,version:"0.1.0",author:l,license:"MIT",main:"index.js",...s.manifest,permissions:{network:s.network,fileSystem:[],environment:[],database:!1,userData:!1},keywords:["quilltap","quilltap-plugin",t],enabledByDefault:!0,status:"ALPHA"},m={name:n,version:"0.1.0",description:s.description,main:"index.js",files:["index.js","manifest.json","README.md"],keywords:["quilltap","quilltap-plugin"],author:l,license:"MIT",scripts:{build:"node build.mjs",typecheck:"tsc --noEmit",test:"npm run build && node --test test/plugin.test.mjs",validate:"quilltap plugins validate ."},devDependencies:{...G}};return[{path:"package.json",text:B(m)},{path:"manifest.json",text:B(h)},{path:"tsconfig.json",text:B(ze)},{path:"build.mjs",text:Qe},{path:"src/index.ts",text:s.source},{path:"test/plugin.test.mjs",text:We(s.exportName,s.tests)},{path:"README.md",text:Ye(o,t,s.description)},{path:".gitignore",text:Je}]}r(de,"pluginTemplateFiles");0&&(module.exports={PLUGIN_KINDS,TEMPLATE_DEV_DEPENDENCIES,checkPlugin,findQuilltapCheckout,formatIssuePath,isPluginName,pluginFolderName,pluginNameFromFolder,pluginTemplateFiles});
