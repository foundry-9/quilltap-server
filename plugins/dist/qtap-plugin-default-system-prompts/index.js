"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// plugins/dist/qtap-plugin-default-system-prompts/index.ts
var qtap_plugin_default_system_prompts_exports = {};
__export(qtap_plugin_default_system_prompts_exports, {
  default: () => qtap_plugin_default_system_prompts_default,
  plugin: () => plugin
});
module.exports = __toCommonJS(qtap_plugin_default_system_prompts_exports);

// packages/plugin-types/src/common/host-services.ts
var HOST_SERVICE_GLOBALS = {
  createLogger: "__quilltap_logger_factory",
  appVersion: "__quilltap_app_version"
};
var SERVICE_NAMES = Object.keys(HOST_SERVICE_GLOBALS);
function hostGlobals() {
  return globalThis;
}
function readHostServices() {
  const globals = hostGlobals();
  const services = {};
  const createLogger = globals[HOST_SERVICE_GLOBALS.createLogger];
  if (typeof createLogger === "function") {
    services.createLogger = createLogger;
  }
  const appVersion = globals[HOST_SERVICE_GLOBALS.appVersion];
  if (typeof appVersion === "string") {
    services.appVersion = appVersion;
  }
  return services;
}

// packages/plugin-utils/src/logging/plugin-logger.ts
function getCoreLoggerFactory() {
  return readHostServices().createLogger ?? null;
}
function createConsoleLoggerWithChild(prefix, minLevel = "debug", baseContext = {}) {
  const levels = ["debug", "info", "warn", "error"];
  const shouldLog = (level) => levels.indexOf(level) >= levels.indexOf(minLevel);
  const formatContext = (context) => {
    const merged = { ...baseContext, ...context };
    const entries = Object.entries(merged).filter(([key]) => key !== "context").map(([key, value]) => `${key}=${JSON.stringify(value)}`).join(" ");
    return entries ? ` ${entries}` : "";
  };
  const logger = {
    debug: (message, context) => {
      if (shouldLog("debug")) {
        console.debug(`[${prefix}] ${message}${formatContext(context)}`);
      }
    },
    info: (message, context) => {
      if (shouldLog("info")) {
        console.info(`[${prefix}] ${message}${formatContext(context)}`);
      }
    },
    warn: (message, context) => {
      if (shouldLog("warn")) {
        console.warn(`[${prefix}] ${message}${formatContext(context)}`);
      }
    },
    error: (message, context, error) => {
      if (shouldLog("error")) {
        console.error(
          `[${prefix}] ${message}${formatContext(context)}`,
          error ? `
${error.stack || error.message}` : ""
        );
      }
    },
    child: (additionalContext) => {
      return createConsoleLoggerWithChild(prefix, minLevel, {
        ...baseContext,
        ...additionalContext
      });
    }
  };
  return logger;
}
function createPluginLogger(pluginName, minLevel = "debug") {
  const coreFactory = getCoreLoggerFactory();
  if (coreFactory) {
    return coreFactory(pluginName);
  }
  return createConsoleLoggerWithChild(pluginName, minLevel);
}

// packages/plugin-utils/src/system-prompts/builder.ts
function createSystemPromptPlugin(options) {
  const { metadata, prompts, initialize } = options;
  if (prompts.length === 0) {
    throw new Error("At least one system prompt is required");
  }
  const names = /* @__PURE__ */ new Set();
  for (const prompt of prompts) {
    if (!prompt.name || prompt.name.trim() === "") {
      throw new Error("Prompt name is required");
    }
    if (!prompt.content || prompt.content.trim() === "") {
      throw new Error(`Prompt "${prompt.name}" requires content`);
    }
    if (!prompt.modelHint || prompt.modelHint.trim() === "") {
      throw new Error(`Prompt "${prompt.name}" requires a modelHint`);
    }
    if (!prompt.category || prompt.category.trim() === "") {
      throw new Error(`Prompt "${prompt.name}" requires a category`);
    }
    if (names.has(prompt.name)) {
      throw new Error(`Duplicate prompt name: "${prompt.name}"`);
    }
    names.add(prompt.name);
  }
  const plugin2 = {
    metadata,
    prompts
  };
  if (initialize) {
    plugin2.initialize = async () => {
      await initialize();
    };
  }
  return plugin2;
}

// packages/plugin-utils/src/host-rewrite.ts
var rewriteLogger = createPluginLogger("host-rewrite");

// plugins/dist/qtap-plugin-default-system-prompts/index.ts
var import_node_fs = require("node:fs");
var import_node_path = require("node:path");
function parsePromptFilename(filename) {
  const baseName = filename.replace(/\.md$/i, "");
  const parts = baseName.split("_");
  if (parts.length < 2) {
    return { modelHint: baseName, category: "GENERAL" };
  }
  const category = parts.pop();
  const modelHint = parts.join("_");
  return { modelHint, category };
}
function loadPrompts() {
  const promptsDir = (0, import_node_path.join)((0, import_node_path.dirname)(__filename), "prompts");
  const files = (0, import_node_fs.readdirSync)(promptsDir).filter((f) => f.endsWith(".md")).sort();
  const prompts = [];
  for (const file of files) {
    const content = (0, import_node_fs.readFileSync)((0, import_node_path.join)(promptsDir, file), "utf-8");
    const name = file.replace(/\.md$/i, "");
    const { modelHint, category } = parsePromptFilename(file);
    prompts.push({ name, content, modelHint, category });
  }
  return prompts;
}
function loadVersion() {
  const manifest = JSON.parse((0, import_node_fs.readFileSync)((0, import_node_path.join)((0, import_node_path.dirname)(__filename), "manifest.json"), "utf-8"));
  return manifest.version;
}
var plugin = createSystemPromptPlugin({
  metadata: {
    pluginId: "default-system-prompts",
    displayName: "Default System Prompts",
    description: "Built-in system prompt templates for various LLM models in companion and romantic categories",
    version: loadVersion()
  },
  prompts: loadPrompts()
});
var pluginExport = { plugin };
var qtap_plugin_default_system_prompts_default = pluginExport;
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  plugin
});
