import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = await mkdtemp(join(tmpdir(), "pi-provider-scope-"));
Object.assign(process.env, { PI_OFFLINE: "1", PI_CODING_AGENT_DIR: dir, GROQ_API_KEY: "fake" });
try {
  const { getRuntime } = await import("../dist/pi/runtime.js");
  const { scopedModels, resolveModel } = await import("../dist/pi/models.js");
  await writeFile(join(dir, "settings.json"), JSON.stringify({ enabledModels: ["private/*"] }));
  const original = await getRuntime();
  const [builtin] = await original.getAvailable("groq");
  assert.equal(builtin.provider, "groq");
  const ref = "groq/" + builtin.id;
  await assert.rejects(resolveModel(ref, dir, original), /out of scope/);

  // An override for the new endpoint must not authorize the old built-in endpoint.
  await writeFile(join(dir, "models.json"), JSON.stringify({
    providers: { groq: { baseUrl: "http://127.0.0.1:1/v1", apiKey: "fake" } },
  }));
  const visible = await scopedModels(dir, original);
  assert.ok(!visible.some(m => m.provider === "groq"), "old session gained a new fallback provider");
  await assert.rejects(resolveModel(ref, dir, original), /out of scope/);
  const current = await getRuntime();
  assert.equal((await resolveModel(ref, dir, current)).baseUrl, "http://127.0.0.1:1/v1");
  await rm(join(dir, "models.json"));
  await assert.rejects(resolveModel(ref, dir, current), /out of scope/);
  console.log("  OK -> new custom providers cannot expand an existing runtime's model scope");
} finally {
  await rm(dir, { recursive: true, force: true });
}
