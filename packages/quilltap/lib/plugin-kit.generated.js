// GENERATED FILE — DO NOT EDIT BY HAND.
// The CLI's plugin kit, bundled from lib/cli-core/plugins/index.ts
// by scripts/build-cli-core.mjs. Regenerate with `npm run build:cli-core`.
"use strict";var he=Object.create;var N=Object.defineProperty;var ye=Object.getOwnPropertyDescriptor;var _e=Object.getOwnPropertyNames;var ke=Object.getPrototypeOf,be=Object.prototype.hasOwnProperty;var r=(e,t)=>N(e,"name",{value:t,configurable:!0});var Ee=(e,t)=>{for(var n in t)N(e,n,{get:t[n],enumerable:!0})},X=(e,t,n,i)=>{if(t&&typeof t=="object"||typeof t=="function")for(let o of _e(t))!be.call(e,o)&&o!==n&&N(e,o,{get:()=>t[o],enumerable:!(i=ye(t,o))||i.enumerable});return e};var we=(e,t,n)=>(n=e!=null?he(ke(e)):{},X(t||!e||!e.__esModule?N(n,"default",{value:e,enumerable:!0}):n,e)),Pe=e=>X(N({},"__esModule",{value:!0}),e);var rt={};Ee(rt,{PLUGIN_KINDS:()=>V,TEMPLATE_DEV_DEPENDENCIES:()=>J,checkPlugin:()=>le,findQuilltapCheckout:()=>$,formatIssuePath:()=>K,isPluginName:()=>M,pluginFolderName:()=>G,pluginNameFromFolder:()=>B,pluginTemplateFiles:()=>fe});module.exports=Pe(rt);var h=require("node:fs"),y=require("node:path");var Se=["ask_carina","attach_image","describe_image","doc_copy_file","doc_create_folder","doc_delete_blob","doc_delete_file","doc_delete_folder","doc_focus","doc_grep","doc_insert_text","doc_list_blobs","doc_list_files","doc_move_file","doc_move_folder","doc_open_document","doc_read_blob","doc_read_file","doc_read_frontmatter","doc_read_heading","doc_str_replace","doc_update_frontmatter","doc_update_heading","doc_write_blob","doc_write_file","edit_custom_tool","edit_memory","find_documents","generate_image","help_navigate","help_search","help_settings","inventory_archive","inventory_create","inventory_equip","inventory_give","inventory_list","inventory_read","inventory_unequip","inventory_update","keep_image","list_documents","list_images","list_mail","log_create_entry","log_grep","log_read","lookup_atlas","lookup_character","lookup_chat_state","lookup_conversations","lookup_group","lookup_memories","lookup_messages","lookup_pictures","lookup_project","lookup_wardrobe","project_info","read_conversation","read_mail","read_memory","read_messages","request_full_context","rng","run_custom","run_sql","search","search_web","self_inventory","send_mail","show_image","state","submit_final_response","terminal_list","terminal_read","theme_check_contrast","theme_lookup_hooks","theme_lookup_tokens","theme_propose","theme_read_draft","upsert_annotation","wardrobe_archive","wardrobe_create","wardrobe_history","wardrobe_list","wardrobe_read","wardrobe_rollback","wardrobe_take_off","wardrobe_update","wardrobe_wear","whisper"],Te=new Set(Se);function I(e){return Te.has(e)}r(I,"isReservedToolName");function E(e,t="Unknown error"){if(e instanceof Error)return e.message;if(typeof e=="string")return e;if(e==null)return t;if(typeof e=="object"){let i=e.message;if(typeof i=="string")return i}let n;try{n=String(e)}catch{return t}return n==="[object Object]"?t:n}r(E,"getErrorMessage");var A=require("node:fs"),ne=we(require("node:module")),m=require("node:path");var Z=require("node:module"),ee=require("node:path"),te=(0,Z.createRequire)((0,ee.join)(process.cwd(),"package.json"));var R=te,x=ne.default;function Re(e=process.cwd()){return(0,m.join)(e,"plugins","dist")}r(Re,"bundledPluginsDir");function L(e=process.cwd()){return(0,m.join)(Re(e),"_sdk")}r(L,"hostSdkDir");var ve={"@quilltap/plugin-sdk":"index.js","@quilltap/plugin-sdk/runtime":"runtime.js","@quilltap/plugin-sdk/openai-compatible":"openai-compatible.js"},oe=["@quilltap/plugin-sdk","@quilltap/plugin-sdk/runtime","@quilltap/plugin-sdk/openai-compatible","zod"],Ne=["zod"],xe=new Set(oe);function Oe(e){return xe.has(e)?!0:Ne.some(t=>e.startsWith(`${t}/`))}r(Oe,"isHostLentModule");var Me=new Set(["node","import"]);function C(e,t){try{return R.resolve(e,{paths:[t]})}catch{return null}}r(C,"resolveModuleFrom");function re(e,t){return(0,m.resolve)(e,t||"index.js")}r(re,"resolvePluginMain");function Ie(e){delete R.cache[e];try{let t=R.resolve(e);delete R.cache[t]}catch{}}r(Ie,"clearRequireCache");var Ae=new Set(oe.map(e=>e.split("/").slice(0,e.startsWith("@")?2:1).join("/")));function O(e){try{return(0,A.realpathSync)(e)}catch{return e}}r(O,"realPathOf");function Le(e){let t=O(e);return t===e?(0,m.join)(O((0,m.dirname)(e)),(0,m.basename)(e)):t}r(Le,"realModulePath");function De(e){let t=(0,m.resolve)(e)+m.sep,n=O((0,m.resolve)(e))+m.sep,i=[...Ae].map(c=>(0,m.join)(n,"node_modules",c)+m.sep);return{realPrefix:n,isInside:r(c=>{if(!c.startsWith(t)&&!c.startsWith(n))return!1;let p=O(c);return p.startsWith(n)||p===c},"isInside"),isLent:r(c=>i.some(p=>O(c).startsWith(p)),"isLent")}}r(De,"pluginFolder");function je(e){let{isInside:t,isLent:n}=De(e),i=x._pathCache??{};for(let[s,c]of Object.entries(i))t(c)&&delete i[s];let o=0;for(let s of Object.keys(R.cache))s.endsWith(".node")||!t(s)||n(s)||(delete R.cache[s],o+=1);return o}r(je,"clearPluginFolder");function Fe(e,t){let n=e.appRoot??process.cwd(),i=(0,m.join)(n,"node_modules"),o=x._nodeModulePaths(i),s=e.sdkFrom==="node-modules"?null:L(n);return(c,p,k,l)=>{let u=ve[p];return u&&s!==null?(0,m.join)(s,u):t.call(c,p,{filename:(0,m.join)(i,"index.js"),paths:o},k,e.hostFormat==="esm"?{...l,conditions:Me}:l)}}r(Fe,"lentResolver");var Ce=/\.[cm]?tsx?$/;function se(e,t){let n=Le(e),i=x._resolveFilename,o=Fe(t,i);if(x._resolveFilename=r(function(c,p,k,l){if(Oe(c))try{let b=o(this,c,k,l);return t.log?.("Lent host module to plugin",{request:c,parent:p?.filename,resolved:b}),b}catch{}let u=i.call(this,c,p,k,l);return c===n&&u!==n&&Ce.test(u)?(t.log?.("Loading the named main file, not its TypeScript sibling",{modulePath:n,offered:u}),n):u},"lendingResolveFilename"),t.fresh){if(t.pluginDir!==void 0){let s=je(t.pluginDir);t.log?.("Dropped the cached modules of the plugin folder",{pluginDir:t.pluginDir,dropped:s})}Ie(n)}n!==e&&t.log?.("Loading the plugin file by its real path",{modulePath:e,file:n});try{return R(n)}finally{x._resolveFilename=i}}r(se,"loadPluginModuleFile");function $(e){let t=(0,y.resolve)(e);for(;;){if((0,h.existsSync)((0,y.join)(L(t),"index.js"))&&(0,h.existsSync)((0,y.join)(t,"packages","plugin-sdk","package.json")))return t;let n=(0,y.dirname)(t);if(n===t)return null;t=n}}r($,"findQuilltapCheckout");function qe(e){let t=$(e);if(t){let i=L(t),o=(0,y.join)(i,"runtime.js");return{source:"checkout",appRoot:t,indexPath:(0,y.join)(i,"index.js"),runtimePath:(0,h.existsSync)(o)?o:null}}let n=C("@quilltap/plugin-sdk",e);return n?{source:"node-modules",appRoot:e,indexPath:n,runtimePath:C("@quilltap/plugin-sdk/runtime",e)}:null}r(qe,"locateSdk");function K(e){let t="";for(let n of e)typeof n=="number"?t+=`[${n}]`:t+=t?`.${String(n)}`:String(n);return t}r(K,"formatIssuePath");function _(e){return e!==null&&typeof e=="object"&&!Array.isArray(e)}r(_,"isRecord");async function ie(e,t,n){let i;try{return await Promise.race([Promise.resolve(e),new Promise((o,s)=>{i=setTimeout(()=>s(new Error(`${n} did not answer within ${t/1e3} seconds`)),t)})])}finally{i&&clearTimeout(i)}}r(ie,"withTimeout");var U={LLM_PROVIDER:"provider",EMBEDDING_PROVIDER:"provider",IMAGE_PROVIDER:"provider",TOOL_PROVIDER:"tool",SEARCH_PROVIDER:"search",SYSTEM_PROMPT:"system prompt"},Ue=new Set([...Object.keys(U),"MODERATION_PROVIDER","API_ROUTES"]),$e=[["text","LLM_PROVIDER"],["image","IMAGE_PROVIDER"],["embedding","EMBEDDING_PROVIDER"]];function Ke(e){let t=/\bcreateLogger:\s*(['"])(__quilltap_[a-z0-9_]+)\1/.exec(e);return t?t[2]:null}r(Ke,"inlineSdkSignature");function Ve(e,t){return t.marker&&e.includes(t.marker)?"marker":t.legacyKey&&e.includes(t.legacyKey)?"legacy-key":null}r(Ve,"findInlineSdk");var ae=new Set(["none","read","write","destroy"]);function Be(e){return typeof e=="string"?ae.has(e)?e:null:_(e)&&typeof e.max=="string"&&ae.has(e.max)&&typeof e.of=="function"?`computed (at most ${e.max})`:null}r(Be,"describeEffect");var q=["log","info","warn","error","debug"],Ge=50;async function He(e,t){let n=q.map(i=>console[i]);for(let i of q)console[i]=(...o)=>{e.length<Ge&&e.push(o.map(s=>typeof s=="string"?s:E(s)).join(" "))};try{return await t()}finally{q.forEach((i,o)=>{console[i]=n[o]})}}r(He,"withConsoleCaptured");async function le(e,t={}){let n=(0,y.resolve)(e),i=t.callTimeoutMs??1e4,o={dir:n,name:null,version:null,main:null,capabilities:[],contract:null,sdkVersion:null,sdk:null,permissions:null,tools:[],output:[],errors:[],warnings:[],valid:!1},s=r((a,d,g)=>o.errors.push({code:a,path:d,message:g}),"error"),c=r((a,d,g)=>o.warnings.push({code:a,path:d,message:g}),"warning"),p=r(()=>(o.valid=o.errors.length===0,t.log?.("Plugin checked",{dir:n,valid:o.valid,errors:o.errors.length,warnings:o.warnings.length}),o),"done");if(!(0,h.existsSync)(n)||!(0,h.statSync)(n).isDirectory())return s("NOT_A_FOLDER",null,`${n} is not a folder.`),p();let k=(0,y.join)(n,"manifest.json");if(!(0,h.existsSync)(k))return s("MANIFEST_MISSING","manifest.json","There is no manifest.json in the plugin folder."),p();let l;try{let a=JSON.parse((0,h.readFileSync)(k,"utf8"));if(!_(a))throw new Error("it is not a JSON object");l=a}catch(a){return s("MANIFEST_UNREADABLE","manifest.json",`manifest.json cannot be read: ${E(a)}`),p()}o.name=typeof l.name=="string"?l.name:null,o.version=typeof l.version=="string"?l.version:null,o.contract=typeof l.contract=="number"?l.contract:null,o.sdkVersion=typeof l.sdkVersion=="string"?l.sdkVersion:null,o.main=typeof l.main=="string"&&l.main?l.main:"index.js",o.permissions=_(l.permissions)?l.permissions:null;let u=qe(n);if(!u)return s("SDK_NOT_FOUND",null,'@quilltap/plugin-sdk is not installed in the plugin folder, so there is no contract to check against. Run "npm install" there first.'),p();let b=u.source==="checkout"?"host-copy":"node-modules",P=r((a,d)=>se(a,{fresh:d,appRoot:u.appRoot,sdkFrom:b,log:t.log}),"load"),f;try{if(f=P(u.indexPath,!1),typeof f.safeValidateManifest!="function"||typeof f.assessContract!="function")throw new Error("it is not a contract-1 @quilltap/plugin-sdk")}catch(a){return s("SDK_NOT_FOUND",null,`The SDK at ${u.indexPath} cannot be loaded: ${E(a)}`),p()}o.sdk={source:u.source,path:u.indexPath,version:f.SDK_VERSION};let S=f.safeValidateManifest(l);if(!S.success)for(let a of S.errors.issues){let d=K(a.path);s("MANIFEST_INVALID",d?`manifest.json: ${d}`:"manifest.json",`${d||"manifest"}: ${a.message}`)}let T=S.success?S.data.capabilities:(Array.isArray(l.capabilities)?l.capabilities:[]).filter(a=>typeof a=="string"&&Ue.has(a));o.capabilities=[...T];let j=f.assessContract({name:o.name??void 0,contract:l.contract,sdkVersion:l.sdkVersion},f.SDK_VERSION);j.ok||s(j.code,"manifest.json: contract",j.message);let Q=(0,y.join)(n,"package.json");if((0,h.existsSync)(Q))try{let a=JSON.parse((0,h.readFileSync)(Q,"utf8")),d=_(a)&&_(a.quilltap)?a.quilltap:null;if(!d)s("STAMP_MISSING","package.json: quilltap",'package.json has no "quilltap" stamp; the build writes it with stampPackageJson().');else for(let g of["contract","sdkVersion"])d[g]!==l[g]&&s("STAMP_MISMATCH",`package.json: quilltap.${g}`,`package.json says quilltap.${g} is ${JSON.stringify(d[g])}; manifest.json says ${JSON.stringify(l[g])}. Rebuild, so the build stamps both.`)}catch(a){s("PACKAGE_UNREADABLE","package.json",`package.json cannot be read: ${E(a)}`)}let W=[...new Set(T.map(a=>U[a]).filter(a=>!!a))];W.length>1&&s("TWO_FAMILIES","manifest.json: capabilities",`One plugin provides one of provider, tool, search or system prompt; this one declares ${W.join(" and ")}. Split it into two plugins.`),T.includes("API_ROUTES")&&(Array.isArray(l.apiRoutes)?l.apiRoutes:[]).forEach((d,g)=>{_(d)&&typeof d.handler=="string"&&!(0,h.existsSync)((0,y.join)(n,d.handler))&&s("ROUTE_HANDLER_MISSING",`manifest.json: apiRoutes[${g}].handler`,`The handler file ${d.handler} does not exist.`)});let F=re(n,o.main);if(!(0,h.existsSync)(F))return s("MAIN_MISSING",o.main,`The main file ${o.main} does not exist. Build the plugin first.`),p();let z=null;if(u.runtimePath)try{let a=P(u.runtimePath,!1);typeof a.SDK_RUNTIME_MARKER=="string"&&(z=a.SDK_RUNTIME_MARKER)}catch(a){t.log?.("SDK runtime not loaded; its marker is not looked for",{error:E(a)})}let Y=Ve((0,h.readFileSync)(F,"utf8"),{marker:z,legacyKey:Ke((0,h.readFileSync)(u.indexPath,"utf8"))});return Y&&(t.log?.("Plugin bundle carries the SDK inline",{main:o.main,by:Y}),c("RUNTIME_INLINE",o.main,`${o.main} carries its own copy of @quilltap/plugin-sdk. Mark @quilltap/plugin-sdk, its subpaths and zod external when bundling (HOST_PROVIDED_MODULES); Quilltap lends them.`)),await He(o.output,async()=>{let a;try{a=P(F,!0)}catch(g){s("LOAD_FAILED",o.main,`${o.main} failed to load: ${E(g)}`);return}for(let g of T){let v=f.checkExportShape(g,a);v.ok||s("EXPORT_SHAPE",o.main,v.error)}let d=f.readModuleExport(a,"plugin");if(_(d)&&T.some(g=>U[g]==="provider"))for(let[g,v]of $e)d[g]!==void 0&&!T.includes(v)&&s("PROVIDER_PART_UNDECLARED","manifest.json: capabilities",`plugin.${g} is present but the manifest does not declare ${v}; Quilltap ignores an undeclared part.`);T.includes("TOOL_PROVIDER")&&_(d)&&typeof d.getToolDefinitions=="function"&&await Je(d,l,o,i,s,c)}),p()}r(le,"checkPlugin");async function Je(e,t,n,i,o,s){let c=_(t.defaultConfig)?t.defaultConfig:{},p;try{p=await ie(e.getToolDefinitions(c),i,"plugin.getToolDefinitions")}catch(u){o("TOOL_DEFINITIONS_FAILED",n.main,`plugin.getToolDefinitions(defaultConfig) failed: ${E(u)}`);return}if(!Array.isArray(p)){o("TOOL_DEFINITIONS_FAILED",n.main,"plugin.getToolDefinitions(defaultConfig) must answer an array of tool definitions.");return}let k={};if(typeof e.getToolEffects=="function")try{let u=await ie(e.getToolEffects(c),i,"plugin.getToolEffects");_(u)?k=u:s("TOOL_EFFECTS_FAILED",n.main,"plugin.getToolEffects(defaultConfig) did not answer an object; every tool counts as write.")}catch(u){s("TOOL_EFFECTS_FAILED",n.main,`plugin.getToolEffects(defaultConfig) failed (${E(u)}); every tool counts as write.`)}let l=new Set;p.forEach((u,b)=>{let P=_(u)&&_(u.function)?u.function:null,f=P&&typeof P.name=="string"?P.name:"";if(!f){o("TOOL_NAME_MISSING",`getToolDefinitions()[${b}]`,`Tool definition ${b} has no function.name.`);return}if(l.has(f)){o("TOOL_NAME_DUPLICATE",`getToolDefinitions()[${b}]`,`Two tools are named ${f}.`);return}l.add(f),I(f)&&o("TOOL_NAME_RESERVED",`getToolDefinitions()[${b}]`,`The tool name ${f} belongs to a built-in Quilltap tool; Quilltap refuses it. Choose another name.`);let S=Be(k[f]);n.tools.push({name:f,effect:S}),S===null&&s("TOOL_EFFECT_UNDECLARED",`getToolEffects().${f}`,`The tool ${f} declares no effect, so it counts as write and is withheld from turns that may not change anything. Declare it in getToolEffects.`)})}r(Je,"checkTools");var w="api.example.com";function Qe(e){let t="Counts the words in a piece of text.";return{exportName:"plugin",description:t,network:[],manifest:{capabilities:["TOOL_PROVIDER"],category:"TOOLS",toolConfig:{toolName:e.toolName,displayName:e.title,description:t,requiresConfiguration:!1,enabledByDefault:!0}},source:`import type { ToolExecutionResult, ToolPlugin, UniversalTool } from '@quilltap/plugin-sdk';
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
`}}r(Qe,"toolSource");function We(e){let t=`Chat models from ${e.title}, over an OpenAI-style Chat Completions API.`;return{exportName:"plugin",description:t,network:[w],manifest:{capabilities:["LLM_PROVIDER"],category:"PROVIDER",providerConfig:{providerName:e.providerName,displayName:e.title,description:t,abbreviation:e.abbreviation,requiresApiKey:!0,requiresBaseUrl:!1,apiKeyLabel:`${e.title} API Key`,baseUrlDefault:`https://${w}/v1`,capabilities:{chat:!0}}},source:`import { PLUGIN_ERROR_CODES, type LLMParams, type LLMResponse, type StreamChunk, type TextProvider, type TokenUsage } from '@quilltap/plugin-sdk';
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
const DEFAULT_BASE_URL = 'https://${w}/v1';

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
`}}r(We,"providerSource");function ze(e){let t=`Web search through ${e.title}, for the search_web tool.`;return{exportName:"plugin",description:t,network:[w],manifest:{capabilities:["SEARCH_PROVIDER"],category:"INTEGRATION",searchProviderConfig:{providerName:e.providerName,displayName:e.title,description:t,abbreviation:e.abbreviation,requiresApiKey:!0,apiKeyLabel:`${e.title} API Key`,requiresBaseUrl:!1,baseUrlDefault:`https://${w}`}},source:`import type { SearchOutput, SearchProviderPlugin, SearchResult } from '@quilltap/plugin-sdk';
import { callSignal, createPluginLogger } from '@quilltap/plugin-sdk/runtime';

const DEFAULT_BASE_URL = 'https://${w}';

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
`}}r(ze,"searchSource");function Ye(e){let t=`Content moderation through ${e.title}.`;return{exportName:"moderationPlugin",description:t,network:[w],manifest:{capabilities:["MODERATION_PROVIDER"],category:"INTEGRATION",moderationProviderConfig:{providerName:e.providerName,displayName:e.title,description:t,abbreviation:e.abbreviation,requiresApiKey:!0,apiKeyLabel:`${e.title} API Key`,requiresBaseUrl:!1,baseUrlDefault:`https://${w}`}},source:`import type { ModerationProviderPlugin, ModerationResult } from '@quilltap/plugin-sdk';
import { callSignal } from '@quilltap/plugin-sdk/runtime';

const DEFAULT_BASE_URL = 'https://${w}';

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
`}}r(Ye,"moderationSource");function Xe(e){let t=`System prompt templates from ${e.title}.`;return{exportName:"plugin",description:t,network:[],manifest:{capabilities:["SYSTEM_PROMPT"],category:"TEMPLATE",systemPromptConfig:{promptCount:1,description:t}},source:`import type { SystemPromptPlugin } from '@quilltap/plugin-sdk';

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
`}}r(Xe,"systemPromptSource");function ue(e,t){switch(e){case"tool":return Qe(t);case"provider":return We(t);case"search":return ze(t);case"moderation":return Ye(t);case"system-prompt":return Xe(t)}}r(ue,"kindSource");var V=["tool","provider","search","moderation","system-prompt"],ce=/^(@[a-z0-9-]+\/)?qtap-plugin-[a-z0-9]+(-[a-z0-9]+)*$/;function M(e){return ce.test(e)}r(M,"isPluginName");function B(e){if(M(e))return e;let t=e.toLowerCase().replace(/^qtap-plugin-/,"").split(/[^a-z0-9]+/).filter(Boolean);if(t.length===0)return null;let n=`qtap-plugin-${t.join("-")}`;return M(n)?n:null}r(B,"pluginNameFromFolder");function D(e){return e.replace(/^@[a-z0-9-]+\//,"").replace(/^qtap-plugin-/,"")}r(D,"pluginSlug");function G(e){return e.replace("/","--")}r(G,"pluginFolderName");function pe(e){return D(e).split("-").map(t=>t.charAt(0).toUpperCase()+t.slice(1)).join(" ")}r(pe,"pluginTitle");function de(e){let t=D(e).replace(/-/g,"_");return/^[a-z]/.test(t)||(t=`t_${t}`),t=t.slice(0,45),I(t)?`${t}_tool`:t}r(de,"pluginToolName");function ge(e){let t=D(e).toUpperCase().replace(/-/g,"_");return/^[A-Z]/.test(t)?t:`P_${t}`}r(ge,"pluginProviderName");function me(e){let t=D(e).split("-"),n=t.map(i=>i.charAt(0)).join("");return n.length<2&&(n=t.join("").slice(0,3)),n.padEnd(2,"X").slice(0,4).toUpperCase()}r(me,"pluginAbbreviation");var J={"@quilltap/plugin-sdk":"^1.2.0",esbuild:"^0.28.0",typescript:"^6.0.0",zod:"^4.0.0"};function H(e){return`${JSON.stringify(e,null,2)}
`}r(H,"json");var Ze=`// Builds index.js from src/index.ts, then stamps manifest.json and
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
`,et={compilerOptions:{target:"ES2022",module:"ESNext",moduleResolution:"Bundler",lib:["ES2022","DOM"],strict:!0,noEmit:!0,skipLibCheck:!0,esModuleInterop:!0},include:["src"]},tt=`node_modules/
index.js
*.tgz
`;function nt(e,t){return`// Run with \`npm test\`, which builds first: these tests load the built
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

${t}`}r(nt,"testFile");function ot(e,t,n){return`# ${e.title}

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
`}r(ot,"readme");function fe(e){let{kind:t,name:n}=e,i=e.author??"Your Name",o={name:n,title:pe(n),toolName:de(n),providerName:ge(n),abbreviation:me(n)},s=ue(t,o),c={$schema:"https://raw.githubusercontent.com/foundry-9/quilltap-server/main/public/schemas/plugin-manifest.schema.json",name:n,title:o.title,description:s.description,version:"0.1.0",author:i,license:"MIT",main:"index.js",...s.manifest,permissions:{network:s.network,fileSystem:[],environment:[],database:!1,userData:!1},keywords:["quilltap","quilltap-plugin",t],enabledByDefault:!0,status:"ALPHA"},p={name:n,version:"0.1.0",description:s.description,main:"index.js",files:["index.js","manifest.json","README.md"],keywords:["quilltap","quilltap-plugin"],author:i,license:"MIT",scripts:{build:"node build.mjs",typecheck:"tsc --noEmit",test:"npm run build && node --test test/plugin.test.mjs",validate:"quilltap plugins validate ."},devDependencies:{...J}};return[{path:"package.json",text:H(p)},{path:"manifest.json",text:H(c)},{path:"tsconfig.json",text:H(et)},{path:"build.mjs",text:Ze},{path:"src/index.ts",text:s.source},{path:"test/plugin.test.mjs",text:nt(s.exportName,s.tests)},{path:"README.md",text:ot(o,t,s.description)},{path:".gitignore",text:tt}]}r(fe,"pluginTemplateFiles");0&&(module.exports={PLUGIN_KINDS,TEMPLATE_DEV_DEPENDENCIES,checkPlugin,findQuilltapCheckout,formatIssuePath,isPluginName,pluginFolderName,pluginNameFromFolder,pluginTemplateFiles});
