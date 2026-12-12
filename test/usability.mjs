import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ProjectTrustStore } from "@earendil-works/pi-coding-agent";

const directory = await mkdtemp(join(tmpdir(), "pi-delegate-usability-"));
const agentDir = join(directory, "agent");
const clients = new Set();
const sockets = new Set();
const waitUntil = async (predicate) => {
  const deadline = Date.now() + 15000;
  while (!await predicate()) {
    if (Date.now() >= deadline) throw new Error("Usability fixture timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
};
const seen = [];
const http = createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  const request = JSON.parse(body);
  const encoded = JSON.stringify(request.messages);
  seen.push(encoded);
  const toolResults = request.messages.filter((m) => m.role === "tool").length;
  if (encoded.includes("SLOW")) await new Promise((resolve) => setTimeout(resolve, 1500));
  // Paced replies make intermediate progress observable to a waiting caller.
  if (encoded.includes("PACED")) await new Promise((resolve) => setTimeout(resolve, 150));
  if (encoded.includes("FAIL503")) {
    res.writeHead(503, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "service unavailable" } }));
    return;
  }
  res.writeHead(200, { "Content-Type": "text/event-stream" });
  const emit = (delta, finish_reason = null) => res.write(`data: ${JSON.stringify({
    id: "usability-test", object: "chat.completion.chunk", created: 1, model: "one",
    choices: [{ index: 0, delta, finish_reason }],
  })}\n\n`);
  const call = (name, args) => {
    emit({ role: "assistant", tool_calls: [{ index: 0, id: `call-${toolResults}`, type: "function",
      function: { name, arguments: JSON.stringify(args) } }] });
    emit({}, "tool_calls");
  };
  if (encoded.includes("MANY_CALLS") && toolResults < 7) call("ls", { path: ".", limit: toolResults + 1, ignore: "x".repeat(300) });
  else if (encoded.includes("GREP") && toolResults < 1) call("grep", { pattern: "needle" });
  else { emit({ role: "assistant", content: "OK" }); emit({}, "stop"); }
  res.end("data: [DONE]\n\n");
});
http.on("connection", (socket) => { sockets.add(socket); socket.on("close", () => sockets.delete(socket)); });
await new Promise((resolve) => http.listen(0, "127.0.0.1", resolve));

const connect = async (env = {}) => {
  const client = new Client({ name: "usability-test", version: "1" });
  const transport = new StdioClientTransport({ command: process.execPath, args: ["test/recovery-server.mjs"], stderr: "ignore",
    env: { ...process.env, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: agentDir, PI_DELEGATE_STATE_DIR: join(directory, "state"),
      PI_DELEGATE_MODEL: "test/one", PI_DELEGATE_IGNORE_SCOPE: "1", ...env } });
  const host = { client, transport };
  clients.add(host);
  await client.connect(transport);
  host.call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    if (result.isError) throw new Error(result.content?.[0]?.text);
    return JSON.parse(result.content[0].text);
  };
  host.init = await host.call("init", { cwd: directory });
  return host;
};
const close = async (host) => { await host.client.close(); clients.delete(host); };
const settle = async (host, id) => {
  let status;
  await waitUntil(async () => !["starting", "running"].includes((status = await host.call("status", { sessionId: id })).state));
  return status;
};

try {
  await mkdir(join(agentDir, "bin"), { recursive: true });
  await writeFile(join(directory, "haystack.txt"), "a needle here\n");
  // A short retry budget keeps the provider-failure case fast; the policy itself is Pi's.
  await writeFile(join(agentDir, "settings.json"), JSON.stringify({
    defaultProvider: "test", defaultModel: "one", defaultThinkingLevel: "off", enabledModels: ["test/*"],
    retry: { enabled: true, maxRetries: 2, baseDelayMs: 10 },
  }));
  const model = (provider) => ({ api: "openai-completions", baseUrl: `http://127.0.0.1:${http.address().port}/v1`,
    apiKey: "fake-key", models: [{ id: "one", name: "one", reasoning: false, input: ["text"], contextWindow: 16000,
      maxTokens: 512, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }] });

  // The only remaining copy of retired/one is a nested ID on another provider.
  const relay = model("relay");
  relay.models[0].id = "retired/one";
  await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: {
    relay, keycmd: { ...model("keycmd"), apiKey: "!false # PRIVATE_COMMAND_MARKER" }
  } }));
  const check = await connect({ PI_DELEGATE_MODEL: "retired/one" });
  const catalog = await check.call("models", { cwd: directory });
  assert.ok(catalog.models.includes("relay/retired/one"));
  assert.equal(catalog.defaultUsable, false, "a missing provider must not select a different provider");
  await assert.rejects(() => check.call("spawn", { cwd: directory, prompt: "x", tools: [],
    model: "retired/one", fallbackModels: [] }), /Model not found/);
  assert.equal(seen.length, 0);
  for (const diagnostic of [check.init, catalog]) {
    assert.match(diagnostic.failingProviders.keycmd, /command/i);
    assert.doesNotMatch(JSON.stringify(diagnostic), /PRIVATE_COMMAND_MARKER/);
  }
  await assert.rejects(() => check.call("spawn", { cwd: directory, prompt: "x", tools: [], model: "keycmd/one" }),
    error => /Provider keycmd is not usable/.test(error.message) && !error.message.includes("PRIVATE_COMMAND_MARKER"));
  await close(check);

  await writeFile(join(agentDir, "models.json"), JSON.stringify({ providers: { test: model("test"), broken: model("broken") } }));
  // 1. Compact status carries the last five calls with short arguments; verbose carries all.
  let host = await connect({ TEST_BROKEN_PROVIDER: "broken" });
  const started = await host.call("spawn", { cwd: directory, id: "many", prompt: "MANY_CALLS", tools: ["ls"], durable: false });
  assert.equal(started.model, "test/one", "omitted model reports the SDK's actual choice");
  assert.equal(started.thinking, "off", "omitted thinking reports the SDK's actual level");
  const compact = await settle(host, "many");
  assert.equal(compact.toolCallCount, 7);
  assert.equal(compact.toolCalls.length, 5);
  assert.deepEqual(compact.toolCalls.map((c) => c.seq), [3, 4, 5, 6, 7], "the most recent calls");
  assert.ok(compact.toolCalls.every((c) => c.args.length <= 121), "arguments are shortened");
  const full = await host.call("status", { sessionId: "many", verbose: true });
  assert.equal(full.toolCalls.length, 7);
  assert.ok(full.toolCalls[0].args.length > 121);
  const expanded = (await host.call("sessions", { verbose: true })).sessions.find((s) => s.sessionId === "many");
  assert.deepEqual(expanded.toolCalls, full.toolCalls, "verbose sessions returns every call with ids and results");
  assert.deepEqual(expanded.notices, full.notices);
  assert.equal("toolCalls" in (await host.call("sessions")).sessions.find((s) => s.sessionId === "many"), false,
    "default sessions still omits traces");
  const waited = await host.call("wait", { sessionId: "many", timeoutMs: 250 });
  assert.equal(waited.toolCallCount, 7);
  assert.equal(waited.lastText, "OK");
  assert.equal(waited.nextAction, "finish");
  assert.equal(compact.nextAction, "finish");
  for (const key of ["toolCalls", "cwd", "activeTools", "limits", "startedAt", "elapsedMs"])
    assert.equal(key in waited, false, `default wait omits ${key}`);
  assert.deepEqual([waited.model, waited.thinking], [started.model, started.thinking], "a finished wait names the model that answered");
  const verboseWait = await host.call("wait", { sessionId: "many", verbose: true, timeoutMs: 250 });
  assert.deepEqual(verboseWait.toolCalls, full.toolCalls, "verbose wait retains ids, arguments and results");
  assert.equal(verboseWait.cwd, full.cwd);
  assert.deepEqual(verboseWait.limits, full.limits);
  assert.equal(verboseWait.nextAction, "finish");
  assert.ok(JSON.stringify(waited).length < JSON.stringify(compact).length / 2, "waiting uses less than half the context of a diagnostic snapshot");

  // Blocking run uses the same compact result; verbose requests retain the entire trace.
  const ran = await host.call("run", { cwd: directory, id: "compact-run", prompt: "MANY_CALLS", tools: ["ls"] });
  assert.equal(ran.state, "done");
  assert.equal(ran.lastText, "OK");
  assert.equal(ran.toolCallCount, 7);
  assert.equal(ran.nextAction, "finish");
  assert.equal(ran.canFollowUp, true);
  assert.ok(ran.usage, "compact run retains token and cost totals");
  assert.equal(ran.model, "test/one");
  assert.equal(ran.thinking, "off");
  for (const key of ["toolCalls", "cwd", "activeTools", "limits", "startedAt", "elapsedMs"])
    assert.equal(key in ran, false, `default run omits ${key}`);
  const diagnostic = await host.call("status", { sessionId: ran.sessionId, verbose: true });
  assert.ok(JSON.stringify(ran).length < JSON.stringify(diagnostic).length / 2, "run avoids repeating the diagnostic snapshot");
  const verboseRun = await host.call("run", { cwd: directory, prompt: "MANY_CALLS", tools: ["ls"], verbose: true });
  assert.equal(verboseRun.nextAction, "finish");
  assert.equal(verboseRun.model, "test/one");
  assert.equal(verboseRun.cwd, diagnostic.cwd, "verbose run reports the canonical working directory");
  assert.equal(verboseRun.toolCalls.length, 7, "verbose run includes calls beyond the compact last five");
  assert.ok(verboseRun.toolCalls.every((c) => c.id && c.result), "verbose run retains call ids and results");
  assert.equal(verboseRun.lastText, ran.lastText);
  const continued = await host.call("follow_up", { sessionId: ran.sessionId, prompt: "Reply OK" });
  assert.equal(continued.model, ran.model, "follow-up reports the retained session's actual model");
  assert.equal(continued.thinking, ran.thinking);
  await settle(host, ran.sessionId);
  await host.call("forget", { sessionId: ran.sessionId });
  await host.call("forget", { sessionId: verboseRun.sessionId });

  // 1a. wait until settled returns once, with the result, instead of on every tool call.
  await host.call("spawn", { cwd: directory, id: "many-settled", prompt: "MANY_CALLS PACED", tools: ["ls"] });
  const settledOnce = await host.call("wait", { sessionId: "many-settled", until: "settled", timeoutMs: 15000 });
  assert.equal(settledOnce.state, "done", "one wait call reaches the end");
  assert.equal(settledOnce.toolCallCount, 7);

  // 1aa. Several sessions: returns when one settles, with its answer; the others stay pending.
  await host.call("spawn", { cwd: directory, id: "quick", prompt: "plain", tools: [] });
  await host.call("spawn", { cwd: directory, id: "slow", prompt: "SLOW plain", tools: [] });
  const first = await host.call("wait", { sessionIds: ["quick", "slow"], timeoutMs: 15000 });
  assert.deepEqual(first.settled, ["quick"]);
  assert.deepEqual(first.pending, ["slow"]);
  assert.equal(first.sessions.find((x) => x.sessionId === "quick").lastText, "OK", "finished ones carry the answer");
  assert.equal(first.sessions.find((x) => x.sessionId === "slow").lastText, undefined, "running ones do not");
  const all = await host.call("wait", { sessionIds: ["quick", "slow"], until: "all_settled", timeoutMs: 15000 });
  assert.deepEqual(all.settled.sort(), ["quick", "slow"]);
  assert.deepEqual(all.pending, []);
  await assert.rejects(() => host.call("wait", { sessionId: "quick", sessionIds: ["slow"] }), /exactly one/);
  // spawn_batch hands back the ids to wait on and says how; steer on a finished one points to follow_up;
  // models says which model a spawn without one gets.
  const batch = await host.call("spawn_batch", { cwd: directory, idPrefix: "fan", tools: [], tasks: [{ prompt: "plain" }, { prompt: "plain" }] });
  assert.deepEqual(batch.sessionIds, ["fan-01", "fan-02"]);
  assert.match(batch.next, /wait with these sessionIds/);
  assert.equal(batch.nextAction, "wait");
  assert.ok(batch.sessions.every((s) => s.nextAction === "wait"));
  assert.deepEqual((await host.call("wait", { sessionIds: batch.sessionIds, until: "all_settled", timeoutMs: 15000 })).pending, []);
  await assert.rejects(() => host.call("steer", { sessionId: "fan-01", message: "x" }), /Use follow_up/);
  const listed = await host.call("models", { cwd: directory });
  assert.equal(listed.defaultModel, "test/one");
  assert.equal(listed.defaultUsable, true);
  const spawned = await host.call("spawn", { cwd: directory, id: "hinted", prompt: "plain", tools: [] });
  assert.match(spawned.next, /until "settled"/, "spawn says how to collect the answer");
  assert.equal(spawned.nextAction, "wait");
  await host.call("wait", { sessionId: "hinted", until: "settled", timeoutMs: 15000 });
  const followed = await host.call("follow_up", { sessionId: "hinted", prompt: "again" });
  assert.match(followed.next, /until "settled"/);
  assert.equal(followed.nextAction, "wait");
  const capped = await connect({ PI_DELEGATE_LIST_CAP: "1" });
  const page = await capped.call("models", { cwd: directory });
  assert.equal(page.models.length, 1, "models pages at LIST_CAP by default");
  assert.match(page.note, /filter|nextOffset/);
  const nextPage = await capped.call("models", { cwd: directory, offset: page.nextOffset });
  assert.equal(nextPage.offset, page.nextOffset);
  assert.notDeepEqual(nextPage.models, page.models, "offset advances the model page");
  assert.equal(nextPage.nextOffset, null);
  await close(capped);
  await assert.rejects(() => host.call("wait", { sessionIds: ["slow"], until: "progress" }), /settled/);

  // 1b. Without durable, a delegate is in memory only.
  assert.equal(host.init.durability.default, false);
  await host.call("spawn", { cwd: directory, id: "plain-default", prompt: "plain", tools: [] });
  const plain = await settle(host, "plain-default");
  assert.equal(plain.durable, false);
  assert.equal(plain.retentionDays, undefined);
  assert.equal((await host.call("sessions")).stored.length, 0, "nothing stored");
  await assert.rejects(() => host.call("spawn", { cwd: directory, id: "keep", prompt: "plain", tools: [], retentionDays: 30 }),
    /retentionDays applies only to durable delegates/);
  // A batch's retentionDays goes to its durable tasks; a task can still opt out of durable.
  await host.call("spawn_batch", { cwd: directory, tools: [], durable: true, retentionDays: 30, tasks: [
    { id: "mix-kept", prompt: "plain" }, { id: "mix-memory", prompt: "plain", durable: false }] });
  assert.equal((await settle(host, "mix-kept")).retentionDays, 30);
  const memory = await settle(host, "mix-memory");
  assert.deepEqual([memory.durable, memory.retentionDays], [false, undefined]);
  await assert.rejects(() => host.call("spawn_batch", { cwd: directory, tools: [], retentionDays: 30, tasks: [{ prompt: "plain" }] }),
    /retentionDays applies only to durable delegates/);

  // 1c. The wall-clock limit applies per run: a session finished long ago can still be followed up.
  await host.call("spawn", { cwd: directory, id: "short-clock", prompt: "plain", tools: [], maxDurationMs: 1000 });
  await settle(host, "short-clock");
  await new Promise((resolve) => setTimeout(resolve, 1100));
  await host.call("follow_up", { sessionId: "short-clock", prompt: "again" });
  const second = await settle(host, "short-clock");
  assert.equal(second.state, "done");
  assert.equal(second.turns, 2);

  // 2. A provider whose credentials fail is reported by init, not offered, and refused at spawn.
  assert.match(host.init.failingProviders.broken, /OAuth refresh failed/);
  assert.doesNotMatch(host.init.failingProviders.broken, /simulated/, "omit the raw OAuth response");
  assert.ok(!JSON.stringify(host.init.models).includes("broken/one"), "its models are not offered");
  await assert.rejects(() => host.call("spawn", { cwd: directory, id: "nope", prompt: "x", model: "broken/one", tools: [] }),
    /Provider broken is not usable right now/);
  assert.equal((await host.call("sessions")).sessions.some((s) => s.sessionId === "nope"), false, "nothing was started");

  // 3. Pi's automatic retries are visible, and the final error says they were used up.
  await host.call("spawn", { cwd: directory, id: "flaky", prompt: "FAIL503", tools: [], durable: false });
  const failed = await settle(host, "flaky");
  assert.equal(failed.state, "error");
  assert.match(failed.error, /after 2 automatic retries/);
  assert.ok(failed.notices.some((n) => /provider retry 1\/2/.test(n.message)));
  const failedWait = await host.call("wait", { sessionId: "flaky", until: "settled" });
  assert.equal(failedWait.nextAction, "finish", "finish is not a success claim");
  assert.equal(failedWait.state, "error");
  assert.equal(failedWait.error, failed.error);
  assert.deepEqual(failedWait.notices, failed.notices, "provider retries remain visible in compact waits");
  await close(host);

  // 4. grep finds ripgrep in Pi's tool directory when PATH has none, and explains itself otherwise.
  const noRgPath = join(directory, "empty-path");
  await mkdir(noRgPath);
  host = await connect({ PATH: noRgPath });
  assert.match(host.init.search.ripgrep, /was not found/);
  await host.call("spawn", { cwd: directory, id: "grep-missing", prompt: "GREP", tools: ["grep"], durable: false });
  await settle(host, "grep-missing");
  const missing = await host.call("status", { sessionId: "grep-missing", verbose: true });
  assert.equal(missing.toolCalls[0].state, "error");
  assert.match(missing.toolCalls[0].result, /ripgrep \(rg\) was not found/);
  await close(host);
  const real = spawnSync("rg", ["--version"]).error ? undefined : execFileSync("sh", ["-c", "command -v rg"]).toString().trim();
  if (real) {
    await symlink(real, join(agentDir, "bin", "rg"));
    host = await connect({ PATH: noRgPath });
    assert.equal(host.init.search.ripgrep, join(agentDir, "bin", "rg"));
    await host.call("spawn", { cwd: directory, id: "grep-local", prompt: "GREP", tools: ["grep"], durable: false });
    await settle(host, "grep-local");
    const found = await host.call("status", { sessionId: "grep-local", verbose: true });
    assert.equal(found.toolCalls[0].state, "ok");
    assert.match(found.toolCalls[0].result, /needle/);
    await close(host);
  } else console.log("  (no rg on PATH: skipped the Pi tool-directory case)");
  // A batch is checked as a whole before anything starts, including Pi's own default model and
  // provider credentials, so a bad task never leaves its siblings running.
  host = await connect({ PI_DELEGATE_MODEL: "", PI_DELEGATE_MODEL_DENYLIST: "test/one" });
  await assert.rejects(() => host.call("spawn_batch", { cwd: directory, tools: [], tasks: [
    { id: "batch-explicit", prompt: "BATCH_EXPLICIT", model: "broken/one" },
    { id: "batch-default", prompt: "BATCH_DEFAULT" },
  ] }), /DENYLIST/);
  assert.equal(seen.some((m) => m.includes("BATCH_EXPLICIT")), false, "no task of a refused batch ran");
  assert.equal((await host.call("sessions")).sessions.length, 0);
  await close(host);
  host = await connect({ TEST_BROKEN_PROVIDER: "broken" });
  await assert.rejects(() => host.call("spawn_batch", { cwd: directory, tools: [], tasks: [
    { id: "batch-good", prompt: "BATCH_GOOD", model: "test/one" },
    { id: "batch-broken", prompt: "BATCH_BROKEN", model: "broken/one" },
  ] }), /Provider broken is not usable/);
  assert.equal(seen.some((m) => m.includes("BATCH_GOOD")), false, "no task of a refused batch ran");

  // With no model named anywhere, a batch is refused up front instead of letting Pi pick later.
  const noDefault = join(directory, "no-default");
  await mkdir(join(noDefault, ".pi"), { recursive: true });
  await writeFile(join(noDefault, ".pi", "settings.json"), JSON.stringify({ defaultProvider: "", defaultModel: "" }));
  new ProjectTrustStore(agentDir).set(noDefault, true);
  await close(host);
  host = await connect({ PI_DELEGATE_MODEL: "" });
  await assert.rejects(() => host.call("spawn_batch", { cwd: noDefault, tools: [], tasks: [
    { id: "nd-explicit", prompt: "ND_EXPLICIT", model: "test/one" }, { id: "nd-implicit", prompt: "ND_IMPLICIT" },
  ] }), /no model is named and no default is configured/);
  assert.equal(seen.some((m) => m.includes("ND_EXPLICIT")), false, "no task of a refused batch ran");
  await close(host);
  host = await connect({ TEST_BROKEN_PROVIDER: "broken" });

  // init does not report ok when every usable provider's credentials fail.
  {
    const client = new Client({ name: "usability-test", version: "1" });
    const transport = new StdioClientTransport({ command: process.execPath, args: ["test/recovery-server.mjs"], stderr: "ignore",
      env: { ...process.env, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: agentDir, PI_DELEGATE_STATE_DIR: join(directory, "state"),
        PI_DELEGATE_MODEL: "test/one", PI_DELEGATE_IGNORE_SCOPE: "1", PI_DELEGATE_MODEL_DENYLIST: "broken/*", TEST_BROKEN_PROVIDER: "test" } });
    await client.connect(transport);
    const result = await client.callTool({ name: "init", arguments: { cwd: directory } });
    assert.equal(result.isError, true, "init fails when no provider can serve a request");
    assert.match(result.content[0].text, /No usable model[\s\S]*test/);
    await client.close();
  }

  // models agrees with spawn about a provider whose credentials fail.
  const offered = await host.call("models", { cwd: directory });
  assert.equal(offered.models.includes("broken/one"), false, "a failing provider's models are not offered");
  await close(host);
  // A short model id is resolved like spawn resolves it.
  host = await connect({ PI_DELEGATE_MODEL: "one" });
  const short = await host.call("models", { cwd: directory });
  assert.equal(short.defaultModel, "test/one");
  assert.equal(short.defaultUsable, true, "a short default id that spawn accepts is usable");
  await close(host);
  host = await connect({ TEST_BROKEN_PROVIDER: "broken", PI_DELEGATE_MODEL: "broken/one" });
  assert.equal((await host.call("models", { cwd: directory })).defaultUsable, false, "a default on a failing provider is not usable");
  await close(host);

  // An hour-long run limit does not refuse a provider whose fresh tokens last an hour: Pi refreshes
  // before each request, so the up-front check must not demand more than one refresh gives.
  host = await connect({ PI_DELEGATE_MAX_DURATION_MS: "3600000", TEST_OAUTH_LIFETIME_MS: "3600000" });
  assert.equal(host.init.failingProviders?.test, undefined, "an hour-long token passes an hour-long run limit");
  await host.call("spawn", { cwd: directory, id: "hour-token", prompt: "plain", tools: [] });
  assert.equal((await settle(host, "hour-token")).state, "done");
  await close(host);

  console.log("  OK -> compact status/wait, failing provider reported and refused, retries visible, ripgrep from Pi's tool directory, batch prechecks every task, models agrees with spawn, hour-long OAuth tokens pass an hour-long run limit");
} finally {
  for (const host of clients) await host.client.close().catch(() => {});
  for (const socket of sockets) socket.destroy();
  await new Promise((resolve) => http.close(resolve));
  await rm(directory, { recursive: true, force: true });
}
