import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  AGENT_DIR,
  DEFAULT_MODEL,
  IGNORE_SCOPE,
  MAX_DURATION_MS,
  MODEL_ALLOWLIST,
  MODEL_DENYLIST,
  STRICT_SCOPE,
} from "../config.js";
import type { ModelScope, PiThinkingLevel } from "../types.js";
import { customProviderNames, getRuntime, type PiModel } from "./runtime.js";
import { delegateProjectTrusted } from "./trust.js";

function readJson(path: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/**
 * The delegate may only use models pi itself has scoped, plus anything served by a
 * custom provider from models.json, since those are declared by hand and are the point of
 * having a custom provider at all.
 *
 * Mirrors pi's settings precedence: trusted project `<cwd>/.pi/settings.json` overrides global.
 * An empty or missing enabledModels means no scoping, matching pi's own no-op default.
 */
export function modelScope(cwd?: string, runtime?: ModelRuntime): ModelScope | undefined {
  if (IGNORE_SCOPE) return undefined;
  const global = readJson(join(AGENT_DIR, "settings.json"))?.enabledModels;
  const local = cwd && delegateProjectTrusted(cwd) ? readJson(join(cwd, ".pi", "settings.json"))?.enabledModels : undefined;
  const enabled = local ?? global;
  if (!Array.isArray(enabled) || enabled.length === 0) return undefined;

  const customProviders = STRICT_SCOPE ? new Set<string>() : customProviderNames(runtime);
  return { enabled: new Set(enabled as string[]), customProviders };
}

export function inScope(scope: ModelScope | undefined, provider: string, id: string): boolean {
  if (!scope) return true;
  const ref = `${provider}/${id}`;
  // enabledModels entries may be globs ("xai/*"), same as pi's own scoped-models matching.
  return scope.customProviders.has(provider) || [...scope.enabled].some((p) => matchesModelPattern(p, ref));
}

/** A second, MCP-only boundary that never changes pi's interactive model scope. */
export function inDelegateAllowlist(provider: string, id: string): boolean {
  return MODEL_ALLOWLIST.size === 0 || MODEL_ALLOWLIST.has(`${provider}/${id}`);
}

export function matchesModelPattern(pattern: string, ref: string): boolean {
  if (!pattern.includes("*")) return pattern === ref;
  const escaped = pattern
    .split("*")
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${escaped}$`).test(ref);
}

export function inDelegateDenylist(provider: string, id: string): boolean {
  const ref = `${provider}/${id}`;
  return [...MODEL_DENYLIST].some((pattern) => matchesModelPattern(pattern, ref));
}

/**
 * The model a spawn without `model` gets: PI_DELEGATE_MODEL, else Pi's configured default for this
 * cwd (trusted project settings over global). Undefined when neither names one.
 */
export function defaultModelRef(cwd?: string): string | undefined {
  if (DEFAULT_MODEL) return DEFAULT_MODEL;
  const local = cwd && delegateProjectTrusted(cwd) ? readJson(join(cwd, ".pi", "settings.json")) : undefined;
  const global = readJson(join(AGENT_DIR, "settings.json"));
  const provider = (local?.defaultProvider ?? global?.defaultProvider) as string | undefined;
  const model = (local?.defaultModel ?? global?.defaultModel) as string | undefined;
  return provider && model ? `${provider}/${model}` : undefined;
}

export interface ScopedModel {
  provider: string;
  id: string;
  ref: string;
  thinkingLevels: PiThinkingLevel[];
}

type ThinkingModel = Pick<PiModel, "provider" | "id" | "reasoning" | "thinkingLevelMap">;
export const THINKING_LEVELS: PiThinkingLevel[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];

/**
 * The levels pi accepts for a model, by pi-ai's getSupportedThinkingLevels (copied: pi-ai is not
 * a direct dependency, and Pi bundles its own): a null map entry refuses a level, off..high need
 * no entry, xhigh and max need one; a model without reasoning accepts only off.
 */
export function supportedThinkingLevels(model: ThinkingModel): PiThinkingLevel[] {
  if (!model.reasoning) return ["off"];
  const map = model.thinkingLevelMap as Record<string, string | null | undefined> | undefined;
  return THINKING_LEVELS.filter((level) => {
    const mapped = map?.[level];
    if (mapped === null) return false;
    return level === "xhigh" || level === "max" ? mapped !== undefined : true;
  });
}

/** Refuse a thinking request that pi would silently clamp to another level for this model. */
export function assertThinkingSupported(model: ThinkingModel | undefined, thinking: PiThinkingLevel | undefined): void {
  if (!model || !thinking) return;
  const levels = supportedThinkingLevels(model);
  if (!levels.includes(thinking))
    throw new Error(`Model ${model.provider}/${model.id} does not support thinking: ${thinking}; it supports: ` +
      `${levels.join(", ") || "none"}. Omit thinking to use pi's default for it.`);
}

/**
 * Models the delegate can actually use: in scope AND backed by a provider that is
 * authenticated. A scoped model with no credentials is not usable, so it is not offered.
 */
export async function scopedModels(cwd?: string, runtime?: ModelRuntime): Promise<ScopedModel[]> {
  const rt = runtime ?? await getRuntime();
  const scope = modelScope(cwd, rt);
  const available = await rt.getAvailable();
  return available
    .map((m) => ({ provider: m.provider, id: m.id, ref: `${m.provider}/${m.id}`, thinkingLevels: supportedThinkingLevels(m) }))
    .filter((m) => inScope(scope, m.provider, m.id))
    .filter((m) => inDelegateAllowlist(m.provider, m.id))
    .filter((m) => !inDelegateDenylist(m.provider, m.id));
}

export interface Health {
  available: number;
  usable: string[];
  /** Providers whose credentials could not be resolved, with the reason. Their models are left out of `usable`. */
  failing: Record<string, string>;
}

/**
 * An OAuth token that would expire during the longest delegate run is refreshed up front. Pi also
 * refreshes before each request, so the demand stays under what one refresh gives: Google's tokens
 * last an hour, and an hour-long PI_DELEGATE_MAX_DURATION_MS would otherwise refuse them.
 */
const AUTH_VALIDITY_MS = Math.min(MAX_DURATION_MS + 5 * 60_000, 30 * 60_000);
const AUTH_TIMEOUT_MS = 15_000;

/**
 * Resolve a provider's credentials as a request would, refreshing OAuth tokens that would
 * expire mid-run. Returns the failure, if any. API keys are checked for presence, not validity.
 */
async function providerProblem(provider: string, rt: ModelRuntime): Promise<string | undefined> {
  try {
    const auth = await rt.getAuth(provider, { minOAuthValidityMs: AUTH_VALIDITY_MS, signal: AbortSignal.timeout(AUTH_TIMEOUT_MS) });
    return auth ? undefined : "no credentials configured";
  } catch (error) {
    // Pi can include the full key command or an OAuth response in the error.
    const message = error instanceof Error ? error.message : String(error);
    if (message.includes("from shell command")) return "credential command failed";
    if (message.includes("invalid_grant")) return "OAuth refresh failed (invalid_grant)";
    if (message.includes("refresh failed")) return "OAuth refresh failed";
    if (error instanceof Error && error.name === "TimeoutError") return "credential lookup timed out";
    return "credential lookup failed";
  }
}

/** Fail at spawn, before a session exists, rather than on the delegate's first model call. */
export async function assertProviderReady(provider: string, runtime?: ModelRuntime): Promise<void> {
  const problem = await providerProblem(provider, runtime ?? await getRuntime());
  if (problem)
    throw new Error(`Provider ${provider} is not usable right now: ${problem}. ` +
      `Choose a model from another provider, or re-authenticate ${provider} in pi.`);
}

// Pi's raw diagnostics can quote JSON next to an API key. Keep file contents out of MCP.
function runtimeWarning(error: string | undefined): string | undefined {
  if (!error) return;
  return error.includes("models.json")
    ? "Pi could not load models.json. Check its syntax and schema, then retry."
    : "Pi reported a model runtime error. Check provider configuration with pi --list-models.";
}

export async function preflight(cwd?: string): Promise<Health> {
  if (!existsSync(AGENT_DIR))
    throw new Error(
      `pi is not configured: ${AGENT_DIR} does not exist. Install pi ` +
        `(npm i -g @earendil-works/pi-coding-agent), run \`pi\` once, and \`/login\` a provider.`,
    );

  const rt = await getRuntime();
  const runtimeError = runtimeWarning(rt.getError());
  if (runtimeError) throw new Error(runtimeError);

  const available = await rt.getAvailable();
  if (available.length === 0)
    throw new Error(
      `pi has no authenticated provider. Run \`pi\` and \`/login\`, or put an API key in ` +
        `${join(AGENT_DIR, "auth.json")}. Environment variables are unreliable here because MCP ` +
        `hosts launch servers with a stripped environment.`,
    );

  const usable = await scopedModels(cwd, rt);
  if (usable.length === 0) {
    const scope = modelScope(cwd);
    throw new Error(
      MODEL_ALLOWLIST.size
        ? `No usable model intersects PI_DELEGATE_MODEL_ALLOWLIST ` +
          `[${[...MODEL_ALLOWLIST].join(", ")}]. Check exact IDs with pi --list-models and authentication.`
        : MODEL_DENYLIST.size
        ? `No usable model remains after PI_DELEGATE_MODEL_DENYLIST ` +
          `[${[...MODEL_DENYLIST].join(", ")}]. Check the exclusions and pi authentication.`
        : scope
        ? `No usable model. pi's enabledModels scope [${[...scope.enabled].join(", ")}] does not ` +
          `intersect any authenticated provider. Widen it via pi's /scoped-models, log in to the ` +
          `matching provider, or set PI_DELEGATE_IGNORE_SCOPE=1.`
        : "No usable model: pi reports authenticated providers but none carry a usable model.",
    );
  }
  const healthy = await withHealthyProviders(usable, rt);
  // Models exist, but every provider behind them failed to resolve credentials: nothing can run.
  if (healthy.models.length === 0)
    throw new Error("No usable model: the credentials of every provider in scope failed to resolve. " +
      Object.entries(healthy.failing).map(([provider, problem]) => `${provider}: ${problem}`).join("; ") +
      ". Re-authenticate in pi, then call init again.");
  return { available: available.length, usable: healthy.models.map((m) => m.ref), failing: healthy.failing };
}

/** Drop models of providers whose credentials fail to resolve, reporting why. */
async function withHealthyProviders(models: ScopedModel[], rt: ModelRuntime): Promise<{ models: ScopedModel[]; failing: Record<string, string> }> {
  const failing: Record<string, string> = {};
  await Promise.all([...new Set(models.map((m) => m.provider))].map(async (provider) => {
    const problem = await providerProblem(provider, rt);
    if (problem) failing[provider] = problem;
  }));
  // hasOwn, not `in`: a provider named like an Object.prototype member must not count as failing.
  return { models: models.filter((m) => !Object.hasOwn(failing, m.provider)), failing };
}

/** The models a spawn could actually use right now: in scope and policy, with working credentials. */
export async function usableModels(cwd?: string) {
  const rt = await getRuntime();
  const available = await withHealthyProviders(await scopedModels(cwd, rt), rt);
  return { ...available, warning: runtimeWarning(rt.getError()) };
}

/**
 * Resolve "provider/modelId" to a model. Splits on the FIRST slash so
 * "openrouter/stealth/ox-alpha" yields provider=openrouter, id=stealth/ox-alpha.
 *
 * Throws on a miss. pi silently falls back to the default model when handed
 * `undefined`, which is how you end up billing a model you never asked for.
 */
export async function resolveModel(spec: string | undefined, cwd?: string, runtime?: ModelRuntime): Promise<PiModel | undefined> {
  if (!spec) return undefined;
  const rt = runtime ?? await getRuntime();
  const slash = spec.indexOf("/");
  // A removed provider/model can also be another provider's nested model ID.
  const model = slash < 0
    ? rt.getModels().find((m) => m.id === spec)
    : rt.getModel(spec.slice(0, slash), spec.slice(slash + 1));

  if (!model)
    throw new Error(
      `Model not found: ${spec}. ` +
        (runtimeWarning(rt.getError()) ?? 'Use "provider/modelId". Call the "models" tool to list what is available.'),
    );

  if (!inDelegateAllowlist(model.provider, model.id)) {
    throw new Error(
      `Model ${model.provider}/${model.id} is blocked by PI_DELEGATE_MODEL_ALLOWLIST. ` +
        `Allowed delegates: ${[...MODEL_ALLOWLIST].join(", ")}.`,
    );
  }

  if (inDelegateDenylist(model.provider, model.id)) {
    throw new Error(
      `Model ${model.provider}/${model.id} is blocked by PI_DELEGATE_MODEL_DENYLIST. ` +
        `Excluded patterns: ${[...MODEL_DENYLIST].join(", ")}.`,
    );
  }

  const scope = modelScope(cwd, rt);
  if (!inScope(scope, model.provider, model.id)) {
    const allowed = (await scopedModels(cwd, rt)).map((m) => m.ref);
    throw new Error(
      `Model ${model.provider}/${model.id} is out of scope. Allowed here: ${allowed.join(", ")}. ` +
        `Widen it in pi's own settings (enabledModels, via /scoped-models) or set ` +
        `PI_DELEGATE_IGNORE_SCOPE=1 on this server.`,
    );
  }
  return model;
}

/** A fallback entry: a model pattern and, after a final ":", an optional thinking level ("xai/*:high"). */
export function parseFallback(entry: string): { pattern: string; thinking?: PiThinkingLevel } {
  const colon = entry.lastIndexOf(":");
  const level = entry.slice(colon + 1) as PiThinkingLevel;
  // Only a known level counts, so model ids that contain a colon ("…:free") stay whole.
  return colon > 0 && THINKING_LEVELS.includes(level) ? { pattern: entry.slice(0, colon), thinking: level } : { pattern: entry };
}

/** The PI_DELEGATE_FINISH_THINKING level for this model: the first entry that matches it. */
export function finishThinkingFor(entries: string[], ref: string): PiThinkingLevel | undefined {
  for (const entry of entries) {
    if (THINKING_LEVELS.includes(entry as PiThinkingLevel)) return entry as PiThinkingLevel;
    const { pattern, thinking } = parseFallback(entry);
    if (thinking && matchesModelPattern(pattern, ref)) return thinking;
  }
  return undefined;
}

/**
 * The first usable model for a fallback list: in list order, a model in scope and allowed, whose
 * credentials resolve, of a provider that has not failed this run (an outage or spent quota
 * usually takes the whole provider).
 */
export async function fallbackModel(entries: string[], failedProviders: Set<string>, cwd: string, rt: ModelRuntime):
  Promise<{ model: PiModel; thinking?: PiThinkingLevel } | undefined> {
  const models = await scopedModels(cwd, rt);
  for (const { pattern, thinking } of entries.map(parseFallback)) {
    for (const candidate of models.filter((m) => matchesModelPattern(pattern, m.ref))) {
      if (failedProviders.has(candidate.provider)) continue;
      try {
        await assertProviderReady(candidate.provider, rt);
        const model = await resolveModel(candidate.ref, cwd, rt);
        if (model) return { model, ...(thinking ? { thinking } : {}) };
      } catch { /* this candidate is unusable now; try the next */ }
    }
  }
  return undefined;
}
