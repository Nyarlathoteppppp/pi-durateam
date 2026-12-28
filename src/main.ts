#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { HOST_WATCH_MS } from "./config.js";
import { recoverAbandoned, startRecoveryTicks, suspendAll } from "./registry.js";
import { createServer } from "./server.js";
import { cleanup } from "./statusline/state.js";

const HOST_PID = process.ppid;

// After the MCP host dies the stderr pipe can be broken. Without an error listener, a write
// from the handlers below emits EPIPE as a new uncaught exception, the handler writes again,
// and the nextTick loop starves the host watch and every signal handler (#3).
process.stderr.on("error", () => {});
const report = (line: string): void => {
  if (process.stderr.destroyed || process.stderr.errored) return;
  process.stderr.write(line);
};

// A misbehaving pi extension can fire a timer after its session is disposed and throw from
// outside every await. Without this the whole server dies with it.
process.on("uncaughtException", (err: unknown) => {
  report(`[pi-delegate] uncaught: ${(err as Error)?.stack ?? String(err)}\n`);
});
process.on("unhandledRejection", (err: unknown) => {
  report(`[pi-delegate] unhandled rejection: ${(err as Error)?.stack ?? String(err)}\n`);
});

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  try {
    await Promise.race([
      suspendAll(),
      new Promise<void>((resolve) => setTimeout(resolve, 2_000)),
    ]);
  } catch {
    // A synchronous throw from suspendAll() must not skip the exit below (#3).
  }
  process.exit(0);
}

for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void shutdown());
process.on("exit", cleanup);

// An MCP host that dies without closing the transport would otherwise leave this process
// running forever, holding sessions and a state file nobody reads.
process.stdin.on("close", () => void shutdown());
// Only macOS guarantees PID 1 is launchd; on Linux it may be a live containerized MCP host.
if ((process.platform === "darwin" && HOST_PID === 1) || process.ppid !== HOST_PID) await shutdown();
setInterval(() => {
  try {
    // Reparenting can be to a subreaper, not just PID 1; the old PID may also be reused.
    if (process.ppid !== HOST_PID) { void shutdown(); return; }
    process.kill(HOST_PID, 0);
  } catch {
    void shutdown();
  }
}, HOST_WATCH_MS).unref();

await recoverAbandoned();
startRecoveryTicks();
await createServer().connect(new StdioServerTransport());
