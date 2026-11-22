import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

// Unqualified fallbacks inherit the session's current level, including a level selected by an
// earlier fallback or restored from a durable checkpoint, rather than the original spawn option.
const dir = await mkdtemp(join(tmpdir(), "pi-fallback-thinking-"));
const seen = [];
const failing = new Set(["first", "second"]);
const http = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const request = JSON.parse(body);
  const provider = req.url.split("/")[1];
  seen.push({ provider, thinking: request.reasoning_effort });
  if (failing.has(provider)) {
    res.writeHead(503, { "Content-Type": "application/json" });
    return res.end('{"error":{"message":"provider unavailable"}}');
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const emit = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
    id: "fallback-thinking", object: "chat.completion.chunk", created: 1, model: request.model,
    choices: [{ index: 0, delta, finish_reason }],
  })}\n\n`);
  emit({ role: "assistant", content: `ANSWER FROM ${provider}` });
  emit({}, "stop");
  res.end("data: [DONE]\n\n");
});
await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));
const clients = [];
const connect = async () => {
  const client = new Client({ name: "fallback-thinking", version: "1" });
  clients.push(client);
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["dist/index.js"], stderr: "ignore",
    env: { ...process.env, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: join(dir, "agent"),
      PI_DELEGATE_STATE_DIR: join(dir, "state"), PI_DELEGATE_IGNORE_SCOPE: "1", PI_DELEGATE_STALL_MS: "0" } }));
  const call = async (name, args) => {
    const result = await client.callTool({ name, arguments: args });
    assert.ok(!result.isError, result.content?.[0]?.text);
    return JSON.parse(result.content[0].text);
  };
  return { client, call };
};

try {
  await mkdir(join(dir, "agent"));
  await writeFile(join(dir, "agent", "settings.json"), JSON.stringify({
    defaultProvider: "first", defaultModel: "one", defaultThinkingLevel: "medium", retry: { enabled: false },
  }));
  await writeFile(join(dir, "agent", "models.json"), JSON.stringify({ providers: Object.fromEntries(
    ["first", "second", "third"].map((name) => [name, {
      baseUrl: `http://127.0.0.1:${http.address().port}/${name}/v1`, api: "openai-completions", apiKey: "fake-key",
      models: [{ id: "one", name: "one", reasoning: true, input: ["text"], contextWindow: 16000, maxTokens: 512,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
    }]),
  ) }));
  const { client, call } = await connect();
  const options = { cwd: dir, model: "first/one", tools: [], prompt: "Review this", maxTurns: 8 };

  // Both explicit and SDK-default initial levels keep the current fallback's override on later hops.
  for (const thinking of ["medium", undefined]) {
    seen.length = 0;
    const result = await call("run", { ...options, ...(thinking ? { thinking } : {}),
      fallbackModels: ["second/*:low", "third/*"] });
    assert.equal(result.state, "done", result.error);
    assert.deepEqual(seen.map((r) => r.provider), ["first", "second", "third"]);
    assert.deepEqual(seen.map((r) => r.thinking), ["medium", "low", "low"], "provider requests use the carried level");
    assert.deepEqual([result.model, result.thinking], ["third/one", "low"],
      `${thinking ?? "SDK-default"} initial thinking must not replace the preceding fallback's low`);
  }

  // A single unqualified fallback still carries the run's original (explicit or SDK-default) level.
  for (const thinking of ["medium", undefined]) {
    const result = await call("run", { ...options, ...(thinking ? { thinking } : {}), fallbackModels: ["third/*"] });
    assert.deepEqual([result.model, result.thinking], ["third/one", "medium"]);
  }

  failing.delete("second");
  const stored = await call("run", { ...options, id: "stored-thinking", durable: true, thinking: "medium",
    fallbackModels: ["second/*:low", "third/*"] });
  assert.deepEqual([stored.model, stored.thinking], ["second/one", "low"]);
  await client.close();

  failing.add("second");
  const resumed = await connect();
  seen.length = 0;
  await resumed.call("follow_up", { sessionId: "stored-thinking", prompt: "Continue the review" });
  const result = await resumed.call("wait", { sessionId: "stored-thinking", until: "settled" });
  assert.equal(result.state, "done", result.error);
  assert.deepEqual(seen.map((r) => r.provider), ["second", "third"], "recovery starts on the saved model");
  assert.deepEqual(seen.map((r) => r.thinking), ["low", "low"], "provider requests retain the restored level");
  assert.deepEqual([result.model, result.thinking], ["third/one", "low"],
    "a fallback after recovery carries the restored level, not the catalog's original spawn level");
  console.log("  OK -> consecutive fallbacks and durable follow-ups preserve current thinking, including SDK defaults");
} finally {
  for (const client of clients) await client.close().catch(() => {});
  await new Promise((resolve) => http.close(resolve));
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}
