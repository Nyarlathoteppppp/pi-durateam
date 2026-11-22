import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

if (process.argv[2] === "open") {
  const { storedIdInUse } = await import("../dist/durable.js");
  const exec = DatabaseSync.prototype.exec;
  let reported = false;
  DatabaseSync.prototype.exec = function (sql) {
    // Tell the parent immediately before waiting for its writer lock. The old migration
    // waits at ALTER; a serialized migration waits before reading the schema again.
    if (!reported && (sql.trim() === "BEGIN IMMEDIATE" || sql.startsWith("ALTER TABLE jobs ADD COLUMN "))) {
      reported = true;
      process.send({ type: "migrating" });
    }
    return exec.call(this, sql);
  };
  process.once("message", () => {
    try {
      assert.equal(storedIdInUse("legacy"), true, "migration keeps the original session");
      process.send({ type: "result", ok: true }, () => process.exit(0));
    } catch (error) {
      process.send({ type: "result", ok: false, error: String(error) }, () => process.exit(1));
    }
  });
  process.send({ type: "ready" });
} else {
  const dir = await mkdtemp(join(tmpdir(), "pi-catalog-migration-"));
  const children = new Set();
  const withTimeout = async (promise, what) => {
    let timer;
    try {
      return await Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out waiting for ${what}`)), 10000);
      })]);
    } finally { clearTimeout(timer); }
  };
  const opener = (state, agent) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "open"], {
      env: { ...process.env, PI_OFFLINE: "1", PI_DELEGATE_STATE_DIR: state, PI_CODING_AGENT_DIR: agent },
      stdio: ["ignore", "ignore", "inherit", "ipc"],
    });
    children.add(child);
    const ready = Promise.withResolvers(), migrating = Promise.withResolvers(), exit = Promise.withResolvers();
    let result;
    child.on("message", (message) => {
      if (message.type === "ready") ready.resolve();
      if (message.type === "migrating") migrating.resolve();
      if (message.type === "result") result = message;
    });
    child.on("error", (error) => {
      // Resolve the barriers too, so setup failures reach the result assertion immediately.
      result = { ok: false, error: String(error) };
      ready.resolve(); migrating.resolve(); exit.resolve({ code: 1, result });
    });
    child.on("exit", (code) => {
      children.delete(child);
      ready.resolve(); migrating.resolve(); exit.resolve({ code, result });
    });
    return { child, ready: ready.promise, migrating: migrating.promise, exit: exit.promise };
  };
  try {
    // Cover both older schemas: neither terminal column exists, or only snapshot is missing.
    for (const hasFinishedAt of [false, true]) {
      const state = join(dir, hasFinishedAt ? "missing-snapshot" : "missing-both");
      const agent = join(dir, "agent");
      const catalogDir = join(state, "durable", "v2");
      await mkdir(catalogDir, { recursive: true });
      const db = new DatabaseSync(join(catalogDir, "catalog.sqlite"));
      try {
        db.exec(`PRAGMA journal_mode=WAL;
          CREATE TABLE meta (name TEXT PRIMARY KEY, value TEXT NOT NULL);
          INSERT INTO meta VALUES ('ownership_protocol', '2');
          CREATE TABLE jobs (key TEXT PRIMARY KEY, pid INTEGER NOT NULL, agent_dir TEXT NOT NULL,
            options TEXT NOT NULL, prompt TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0
            ${hasFinishedAt ? ", finished_at INTEGER" : ""});`);
        db.prepare("INSERT INTO jobs (key, pid, agent_dir, options, prompt) VALUES (?, 0, ?, ?, 'legacy prompt')")
          .run("00000000-0000-4000-8000-000000000001", agent, JSON.stringify({ id: "legacy" }));
        const pair = [opener(state, agent), opener(state, agent)];
        await withTimeout(Promise.all(pair.map((child) => child.ready)), "both catalog openers");
        // Both processes reach the migration while the same writer blocks them. The old
        // code reads stale column lists in both processes and then ALTERs each column twice.
        db.exec("BEGIN IMMEDIATE");
        try {
          for (const { child } of pair) child.send("open");
          await withTimeout(Promise.all(pair.map((child) => child.migrating)), "both migrations");
        } finally { db.exec("COMMIT"); }
        const results = await withTimeout(Promise.all(pair.map((child) => child.exit)), "catalog migration results");
        for (const result of results) assert.equal(result.code, 0, JSON.stringify(result));
        const columns = db.prepare("PRAGMA table_info(jobs)").all().map((column) => column.name);
        assert.ok(columns.includes("finished_at"));
        assert.ok(columns.includes("snapshot"));
        const row = db.prepare("SELECT prompt, finished_at, snapshot FROM jobs").get();
        assert.deepEqual({ ...row }, { prompt: "legacy prompt", finished_at: null, snapshot: null });
      } finally { db.close(); }
    }
    console.log("  OK -> concurrent durable catalog migrations preserve sessions and add terminal columns once");
  } finally {
    await Promise.all([...children].map((child) => new Promise((resolve) => {
      child.once("exit", resolve);
      child.kill("SIGKILL");
    })));
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
}
