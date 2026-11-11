import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { ExtensionAPI, InlineExtension } from "@earendil-works/pi-coding-agent";
import { AGENT_DIR, SECRET_GUARD } from "./config.js";

const SENSITIVE_DIRS = [".codex", ".ssh", ".aws", ".gnupg", ".claude"] as const;
const SENSITIVE_FILES = [
  [".grok", "auth.json"],
  [".pi", "agent", "auth.json"],
  [".config", "ai-keys", ".env"],
] as const;

/** The same secret rules must apply to files visited inside a recursive search. Empty with the guard off. */
export const SECRET_SEARCH_EXCLUDES = SECRET_GUARD ? [
  "**/.env", "**/.env/**", "**/.env.*", "**/.env.*/**",
  ...SENSITIVE_DIRS.flatMap((name) => [`**/${name}`, `**/${name}/**`]),
  ...SENSITIVE_FILES.map((segments) => `**/${segments.join("/")}`),
] : [];

function isInside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !rel.startsWith(".."));
}

/**
 * Resolve symlinks in the deepest existing ancestor, then append the rest. A path that does not
 * exist yet, such as a file about to be written, must not hide a symlinked parent directory.
 */
/** Too many dangling links to follow: such a path is treated as secret (the OS follows up to 40). */
const LINK_LIMIT = Symbol("link limit");

function canonicalize(path: string, depth = 0): string | typeof LINK_LIMIT {
  const absolute = resolve(path);
  const missing: string[] = [];
  for (let current = absolute; ; current = dirname(current)) {
    try {
      return join(realpathSync(current), ...[...missing].reverse());
    } catch {
      // A dangling symlink names its target, not itself: writing through it creates the target.
      try {
        if (lstatSync(current).isSymbolicLink()) {
          if (depth >= 32) return LINK_LIMIT;
          return canonicalize(join(resolve(dirname(current), readlinkSync(current)), ...[...missing].reverse()), depth + 1);
        }
      } catch { /* not a link, or unreadable: treat as missing */ }
      if (dirname(current) === current) return absolute;
      missing.push(basename(current));
    }
  }
}

/** Canonical form of a known location; a pathological link chain there falls back to the plain path. */
const known = (path: string): string => { const c = canonicalize(path); return c === LINK_LIMIT ? resolve(path) : c; };

/** The secret path `path` resolves to, if any. Every path check uses this; with the guard off nothing is secret. */
export function blockedSecretPath(path: string, cwd: string, homeDir = homedir()): string | undefined {
  if (!SECRET_GUARD) return undefined;
  const absolute = isAbsolute(path) ? resolve(path) : resolve(cwd, path);
  const canonical = canonicalize(absolute);
  if (canonical === LINK_LIMIT) return absolute;
  const resolved = canonical;
  const home = known(homeDir);

  // A sensitive name stays sensitive when it is a symlink to an ordinary filename.
  const segments = [absolute.split(sep), resolved.split(sep)];
  if (segments.some((parts) => parts.some((part) => part === ".env" || part.startsWith(".env.")))) return resolved;

  for (const name of SENSITIVE_DIRS) {
    const dir = known(join(home, name));
    if (isInside(dir, resolved)) return resolved;
    // Unrooted copies such as repo/.ssh, including symlinked directories.
    if (segments.some((parts) => parts.includes(name))) return resolved;
  }

  for (const segments of SENSITIVE_FILES) {
    const file = known(join(home, ...segments));
    if (resolved === file || isInside(file, resolved)) return resolved;
  }
  // Pi keeps its credentials in PI_CODING_AGENT_DIR when that is set, not only under ~/.pi/agent.
  if (resolved === known(join(AGENT_DIR, "auth.json"))) return resolved;
  return undefined;
}

function pathsFromToolInput(input: Record<string, unknown>): string[] {
  const paths: string[] = [];
  if (typeof input.path === "string" && input.path.trim()) paths.push(input.path);
  if (typeof input.file === "string" && input.file.trim()) paths.push(input.file);
  return paths;
}

export function assertToolPathsAllowed(toolName: string, input: unknown, cwd: string): void {
  if (!input || typeof input !== "object") return;
  for (const path of pathsFromToolInput(input as Record<string, unknown>)) {
    const blocked = blockedSecretPath(path, cwd);
    if (blocked) {
      throw new Error(
        `${toolName} blocked: ${blocked} is a private credential path. Stay inside the delegated cwd.`,
      );
    }
  }
}

export function secretPathGuard(cwd: string): InlineExtension {
  return {
    name: "secret-path-guard",
    hidden: true,
    factory: (pi: ExtensionAPI) => {
      pi.on("tool_call", (event) => {
        assertToolPathsAllowed(event.toolName, event.input, cwd);
      });
    },
  };
}
