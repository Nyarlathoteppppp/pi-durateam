import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Issue #3: after the MCP host dies, the stderr pipe can be broken. The diagnostic handlers
// in src/main.ts wrote to it unguarded; each EPIPE re-entered the uncaughtException handler
// as a new uncaught exception, and the bridge spun at 100% CPU ignoring SIGTERM. The bridge
// must absorb the broken sink, drop the diagnostic line, and stay responsive to shutdown.

const entry = new URL("../dist/index.js", import.meta.url).href;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const exited = (child) => new Promise((resolve) => {
  child.once("exit", resolve);
  child.once("error", resolve);
});

async function writeSyscalls(pid) {
  try {
    const match = (await readFile(`/proc/${pid}/io`, "utf8")).match(/syscw:\s*(\d+)/);
    return match ? Number(match[1]) : 0;
  } catch {
    return 0;
  }
}

const dir = await mkdtemp(join(tmpdir(), "pi-delegate-epipe-"));
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("PI_DELEGATE_") && name !== "PI_CODING_AGENT_DIR"));
Object.assign(env, { PI_OFFLINE: "1", PI_CODING_AGENT_DIR: join(dir, "agent"), PI_DELEGATE_STATE_DIR: join(dir, "state") });

// Import the production entry point, then arm an uncaught throw once the bridge is up.
const source = `
  import { writeSync } from "node:fs";
  const report = (value) => writeSync(1, JSON.stringify(value) + "\\n");
  report({ fixture: "boot", pid: process.pid });
  await import(${JSON.stringify(entry)});
  report({ fixture: "ready" });
  setTimeout(() => { throw new Error("injected failure after a broken stderr"); }, 400);
  report({ fixture: "armed" });
`;

const child = spawn(process.execPath, ["--input-type=module", "-e", source], { env, stdio: ["pipe", "pipe", "pipe"] });
const childExited = exited(child);
const errors = [];
child.on("error", (error) => errors.push(error));

let output = "", stderr = "", pending = "";
const messages = [];
child.stdout.on("data", (chunk) => {
  output += chunk;
  pending += chunk;
  let end;
  while ((end = pending.indexOf("\n")) !== -1) {
    const line = pending.slice(0, end);
    pending = pending.slice(end + 1);
    try { messages.push(JSON.parse(line)); } catch {}
  }
});
child.stderr.on("data", (chunk) => { stderr += chunk; });

const waitUntil = async (predicate, timeout, message) => {
  const deadline = Date.now() + timeout;
  while (!predicate()) {
    if (errors.length) throw errors[0];
    assert.ok(Date.now() < deadline, `${message}\nstdout: ${output}\nstderr: ${stderr}`);
    await sleep(20);
  }
};
const saw = (fixture) => messages.find((message) => message.fixture === fixture);
const pid = child.pid;

try {
  await waitUntil(() => saw("boot") && saw("ready"), 15000, "server fixture did not boot");
  // Close the read end of the bridge's stderr, like a dead host that still held the pipe.
  child.stderr.destroy();
  await waitUntil(() => saw("armed"), 5000, "injected failure was not armed");
  await sleep(1200); // the injected throw has fired and reached the handlers by now
  // Measure a quiet window: a broken-sink loop writes to the dead pipe thousands of times a second.
  const before = await writeSyscalls(pid);
  await sleep(1500);
  const after = await writeSyscalls(pid);
  const loopWrites = after - before;
  assert.ok(loopWrites < 10_000, `broken stderr turned into a write loop (${loopWrites} write() syscalls in 1.5s while idle)`);
  assert.equal(child.exitCode, null, "the bridge exited on its own");
  // A spun bridge ignores SIGTERM (issue #3 observation); a healthy one shuts down.
  child.kill("SIGTERM");
  const terminated = await Promise.race([childExited, sleep(5000).then(() => null)]);
  assert.notEqual(terminated, null, "SIGTERM could not stop the bridge (the event loop was starved)");
} finally {
  if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  await rm(dir, { recursive: true, force: true });
}
