import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  createAgentSessionServices,
  SettingsManager,
  type ModelRuntime,
} from "@earendil-works/pi-coding-agent";
import { AGENT_DIR } from "../config.js";
import { delegateProjectTrusted } from "./trust.js";

const modelsPath = join(AGENT_DIR, "models.json");

// A newly configured proxy must not grant access to the built-in endpoint
// that an older runtime still has for the same provider.
const customAtLoad = new WeakMap<ModelRuntime, Set<string>>();

export function customProviderNames(runtime?: ModelRuntime): Set<string> {
  try {
    const providers = JSON.parse(readFileSync(modelsPath, "utf8"))?.providers;
    const names = providers && typeof providers === "object" ? Object.keys(providers) : [];
    const loaded = runtime && customAtLoad.get(runtime);
    return new Set(runtime ? names.filter(name => loaded?.has(name)) : names);
  } catch {
    return new Set();
  }
}

// Share one SDK runtime per models.json revision. New lookups must see the
// same model IDs as the live settings scope, without changing active sessions.
let cached: { ino?: bigint; ctimeNs?: bigint; runtime: Promise<ModelRuntime> } | undefined;

export function getRuntime(): Promise<ModelRuntime> {
  const file = statSync(modelsPath, { bigint: true, throwIfNoEntry: false });
  if (!cached || cached.ino !== file?.ino || cached.ctimeNs !== file?.ctimeNs) {
    cached = { ino: file?.ino, ctimeNs: file?.ctimeNs, runtime: createRuntime() };
  }
  return cached.runtime;
}

async function createRuntime(): Promise<ModelRuntime> {
  // The loader resolves packages even with noExtensions, so project settings must be trust-gated.
  const settingsManager = SettingsManager.create(process.cwd(), AGENT_DIR, {
    projectTrusted: delegateProjectTrusted(process.cwd()),
  });
  // SDK hosts do not run Pi's CLI HTTP bootstrap. Use that same initializer:
  // Node 26's native fetch loses headers and gzip decoding with npm Undici's
  // HTTP/2 dispatcher, which breaks successful xAI OAuth refresh responses.
  const { applyHttpProxySettings, configureHttpDispatcher } = await import(
    new URL("./core/http-dispatcher.js", import.meta.resolve("@earendil-works/pi-coding-agent")).href
  );
  applyHttpProxySettings(settingsManager.getGlobalSettings().httpProxy);
  configureHttpDispatcher(settingsManager.getHttpIdleTimeoutMs());
  const custom = customProviderNames();
  const services = await createAgentSessionServices({
    cwd: process.cwd(),
    agentDir: AGENT_DIR,
    settingsManager,
    resourceLoaderOptions: {
      // Load only the provider extension Pi needs for Antigravity models. Loading every
      // user extension here would run unrelated extension setup in the MCP server.
      additionalExtensionPaths: [
        join(AGENT_DIR, "npm", "node_modules", "pi-antigravity", "src", "index.ts"),
      ],
      noExtensions: true,
      noSkills: true,
      noPromptTemplates: true,
      noThemes: true,
      noContextFiles: true,
    },
  });
  customAtLoad.set(services.modelRuntime, custom);
  return services.modelRuntime;
}

/** A model as pi's runtime describes it. */
export type PiModel = Awaited<ReturnType<ModelRuntime["getAvailable"]>>[number];
