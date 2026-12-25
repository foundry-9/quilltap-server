// GENERATED FILE — DO NOT EDIT BY HAND.
// The CLI's plugin kit, bundled from lib/cli-core/plugins/index.ts
// by scripts/build-cli-core.mjs. Regenerate with `npm run build:cli-core`.
"use strict";var he=Object.create;var N=Object.defineProperty;var ye=Object.getOwnPropertyDescriptor;var _e=Object.getOwnPropertyNames;var ke=Object.getPrototypeOf,be=Object.prototype.hasOwnProperty;var r=(e,t)=>N(e,"name",{value:t,configurable:!0});var Ee=(e,t)=>{for(var n in t)N(e,n,{get:t[n],enumerable:!0})},Y=(e,t,n,a)=>{if(t&&typeof t=="object"||typeof t=="function")for(let o of _e(t))!be.call(e,o)&&o!==n&&N(e,o,{get:()=>t[o],enumerable:!(a=ye(t,o))||a.enumerable});return e};var we=(e,t,n)=>(n=e!=null?he(ke(e)):{},Y(t||!e||!e.__esModule?N(n,"default",{value:e,enumerable:!0}):n,e)),Pe=e=>Y(N({},"__esModule",{value:!0}),e);var nt={};Ee(nt,{PLUGIN_KINDS:()=>K,TEMPLATE_DEV_DEPENDENCIES:()=>H,checkPlugin:()=>le,findQuilltapCheckout:()=>F,formatIssuePath:()=>U,isPluginName:()=>A,pluginFolderName:()=>B,pluginNameFromFolder:()=>V,pluginTemplateFiles:()=>fe});module.exports=Pe(nt);var h=require("node:fs"),_=require("node:path");var Te=["ask_carina","attach_image","describe_image","doc_copy_file","doc_create_folder","doc_delete_blob","doc_delete_file","doc_delete_folder","doc_focus","doc_grep","doc_insert_text","doc_list_blobs","doc_list_files","doc_move_file","doc_move_folder","doc_open_document","doc_read_blob","doc_read_file","doc_read_frontmatter","doc_read_heading","doc_str_replace","doc_update_frontmatter","doc_update_heading","doc_write_blob","doc_write_file","edit_custom_tool","edit_memory","find_documents","generate_image","help_navigate","help_search","help_settings","inventory_archive","inventory_create","inventory_equip","inventory_give","inventory_list","inventory_read","inventory_unequip","inventory_update","keep_image","list_documents","list_images","list_mail","log_create_entry","log_grep","log_read","lookup_atlas","lookup_character","lookup_chat_state","lookup_conversations","lookup_group","lookup_memories","lookup_messages","lookup_pictures","lookup_project","lookup_wardrobe","project_info","read_conversation","read_mail","read_memory","read_messages","request_full_context","rng","run_custom","run_sql","search","search_web","self_inventory","send_mail","show_image","state","submit_final_response","terminal_list","terminal_read","theme_check_contrast","theme_lookup_hooks","theme_lookup_tokens","theme_propose","theme_read_draft","upsert_annotation","wardrobe_archive","wardrobe_create","wardrobe_history","wardrobe_list","wardrobe_read","wardrobe_rollback","wardrobe_take_off","wardrobe_update","wardrobe_wear","whisper"],Se=new Set(Te);function O(e){return Se.has(e)}r(O,"isReservedToolName");function b(e,t="Unknown error"){if(e instanceof Error)return e.message;if(typeof e=="string")return e;if(e==null)return t;if(typeof e=="object"){let a=e.message;if(typeof a=="string")return a}let n;try{n=String(e)}catch{return t}return n==="[object Object]"?t:n}r(b,"getErrorMessage");var te=require("node:fs"),ne=we(require("node:module")),f=require("node:path");var X=require("node:module"),Z=require("node:path"),ee=(0,X.createRequire)((0,Z.join)(process.cwd(),"package.json"));var S=ee,x=ne.default;function Re(e=process.cwd()){return(0,f.join)(e,"plugins","dist")}r(Re,"bundledPluginsDir");function M(e=process.cwd()){return(0,f.join)(Re(e),"_sdk")}r(M,"hostSdkDir");var ve={"@quilltap/plugin-sdk":"index.js","@quilltap/plugin-sdk/runtime":"runtime.js","@quilltap/plugin-sdk/openai-compatible":"openai-compatible.js"},oe=["@quilltap/plugin-sdk","@quilltap/plugin-sdk/runtime","@quilltap/plugin-sdk/openai-compatible","zod"],Ne=["zod"],xe=new Set(oe);function Ae(e){return xe.has(e)?!0:Ne.some(t=>e.startsWith(`${t}/`))}r(Ae,"isHostLentModule");var Oe=new Set(["node","import"]);function C(e,t){try{return S.resolve(e,{paths:[t]})}catch{return null}}r(C,"resolveModuleFrom");function re(e,t){return(0,f.resolve)(e,t||"index.js")}r(re,"resolvePluginMain");function Me(e){delete S.cache[e];try{let t=S.resolve(e);delete S.cache[t]}catch{}}r(Me,"clearRequireCache");var Ie=new Set(oe.map(e=>e.split("/").slice(0,e.startsWith("@")?2:1).join("/")));function j(e){try{return(0,te.realpathSync)(e)}catch{return e}}r(j,"realPathOf");function Le(e){let t=(0,f.resolve)(e)+f.sep,n=j((0,f.resolve)(e))+f.sep,a=[...Ie].map(u=>(0,f.join)(n,"node_modules",u)+f.sep),o=r(u=>{if(!u.startsWith(t)&&!u.startsWith(n))return!1;let m=j(u);return m.startsWith(n)||m===u},"isInside"),s=x._pathCache??{};for(let[u,m]of Object.entries(s))o(m)&&delete s[u];let y=0;for(let u of Object.keys(S.cache))u.endsWith(".node")||!o(u)||a.some(m=>j(u).startsWith(m))||(delete S.cache[u],y+=1);return y}r(Le,"clearPluginFolder");function De(e,t){let n=e.appRoot??process.cwd(),a=(0,f.join)(n,"node_modules"),o=x._nodeModulePaths(a),s=e.sdkFrom==="node-modules"?null:M(n);return(y,u,m,l)=>{let c=ve[u];return c&&s!==null?(0,f.join)(s,c):t.call(y,u,{filename:(0,f.join)(a,"index.js"),paths:o},m,e.hostFormat==="esm"?{...l,conditions:Oe}:l)}}r(De,"lentResolver");var je=/\.[cm]?tsx?$/;function se(e,t){let n=x._resolveFilename,a=De(t,n);if(x._resolveFilename=r(function(s,y,u,m){if(Ae(s))try{let c=a(this,s,u,m);return t.log?.("Lent host module to plugin",{request:s,parent:y?.filename,resolved:c}),c}catch{}let l=n.call(this,s,y,u,m);return s===e&&l!==e&&je.test(l)?(t.log?.("Loading the named main file, not its TypeScript sibling",{modulePath:e,offered:l}),e):l},"lendingResolveFilename"),t.fresh){if(t.pluginDir!==void 0){let o=Le(t.pluginDir);t.log?.("Dropped the cached modules of the plugin folder",{pluginDir:t.pluginDir,dropped:o})}Me(e)}try{return S(e)}finally{x._resolveFilename=n}}r(se,"loadPluginModuleFile");function F(e){let t=(0,_.resolve)(e);for(;;){if((0,h.existsSync)((0,_.join)(M(t),"index.js"))&&(0,h.existsSync)((0,_.join)(t,"packages","plugin-sdk","package.json")))return t;let n=(0,_.dirname)(t);if(n===t)return null;t=n}}r(F,"findQuilltapCheckout");function Ce(e){let t=F(e);if(t){let a=M(t),o=(0,_.join)(a,"runtime.js");return{source:"checkout",appRoot:t,indexPath:(0,_.join)(a,"index.js"),runtimePath:(0,h.existsSync)(o)?o:null}}let n=C("@quilltap/plugin-sdk",e);return n?{source:"node-modules",appRoot:e,indexPath:n,runtimePath:C("@quilltap/plugin-sdk/runtime",e)}:null}r(Ce,"locateSdk");function U(e){let t="";for(let n of e)typeof n=="number"?t+=`[${n}]`:t+=t?`.${String(n)}`:String(n);return t}r(U,"formatIssuePath");function k(e){return e!==null&&typeof e=="object"&&!Array.isArray(e)}r(k,"isRecord");async function ie(e,t,n){let a;try{return await Promise.race([Promise.resolve(e),new Promise((o,s)=>{a=setTimeout(()=>s(new Error(`${n} did not answer within ${t/1e3} seconds`)),t)})])}finally{a&&clearTimeout(a)}}r(ie,"withTimeout");var $={LLM_PROVIDER:"provider",EMBEDDING_PROVIDER:"provider",IMAGE_PROVIDER:"provider",TOOL_PROVIDER:"tool",SEARCH_PROVIDER:"search",SYSTEM_PROMPT:"system prompt"},qe=new Set([...Object.keys($),"MODERATION_PROVIDER","API_ROUTES"]),$e=[["text","LLM_PROVIDER"],["image","IMAGE_PROVIDER"],["embedding","EMBEDDING_PROVIDER"]];function Fe(e){let t=/\bcreateLogger:\s*(['"])(__quilltap_[a-z0-9_]+)\1/.exec(e);return t?t[2]:null}r(Fe,"inlineSdkSignature");function Ue(e,t){return t.marker&&e.includes(t.marker)?"marker":t.legacyKey&&e.includes(t.legacyKey)?"legacy-key":null}r(Ue,"findInlineSdk");var ae=new Set(["none","read","write","destroy"]);function Ke(e){return typeof e=="string"?ae.has(e)?e:null:k(e)&&typeof e.max=="string"&&ae.has(e.max)&&typeof e.of=="function"?`computed (at most ${e.max})`:null}r(Ke,"describeEffect");var q=["log","info","warn","error","debug"],Ve=50;async function Be(e,t){let n=q.map(a=>console[a]);for(let a of q)console[a]=(...o)=>{e.length<Ve&&e.push(o.map(s=>typeof s=="string"?s:b(s)).join(" "))};try{return await t()}finally{q.forEach((a,o)=>{console[a]=n[o]})}}r(Be,"withConsoleCaptured");async function le(e,t={}){let n=(0,_.resolve)(e),a=t.callTimeoutMs??1e4,o={dir:n,name:null,version:null,main:null,capabilities:[],contract:null,sdkVersion:null,sdk:null,permissions:null,tools:[],output:[],errors:[],warnings:[],valid:!1},s=r((i,p,d)=>o.errors.push({code:i,path:p,message:d}),"error"),y=r((i,p,d)=>o.warnings.push({code:i,path:p,message:d}),"warning"),u=r(()=>(o.valid=o.errors.length===0,t.log?.("Plugin checked",{dir:n,valid:o.valid,errors:o.errors.length,warnings:o.warnings.length}),o),"done");if(!(0,h.existsSync)(n)||!(0,h.statSync)(n).isDirectory())return s("NOT_A_FOLDER",null,`${n} is not a folder.`),u();let m=(0,_.join)(n,"manifest.json");if(!(0,h.existsSync)(m))return s("MANIFEST_MISSING","manifest.json","There is no manifest.json in the plugin folder."),u();let l;try{let i=JSON.parse((0,h.readFileSync)(m,"utf8"));if(!k(i))throw new Error("it is not a JSON object");l=i}catch(i){return s("MANIFEST_UNREADABLE","manifest.json",`manifest.json cannot be read: ${b(i)}`),u()}o.name=typeof l.name=="string"?l.name:null,o.version=typeof l.version=="string"?l.version:null,o.contract=typeof l.contract=="number"?l.contract:null,o.sdkVersion=typeof l.sdkVersion=="string"?l.sdkVersion:null,o.main=typeof l.main=="string"&&l.main?l.main:"index.js",o.permissions=k(l.permissions)?l.permissions:null;let c=Ce(n);if(!c)return s("SDK_NOT_FOUND",null,'@quilltap/plugin-sdk is not installed in the plugin folder, so there is no contract to check against. Run "npm install" there first.'),u();let R=c.source==="checkout"?"host-copy":"node-modules",w=r((i,p)=>se(i,{fresh:p,appRoot:c.appRoot,sdkFrom:R,log:t.log}),"load"),g;try{if(g=w(c.indexPath,!1),typeof g.safeValidateManifest!="function"||typeof g.assessContract!="function")throw new Error("it is not a contract-1 @quilltap/plugin-sdk")}catch(i){return s("SDK_NOT_FOUND",null,`The SDK at ${c.indexPath} cannot be loaded: ${b(i)}`),u()}o.sdk={source:c.source,path:c.indexPath,version:g.SDK_VERSION};let P=g.safeValidateManifest(l);if(!P.success)for(let i of P.errors.issues){let p=U(i.path);s("MANIFEST_INVALID",p?`manifest.json: ${p}`:"manifest.json",`${p||"manifest"}: ${i.message}`)}let T=P.success?P.data.capabilities:(Array.isArray(l.capabilities)?l.capabilities:[]).filter(i=>typeof i=="string"&&qe.has(i));o.capabilities=[...T];let L=g.assessContract({name:o.name??void 0,contract:l.contract,sdkVersion:l.sdkVersion},g.SDK_VERSION);L.ok||s(L.code,"manifest.json: contract",L.message);let Q=(0,_.join)(n,"package.json");if((0,h.existsSync)(Q))try{let i=JSON.parse((0,h.readFileSync)(Q,"utf8")),p=k(i)&&k(i.quilltap)?i.quilltap:null;if(!p)s("STAMP_MISSING","package.json: quilltap",'package.json has no "quilltap" stamp; the build writes it with stampPackageJson().');else for(let d of["contract","sdkVersion"])p[d]!==l[d]&&s("STAMP_MISMATCH",`package.json: quilltap.${d}`,`package.json says quilltap.${d} is ${JSON.stringify(p[d])}; manifest.json says ${JSON.stringify(l[d])}. Rebuild, so the build stamps both.`)}catch(i){s("PACKAGE_UNREADABLE","package.json",`package.json cannot be read: ${b(i)}`)}let z=[...new Set(T.map(i=>$[i]).filter(i=>!!i))];z.length>1&&s("TWO_FAMILIES","manifest.json: capabilities",`One plugin provides one of provider, tool, search or system prompt; this one declares ${z.join(" and ")}. Split it into two plugins.`),T.includes("API_ROUTES")&&(Array.isArray(l.apiRoutes)?l.apiRoutes:[]).forEach((p,d)=>{k(p)&&typeof p.handler=="string"&&!(0,h.existsSync)((0,_.join)(n,p.handler))&&s("ROUTE_HANDLER_MISSING",`manifest.json: apiRoutes[${d}].handler`,`The handler file ${p.handler} does not exist.`)});let D=re(n,o.main);if(!(0,h.existsSync)(D))return s("MAIN_MISSING",o.main,`The main file ${o.main} does not exist. Build the plugin first.`),u();let J=null;if(c.runtimePath)try{let i=w(c.runtimePath,!1);typeof i.SDK_RUNTIME_MARKER=="string"&&(J=i.SDK_RUNTIME_MARKER)}catch(i){t.log?.("SDK runtime not loaded; its marker is not looked for",{error:b(i)})}let W=Ue((0,h.readFileSync)(D,"utf8"),{marker:J,legacyKey:Fe((0,h.readFileSync)(c.indexPath,"utf8"))});return W&&(t.log?.("Plugin bundle carries the SDK inline",{main:o.main,by:W}),y("RUNTIME_INLINE",o.main,`${o.main} carries its own copy of @quilltap/plugin-sdk. Mark @quilltap/plugin-sdk, its subpaths and zod external when bundling (HOST_PROVIDED_MODULES); Quilltap lends them.`)),await Be(o.output,async()=>{let i;try{i=w(D,!0)}catch(d){s("LOAD_FAILED",o.main,`${o.main} failed to load: ${b(d)}`);return}for(let d of T){let v=g.checkExportShape(d,i);v.ok||s("EXPORT_SHAPE",o.main,v.error)}let p=g.readModuleExport(i,"plugin");if(k(p)&&T.some(d=>$[d]==="provider"))for(let[d,v]of $e)p[d]!==void 0&&!T.includes(v)&&s("PROVIDER_PART_UNDECLARED","manifest.json: capabilities",`plugin.${d} is present but the manifest does not declare ${v}; Quilltap ignores an undeclared part.`);T.includes("TOOL_PROVIDER")&&k(p)&&typeof p.getToolDefinitions=="function"&&await Ge(p,l,o,a,s,y)}),u()}r(le,"checkPlugin");async function Ge(e,t,n,a,o,s){let y=k(t.defaultConfig)?t.defaultConfig:{},u;try{u=await ie(e.getToolDefinitions(y),a,"plugin.getToolDefinitions")}catch(c){o("TOOL_DEFINITIONS_FAILED",n.main,`plugin.getToolDefinitions(defaultConfig) failed: ${b(c)}`);return}if(!Array.isArray(u)){o("TOOL_DEFINITIONS_FAILED",n.main,"plugin.getToolDefinitions(defaultConfig) must answer an array of tool definitions.");return}let m={};if(typeof e.getToolEffects=="function")try{let c=await ie(e.getToolEffects(y),a,"plugin.getToolEffects");k(c)?m=c:s("TOOL_EFFECTS_FAILED",n.main,"plugin.getToolEffects(defaultConfig) did not answer an object; every tool counts as write.")}catch(c){s("TOOL_EFFECTS_FAILED",n.main,`plugin.getToolEffects(defaultConfig) failed (${b(c)}); every tool counts as write.`)}let l=new Set;u.forEach((c,R)=>{let w=k(c)&&k(c.function)?c.function:null,g=w&&typeof w.name=="string"?w.name:"";if(!g){o("TOOL_NAME_MISSING",`getToolDefinitions()[${R}]`,`Tool definition ${R} has no function.name.`);return}if(l.has(g)){o("TOOL_NAME_DUPLICATE",`getToolDefinitions()[${R}]`,`Two tools are named ${g}.`);return}l.add(g),O(g)&&o("TOOL_NAME_RESERVED",`getToolDefinitions()[${R}]`,`The tool name ${g} belongs to a built-in Quilltap tool; Quilltap refuses it. Choose another name.`);let P=Ke(m[g]);n.tools.push({name:g,effect:P}),P===null&&s("TOOL_EFFECT_UNDECLARED",`getToolEffects().${g}`,`The tool ${g} declares no effect, so it counts as write and is withheld from turns that may not change anything. Declare it in getToolEffects.`)})}r(Ge,"checkTools");var E="api.example.com";function He(e){let t="Counts the words in a piece of text.";return{exportName:"plugin",description:t,network:[],manifest:{capabilities:["TOOL_PROVIDER"],category:"TOOLS",toolConfig:{toolName:e.toolName,displayName:e.title,description:t,requiresConfiguration:!1,enabledByDefault:!0}},source:`import type { ToolExecutionResult, ToolPlugin, UniversalTool } from '@quilltap/plugin-sdk';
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
`}}r(He,"toolSource");function Qe(e){let t=`Chat models from ${e.title}, over an OpenAI-style Chat Completions API.`;return{exportName:"plugin",description:t,network:[E],manifest:{capabilities:["LLM_PROVIDER"],category:"PROVIDER",providerConfig:{providerName:e.providerName,displayName:e.title,description:t,abbreviation:e.abbreviation,requiresApiKey:!0,requiresBaseUrl:!1,apiKeyLabel:`${e.title} API Key`,baseUrlDefault:`https://${E}/v1`,capabilities:{chat:!0}}},source:`import { PLUGIN_ERROR_CODES, type LLMParams, type LLMResponse, type StreamChunk, type TextProvider, type TokenUsage } from '@quilltap/plugin-sdk';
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
`}}r(Qe,"providerSource");function ze(e){let t=`Web search through ${e.title}, for the search_web tool.`;return{exportName:"plugin",description:t,network:[E],manifest:{capabilities:["SEARCH_PROVIDER"],category:"INTEGRATION",searchProviderConfig:{providerName:e.providerName,displayName:e.title,description:t,abbreviation:e.abbreviation,requiresApiKey:!0,apiKeyLabel:`${e.title} API Key`,requiresBaseUrl:!1,baseUrlDefault:`https://${E}`}},source:`import type { SearchOutput, SearchProviderPlugin, SearchResult } from '@quilltap/plugin-sdk';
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
`}}r(ze,"searchSource");function Je(e){let t=`Content moderation through ${e.title}.`;return{exportName:"moderationPlugin",description:t,network:[E],manifest:{capabilities:["MODERATION_PROVIDER"],category:"INTEGRATION",moderationProviderConfig:{providerName:e.providerName,displayName:e.title,description:t,abbreviation:e.abbreviation,requiresApiKey:!0,apiKeyLabel:`${e.title} API Key`,requiresBaseUrl:!1,baseUrlDefault:`https://${E}`}},source:`import type { ModerationProviderPlugin, ModerationResult } from '@quilltap/plugin-sdk';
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
`}}r(Je,"moderationSource");function We(e){let t=`System prompt templates from ${e.title}.`;return{exportName:"plugin",description:t,network:[],manifest:{capabilities:["SYSTEM_PROMPT"],category:"TEMPLATE",systemPromptConfig:{promptCount:1,description:t}},source:`import type { SystemPromptPlugin } from '@quilltap/plugin-sdk';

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
`}}r(We,"systemPromptSource");function ue(e,t){switch(e){case"tool":return He(t);case"provider":return Qe(t);case"search":return ze(t);case"moderation":return Je(t);case"system-prompt":return We(t)}}r(ue,"kindSource");var K=["tool","provider","search","moderation","system-prompt"],ce=/^(@[a-z0-9-]+\/)?qtap-plugin-[a-z0-9]+(-[a-z0-9]+)*$/;function A(e){return ce.test(e)}r(A,"isPluginName");function V(e){if(A(e))return e;let t=e.toLowerCase().replace(/^qtap-plugin-/,"").split(/[^a-z0-9]+/).filter(Boolean);if(t.length===0)return null;let n=`qtap-plugin-${t.join("-")}`;return A(n)?n:null}r(V,"pluginNameFromFolder");function I(e){return e.replace(/^@[a-z0-9-]+\//,"").replace(/^qtap-plugin-/,"")}r(I,"pluginSlug");function B(e){return e.replace("/","--")}r(B,"pluginFolderName");function pe(e){return I(e).split("-").map(t=>t.charAt(0).toUpperCase()+t.slice(1)).join(" ")}r(pe,"pluginTitle");function de(e){let t=I(e).replace(/-/g,"_");return/^[a-z]/.test(t)||(t=`t_${t}`),t=t.slice(0,45),O(t)?`${t}_tool`:t}r(de,"pluginToolName");function ge(e){let t=I(e).toUpperCase().replace(/-/g,"_");return/^[A-Z]/.test(t)?t:`P_${t}`}r(ge,"pluginProviderName");function me(e){let t=I(e).split("-"),n=t.map(a=>a.charAt(0)).join("");return n.length<2&&(n=t.join("").slice(0,3)),n.padEnd(2,"X").slice(0,4).toUpperCase()}r(me,"pluginAbbreviation");var H={"@quilltap/plugin-sdk":"^1.2.0",esbuild:"^0.28.0",typescript:"^6.0.0",zod:"^4.0.0"};function G(e){return`${JSON.stringify(e,null,2)}
`}r(G,"json");var Ye=`// Builds index.js from src/index.ts, then stamps manifest.json and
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
`,Xe={compilerOptions:{target:"ES2022",module:"ESNext",moduleResolution:"Bundler",lib:["ES2022","DOM"],strict:!0,noEmit:!0,skipLibCheck:!0,esModuleInterop:!0},include:["src"]},Ze=`node_modules/
index.js
*.tgz
`;function et(e,t){return`// Run with \`npm test\`, which builds first: these tests load the built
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

${t}`}r(et,"testFile");function tt(e,t,n){return`# ${e.title}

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
`}r(tt,"readme");function fe(e){let{kind:t,name:n}=e,a=e.author??"Your Name",o={name:n,title:pe(n),toolName:de(n),providerName:ge(n),abbreviation:me(n)},s=ue(t,o),y={$schema:"https://raw.githubusercontent.com/foundry-9/quilltap-server/main/public/schemas/plugin-manifest.schema.json",name:n,title:o.title,description:s.description,version:"0.1.0",author:a,license:"MIT",main:"index.js",...s.manifest,permissions:{network:s.network,fileSystem:[],environment:[],database:!1,userData:!1},keywords:["quilltap","quilltap-plugin",t],enabledByDefault:!0,status:"ALPHA"},u={name:n,version:"0.1.0",description:s.description,main:"index.js",files:["index.js","manifest.json","README.md"],keywords:["quilltap","quilltap-plugin"],author:a,license:"MIT",scripts:{build:"node build.mjs",typecheck:"tsc --noEmit",test:"npm run build && node --test test/plugin.test.mjs",validate:"quilltap plugins validate ."},devDependencies:{...H}};return[{path:"package.json",text:G(u)},{path:"manifest.json",text:G(y)},{path:"tsconfig.json",text:G(Xe)},{path:"build.mjs",text:Ye},{path:"src/index.ts",text:s.source},{path:"test/plugin.test.mjs",text:et(s.exportName,s.tests)},{path:"README.md",text:tt(o,t,s.description)},{path:".gitignore",text:Ze}]}r(fe,"pluginTemplateFiles");0&&(module.exports={PLUGIN_KINDS,TEMPLATE_DEV_DEPENDENCIES,checkPlugin,findQuilltapCheckout,formatIssuePath,isPluginName,pluginFolderName,pluginNameFromFolder,pluginTemplateFiles});
