import assert from "node:assert/strict";
import { mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const agent = await mkdtemp(join(tmpdir(), "pi-model-reload-"));
Object.assign(process.env, { PI_OFFLINE: "1", PI_CODING_AGENT_DIR: agent, PI_DELEGATE_STRICT_SCOPE: "1" });
const path = join(agent, "models.json");
async function configure(id) {
  await writeFile(path + ".tmp", JSON.stringify({ providers: { test: {
    api: "openai-completions", baseUrl: "http://127.0.0.1:1/v1", apiKey: "fake",
    models: [{ id, name: id, reasoning: false, input: ["text"], contextWindow: 16000, maxTokens: 128,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } }],
  } } }));
  await rename(path + ".tmp", path);
  await writeFile(join(agent, "settings.json"), JSON.stringify({ enabledModels: ["test/" + id] }));
}

try {
  const { getRuntime } = await import("../dist/pi/runtime.js");
  const { scopedModels, resolveModel, preflight } = await import("../dist/pi/models.js");
  const refs = async () => (await scopedModels()).map(m => m.ref);
  await configure("one");
  const original = await getRuntime();
  assert.deepEqual(await refs(), ["test/one"]);
  await configure("two");
  const [listed, current, concurrent] = await Promise.all([refs(), getRuntime(), getRuntime()]);
  assert.deepEqual(listed, ["test/two"]);
  assert.equal(current, concurrent, "parallel requests share the new runtime");
  assert.equal(original.getModel("test", "one").id, "one", "existing sessions retain their runtime");
  assert.equal((await resolveModel("test/two")).id, "two");
  await assert.rejects(resolveModel("test/one"), /Model not found/);
  await writeFile(path, "{");
  await assert.rejects(preflight(), /could not load models.json/);
  await configure("new");
  assert.equal((await resolveModel("test/new")).id, "new");
  await rm(path);
  assert.deepEqual(await refs(), [], "removed provider must disappear");
  console.log("  OK -> model edits, corrections and deletion are visible to new lookups in one host");
} finally {
  await rm(agent, { recursive: true, force: true });
}
