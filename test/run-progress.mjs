import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ProgressNotificationSchema } from "@modelcontextprotocol/sdk/types.js";

const dir = await mkdtemp(join(tmpdir(), "pi-run-progress-"));
Object.assign(process.env, { PI_OFFLINE: "1", PI_DELEGATE_PROGRESS_MS: "10",
  PI_CODING_AGENT_DIR: join(dir, "agent"), PI_DELEGATE_STATE_DIR: join(dir, "state") });
const { PiWorker } = await import("../dist/pi/worker.js");
const registry = await import("../dist/registry.js");
const { createServer } = await import("../dist/server.js");
const { cleanup } = await import("../dist/statusline/state.js");
const originalStart = PiWorker.prototype.start;
const server = createServer();
const client = new Client({ name: "run-progress", version: "1" });
const [serverTransport, clientTransport] = InMemoryTransport.createLinkedPair();
const prompt = Promise.withResolvers();
const received = Promise.withResolvers();
const notifications = [];

// Keep the worker's real run/timer lifecycle; only its model request is held open.
PiWorker.prototype.start = async function () {
  this.session = {
    prompt: async () => {
      this.onEvent({ type: "turn_start" });
      await prompt.promise;
      this.lastText = "Completed a slow first turn.";
    },
    waitForIdle: async () => {},
    abort: async () => prompt.resolve(),
    dispose: () => {},
  };
  void this.track(this.session, "work");
  return this;
};

let run;
let timeout;
try {
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  client.setNotificationHandler(ProgressNotificationSchema, (notification) => {
    notifications.push(notification.params);
    if (notifications.length >= 3) received.resolve(true);
  });
  run = client.callTool({ name: "run", arguments: { cwd: dir, id: "slow-turn", prompt: "work", tools: [] },
    _meta: { progressToken: 0 } });
  const sent = await Promise.race([received.promise,
    new Promise((resolve) => { timeout = setTimeout(() => resolve(false), 2000); })]);
  assert.equal(sent, true, "numeric token 0 requests repeated notifications during a slow turn");
  // MCP requires progress to increase with every notification even when no total is known.
  assert.deepEqual(notifications.slice(0, 3).map((item) => item.progress), [1, 2, 3]);
  assert.ok(notifications.every((item) => item.progressToken === 0));
  assert.ok(notifications.every((item) => item.message === "running, turn 1"),
    "human-readable progress still names the actual model turn");
  prompt.resolve();
  assert.equal((await run).isError, undefined);
  const atFinish = notifications.length;
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(notifications.length, atFinish, "completed runs stop notifying");
  console.log("  OK -> run progress increases during a slow turn, preserves token 0 and stops on completion");
} finally {
  clearTimeout(timeout);
  prompt.resolve();
  await run;
  for (const worker of registry.all()) {
    await worker.run;
    await registry.forget(worker.id);
  }
  PiWorker.prototype.start = originalStart;
  await client.close();
  await server.close();
  cleanup();
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}
